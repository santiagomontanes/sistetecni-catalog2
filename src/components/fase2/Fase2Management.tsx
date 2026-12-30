"use client";

// Taller · paso 2 (Diagnóstico) sin equipo abierto: indicadores reales, pendientes, localizador de equipos y piezas, herramientas de prueba,
// catálogo de pruebas, ubicaciones por propósito y planes de configuración.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { callAdminAction } from "@/lib/callAdminAction";
import { fase2Command, getAutoNeeds, getDashboard, getPlans, listHardwareReferences, listTools, locateComponents, locateUnits, planCommand, retireHardwareReference, setImportEnabled, type AutoNeeds, type HardwareReference } from "@/app/admin/fase2/actions";
import { modelKeyLabel, portLabels } from "./HardwareProfilePanel";
import { readWorkshop, commandWorkshop } from "@/app/admin/taller/actions";
import { getErpProfile } from "@/supabase/auth";
import PurchaseRequests from "./PurchaseRequests";
import EquipmentCatalogAdmin from "@/components/workshop/EquipmentCatalogAdmin";
import { cop, groupName, locationPurposeLabels, specParts, stageLabels, type ComponentItem, type Dashboard, type LocatorItem, type PlanList, type Stage, type Tool } from "@/lib/fase2/types";
import type { WorkshopLocation } from "@/lib/workshop/types";
import { locationPath } from "@/lib/workshop/locations";

const field = "rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const card = "rounded-xl border border-border bg-white p-4 shadow-sm";
const TABS = [["panel", "Panel"], ["buscar", "Buscar equipos y piezas"], ["planes", "Planificación y compras"], ["herramientas", "Herramientas de prueba"], ["ajustes", "Ajustes"]] as const;
export type Fase2Tab = (typeof TABS)[number][0];
type Tab = Fase2Tab;
export const isFase2Tab = (v: string | null): v is Tab => TABS.some(([id]) => id === v);

// Abre la ficha del equipo dentro del mismo Taller (sin recargar la página).
const OpenUnit = createContext<((id: string) => void) | null>(null);
function UnitLink({ id, className, children }: { id: string; className: string; children: ReactNode }) {
  const open = useContext(OpenUnit);
  if (!open) return <Link className={className} href={`/admin/taller?unit=${id}`}>{children}</Link>;
  return <button type="button" className={`${className} text-left`} onClick={() => open(id)}>{children}</button>;
}

export default function Fase2Management({ initialTab = "panel", onOpenUnit, onTabChange }: { initialTab?: Tab; onOpenUnit?: (id: string) => void; onTabChange?: (t: Tab) => void }) {
  const [tab, setTabState] = useState<Tab>(initialTab);
  const setTab = (t: Tab) => {
    setTabState(t); onTabChange?.(t);
    try { const u = new URL(window.location.href); u.searchParams.set("paso", "2"); u.searchParams.set("vista", t); window.history.replaceState(null, "", u.pathname + u.search); } catch { /* opcional */ }
  };
  const [isAdmin, setIsAdmin] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [locations, setLocations] = useState<WorkshopLocation[]>([]);
  useEffect(() => {
    void getErpProfile().then(p => setIsAdmin(p?.role === "admin")).catch(() => undefined);
    void callAdminAction(readWorkshop, { offset: 0 }).then(r => { if (r.ok) setLocations(r.data.locations); });
  }, []);
  const say = (ok: boolean, text: string) => setMsg({ tone: ok ? "ok" : "error", text });
  return (
    <OpenUnit.Provider value={onOpenUnit ?? null}><div className="space-y-4">
      <header>
        <h2 className="text-lg font-semibold">Diagnóstico: panel, búsqueda y planificación</h2>
        <p className="text-sm text-muted">Para diagnosticar un equipo, escanee su QR o escriba su número: se abre su ficha aquí mismo.</p>
      </header>
      <nav role="tablist" aria-label="Secciones del diagnóstico" className="flex flex-wrap gap-2">{TABS.map(([id, label]) =>
        <button key={id} role="tab" aria-selected={tab === id} className={`${btn} ${tab === id ? "ring-2 ring-primary" : ""}`} onClick={() => setTab(id)}>{label}</button>)}</nav>
      {msg && <p role={msg.tone === "error" ? "alert" : "status"} className={`rounded-lg px-3 py-2 text-sm ${msg.tone === "error" ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-800"}`}>{msg.text}</p>}
      {tab === "panel" && <DashboardView locations={locations} />}
      {tab === "buscar" && <LocatorView locations={locations} />}
      {tab === "planes" && <PlansView say={say} isAdmin={isAdmin} />}
      {tab === "herramientas" && <ToolsView isAdmin={isAdmin} say={say} locations={locations} />}
      {tab === "ajustes" && <SettingsView isAdmin={isAdmin} say={say} locations={locations} />}
    </div></OpenUnit.Provider>
  );
}

