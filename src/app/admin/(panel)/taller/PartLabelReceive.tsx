"use client";
import { useMemo, useState } from "react";
import { locationChoices } from "@/lib/workshop/locations";
import { partKindNames, type PartKind } from "@/lib/workshop/partKinds";
import { partConditionOptions } from "@/lib/workshop/presets";
import { locationAllows, type WorkshopLocation } from "@/lib/workshop/types";

// Etiqueta libre de una pieza (STUM, STUD, STUB…): se registra como pieza suelta con ese mismo código y su tipo fijo.
// Una etiqueta de pieza nunca abre la recepción de un computador.
export default function PartLabelReceive({ code, kind, locations, disabled, onReceive }: { code: string; kind: PartKind; locations: WorkshopLocation[]; disabled: boolean; onReceive: (payload: Record<string, unknown>) => Promise<void> }) {
  const places = useMemo(() => locationChoices(locations), [locations]);
  const [error, setError] = useState("");
  return <form className="space-y-3 rounded-xl border border-border bg-white p-4" onSubmit={e => {
    e.preventDefault(); const fd = new FormData(e.currentTarget); const cost = String(fd.get("cost") ?? "").trim();
    if (cost && !/^\d{1,15}$/.test(cost)) { setError("Costo en pesos enteros, o vacío si se desconoce."); return; }
    setError("");
    void onReceive({ qrCode: code, kind, locationId: String(fd.get("location")), componentCondition: String(fd.get("condition")), ...(cost ? { costCop: cost } : {}), snapshot: { kind, ...(String(fd.get("notes") ?? "").trim() ? { notes: String(fd.get("notes")).trim() } : {}) } });
  }}>
    <h2 className="text-lg font-semibold">Pieza suelta · {code}</h2>
    <p className="text-sm text-slate-600">Etiqueta libre de <strong>{partKindNames[kind]}</strong>. Se registra como pieza suelta con este código. Si salió de un equipo que se está recibiendo, regístrela desde la recepción de ese equipo («Ya la saqué: registrar ahora») para conservar su origen.</p>
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-medium">Estado<select name="condition" defaultValue="untested" className="mt-1 block w-full rounded-lg border px-3 py-2">{partConditionOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <label className="text-sm font-medium">Ubicación<select name="location" required className="mt-1 block w-full rounded-lg border px-3 py-2"><option value="">Seleccione</option>{places.filter(l => locationAllows(locations.find(x => x.id === l.id), kind)).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</select></label>
      <label className="text-sm font-medium">Costo COP (vacío = desconocido)<input name="cost" inputMode="numeric" className="mt-1 block w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm font-medium">Descripción (opcional)<input name="notes" maxLength={500} className="mt-1 block w-full rounded-lg border px-3 py-2" /></label>
      <button className="rounded-lg bg-primary px-4 py-2 font-semibold text-white sm:col-span-2 sm:justify-self-start">Registrar pieza</button>
    </fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </form>;
}
