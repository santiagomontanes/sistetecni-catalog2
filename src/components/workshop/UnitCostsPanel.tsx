"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { allocateUnitCost, getUnitCosts } from "@/app/admin/taller/actions";
import { partKindNames, type PartKind } from "@/lib/workshop/partKinds";
import type { UnitCosts } from "@/lib/workshop/types";
import { getErpProfile } from "@/supabase/auth";

const cop = (v: string | number | null | undefined) => v == null ? "—" : "$ " + Number(v).toLocaleString("es-CO");

// Costos de despiece (capa de valoración, sin asientos contables; doc 23). El costo histórico no cambia; el administrador
// transfiere parte de él a las piezas recuperadas. Nunca más de lo disponible y nunca dos veces la misma pieza.
export default function UnitCostsPanel({ unitId, onSaved }: { unitId: string; onSaved?: () => void }) {
  const [isAdmin, setAdmin] = useState(false);
  useEffect(() => { void getErpProfile().then(p => setAdmin(p?.role === "admin")).catch(() => undefined); }, []);
  const [data, setData] = useState<UnitCosts | null>(null); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({}); const [reason, setReason] = useState("");
  const key = useRef(crypto.randomUUID());
  const load = useCallback(async () => { try { const r = await callAdminAction(getUnitCosts, { unitId }); if (r.ok) setData(r.data); else setMsg(r.message); } catch { setMsg("Sin conexión."); } }, [unitId]);
  useEffect(() => { void load(); }, [load]);
  async function send(payload: Record<string, unknown>) {
    setBusy(true); setMsg("");
    try {
      const r = await callAdminAction(allocateUnitCost, { payload, key: key.current });
      if (!r.ok) { setMsg(r.message); return false; }
      key.current = crypto.randomUUID(); await load(); onSaved?.(); return true;
    } catch { setMsg("Sin conexión. Reintente: no se duplica."); return false; } finally { setBusy(false); }
  }
  if (!data) return msg ? <p className="text-sm text-red-700">{msg}</p> : null;
  if (data.assetKind !== "computer") {
    const origin = data.ledger.filter(l => l.kind === "allocation" && !l.reversed).at(-1);
    return <p className="rounded-lg bg-slate-50 p-3 text-sm">Costo de compra propio: <strong>{cop(data.historicCop)}</strong> · Costo asignado desde su equipo de origen: <strong>{data.allocatedCop == null ? "pendiente de asignación" : cop(data.allocatedCop)}</strong>{origin && <> (de {origin.sourceCode})</>}</p>;
  }
  const pending = (data.recovered ?? []).filter(c => c.eligible && c.allocatedCop == null);
  return <section className="space-y-3 rounded-xl border border-border p-3 text-sm">
    <h3 className="font-semibold">Costos de despiece</h3>
    <div className="grid gap-2 sm:grid-cols-3">
      <p className="rounded-lg bg-slate-50 p-2">Costo histórico<br /><strong>{data.historicCop == null ? "Pendiente" : cop(data.historicCop)}</strong></p>
      <p className="rounded-lg bg-slate-50 p-2">Transferido a piezas<br /><strong>{cop(data.transferredOutCop ?? "0")}</strong></p>
      <p className="rounded-lg bg-slate-50 p-2">Costo residual del equipo<br /><strong>{data.residualCop == null ? "—" : cop(data.residualCop)}</strong></p>
    </div>
    {(data.recovered ?? []).length > 0 && <ul className="divide-y">{data.recovered!.map(c => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
      <span><strong>{c.unitCode}</strong> · {partKindNames[c.kind as PartKind] ?? c.kind}{c.installed ? " (instalada)" : " (recuperada)"}</span>
      {c.allocatedCop != null ? <span>asignado {cop(c.allocatedCop)}</span> : !c.eligible ? <span className="text-slate-500">tiene costo propio o no participa</span>
        : isAdmin ? <input aria-label={`Costo a transferir a ${c.unitCode}`} inputMode="numeric" placeholder="Pendiente" className="w-32 rounded border px-2 py-1" value={amounts[c.id] ?? ""} onChange={e => setAmounts({ ...amounts, [c.id]: e.target.value.replace(/\D/g, "") })} />
        : <span className="text-amber-800">pendiente de asignación</span>}
    </li>)}</ul>}
    {isAdmin && pending.length > 0 && <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-48 flex-1">Motivo<input className="mt-1 block w-full rounded border px-2 py-1.5" value={reason} onChange={e => setReason(e.target.value)} placeholder="Valor de mercado de las piezas" /></label>
      <button type="button" disabled={busy || !Object.values(amounts).some(Boolean)} className="rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-50" onClick={async () => {
        for (const c of pending) { const v = amounts[c.id]; if (!v) continue; if (!(await send({ sourceId: unitId, targetId: c.id, amountCop: v, reason }))) return; }
        setAmounts({}); setMsg("Transferencias guardadas.");
      }}>Transferir costo</button>
    </div>}
    {data.ledger.length > 0 && <details><summary className="cursor-pointer">Libro de transferencias ({data.ledger.length})</summary><ul className="mt-1 space-y-1">{data.ledger.map(l => <li key={l.id} className={l.reversed ? "text-slate-400 line-through" : ""}>
      {new Date(l.createdAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {l.kind === "reversal" ? "Reverso" : "Transferencia"} {cop(l.amountCop)} {l.sourceCode} → {l.targetCode} · residual {cop(l.residualBefore)} → {cop(l.residualAfter)} · {l.actor} · {l.reason}
      {isAdmin && l.kind === "allocation" && !l.reversed && <button type="button" className="ml-2 text-red-700 underline" disabled={busy} onClick={() => { const r = window.prompt("Motivo del reverso"); if (r && r.trim().length >= 3) void send({ reverseId: l.id, reason: r.trim() }); }}>Reversar</button>}
    </li>)}</ul></details>}
    <p className="text-xs text-slate-500">No cambia el costo histórico ni crea asientos contables; la rentabilidad sigue usando el costo histórico hasta que se defina la política (doc 23).</p>
    {msg && <p aria-live="polite">{msg}</p>}
  </section>;
}
