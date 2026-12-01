"use client";
import type { WorkshopUnit } from "@/lib/workshop/types";

export const dispositionNames: Record<string, string> = { repair: "Reparar y vender", parts: "Despiezar (piezas a inventario)", as_is: "Vender en el estado en que está", scrap: "Desechar / dar de baja" };
const conditionNames: Record<string, string> = { good: "Bueno", fair: "Regular", bad: "Malo" };

// Cómo llegó el equipo, a qué lote pertenece y qué se decidió hacer con él. «Malo» ya no va a una fase de bodega:
// queda en recepción con un aviso hasta que alguien decide el destino, con motivo (queda en el historial).
export default function UnitDisposition({ unit, lotNumber, disabled, onDecide }: { unit: WorkshopUnit; lotNumber?: string; disabled: boolean; onDecide: (payload: { disposition: string; reason: string }) => Promise<void> }) {
  if (unit.asset_kind !== "computer") return null;
  const pending = unit.preliminary_condition === "bad" && !unit.disposition;
  return <div className={`space-y-2 rounded-xl border p-3 text-sm ${pending ? "border-amber-400 bg-amber-50" : "border-border bg-white"}`}>
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      <span>Llegó: <strong>{conditionNames[unit.preliminary_condition ?? ""] ?? "Sin clasificar"}</strong></span>
      <span>Lote: <strong>{lotNumber ?? (unit.auction_lot_id ? "enlazado" : "Compra individual")}</strong></span>
      <span>Costo: <strong>{unit.acquisition_cost_cop === null ? "Pendiente" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(unit.acquisition_cost_cop)}</strong></span>
      <span>Destino: <strong>{unit.disposition ? dispositionNames[unit.disposition] : "Sin definir"}</strong></span>
    </div>
    {pending && <p role="status" className="font-medium text-amber-900">Entró como Malo: defina su destino.</p>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void onDecide({ disposition: String(fd.get("disposition")), reason: String(fd.get("reason")).trim() }); }}>
      <fieldset disabled={disabled} className="contents">
        <label>Destino<select name="disposition" required defaultValue={unit.disposition ?? ""} className="mt-1 block rounded-lg border border-border bg-white px-2 py-1.5"><option value="" disabled>Elegir…</option>{Object.entries(dispositionNames).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="min-w-48 flex-1">Motivo<input name="reason" required minLength={3} maxLength={1000} placeholder="Ej.: placa quemada, se despieza" className="mt-1 block w-full rounded-lg border border-border bg-white px-2 py-1.5" /></label>
        <button className="rounded-lg bg-primary px-3 py-2 font-medium text-white disabled:opacity-50">Guardar destino</button>
      </fieldset>
    </form>
  </div>;
}
