"use client";
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { getLocationContents, listUnlocated, type LocationContents } from "@/app/admin/taller/actions";
import { partKindNames, type PartKind } from "@/lib/workshop/partKinds";
import type { WorkshopUnit } from "@/lib/workshop/types";

export const UNLOCATED = "__pendientes";
const conditionName: Record<string, string> = { untested: "Pendiente de probar", functional: "Funciona", defective: "Con falla" };
const kindName = (k: string) => (k === "computer" ? "Equipo" : partKindNames[k as PartKind] ?? k);

// Al escanear una ubicación: si hay un equipo o pieza abierto se ofrece moverlo aquí (origen → destino, confirmar);
// siempre se muestra qué contiene. Las piezas instaladas no se listan aparte: van dentro de su equipo.
export default function LocationView({ code, unit, unitLocation, onMove, onOpen, onClose, onCode }: {
  code: string; unit: WorkshopUnit | null; unitLocation: string; onMove: (locationId: string, reason: string) => Promise<boolean>;
  onOpen: (unitId: string) => void; onClose: () => void; onCode: (code: string) => void;
}) {
  const [data, setData] = useState<LocationContents | null>(null);
  const [pending, setPending] = useState<{ id: string; unit_code: string; asset_kind: string; component_condition: string | null }[] | null>(null);
  const [error, setError] = useState(""); const [kind, setKind] = useState("all"); const [busy, setBusy] = useState(false); const [moved, setMoved] = useState("");
  const load = useCallback(async () => {
    setError(""); setData(null); setPending(null);
    try {
      if (code === UNLOCATED) { const r = await callAdminAction(listUnlocated, {}); if (r.ok) setPending(r.data); else setError(r.message); return; }
      const r = await callAdminAction(getLocationContents, { code }); if (r.ok) setData(r.data); else setError(r.message);
    } catch { setError("Sin conexión. Reintente."); }
  }, [code]);
  useEffect(() => { void load(); setMoved(""); }, [load]);

  const movable = unit && !unit.installed_in_unit_id && data && unit.location_id !== data.location.id && data.location.active;
  const items = (data?.items ?? []).filter(i => kind === "all" || (kind === "computer" ? i.asset_kind === "computer" : kind === "parts" ? i.asset_kind !== "computer" : i.component_condition === kind));

  return <section className="space-y-3 rounded-xl border-2 border-primary/40 bg-white p-4" aria-label="Ubicación escaneada">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">{code === UNLOCATED ? "Pendientes de ubicación" : data ? `📍 ${data.location.path}` : "Ubicación"}{data && !data.location.active && <span className="ml-2 text-sm text-red-700">(inactiva)</span>}</h2>
      <div className="flex gap-2 text-sm">{code !== UNLOCATED && <button type="button" className="underline" onClick={() => onCode(UNLOCATED)}>Ver pendientes de ubicación</button>}<button type="button" className="rounded border px-2 py-1" onClick={onClose}>Cerrar</button></div>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {moved && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-900">{moved}</p>}
    {movable && <form className="flex flex-wrap items-end gap-3 rounded-lg bg-primary/5 p-3" onSubmit={async e => {
      e.preventDefault(); if (busy) return; setBusy(true);
      const reason = String(new FormData(e.currentTarget).get("reason") ?? "").trim();
      const ok = await onMove(data.location.id, reason); setBusy(false);
      if (ok) { setMoved(`${unit.unit_code} quedó en ${data.location.path}.`); await load(); }
    }}>
      <p className="text-sm"><strong>Mover {unit.unit_code}</strong><br />De: {unitLocation || "sin ubicación"} → A: <strong>{data.location.path}</strong>{unit.asset_kind === "computer" && " (sus piezas instaladas van con él)"}</p>
      <label className="text-sm">Motivo<input name="reason" required minLength={3} maxLength={300} defaultValue="Traslado escaneando la ubicación" className="mt-1 block rounded border px-2 py-1.5" /></label>
      <button disabled={busy} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Moviendo…" : "Confirmar traslado"}</button>
    </form>}
    {unit?.installed_in_unit_id && data && <p className="text-sm text-amber-900">{unit.unit_code} está instalada en un equipo: se mueve con él. Para guardarla aquí, primero retírela en Revisión.</p>}
    {data && <>
      {data.children.length > 0 && <div className="flex flex-wrap gap-2 text-sm">{data.children.map(c => <button key={c.id} type="button" onClick={() => onCode(c.code)} className="rounded-full border px-3 py-1 hover:bg-primary/10">{c.name} · {c.items}</button>)}</div>}
      <div className="flex flex-wrap items-center gap-2 text-sm"><span>{data.items.length} elementos aquí</span>
        <select aria-label="Filtrar contenido" value={kind} onChange={e => setKind(e.target.value)} className="rounded border px-2 py-1"><option value="all">Todo</option><option value="computer">Solo equipos</option><option value="parts">Solo piezas</option><option value="functional">Piezas que funcionan</option><option value="untested">Pendientes de probar</option><option value="defective">Con falla</option></select></div>
      <ul className="divide-y text-sm">{items.map(i => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
        <button type="button" className="font-semibold text-primary underline" onClick={() => onOpen(i.id)}>{i.unit_code}</button>
        <span className="text-slate-600">{kindName(i.asset_kind)}{i.asset_kind === "computer" ? ` · ${i.installedParts} piezas instaladas · ${i.status}` : ` · ${conditionName[i.component_condition ?? ""] ?? "—"}`}</span></li>)}
        {!items.length && <li className="py-2 text-slate-500">Nada con ese filtro.</li>}</ul>
      {data.recent.length > 0 && <details className="text-sm"><summary className="cursor-pointer">Últimos traslados ({data.recent.length})</summary><ul className="mt-1 space-y-1">{data.recent.map((r, i) => <li key={i}>{new Date(r.at).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {r.unitCode} · {r.direction === "in" ? `llegó desde ${r.from ?? "sin ubicación"}` : `salió hacia ${r.to ?? "—"}`}{r.reason ? ` · ${r.reason}` : ""}</li>)}</ul></details>}
    </>}
    {pending && <ul className="divide-y text-sm">{pending.map(p => <li key={p.id} className="flex justify-between gap-2 py-1.5"><button type="button" className="font-semibold text-primary underline" onClick={() => onOpen(p.id)}>{p.unit_code}</button><span className="text-slate-600">{kindName(p.asset_kind)} · {conditionName[p.component_condition ?? ""] ?? ""}</span></li>)}{!pending.length && <li className="py-2 text-slate-500">Todo tiene ubicación.</li>}</ul>}
    <p className="text-xs text-slate-500">Para mover algo: ábralo (escanee su QR) y luego escanee la etiqueta de la ubicación de destino.</p>
  </section>;
}
