"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { callAdminAction } from "@/lib/callAdminAction";
import { getReceptionDashboard, type ReceptionDashboard as Data } from "@/app/admin/taller/actions";
import { labelKindName, type LabelKind } from "@/lib/workshop/partKinds";
import { locationChoices } from "@/lib/workshop/locations";
import type { WorkshopLocation } from "@/lib/workshop/types";

const field = "mt-1 block w-full rounded-lg border border-border bg-white px-2 py-1.5 text-sm";
const today = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - 5 * 3600000 - n * 86400000).toISOString().slice(0, 10);
const kind = (k: string) => labelKindName(k as LabelKind) ?? k;

// Tarjeta de indicador: número grande, etiqueta en texto (nunca solo color) y acceso opcional al detalle.
function Tile({ label, value, hint, tone, onClick }: { label: string; value: number | string; hint?: string; tone?: "warn"; onClick?: () => void }) {
  const body = <><span className="block text-xs font-medium text-slate-600">{label}</span><span className="block text-2xl font-bold tabular-nums text-slate-900">{value}</span>{hint && <span className="block text-xs text-slate-500">{hint}</span>}</>;
  const cls = `rounded-xl border p-3 text-left ${tone === "warn" && Number(value) > 0 ? "border-amber-300 bg-amber-50" : "border-border bg-white"}`;
  return onClick ? <button type="button" onClick={onClick} className={`${cls} hover:ring-2 hover:ring-primary/30`}>{body}</button> : <div className={cls}>{body}</div>;
}