function DashboardView({ locations }: { locations: WorkshopLocation[] }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [d, setD] = useState<Dashboard | null>(null);
  const [plans, setPlans] = useState<PlanList | null>(null);
  const load = useCallback(async () => {
    const [r, p] = await Promise.all([callAdminAction(getDashboard, { filters: f }), callAdminAction(getPlans, {})]);
    if (r.ok) setD(r.data); if (p.ok) setPlans(p.data);
  }, [f]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <p className="text-sm text-muted">Cargando…</p>;
  const st = (k: Stage) => d.stages[k] ?? 0;
  const kpis: [string, number | string][] = [
    ["Pendientes de diagnóstico", st("diagnosis_pending")], ["Diagnósticos en proceso", st("diagnosis_in_progress")], ["No encienden", d.notPowering], ["Averías activas", d.openFaults],
    ["Pendientes de correctivo", st("corrective_pending") + st("corrective_in_progress")], ["Correctivos realizados", d.correctivesDone], ["Por verificar reparación", st("repair_verification_pending")],
    ["Sin configuración definida", st("config_pending")], ["Configuración planificada", st("config_planned")], ["Pendientes de componentes", st("components_pending")],
    ["Listos para instalar", st("components_reserved")], ["Ensamble en proceso", st("assembly_in_progress")], ["Pendientes de verificación final", st("final_verification_pending") + st("hardware_verified")],
    ["Configuración final terminada", st("completed")], ["Herramientas", `${d.toolsTotal - d.toolsInstalled} libres / ${d.toolsTotal}`], ["Herramientas instaladas", d.toolsInstalled],
    ["Sin devolver (+12 h)", d.toolsOverdue], ["Herramientas defectuosas", d.toolsDefective], ["Planes abiertos", d.plansOpen],
    ["Solicitudes de compra", Object.values(d.requests).reduce((a, b) => a + b, 0)], ...(d.capitalPendingApproval != null ? [["Capital pendiente de aprobación", cop(d.capitalPendingApproval)] as [string, string]] : []),
  ];
  return <div className="space-y-4">
    <form className="flex flex-wrap gap-2" onSubmit={e => e.preventDefault()}>
      <select aria-label="Filtrar por lote" className={field} value={f.lotId ?? ""} onChange={e => setF({ ...f, lotId: e.target.value || undefined } as Record<string, string>)}><option value="">Todos los lotes</option>{plans?.lots.map(l => <option key={l.id} value={l.id}>{l.number}{l.supplier ? ` · ${l.supplier}` : ""}</option>)}</select>
      <select aria-label="Filtrar por ubicación" className={field} value={f.locationId ?? ""} onChange={e => setF({ ...f, locationId: e.target.value || undefined } as Record<string, string>)}><option value="">Todas las ubicaciones</option>{locations.map(l => <option key={l.id} value={l.id}>{locationPath(locations, l.id)}</option>)}</select>
      <input aria-label="Correctivos desde" type="date" className={field} value={f.from ?? ""} onChange={e => setF({ ...f, from: e.target.value || undefined } as Record<string, string>)} />
      <button type="button" className={btn} onClick={() => void load()}>Actualizar</button>
    </form>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{kpis.map(([k, v]) => <div key={k} className="rounded-lg border border-border bg-white p-3"><dt className="text-xs text-muted">{k}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}</dl>
    <section className={card}><h2 className="font-semibold">Equipos en FASE 2 ({d.pendingList.length})</h2>
      {d.pendingInConfiguredLocations > 0 && <p className="text-sm text-muted">{d.pendingInConfiguredLocations} esperan en ubicaciones configuradas como «pendientes de FASE 2».</p>}
      <ul className="mt-2 divide-y divide-border">{d.pendingList.map(u => { const sp = specParts(u.profile); return <li key={u.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm">
        <UnitLink className="font-medium underline" id={u.id}>{u.code}</UnitLink>
        {u.profile && <span className="text-slate-800">{[sp.name || "Marca sin registrar", sp.cpu || "CPU sin identificar", sp.ram, sp.disk].join(" · ")}</span>}
        <span className="rounded bg-surface px-2 py-0.5 text-xs">{stageLabels[u.stage]}</span>
        <span className="text-muted">{u.location ?? "Sin ubicación"}</span>{u.alerts.openFaults > 0 && <span className="text-xs font-medium text-red-700">⚠ {u.alerts.openFaults} avería(s)</span>}
        {u.alerts.toolsInstalled > 0 && <span className="text-xs text-amber-800">herramienta instalada</span>}</li>; })}</ul></section>
    <section className={card}><h2 className="font-semibold">Lotes en procesamiento</h2><ul className="mt-2 text-sm">{d.lots.map(l => <li key={l.id}>{l.number}: {l.completed}/{l.units} completaron la FASE 2</li>)}</ul></section>
  </div>;
}

function LocatorView({ locations }: { locations: WorkshopLocation[] }) {
  const [mode, setMode] = useState<"units" | "parts">("units");
  const [f, setF] = useState<Record<string, string>>({});
  const [offset, setOffset] = useState(0);
  const [units, setUnits] = useState<{ total: number; items: LocatorItem[] } | null>(null);
  const [parts, setParts] = useState<{ total: number; items: ComponentItem[] } | null>(null);
  const search = useCallback(async (o = 0) => {
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "" && v != null));
    setOffset(o);
    if (mode === "units") { const r = await callAdminAction(locateUnits, { filters: clean, offset: o }); if (r.ok) setUnits(r.data); }
    else { const r = await callAdminAction(locateComponents, { filters: clean, offset: o }); if (r.ok) setParts(r.data); }
  }, [f, mode]);
  useEffect(() => { void search(0); }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const input = (k: string, label: string, extra: Record<string, unknown> = {}) => <input aria-label={label} placeholder={label} className={field} value={f[k] ?? ""} onChange={e => setF({ ...f, [k]: e.target.value })} {...extra} />;
  return <div className="space-y-3">
    <div className="flex gap-2"><button className={`${btn} ${mode === "units" ? "ring-2 ring-primary" : ""}`} onClick={() => { setF({}); setMode("units"); }}>Computadores</button>
      <button className={`${btn} ${mode === "parts" ? "ring-2 ring-primary" : ""}`} onClick={() => { setF({}); setMode("parts"); }}>Piezas del inventario</button></div>
    <form className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6" onSubmit={e => { e.preventDefault(); void search(0); }}>
      {mode === "units" ? <>
        {input("q", "Código STU, serial o modelo")}{input("brand", "Marca")}{input("model", "Modelo")}{input("cpu", "Procesador (fabricante, familia o modelo)")}{input("cpuGeneration", "Generación", { inputMode: "numeric" })}
        {input("ramGb", "RAM total GB", { inputMode: "numeric" })}
        <select aria-label="Tecnología de RAM" className={field} value={f.ramTech ?? ""} onChange={e => setF({ ...f, ramTech: e.target.value })}><option value="">RAM: cualquiera</option>{["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"].map(x => <option key={x}>{x}</option>)}</select>
        {input("storageGb", "Disco GB", { inputMode: "numeric" })}
        <select aria-label="Tipo de almacenamiento" className={field} value={f.storageType ?? ""} onChange={e => setF({ ...f, storageType: e.target.value })}><option value="">Disco: cualquiera</option>{["SSD", "HDD", "SATA", "NVMe"].map(x => <option key={x}>{x}</option>)}</select>
        <select aria-label="Batería" className={field} value={f.battery ?? ""} onChange={e => setF({ ...f, battery: e.target.value })}><option value="">Batería: cualquiera</option><option value="yes">Con batería</option><option value="no">Sin batería</option></select>
        <select aria-label="Ubicación" className={field} value={f.locationId ?? ""} onChange={e => setF({ ...f, locationId: e.target.value })}><option value="">Cualquier ubicación</option>{locations.map(l => <option key={l.id} value={l.id}>{locationPath(locations, l.id)}</option>)}</select>
        <select aria-label="Estado comercial" className={field} value={f.status ?? ""} onChange={e => setF({ ...f, status: e.target.value })}><option value="">Estado comercial: cualquiera</option>{[["received", "Recibido"], ["inspection", "En revisión"], ["available", "Disponible para venta"], ["reserved", "Reservado"], ["sold", "Vendido"], ["repair", "Reparación"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select aria-label="Fase" className={field} value={f.phase ?? ""} onChange={e => setF({ ...f, phase: e.target.value })}><option value="">Fase: cualquiera</option>{[["reception", "Recepción"], ["diagnosis", "Diagnóstico"], ["technical", "Técnica"], ["aesthetic", "Alistamiento"], ["final_check", "Control final"], ["ready", "Lista"], ["repair", "Reparación"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select aria-label="Averías" className={field} value={f.hasFaults ?? ""} onChange={e => setF({ ...f, hasFaults: e.target.value })}><option value="">Averías: cualquiera</option><option value="true">Con averías activas</option><option value="false">Sin averías activas</option></select>
        {input("fault", "Falla (texto)")}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.pendingWork === "true"} onChange={e => setF({ ...f, pendingWork: e.target.checked ? "true" : "" })} /> Con trabajos pendientes</label>
      </> : <>
        <select aria-label="Tipo de pieza" className={field} value={f.kind ?? ""} onChange={e => setF({ ...f, kind: e.target.value })}><option value="">Cualquier pieza</option>{[["ram", "RAM"], ["storage", "Disco (HDD/SSD)"], ["battery", "Batería"], ["screen", "Pantalla"], ["keyboard", "Teclado"], ["charger", "Cargador"], ["other", "Otro"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {input("q", "Código o característica")}{input("gb", "Capacidad GB", { inputMode: "numeric" })}{input("tech", "Tecnología (DDR4, SSD, NVMe…)")}
        <select aria-label="Estado funcional" className={field} value={f.condition ?? ""} onChange={e => setF({ ...f, condition: e.target.value })}><option value="">Estado: cualquiera</option><option value="functional">Funcional</option><option value="untested">Sin probar</option><option value="defective">Defectuosa</option></select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.loose === "true"} onChange={e => setF({ ...f, loose: e.target.checked ? "true" : "" })} /> Solo sueltas (no instaladas)</label>
      </>}
      <button className={btn}>Buscar</button>
    </form>
    {mode === "units" && units && <section className={card}><p className="text-sm text-muted">{units.total} resultado(s)</p>
      <div className="overflow-x-auto"><table className="mt-2 w-full min-w-[56rem] text-left text-sm"><thead><tr className="text-xs text-muted"><th className="py-1">Código</th><th>Equipo</th><th>Procesador</th><th>Configuración permanente</th><th>Ubicación</th><th>Etapa / fase</th><th>Comercial</th><th>Averías</th></tr></thead>
        <tbody>{units.items.map(u => <tr key={u.id} className="border-t border-border align-top">
          <td className="py-2"><UnitLink className="font-medium underline" id={u.id}>{u.code}</UnitLink><div className="text-xs text-muted">{u.serial ?? ""}</div></td>
          <td>{[u.brand, u.model].filter(Boolean).join(" ") || "—"}{u.lot && <div className="text-xs text-muted">Lote {u.lot}</div>}</td>
          <td>{u.cpu ? [u.cpu.manufacturer, u.cpu.family, u.cpu.model, u.cpu.generation ? `${u.cpu.generation}.ª gen` : ""].filter(Boolean).join(" ") : "—"}</td>
          <td>RAM {u.ramGb} GB {u.ramTech ?? ""}<div className="text-xs">{u.storage.map(s => `${s.type ?? ""} ${s.interface ?? ""} ${s.gb} GB`).join(" + ") || "Sin disco"}</div><div className="text-xs text-muted">Batería: {u.battery === "yes" ? "sí" : u.battery === "no" ? "no" : "?"}</div></td>
          <td>{u.location ?? "Sin ubicación"}</td><td>{stageLabels[u.stage]}<div className="text-xs text-muted">{u.phase}</div></td>
          <td>{u.forSale ? <span className="text-emerald-700">Disponible para venta</span> : <span className="text-muted">En procesamiento · {u.status}</span>}{u.product && <div className="text-xs">{u.product}</div>}</td>
          <td>{u.alerts.openFaults > 0 ? <span className="font-medium text-red-700">⚠ {u.alerts.openFaults}: {u.alerts.faults.map(x => x.description).join("; ")}</span> : "—"}</td>
        </tr>)}</tbody></table></div>
      <p className="mt-2 text-xs text-muted">La configuración que se muestra es la permanente: las herramientas de prueba instaladas temporalmente no cuentan.</p>
      <div className="mt-2 flex gap-2"><button className={btn} disabled={offset === 0} onClick={() => void search(Math.max(offset - 50, 0))}>Anterior</button><button className={btn} disabled={offset + 50 >= units.total} onClick={() => void search(offset + 50)}>Siguiente</button></div>
    </section>}
    {mode === "parts" && parts && <section className={card}><p className="text-sm text-muted">{parts.total} pieza(s) · sin herramientas de prueba</p>
      <div className="overflow-x-auto"><table className="mt-2 w-full min-w-[48rem] text-left text-sm"><thead><tr className="text-xs text-muted"><th className="py-1">Código</th><th>Características</th><th>Estado</th><th>Dónde está</th><th>Procedencia</th><th>Reserva</th><th>Costo</th></tr></thead>
        <tbody>{parts.items.map(p => <tr key={p.id} className="border-t border-border">
          <td className="py-2 font-medium">{p.code}</td><td>{[p.attrs.generation, p.attrs.technology, p.attrs.interface, p.attrs.formFactor, p.attrs.capacityGb ? `${p.attrs.capacityGb} GB` : null].filter(Boolean).join(" · ") || p.kind}</td>
          <td>{p.condition === "functional" ? "Funcional" : p.condition === "defective" ? "Defectuosa" : "Sin probar"}</td><td>{p.installedIn ? `Instalada en ${p.installedIn}` : p.location ?? "—"}</td>
          <td>{p.origin ?? "—"}</td><td>{p.reservation ? `Reservada${p.reservation.unitCode ? ` para ${p.reservation.unitCode}` : " para un plan"}` : "Libre"}</td><td>{p.cost == null ? "—" : cop(p.cost)}</td></tr>)}</tbody></table></div>
    </section>}
  </div>;
}

function PlansView({ say, isAdmin }: { say: (ok: boolean, t: string) => void; isAdmin: boolean }) {
  const [list, setList] = useState<PlanList | null>(null);
  const load = useCallback(async () => { const r = await callAdminAction(getPlans, {}); if (r.ok) setList(r.data); }, []);
  useEffect(() => { void load(); }, [load]);
  return <div className="space-y-3">
    <AutoNeedsView isAdmin={isAdmin} say={say} />
    <form className={`${card} flex flex-wrap gap-2`} onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget);
      const r = await callAdminAction(planCommand, { action: "plan_create", payload: { name: fd.get("name"), lotId: fd.get("lot") || undefined, notes: fd.get("notes") || undefined }, key: crypto.randomUUID() });
      if (!r.ok) return say(false, r.message); window.location.href = `/admin/taller/plan/${String(r.data.id)}`; }}>
      <h2 className="basis-full font-semibold">Nuevo plan de configuración</h2>
      <input name="name" required minLength={2} placeholder="Nombre (ej.: Lote 12 · diciembre)" className={field} />
      <select name="lot" aria-label="Lote del plan" className={field} defaultValue=""><option value="">Individual o varios equipos (sin lote)</option>{list?.lots.map(l => <option key={l.id} value={l.id}>Lote {l.number} · {l.units} equipos{l.supplier ? ` · ${l.supplier}` : ""}</option>)}</select>
      <input name="notes" placeholder="Notas" className={`${field} min-w-60 flex-1`} /><button className={btn}>Crear plan</button>
    </form>
    <section className={card}><h2 className="font-semibold">Planes</h2><ul className="mt-2 divide-y divide-border">{list?.plans.map(p => <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
      <Link className="font-medium underline" href={`/admin/taller/plan/${p.id}`}>{p.name}</Link><span className="rounded bg-surface px-2 py-0.5 text-xs">{p.status === "draft" ? "Borrador" : p.status === "approved" ? "Aprobado" : p.status === "completed" ? "Completado" : p.status}</span>
      {p.lot && <span className="text-muted">Lote {p.lot}</span>}<span>{p.completed}/{p.units} equipos completados</span></li>)}</ul>
      {list && list.plans.length === 0 && <p className="text-sm text-muted">Aún no hay planes.</p>}</section>
  </div>;
}

// Necesidades automáticas: salen de la configuración final del producto de cada equipo (o de su personalización).
// Los equipos en un plan manual no se cuentan aquí (los cubre su plan).
function AutoNeedsView({ isAdmin, say }: { isAdmin: boolean; say: (ok: boolean, t: string) => void }) {
  const [d, setD] = useState<AutoNeeds | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { const r = await callAdminAction(getAutoNeeds, {}); if (r.ok) setD(r.data); else setErr(r.message); }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (action: string, payload: Record<string, unknown>, ok: string) => {
    setBusy(true); const r = await callAdminAction(planCommand, { action, payload, key: crypto.randomUUID() }); setBusy(false);
    say(r.ok, r.ok ? ok : r.message); if (r.ok) await load(); return r.ok;
  };
  const toBuy = (d?.groups ?? []).filter(g => g.shortageProjected > 0);
  const fin = d?.capitalRequired != null;
  return <section className={card} aria-label="Necesidades automáticas">
    <h2 className="font-semibold">Piezas que faltan según la configuración final de cada equipo</h2>
    <p className="text-sm text-muted">Se calcula solo, con la configuración final del producto comercial (definida en la recepción) o la personalización de cada equipo. Los equipos en un plan manual se cuentan en su plan.</p>
    {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    {!d && !err && <p className="mt-2 text-sm text-muted">Calculando…</p>}
    {d && <>
      {d.withoutTarget > 0 && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{d.withoutTarget} equipo(s) sin configuración final (sin producto, o su producto no la tiene definida): no se cuentan.</p>}
      {d.groups.length === 0 ? <p className="mt-2 text-sm text-muted">{d.units.length ? "Ningún equipo necesita piezas." : "Ningún equipo tiene configuración final todavía."}</p> :
        <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[36rem] text-sm"><thead><tr className="text-left text-muted"><th className="py-1">Pieza</th><th>Se necesitan</th><th>Libres en bodega</th><th>En compras</th><th>Faltan comprar</th>{fin && <th>Costo estimado</th>}</tr></thead>
          <tbody>{d.groups.map(g => <tr key={g.groupKey} className="border-t border-border"><td className="py-1">{groupName(g.groupKey, g.tech)}{g.compatibilityPending && <div className="text-xs text-amber-800">Compatibilidad por verificar</div>}</td>
            <td>{g.required}</td><td>{g.available}</td><td>{g.pendingPurchase}</td><td className={g.shortageProjected > 0 ? "font-semibold text-red-700" : ""}>{g.shortageProjected}</td>
            {fin && <td>{g.capital != null ? cop(g.capital) : g.shortageNow > 0 ? "por cotizar" : "—"}</td>}</tr>)}</tbody></table>
          {fin && <p className="mt-1 text-xs text-muted">Capital estimado para lo que falta: {cop(d.capitalRequired)}{d.capitalIncomplete ? " (incompleto: hay piezas por cotizar)" : ""}.</p>}</div>}
      {toBuy.length > 0 && <button className={`${btn} mt-2`} disabled={busy} onClick={() => void run("request_create", { notes: "Desde «Piezas que faltan»", lines: toBuy.map(g => ({ groupKey: g.groupKey, quantity: g.shortageProjected, unitCost: g.unitCost ?? undefined, costSource: g.costSource })) },
        "Solicitud de compra creada en borrador con lo que falta comprar. No es una compra real todavía.")}>Crear solicitud de compra con lo que falta comprar</button>}
      <div className="mt-3"><h3 className="text-sm font-semibold">Solicitudes de compra desde «Piezas que faltan»</h3>
        <PurchaseRequests requests={d.requests ?? []} fin={fin} isAdmin={isAdmin} busy={busy} compatibilityPending={toBuy.some(g => g.compatibilityPending)} run={run} onError={t => say(false, t)} /></div>
      {d.units.length > 0 && <details className="mt-2 text-sm"><summary className="cursor-pointer font-medium">Por equipo ({d.units.length})</summary>
        <ul className="mt-1 divide-y divide-border">{d.units.map(u => <li key={u.unitId} className="py-1"><UnitLink id={u.unitId} className="font-medium underline">{u.code}</UnitLink>
          <span className="text-muted"> · {u.productTitle ?? "sin producto"}{u.source === "unit" ? ` · personalizado (${u.reason})` : ""}</span>
          <div className="text-xs">{u.needs.length === 0 && u.blocked.length === 0 ? "Nada que comprar" : u.needs.map(n => groupName(n.groupKey)).join(" · ")}{u.blocked.map(b => <span key={b.code} className="ml-1 font-medium text-red-700">No se puede: {b.detail}</span>)}</div></li>)}</ul></details>}
    </>}
  </section>;
}

function ToolsView({ isAdmin, say, locations }: { isAdmin: boolean; say: (ok: boolean, t: string) => void; locations: WorkshopLocation[] }) {
  const [tools, setTools] = useState<Tool[]>([]);
  const load = useCallback(async () => { const r = await callAdminAction(listTools, {}); if (r.ok) setTools(r.data); }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (action: string, payload: Record<string, unknown>, ok: string) => { const r = await callAdminAction(fase2Command, { action, payload, key: crypto.randomUUID() }); say(r.ok, r.ok ? ok : r.message); if (r.ok) void load(); };
  return <div className="space-y-3">
    <section className={card}><h2 className="font-semibold">Herramientas de prueba ({tools.length})</h2>
      <p className="text-sm text-muted">No son repuestos ni se venden: no aparecen en el stock disponible ni transfieren costo.</p>
      <ul className="mt-2 divide-y divide-border">{tools.map(t => <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
        <span className="font-medium">{t.code}</span><span>{t.kind === "ram" ? `RAM ${t.attrs.generation ?? ""} ${t.attrs.capacityGb ?? "?"} GB` : `${t.attrs.technology ?? ""} ${t.attrs.interface ?? ""} ${t.attrs.capacityGb ?? "?"} GB`}</span>
        <span className={`rounded px-2 py-0.5 text-xs ${t.condition === "defective" ? "bg-red-100 text-red-800" : "bg-surface"}`}>{t.condition === "defective" ? "Defectuosa" : t.condition === "functional" ? "Funcional" : "Sin probar"}</span>
        {t.inUse ? <span className="text-amber-800">Instalada en <UnitLink className="underline" id={t.inUse.unitId}>{t.inUse.unitCode}</UnitLink> desde {new Date(t.inUse.since).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {t.inUse.by}{t.inUse.station ? ` · ${t.inUse.station}` : ""}</span> : <span className="text-emerald-700">Disponible · {t.location ?? "sin ubicación"}</span>}
        <button className={btn} onClick={() => { const reason = window.prompt("Motivo del cambio de estado"); if (reason) void run("tool_condition", { toolId: t.id, condition: t.condition === "defective" ? "functional" : "defective", reason }, "Estado actualizado."); }}>{t.condition === "defective" ? "Marcar funcional" : "Marcar defectuosa"}</button>
        {isAdmin && !t.inUse && <button className={btn} onClick={() => { const reason = window.prompt("¿Por qué vuelve al inventario normal?"); if (reason) void run("tool_mark", { componentId: t.id, tool: false, reason }, "La pieza volvió al inventario."); }}>Devolver al inventario</button>}
      </li>)}</ul></section>
    {isAdmin && <NewTool locations={locations} say={say} onDone={load} />}
  </div>;
}

function NewTool({ locations, say, onDone }: { locations: WorkshopLocation[]; say: (ok: boolean, t: string) => void; onDone: () => void }) {
  return <form className={`${card} grid gap-2 sm:grid-cols-3`} onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const kind = String(fd.get("kind"));
    const snapshot: Record<string, unknown> = { kind, capacityGb: Number(fd.get("gb")) || null, ...(kind === "ram" ? { generation: fd.get("tech") || null, formFactor: fd.get("form") || undefined } : { technology: "SSD", interface: fd.get("tech") || "unknown", formFactor: fd.get("form") || undefined }) };
    const code = String(fd.get("qr") ?? "").trim();
    const rec = await callAdminAction(commandWorkshop, { action: "component_receive", payload: { kind, locationId: fd.get("location"), componentCondition: "functional", snapshot, ...(code ? { qrCode: code.toUpperCase() } : {}) }, key: crypto.randomUUID() });
    if (!rec.ok) return say(false, rec.message);
    const r = await callAdminAction(fase2Command, { action: "tool_mark", payload: { componentId: rec.data.unitId, reason: "Alta de herramienta de prueba" }, key: crypto.randomUUID() });
    say(r.ok, r.ok ? `Herramienta ${String(rec.data.unitCode ?? "")} registrada.` : r.message); if (r.ok) { (e.target as HTMLFormElement).reset(); onDone(); } }}>
    <h2 className="font-semibold sm:col-span-3">Agregar herramienta de prueba</h2>
    <select name="kind" aria-label="Tipo de herramienta" className={field}><option value="ram">Memoria RAM</option><option value="storage">SSD</option></select>
    <select name="tech" aria-label="Tecnología" className={field}>{["DDR3", "DDR3L", "DDR4", "DDR5", "SATA", "NVMe"].map(x => <option key={x}>{x}</option>)}</select>
    <input name="gb" inputMode="numeric" placeholder="Capacidad GB" className={field} />
    <input name="form" placeholder="Formato (SO-DIMM, DIMM, 2.5, M.2 2280…)" className={field} />
    <input name="qr" placeholder="Etiqueta STUM/STUD libre (opcional)" className={field} />
    <select name="location" required aria-label="Ubicación de la herramienta" className={field} defaultValue=""><option value="">Ubicación…</option>{locations.map(l => <option key={l.id} value={l.id}>{locationPath(locations, l.id)}</option>)}</select>
    <button className={btn}>Registrar herramienta</button>
    <p className="text-xs text-muted sm:col-span-3">También puede convertir una pieza suelta existente: búsquela en «Buscar» y use su código en el Taller. Las herramientas se identifican con el mismo sistema QR.</p>
  </form>;
}

function SettingsView({ isAdmin, say, locations }: { isAdmin: boolean; say: (ok: boolean, t: string) => void; locations: WorkshopLocation[] }) {
  const [list, setList] = useState(locations);
  useEffect(() => setList(locations), [locations]);
  if (!isAdmin) return <p className="text-sm text-muted">Solo el administrador configura la FASE 2.</p>;
  const run = async (action: string, payload: Record<string, unknown>, ok: string) => { const r = await callAdminAction(fase2Command, { action, payload, key: crypto.randomUUID() }); say(r.ok, r.ok ? ok : r.message); return r.ok; };
  return <div className="space-y-3">
    <EquipmentCatalogAdmin />
    <section className={card}><h2 className="font-semibold">Ubicaciones por propósito</h2>
      <p className="text-sm text-muted">Indique qué ubicaciones guardan equipos pendientes de FASE 2, correctivos, Bodega, listos para alistamiento, etc. Una ubicación es un lugar físico, no un estado técnico.</p>
      <ul className="mt-2 space-y-2">{list.filter(l => l.active !== false).map(l => { const cur = (l as { purposes?: string[] | null }).purposes ?? []; return <li key={l.id} className="text-sm">
        <span className="font-medium">{locationPath(list, l.id)}</span>
        <div className="mt-1 flex flex-wrap gap-2">{Object.entries(locationPurposeLabels).map(([k, label]) => <label key={k} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={cur.includes(k)}
          onChange={async e => { const next = e.target.checked ? [...cur, k] : cur.filter(x => x !== k); if (await run("location_purposes", { locationId: l.id, purposes: next }, "Propósitos guardados.")) setList(list.map(x => x.id === l.id ? { ...x, purposes: next } as WorkshopLocation : x)); }} />{label}</label>)}</div></li>; })}</ul></section>
    <TestCatalog say={say} />
    <ModelReferences say={say} />
    <section className={card}><h2 className="font-semibold">Importación de informes del software de diagnóstico</h2>
      <p className="text-sm text-muted">Preparación para el software propio (doc 27). Desactivada hasta que exista. Nunca aprueba un equipo por sí sola.</p>
      <div className="mt-2 flex gap-2"><button className={btn} onClick={async () => { const r = await callAdminAction(setImportEnabled, { enabled: true }); say(r.ok, r.ok ? "Importación activada." : r.message); }}>Activar</button>
        <button className={btn} onClick={async () => { const r = await callAdminAction(setImportEnabled, { enabled: false }); say(r.ok, r.ok ? "Importación desactivada." : r.message); }}>Desactivar</button></div></section>
  </div>;
}

// Referencias de ficha técnica por modelo: el administrador retira las equivocadas (con motivo). Nada se borra.
function ModelReferences({ say }: { say: (ok: boolean, t: string) => void }) {
  const [list, setList] = useState<HardwareReference[] | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const sayRef = useRef(say); sayRef.current = say; // «say» cambia en cada render del padre: no debe recargar la lista
  const load = useCallback(async () => { const r = await callAdminAction(listHardwareReferences, {}); if (r.ok) setList(r.data); else sayRef.current(false, r.message); }, []);
  useEffect(() => { void load(); }, [load]);
  const summary = (d: Record<string, unknown>) => [d.ramSolderedGb != null && `RAM soldada ${d.ramSolderedGb} GB`, d.ramSlots != null && `${d.ramSlots} ranura(s)`, typeof d.ramTech === "string" && d.ramTech,
    d.ramMaxTotalGb != null && `máx. ${d.ramMaxTotalGb} GB`, d.storageIntegrated === true && "almacenamiento integrado",
    ...((d.storagePorts as { type: string }[] | undefined) ?? []).map(p => portLabels[p.type] ?? p.type)].filter(Boolean).join(" · ") || "sin datos";
  const retire = async (r: HardwareReference) => {
    const reason = window.prompt(`¿Por qué retira la referencia «${modelKeyLabel(r.modelKey)}»? Dejará de sugerirse; ninguna ficha de equipo cambia.`);
    if (!reason) return; if (reason.trim().length < 3) { say(false, "Escriba el motivo (mínimo 3 caracteres)."); return; }
    const res = await callAdminAction(retireHardwareReference, { modelKey: r.modelKey, reason, key: crypto.randomUUID() });
    say(res.ok, res.ok ? `Referencia «${modelKeyLabel(r.modelKey)}» retirada.` : res.message); if (res.ok) await load();
  };
  const shown = (list ?? []).filter(r => showRetired || !r.retiredAt);
  return <section className={card} aria-label="Referencias de ficha técnica por modelo"><h2 className="font-semibold">Referencias de ficha técnica por modelo</h2>
    <p className="text-sm text-muted">Son las fichas compartidas con «Guardar y compartir como referencia del modelo». Si una quedó con el modelo o la variante equivocados, retírela: deja de sugerirse y queda constancia del motivo. Volver a compartirla desde un equipo la reactiva.</p>
    <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Mostrar también las retiradas</label>
    {list === null ? <p className="mt-2 text-sm text-muted">Cargando…</p> : shown.length === 0 ? <p className="mt-2 text-sm text-muted">No hay referencias.</p> :
      <ul className="mt-2 divide-y divide-border">{shown.map(r => <li key={r.modelKey} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
        <div><p className="font-medium">{modelKeyLabel(r.modelKey)}{r.retiredAt && <span className="ml-2 text-xs font-normal text-red-700">retirada</span>}</p>
          <p className="text-xs text-muted">{summary(r.data)}</p>
          <p className="text-xs text-muted">De {r.fromUnit ?? "otro equipo"} · {r.verifiedBy ?? "—"} · {new Date(r.verifiedAt).toLocaleDateString("es-CO")} · {r.units} ficha(s) con esta clave</p>
          {r.retiredAt && <p className="text-xs text-red-700">Retirada por {r.retiredBy ?? "—"} el {new Date(r.retiredAt).toLocaleDateString("es-CO")}: {r.retireReason}</p>}</div>
        {!r.retiredAt && <button type="button" className={btn} onClick={() => void retire(r)}>Retirar referencia</button>}</li>)}</ul>}
  </section>;
}

function TestCatalog({ say }: { say: (ok: boolean, t: string) => void }) {
  return <form className={`${card} grid gap-2 sm:grid-cols-3`} onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget);
    const r = await callAdminAction(fase2Command, { action: "test_definition", payload: { code: String(fd.get("code")).toLowerCase(), category: fd.get("category"), label: fd.get("label"), required: fd.get("required") === "on",
      active: fd.get("active") === "on", appliesTo: [fd.get("laptop") === "on" && "laptop", fd.get("desktop") === "on" && "desktop"].filter(Boolean), unit: fd.get("unit") || undefined, sort: Number(fd.get("sort")) || 100 }, key: crypto.randomUUID() });
    say(r.ok, r.ok ? "Prueba guardada. Ya aparece en los diagnósticos." : r.message); }}>
    <h2 className="font-semibold sm:col-span-3">Catálogo de pruebas (agregar o modificar por código)</h2>
    <input name="code" required pattern="[a-z0-9_]{2,40}" placeholder="Código (ej.: keyboard_backlight)" className={field} /><input name="label" required placeholder="Nombre visible" className={field} />
    <input name="category" required placeholder="Categoría (ej.: Pantalla y elementos físicos)" className={field} /><input name="unit" placeholder="Unidad del valor (opcional)" className={field} />
    <input name="sort" inputMode="numeric" placeholder="Orden (100)" className={field} />
    <div className="flex flex-wrap gap-3 text-sm"><label className="flex items-center gap-1"><input type="checkbox" name="required" /> Obligatoria</label><label className="flex items-center gap-1"><input type="checkbox" name="active" defaultChecked /> Activa</label>
      <label className="flex items-center gap-1"><input type="checkbox" name="laptop" defaultChecked /> Portátil</label><label className="flex items-center gap-1"><input type="checkbox" name="desktop" defaultChecked /> Escritorio</label></div>
    <button className={btn}>Guardar prueba</button>
  </form>;
}
