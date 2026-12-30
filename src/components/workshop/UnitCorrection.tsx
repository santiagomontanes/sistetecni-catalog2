"use client";
import { deviceTypeOptions, physicalLabel, physicalOptions } from "@/lib/workshop/presets";
import { useState } from "react";
import type { WorkshopLocation, WorkshopUnit } from "@/lib/workshop/types";
import { locationChoices } from "@/lib/workshop/locations";

const field = "mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";
const conditionLabels: Record<string, string> = { good: "Bueno", fair: "Regular", bad: "Malo" };

// Corrección de una recepción mal hecha. Solo el administrador puede guardarla (lo exige la base de datos)
// y siempre pide el motivo; el valor anterior queda en el historial de la unidad.
export default function UnitCorrection({ unit, installed, snapshot, locations, disabled, saved = false, onCorrect }: {
  unit: WorkshopUnit; installed: WorkshopUnit[]; snapshot: Record<string, unknown> | undefined; locations: WorkshopLocation[]; disabled: boolean; saved?: boolean;
  onCorrect: (payload: Record<string, unknown>) => Promise<string | null>;
}) {
  const text = (k: string) => String(snapshot?.[k] ?? "");
  const currentType = text("deviceType") || (text("screenType") === "external" ? "desktop" : text("screenType") ? "laptop" : "");
  // Escribir un costo quita sola la marca de «pendiente»; marcar «pendiente» vacía el costo. Siempre se informa el resultado.
  const [cost, setCost] = useState(unit.acquisition_cost_cop == null ? "" : String(unit.acquisition_cost_cop));
  const [pending, setPending] = useState(unit.acquisition_cost_cop === null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(saved ? { ok: true, text: "Corrección guardada." } : null);
  return (
    <details open={saved || undefined}>
      <summary className="cursor-pointer font-medium">Corregir datos de la recepción (solo administrador)</summary>
      <p className="mt-1 text-sm text-slate-600">Use esto si el equipo se recibió con datos equivocados. Cada cambio queda con su motivo, el valor anterior y quién lo hizo. Solo se envía lo que cambie.</p>
      <form
        className="mt-2 space-y-3"
        onSubmit={e => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const val = (k: string) => String(fd.get(k) ?? "").trim();
          const payload: Record<string, unknown> = { reason: val("reason") };
          setMsg(null);
          if (pending) { if (unit.acquisition_cost_cop !== null) payload.costPending = true; }
          else if (!cost) { setMsg({ ok: false, text: "Escriba el costo o marque «Costo pendiente»." }); return; }
          else if (cost !== String(unit.acquisition_cost_cop ?? "")) payload.costCop = cost;
          if (val("condition") !== (unit.preliminary_condition ?? "")) payload.condition = val("condition");
          if (val("location") && val("location") !== (unit.location_id ?? "")) payload.locationId = val("location");
          for (const [key, current] of [["brand", text("brand")], ["model", text("model")], ["source", text("source")]] as const) if (val(key) !== current) payload[key] = val(key);
          if (val("deviceType") && val("deviceType") !== currentType) payload.deviceType = val("deviceType");
          if (val("physical") && val("physical") !== text("physical")) payload.physical = val("physical");
          if (val("serial") !== (unit.serial_number ?? "")) payload.serial = val("serial");
          const components = installed.flatMap(c => {
            const cap = val(`cap-${c.id}`), gen = val(`gen-${c.id}`);
            const attributes: Record<string, unknown> = {};
            if (cap !== String(c.component_attributes.capacityGb ?? "")) attributes.capacityGb = cap ? Number(cap) : null;
            if (gen !== String(c.component_attributes.generation ?? "")) attributes.generation = gen || null;
            return Object.keys(attributes).length ? [{ id: c.id, attributes }] : [];
          });
          if (components.length) payload.components = components;
          if (Object.keys(payload).length === 1) { setMsg({ ok: false, text: "No hay cambios para guardar: ningún dato es distinto al actual." }); return; }
          if (!window.confirm("¿Guardar la corrección? Queda registrada con su motivo.")) return;
          setMsg({ ok: true, text: "Guardando…" });
          void onCorrect(payload).then(err => setMsg(err ? { ok: false, text: `No se guardó: ${err}` } : { ok: true, text: "Corrección guardada." }));
        }}
      >
        <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">Costo de adquisición COP<input name="cost" inputMode="numeric" placeholder="Ej.: 180000" value={cost ? Number(cost).toLocaleString("es-CO") : ""} onChange={e => { const v = e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, ""); setCost(v); if (v) setPending(false); }} className={field} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="costPending" checked={pending} onChange={e => { setPending(e.target.checked); if (e.target.checked) setCost(""); }} />Costo pendiente (aún no se conoce)</label>
          <label className="text-sm font-medium">Clasificación<select name="condition" defaultValue={unit.preliminary_condition ?? ""} className={field}>
            {!unit.preliminary_condition && <option value="">Sin clasificar</option>}
            {Object.entries(conditionLabels).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="text-sm font-medium">Ubicación<select name="location" defaultValue={unit.location_id ?? ""} className={field}>
            <option value="">Sin cambio</option>{locationChoices(locations).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</select></label>
          <label className="text-sm font-medium">Serial<input name="serial" defaultValue={unit.serial_number ?? ""} className={field} /></label>
          <label className="text-sm font-medium">Tipo de equipo<select name="deviceType" defaultValue={currentType} className={field}>{!currentType && <option value="">Sin definir</option>}{deviceTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="text-sm font-medium">Estado físico<select name="physical" defaultValue={physicalOptions.some(o => o.value === text("physical")) ? text("physical") : ""} className={field}><option value="">{text("physical") ? `${physicalLabel(text("physical"))} (sin cambio)` : "Sin definir"}</option>{physicalOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="text-sm font-medium">Marca<input name="brand" defaultValue={text("brand")} className={field} /></label>
          <label className="text-sm font-medium">Modelo<input name="model" defaultValue={text("model")} className={field} /></label>
          <label className="text-sm font-medium sm:col-span-2">Procedencia / lote<input name="source" defaultValue={text("source")} className={field} /></label>
          {installed.filter(c => c.asset_kind !== "charger").map(c => (
            <div key={c.id} className="rounded-lg border bg-surface/40 p-3 sm:col-span-2">
              <p className="text-sm font-semibold">{c.unit_code} · {c.asset_kind === "ram" ? "Memoria RAM" : "Disco"}</p>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                <label className="text-sm">Capacidad GB<input name={`cap-${c.id}`} inputMode="decimal" defaultValue={String(c.component_attributes.capacityGb ?? "")} className={field} /></label>
                {c.asset_kind === "ram" && <label className="text-sm">Generación<select name={`gen-${c.id}`} defaultValue={String(c.component_attributes.generation ?? "")} className={field}>
                  <option value="">Sin dato</option>{["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"].map(g => <option key={g}>{g}</option>)}</select></label>}
              </div>
            </div>
          ))}
          <label className="text-sm font-medium sm:col-span-2">Motivo de la corrección (obligatorio)<input name="reason" required minLength={3} className={field} placeholder="Ej.: se digitó mal el costo al recibir" /></label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2"><button className="rounded-lg bg-primary px-4 py-2 font-semibold text-white">Guardar corrección</button>
            {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-medium ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}</div>
        </fieldset>
      </form>
    </details>
  );
}
