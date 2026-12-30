"use client";

// Solicitudes de compra de piezas (de un plan o de «Piezas que faltan»): enviar, aprobar, marcar en proceso, cancelar y
// vincular cada pieza recibida. Aprobar no crea inventario ni registra capital; la pieza se registra antes en el Taller.
import { useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { locateComponents } from "@/app/admin/fase2/actions";
import { cop, groupName, type PlanRequest } from "@/lib/fase2/types";

const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
export const requestStatus: Record<string, string> = { draft: "Borrador", pending_approval: "Pendiente de aprobación", approved: "Aprobada", in_progress: "Compra en proceso", partial: "Recibida parcialmente", received: "Recibida completamente", cancelled: "Cancelada" };

export default function PurchaseRequests({ requests, fin, isAdmin, busy, compatibilityPending, run, onError, receivedNote = "vinculada." }: {
  requests: PlanRequest[]; fin: boolean; isAdmin: boolean; busy: boolean; compatibilityPending?: boolean;
  run: (action: string, payload: Record<string, unknown>, ok: string) => Promise<unknown>; onError: (text: string) => void; receivedNote?: string }) {
  return <>
    <ul className="mt-2 space-y-2">{requests.map(q => <li key={q.id} className="rounded-lg border border-border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2"><strong>{q.number}</strong><span className="rounded bg-surface px-2 py-0.5 text-xs">{requestStatus[q.status] ?? q.status}</span>{fin && <span>Presupuesto {q.incomplete ? (Number(q.budget) > 0 ? `${cop(q.budget)} + por cotizar` : "pendiente de cotizar") : cop(q.budget)}</span>}
        {q.status === "draft" && <button className={btn} disabled={busy} onClick={() => void run("request_submit", { requestId: q.id }, "Enviada a aprobación.")}>Enviar a aprobación</button>}
        {isAdmin && q.status === "pending_approval" && <button className={btn} disabled={busy} onClick={() => void run("request_status", { requestId: q.id, status: "approved" }, "Aprobada. Aprobar no crea inventario ni registra capital.")}>Aprobar</button>}
        {isAdmin && q.status === "pending_approval" && compatibilityPending && <button className={btn} disabled={busy} onClick={() => { const reason = window.prompt("La compatibilidad no está verificada. ¿Por qué se aprueba igual?"); if (reason) void run("request_status", { requestId: q.id, status: "approved", acceptUnverified: true, reason }, "Aprobada con compatibilidad sin verificar (queda registrado el motivo)."); }}>Aprobar sin verificar (con motivo)</button>}
        {isAdmin && q.status === "approved" && <button className={btn} disabled={busy} onClick={() => void run("request_status", { requestId: q.id, status: "in_progress" }, "Compra en proceso.")}>Marcar compra en proceso</button>}
        {isAdmin && !["received", "cancelled"].includes(q.status) && <button className={btn} disabled={busy} onClick={() => { const reason = window.prompt("Motivo de la cancelación"); if (reason) void run("request_status", { requestId: q.id, status: "cancelled", reason }, "Solicitud cancelada."); }}>Cancelar</button>}</div>
      <ul className="mt-1 text-xs">{q.lines.map(l => <li key={l.id} className="flex flex-wrap items-center gap-2">{groupName(l.groupKey)} · {l.received}/{l.quantity} recibidas{fin && l.unitCost ? ` · ${cop(l.unitCost)} c/u (${l.source})` : ""}
        {["approved", "in_progress", "partial"].includes(q.status) && l.received < l.quantity && <ReceiveLine disabled={busy} onReceive={async code => {
          const r = await callAdminAction(locateComponents, { filters: { q: code }, offset: 0 }); const c = r.ok ? r.data.items.find(x => x.code === code) : undefined;
          if (!c) return onError("Primero registre la pieza en el Taller (Registrar repuesto suelto) con su etiqueta y costo real; luego vincúlela aquí.");
          await run("request_receive_line", { requestId: q.id, lineId: l.id, componentId: c.id }, `${code} ${receivedNote}`); }} />}</li>)}</ul>
    </li>)}</ul>
    {requests.length === 0 && <p className="text-sm text-muted">Sin solicitudes.</p>}
  </>;
}

function ReceiveLine({ disabled, onReceive }: { disabled: boolean; onReceive: (code: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  return <span className="flex gap-1"><input aria-label="Código de la pieza recibida" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="STUM-0001" className="w-28 rounded border border-border px-1 py-0.5" />
    <button className="underline" disabled={disabled || !code} onClick={() => void onReceive(code.trim()).then(() => setCode(""))}>vincular recibida</button></span>;
}
