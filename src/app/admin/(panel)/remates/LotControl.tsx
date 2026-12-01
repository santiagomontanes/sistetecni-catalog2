"use client";
import { useRef, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { updateAuctionLot, type AuctionLot } from "@/app/admin/remates/actions";
import LotCosts from "./LotCosts";
import LotDocuments from "./LotDocuments";

const cop = (v: string | number | bigint) => "$ " + BigInt(v).toLocaleString("es-CO");
const ZERO = BigInt(0);
const field = "mt-1 block w-full rounded-lg border border-border bg-white px-2 py-1.5 text-sm";

// Avance y costos del lote. No reparte costos por su cuenta: muestra cuánto falta por asignar y cuántos equipos tienen el costo pendiente.
export default function LotControl({ lot, onSaved }: { lot: AuctionLot; onSaved: () => Promise<void> }) {
  const s = lot.stats;
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const key = useRef(crypto.randomUUID());
  const diff = s ? BigInt(s.differenceCop) : ZERO;
  const pendingMachines = Math.max(0, lot.machines - (s?.computers ?? 0));
  const evenShare = s && s.pendingCost > 0 && diff > ZERO ? diff / BigInt(s.pendingCost) : null;

  async function save(form: HTMLFormElement) {
    const fd = new FormData(form); const val = (k: string) => String(fd.get(k) ?? "").trim();
    const changes: { machines?: number; extraCostsCop?: string; receivedOn?: string; status?: "open" | "closed" } = {};
    if (val("machines") !== String(lot.machines)) changes.machines = Number(val("machines"));
    if (val("extra") !== lot.extraCostsCop) changes.extraCostsCop = val("extra");
    if (val("receivedOn") !== (lot.receivedOn ?? "")) changes.receivedOn = val("receivedOn");
    if (val("status") !== lot.status) changes.status = val("status") as "open" | "closed";
    if (!Object.keys(changes).length) { setError("No cambió ningún dato."); return; }
    setBusy(true); setError("");
    try {
      const r = await callAdminAction(updateAuctionLot, { lotId: lot.id, requestKey: key.current, reason: val("reason"), ...changes });
      if (!r.ok) { setError(r.message); return; }
      key.current = crypto.randomUUID(); form.reset(); await onSaved();
    } catch { setError("Sin conexión. Reintente: no se duplica el ajuste."); } finally { setBusy(false); }
  }

  return <div className="w-full space-y-2 text-sm">
    {s && <div className="grid gap-2 sm:grid-cols-4">
      <p className="rounded-lg bg-slate-50 p-2">Computadores<br /><strong>{s.computers} de {lot.machines}</strong>{pendingMachines > 0 && <span className="text-amber-800"> · faltan {pendingMachines}</span>}{s.components > 0 && <span className="block text-xs text-muted">+ {s.components} piezas sueltas</span>}</p>
      <p className="rounded-lg bg-slate-50 p-2">Pagado + gastos<br /><strong>{cop(BigInt(lot.totalPriceCop) + BigInt(lot.extraCostsCop))}</strong>{lot.extraCostsCop !== "0" && <span className="block text-xs text-muted">gastos {cop(lot.extraCostsCop)}</span>}</p>
      <p className="rounded-lg bg-slate-50 p-2">Asignado a unidades<br /><strong>{cop(s.assignedCop)}</strong>{s.pendingCost > 0 && <span className="block text-xs text-amber-800">{s.pendingCost} con costo pendiente</span>}{s.zeroCost > 0 && <span className="block text-xs text-muted">{s.zeroCost} en $ 0</span>}</p>
      <p className={`rounded-lg p-2 ${diff === ZERO ? "bg-emerald-50" : diff < ZERO ? "bg-red-50" : "bg-amber-50"}`}>{diff < ZERO ? "Asignado de más" : "Falta asignar"}<br /><strong>{cop(diff < ZERO ? -diff : diff)}</strong>{evenShare !== null && <span className="block text-xs text-muted">Referencia: {cop(evenShare)} por cada pendiente si fuera por partes iguales</span>}</p>
    </div>}
    <details><summary className="cursor-pointer font-medium text-primary">Soportes de compra (opcional)</summary><div className="mt-2"><LotDocuments lotId={lot.id} /></div></details>
    <details><summary className="cursor-pointer font-medium text-primary">Costos de los equipos ({s ? `${s.computersDefined} definidos, ${s.computersPending} pendientes` : "…"})</summary><div className="mt-2"><LotCosts lot={lot} onSaved={onSaved} /></div></details>
    <details><summary className="cursor-pointer font-medium text-primary">Ajustar lote {lot.status === "closed" ? "(cerrado)" : ""}</summary>
      <form className="mt-2 grid gap-2 sm:grid-cols-5" onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
        <fieldset disabled={busy} className="contents">
          <label>Computadores esperados<input name="machines" type="number" min={0} max={200} defaultValue={lot.machines} className={field} /></label>
          <label>Gastos adicionales COP<input name="extra" inputMode="numeric" pattern="\d{1,12}" defaultValue={lot.extraCostsCop} className={field} /></label>
          <label>Fecha de recepción<input name="receivedOn" type="date" defaultValue={lot.receivedOn ?? ""} className={field} /></label>
          <label>Estado<select name="status" defaultValue={lot.status} className={field}><option value="open">Abierto (se sigue recibiendo)</option><option value="closed">Cerrado</option></select></label>
          <label>Motivo<input name="reason" required minLength={3} maxLength={1000} placeholder="Ej.: llegó un equipo más" className={field} /></label>
          <button className="rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-50 sm:col-span-5 sm:justify-self-start">Guardar ajuste</button>
        </fieldset>
      </form>
      {error && <p role="alert" className="mt-1 text-red-700">{error}</p>}
      <p className="mt-1 text-xs text-muted">Los costos se asignan en «Costos de los equipos»: nada se reparte automáticamente.</p>
    </details>
  </div>;
}
