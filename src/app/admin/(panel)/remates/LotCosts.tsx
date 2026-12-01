"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { applyLotCosts, listLotUnits, previewEqualCosts, type AuctionLot, type EqualPlan, type LotUnit } from "@/app/admin/remates/actions";

const cop = (v: string | number | bigint) => "$ " + BigInt(v).toLocaleString("es-CO");
const cell = "rounded border border-border px-2 py-1 text-sm";

// Tres formas de asignar costo a los equipos del lote: A) manual por equipo, B) reparto equitativo revisable, C) dejarlo pendiente
// (campo vacío = desconocido; 0 es un costo real de cero). Nada se reparte solo; un costo confirmado solo se reemplaza a propósito.
export default function LotCosts({ lot, onSaved }: { lot: AuctionLot; onSaved: () => Promise<void> }) {
  const [units, setUnits] = useState<LotUnit[] | null>(null); const [edits, setEdits] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<EqualPlan | null>(null); const [scope, setScope] = useState<"pending" | "all">("pending");
  const [overwrite, setOverwrite] = useState(false); const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState("");
  const key = useRef(crypto.randomUUID());
  const load = useCallback(async () => { const r = await callAdminAction(listLotUnits, { lotId: lot.id }); if (r.ok) { setUnits(r.data); setEdits({}); } else setMsg(r.message); }, [lot.id]);
  useEffect(() => { void load(); }, [load]);
  const changed = (units ?? []).filter(u => edits[u.id] !== undefined && (edits[u.id].trim() || null) !== u.costCop);
  const needsOverwrite = changed.some(u => u.costCop !== null) || (!!plan && plan.units.some(u => u.currentCop !== null));
  const total = BigInt(lot.totalPriceCop) + BigInt(lot.extraCostsCop);

  async function apply(mode: "manual" | "equal") {
    if (reason.trim().length < 3) { setMsg("Escriba el motivo (queda en el historial de cada equipo)."); return; }
    if (needsOverwrite && !overwrite) { setMsg("Hay costos ya confirmados en el cambio: marque «Reemplazar costos confirmados» si es intencional."); return; }
    const list = mode === "equal" ? plan!.units.map(u => ({ unitId: u.unitId, costCop: u.costCop })) : changed.map(u => ({ unitId: u.id, costCop: edits[u.id].trim() || null }));
    if (mode === "manual" && list.some(u => u.costCop !== null && !/^\d{1,12}$/.test(u.costCop))) { setMsg("Use pesos enteros sin puntos; deje vacío para «pendiente»."); return; }
    setBusy(true); setMsg("");
    try {
      const r = await callAdminAction(applyLotCosts, { lotId: lot.id, requestKey: key.current, reason: reason.trim(), mode, units: list, ...(mode === "equal" ? { scope } : {}), ...(needsOverwrite ? { overwrite: true } : {}) });
      if (!r.ok) { setMsg(r.message); return; }
      key.current = crypto.randomUUID(); setPlan(null); setReason(""); setOverwrite(false);
      setMsg(`Guardado: ${r.data.changed} equipos actualizados.`); await load(); await onSaved();
    } catch { setMsg("Sin conexión. Reintente: no se duplica."); } finally { setBusy(false); }
  }
  async function preview() {
    setBusy(true); setMsg("");
    try { const r = await callAdminAction(previewEqualCosts, { lotId: lot.id, scope }); if (r.ok) { setPlan(r.data); key.current = crypto.randomUUID(); } else setMsg(r.message); }
    catch { setMsg("Sin conexión."); } finally { setBusy(false); }
  }

  if (!units) return <p className="text-sm text-muted">Cargando equipos del lote…</p>;
  const defined = units.filter(u => u.costCop !== null).length;
  return <div className="space-y-3 text-sm">
    <p>Valor total del lote <strong>{cop(total)}</strong> · asignado <strong>{cop(lot.stats?.assignedCop ?? "0")}</strong> · diferencia pendiente <strong>{cop(lot.stats?.differenceCop ?? String(total))}</strong> · con costo definido <strong>{defined}</strong> · costo pendiente <strong>{units.length - defined}</strong></p>
    {!units.length ? <p className="text-muted">Aún no hay equipos recibidos en este lote.</p> : <table className="w-full text-left">
      <thead><tr className="text-xs text-muted"><th className="py-1">Equipo</th><th>Costo actual</th><th>Nuevo costo (vacío = pendiente)</th>{plan && <th>Reparto propuesto</th>}</tr></thead>
      <tbody>{units.map(u => { const p = plan?.units.find(x => x.unitId === u.id); return <tr key={u.id} className="border-t border-border">
        <td className="py-1 font-medium">{u.unitCode}{u.status === "sold" && " (vendido)"}</td>
        <td>{u.costCop === null ? <span className="text-amber-800">Pendiente</span> : cop(u.costCop)}</td>
        <td><input aria-label={`Costo de ${u.unitCode}`} className={`${cell} w-32`} inputMode="numeric" disabled={busy || !!plan || u.fromPurchase || u.status === "sold" || u.status === "retired"} value={edits[u.id] ?? u.costCop ?? ""} onChange={e => setEdits({ ...edits, [u.id]: e.target.value.replace(/\D/g, "") })} placeholder="Pendiente" /></td>
        {plan && <td>{p ? <strong>{cop(p.costCop)}</strong> : <span className="text-muted">sin cambio</span>}</td>}
      </tr>; })}</tbody></table>}
    {units.length > 0 && <div className="flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 p-3">
      {!plan ? <>
        <label>Reparto equitativo entre<select className={`${cell} block`} value={scope} onChange={e => setScope(e.target.value as "pending" | "all")}><option value="pending">los equipos con costo pendiente</option><option value="all">todos los equipos (reemplaza costos)</option></select></label>
        <button type="button" disabled={busy || changed.length > 0} className="rounded-lg border border-primary px-3 py-2 font-medium text-primary disabled:opacity-50" onClick={() => void preview()}>Calcular reparto (solo vista previa)</button>
      </> : <p className="w-full">Reparto de <strong>{cop(plan.amountCop)}</strong> entre {plan.units.length} equipos, en pesos enteros: los primeros reciben $1 más si no divide exacto. La suma coincide con el saldo. <button type="button" className="underline" onClick={() => setPlan(null)}>Descartar vista previa</button></p>}
      <label className="min-w-48 flex-1">Motivo<input className={`${cell} block w-full`} value={reason} onChange={e => setReason(e.target.value)} placeholder={plan ? "Reparto equitativo del remate" : "Factura del proveedor"} /></label>
      {needsOverwrite && <label className="flex items-center gap-2"><input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} />Reemplazar costos confirmados</label>}
      {plan ? <button type="button" disabled={busy} className="rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-50" onClick={() => void apply("equal")}>Confirmar reparto</button>
        : <button type="button" disabled={busy || !changed.length} className="rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-50" onClick={() => void apply("manual")}>Guardar {changed.length || ""} costos</button>}
    </div>}
    {msg && <p aria-live="polite" className="text-sm">{msg}</p>}
  </div>;
}
