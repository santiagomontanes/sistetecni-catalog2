"use client";
// Ajuste autorizado y auditado del costo de una venta cerrada (por ejemplo, un costo pendiente que se conoció después).
// No recalcula la venta: agrega un ajuste explícito con motivo. Solo con permiso de gestionar rentabilidad.
import { useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { adjustSaleCost } from "@/app/admin/fase2/actions";

export default function SaleCostAdjust({ saleItemId, provisional }: { saleItemId: string; provisional: boolean }) {
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  return <details className="rounded-xl border border-border p-3 text-sm"><summary className="cursor-pointer font-semibold">Ajuste autorizado del costo de esta venta</summary>
    <p className="mt-1 text-xs text-muted">El costo quedó congelado al vender. Un movimiento posterior del equipo no lo cambia; para corregirlo, registre aquí un ajuste con motivo (queda auditado).</p>
    <form className="mt-2 flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget); setBusy(true);
      const r = await callAdminAction(adjustSaleCost, { payload: { saleItemId, amount: String(fd.get("amount")), reason: String(fd.get("reason")), resolvesPending: fd.get("resolves") === "on" }, key: crypto.randomUUID() });
      setBusy(false); setMsg(r.ok ? "Ajuste registrado." : r.message); if (r.ok) window.location.reload(); }}>
      <input name="amount" required pattern="-?[0-9]{1,9}" placeholder="Valor COP (negativo para reducir)" className="rounded-lg border border-border px-3 py-2" />
      <input name="reason" required minLength={3} placeholder="Motivo" className="min-w-60 flex-1 rounded-lg border border-border px-3 py-2" />
      {provisional && <label className="flex items-center gap-2"><input type="checkbox" name="resolves" /> Con esto los costos quedan completos (rentabilidad definitiva)</label>}
      <button disabled={busy} className="rounded-lg border border-border px-3 py-2 font-medium">Registrar ajuste</button>
    </form>{msg && <p role="status" className="mt-1">{msg}</p>}</details>;
}