// Panel de recepción (FASE 1): solo datos reales del sistema. Los pendientes son el estado actual; «recibidos» usa el rango.
export default function ReceptionDashboard({ locations, onLocation, onPrepare }: { locations: WorkshopLocation[]; onLocation: (code: string) => void; onPrepare: () => void }) {
  const [filters, setFilters] = useState({ from: daysAgo(6), to: today(), actorId: "", lotId: "", locationId: "", brand: "", condition: "" });
  const [data, setData] = useState<Data | null>(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const load = useCallback(async (f: typeof filters) => {
    setBusy(true); setError("");
    try { const r = await callAdminAction(getReceptionDashboard, { filters: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }); if (r.ok) setData(r.data); else setError(r.message); }
    catch { setError("Sin conexión. Reintente."); } finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(filters); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- primera carga; luego con «Aplicar»
  const set = (k: keyof typeof filters) => (e: { target: { value: string } }) => setFilters(f => ({ ...f, [k]: e.target.value }));
  const free = data ? Object.entries(data.freeLabels).sort((a, b) => b[1] - a[1]) : [];
  const recovered = data ? Object.entries(data.recoveredByKind) : [];

  return <section className="space-y-3 rounded-xl border border-border bg-surface/40 p-4" aria-labelledby="panel-recepcion">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="panel-recepcion" className="text-lg font-semibold">Panel de recepción</h2>
      <div className="flex flex-wrap gap-2 text-sm"><Link className="rounded-lg border border-border bg-white px-3 py-1.5" href="/admin/remates">Crear o ajustar lote</Link><button type="button" className="rounded-lg border border-border bg-white px-3 py-1.5" onClick={onPrepare}>Etiquetas QR y ubicaciones</button></div></div>
    <details><summary className="cursor-pointer text-sm font-medium text-primary">Filtros{busy ? " · cargando…" : ""}</summary>
      <form className="mt-2 grid gap-2 sm:grid-cols-4 lg:grid-cols-8" onSubmit={e => { e.preventDefault(); void load(filters); }}>
        <label className="text-xs">Desde<input type="date" className={field} value={filters.from} onChange={set("from")} /></label>
        <label className="text-xs">Hasta<input type="date" className={field} value={filters.to} onChange={set("to")} /></label>
        <label className="text-xs">Usuario<select className={field} value={filters.actorId} onChange={set("actorId")}><option value="">Todos</option>{data?.actors.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-xs">Lote<select className={field} value={filters.lotId} onChange={set("lotId")}><option value="">Todos</option>{data?.openLots.map(l => <option key={l.id} value={l.id}>{l.lotNumber}</option>)}</select></label>
        <label className="text-xs">Ubicación<select className={field} value={filters.locationId} onChange={set("locationId")}><option value="">Todas</option>{locationChoices(locations).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</select></label>
        <label className="text-xs">Marca<input className={field} value={filters.brand} onChange={set("brand")} placeholder="Dell, HP…" /></label>
        <label className="text-xs">Estado<select className={field} value={filters.condition} onChange={set("condition")}><option value="">Todos</option><option value="good">Bueno</option><option value="fair">Regular</option><option value="bad">Malo</option></select></label>
        <button disabled={busy} className="self-end rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Aplicar</button>
      </form></details>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {data && <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        <Tile label="Recibidos hoy" value={data.receivedToday} />
        <Tile label="Recibidos esta semana" value={data.receivedWeek} />
        <Tile label="Recibidos en el rango" value={data.receivedInRange} hint={`${data.range.from} a ${data.range.to}`} />
        <Tile label="Recepciones en proceso" value={data.inProgress} hint="borradores abiertos" />
        <Tile label="Tiempo por recepción" value={data.elapsed.medianMinutes === null ? "—" : `${data.elapsed.medianMinutes} min`} hint={data.elapsed.receptions ? `mediana de ${data.elapsed.receptions}, de abrir a confirmar` : "sin borradores cerrados"} />
        <Tile label="Equipos en taller" value={data.computers} />
        <Tile label="No prenden" value={data.computersNotPowering} tone="warn" />
        <Tile label="Con trabajos pendientes" value={data.computersPendingWork} tone="warn" />
        <Tile label="Malos sin destino" value={data.computersBadNoDisposition} tone="warn" />
        <Tile label="Sin ubicación" value={data.computersNoLocation + data.partsUnlocated} hint={`${data.computersNoLocation} equipos, ${data.partsUnlocated} piezas`} tone="warn" onClick={() => onLocation("__pendientes")} />
        <Tile label="Sin producto comercial" value={data.computersNoProduct} />
        <Tile label="Costo pendiente" value={data.computersCostPending} tone="warn" />
        <Tile label="Piezas por probar" value={data.partsUntested} />
        <Tile label="Piezas con falla" value={data.partsDefective} />
      </div>
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-white p-3"><h3 className="font-semibold">Lotes abiertos</h3>{data.openLots.length ? <ul className="mt-1 space-y-1">{data.openLots.map(l => <li key={l.id} className="flex justify-between gap-2"><span>{l.lotNumber}{l.supplier ? ` · ${l.supplier}` : ""}</span><span className="tabular-nums">{l.received}/{l.expected}{l.expected > l.received ? ` · faltan ${l.expected - l.received}` : ""}</span></li>)}</ul> : <p className="text-slate-500">Ninguno.</p>}</div>
        <div className="rounded-xl border border-border bg-white p-3"><h3 className="font-semibold">Piezas recuperadas en el rango</h3>{recovered.length ? <ul className="mt-1 space-y-1">{recovered.map(([k, n]) => <li key={k} className="flex justify-between"><span>{kind(k)}</span><span className="tabular-nums">{n}</span></li>)}</ul> : <p className="text-slate-500">Ninguna retirada en recepción.</p>}</div>
        <div className="rounded-xl border border-border bg-white p-3"><h3 className="font-semibold">Etiquetas QR disponibles</h3>{free.length ? <ul className="mt-1 space-y-1">{free.map(([k, n]) => <li key={k} className="flex justify-between"><span>{kind(k)}</span><span className="tabular-nums">{n}</span></li>)}</ul> : <p className="text-slate-500">No hay etiquetas libres. Genérelas en «Etiquetas QR».</p>}</div>
      </div>
      {data.byUser.length > 0 && <p className="text-xs text-slate-600">Recibidos por persona en el rango: {data.byUser.map(u => `${u.name} ${u.received}`).join(" · ")}. Es un conteo, no una evaluación.</p>}
    </>}
  </section>;
}
