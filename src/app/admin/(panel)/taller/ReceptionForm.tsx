"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { CpuEntry, OpenLot, WorkshopLocation } from "@/lib/workshop/types";
import { callAdminAction } from "@/lib/callAdminAction";
import { cancelReceptionDraft, findSerialMatches, getReceptionDraft, listCpuCatalog, listOpenLots, markDraftPhysical, saveReceptionDraft, transferReceptionDraft } from "@/app/admin/taller/actions";
import ReceptionCommercial, { type Commercial } from "./ReceptionCommercial";
import ReceptionPhotos from "./ReceptionPhotos";
import BrandModelPicker from "./BrandModelPicker";
import { getEquipmentCatalog, type EquipmentCatalog } from "@/app/admin/fase2/actions";
import { locationChoices } from "@/lib/workshop/locations";
import Pick from "@/components/workshop/Pick";
import { capacityLabel, deviceTypeOptions, pendingWorkPresets, physicalOptions, screenInchOptions, screenTypeOptions } from "@/lib/workshop/presets";
import { partKinds, partKindNames, type PartKind } from "@/lib/workshop/partKinds";
import CpuPicker, { cpuLabel, type CpuValue } from "./CpuPicker";
import { PartRow, cleanPart, type Part } from "./ReceptionParts";

const inputClass = "mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";
const sectionClass = "scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface/40 p-4";
let nextKey = 1;
const STEPS = [["identificacion", "Identificación"], ["procesador", "Procesador"], ["diagnostico", "Diagnóstico básico"], ["ram", "RAM"], ["almacenamiento", "Almacenamiento"], ["bateria", "Batería"], ["otras", "Accesorios"], ["ubicacion", "Ubicación"], ["comercial", "Producto comercial"], ["resumen", "Resumen"]] as const;
function Step({ n, id, title, hint }: { n: number; id: string; title: string; hint?: string }) {
  return <div className="flex items-start gap-3" id={`paso-${id}`}><span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">{n}</span><div><h3 className="font-semibold">{title}</h3>{hint && <p className="text-sm text-slate-600">{hint}</p>}</div></div>;
}
const three = (name: string, label: string, value: string, set: (v: string) => void, yes = "Sí", no = "No") =>
  <label className="text-sm font-medium">{label}<select name={name} value={value} onChange={e => set(e.target.value)} className={inputClass}><option value="unchecked">Pendiente de comprobar</option><option value="yes">{yes}</option><option value="no">{no}</option></select></label>;

// Sugerencia del equipo recibido justo antes (se puede apagar). Nunca se copian: QR, serial, fotos, códigos o seriales de piezas,
// decisiones de retiro, estado de las piezas, historial ni movimientos. Todo lo precargado se puede cambiar antes de confirmar.
export interface ReceptionTemplate { from: string; costCop?: string; lotId?: string; locationId?: string; snapshot: Record<string, unknown> }
const fresh = (p: Part): Part => ({ ...p, _k: nextKey++, action: "keep", condition: "untested", serial: undefined, qrCode: undefined, locationId: undefined, componentId: undefined, registeredCode: undefined });

type RegisterPart = (payload: Record<string, unknown>) => Promise<{ unitId: string; unitCode: string } | null>;
type DraftInfo = { state: "new" | "saving" | "saved" | "error" | "blocked"; version: number | null; savedAt?: string; owner?: string; expiresAt?: string; message?: string; physical?: boolean };
export default function ReceptionForm({ qr, locations, disabled, template, onBlank, onReceive, registerPart, prefill, onPrefill, station }: { station?: string | null; qr: string; locations: WorkshopLocation[]; disabled: boolean; template?: ReceptionTemplate; onBlank?: () => void; onReceive: (payload: Record<string, unknown>) => Promise<void>; registerPart?: RegisterPart; prefill?: boolean; onPrefill?: (on: boolean) => void }) {
  const t = template?.snapshot ?? {};
  const text = (k: string) => (typeof t[k] === "string" ? (t[k] as string) : "");
  const [f, setF] = useState({
    lot: template?.lotId ?? "", brand: text("brand"), model: text("model"), serial: "", source: text("source"), cost: template?.costCop ?? "", existing: "",
    physical: "", condition: "good", needsSkin: "unchecked", powersOn: "unchecked", screenStatus: "unchecked", video: "unchecked",
    deviceType: text("deviceType") || (text("screenType") === "external" ? "desktop" : text("screenType") ? "laptop" : ""),
    screenType: text("screenType") || "unknown", screenNotes: text("screenNotes"), faults: "", charger: "unchecked",
    hasBattery: Array.isArray(t.components) && (t.components as { kind?: string }[]).some(c => c?.kind === "battery") ? "yes" : text("hasBattery") === "no" ? "no" : "", location: template?.locationId ?? "", notes: "",
  });
  const desktop = f.deviceType === "desktop";
  const set = (k: keyof typeof f) => (v: string) => setF(x => ({ ...x, [k]: v }));
  const [inches, setInches] = useState<number | null>(typeof t.screenInches === "number" ? t.screenInches : null);
  const [cpu, setCpu] = useState<CpuValue | undefined>(t.cpu && typeof t.cpu === "object" ? (t.cpu as CpuValue) : undefined);
  const [parts, setParts] = useState<Part[]>(() => (Array.isArray(t.components) ? (t.components as Part[]).filter(p => partKinds.includes(p?.kind)).map(fresh) : []));
  const [noRam, setNoRam] = useState(false); const [noStorage, setNoStorage] = useState(false);
  const [work, setWork] = useState<string[]>([]); const [otherWork, setOtherWork] = useState("");
  const [costPending, setCostPending] = useState(false); const [costError, setCostError] = useState("");
  const [lots, setLots] = useState<OpenLot[]>([]); const [catalog, setCatalog] = useState<CpuEntry[]>([]);
  const [equipment, setEquipment] = useState<EquipmentCatalog | null>(null);
  const loadEquipment = async () => { const r = await callAdminAction(getEquipmentCatalog, {}); if (r.ok) setEquipment(r.data); };
  const [dupes, setDupes] = useState<{ id: string; unit_code: string }[]>([]);
  const [commercial, setCommercial] = useState<Commercial>({ mode: "none" });
  const [physical, setPhysical] = useState(false);
  // Lugares con sus restricciones opcionales: cada lista solo ofrece ubicaciones que admiten ese tipo de elemento.
  const places = useMemo(() => locationChoices(locations).map(c => ({ ...c, allowed: locations.find(l => l.id === c.id)?.allowed_kinds ?? null })), [locations]);
  // Borrador: se guarda solo al cambiar algo (abrir una etiqueta no la reserva). Mientras está vigente nadie más puede registrarla.
  const [draft, setDraft] = useState<DraftInfo>({ state: "new", version: null });
  const [loaded, setLoaded] = useState(false);
  const lastSaved = useRef(""); const versionRef = useRef<number | null>(null);
  const state = { f, inches, cpu, parts, noRam, noStorage, work, otherWork, costPending, commercial };
  const stateJson = JSON.stringify(state);
  useEffect(() => {
    let live = true;
    void callAdminAction(getReceptionDraft, { qr }).then(r => {
      if (!live) return;
      const d = r.ok ? r.data : null;
      if (d && !d.mine) setDraft({ state: "blocked", version: null, owner: d.ownerName, expiresAt: d.expiresAt, physical: !!d.physical });
      else if (d?.payload) {
        const p = d.payload as Partial<typeof state>;
        // Borradores viejos: «Pendiente» ya no es opción en estado físico ni batería; se vuelve a elegir.
        if (p.f) setF(x => { const v = { ...x, ...p.f }; return { ...v, physical: ["unknown", "perfect"].includes(v.physical) ? "" : v.physical, hasBattery: v.hasBattery === "unchecked" ? "" : v.hasBattery,
          deviceType: v.deviceType || (v.screenType === "external" ? "desktop" : "") }; }); if (p.inches !== undefined) setInches(p.inches); if (p.cpu) setCpu(p.cpu);
        if (Array.isArray(p.parts)) setParts(p.parts.map(x => ({ ...x, _k: nextKey++ })));
        setNoRam(!!p.noRam); setNoStorage(!!p.noStorage); setWork(p.work ?? []); setOtherWork(p.otherWork ?? ""); setCostPending(!!p.costPending); if (p.commercial) setCommercial(p.commercial); setPhysical(!!d.physical);
        versionRef.current = d.version; setDraft({ state: "saved", version: d.version, savedAt: d.updatedAt, message: "Se recuperó su borrador." });
      }
    }).catch(() => undefined).finally(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [qr]);
  useEffect(() => { if (loaded && !lastSaved.current) lastSaved.current = stateJson; }, [loaded, stateJson]);
  async function saveDraft(json: string): Promise<boolean> {
    setDraft(d => ({ ...d, state: "saving" }));
    try {
      const r = await callAdminAction(saveReceptionDraft, { qr, payload: JSON.parse(json), version: versionRef.current });
      // Reservada por otro, ya recibida o modificada en otra pestaña: no se reintenta solo; el resto de errores sí.
      if (!r.ok) {
        const terminal = ["workshop_qr_reserved", "workshop_qr_not_free", "workshop_version_conflict"].includes(r.error); setDraft(d => ({ ...d, state: terminal ? "blocked" : "error", owner: undefined, message: r.error === "workshop_version_conflict" ? "Este borrador se modificó en otra pestaña o equipo. Recargue la página para continuar con la versión más reciente." : r.message })); return false;
      }
      versionRef.current = r.data.version; lastSaved.current = json;
      setDraft({ state: "saved", version: r.data.version, savedAt: r.data.updatedAt }); return true;
    } catch { setDraft(d => ({ ...d, state: "error", message: "Sin conexión: el borrador se guardará al reconectar." })); return false; }
  }
  useEffect(() => {
    if (!loaded || disabled || draft.state === "blocked" || draft.state === "saving" || !lastSaved.current || stateJson === lastSaved.current) return;
    const timer = window.setTimeout(() => void saveDraft(stateJson), draft.state === "error" ? 5000 : 1200);
    return () => window.clearTimeout(timer);
  }); // se reevalúa en cada render: guarda 1,2 s después del último cambio y reintenta si falló
  async function discard() {
    const isPhysical = physical || !!draft.physical;
    // Etiqueta física: no vuelve a quedar libre; el administrador la anula (y debe retirarse del equipo). Lo ya registrado no se revierte.
    if (isPhysical && !window.confirm("Esta etiqueta ya está pegada en el equipo o ya salió una pieza de él. Solo el administrador puede cancelar y la etiqueta quedará ANULADA (retírela del equipo). Las piezas ya registradas siguen en inventario. ¿Continuar?")) return;
    const reason = window.prompt(isPhysical ? "Motivo de la cancelación (la etiqueta se anula)" : "¿Por qué descarta esta recepción? (libera la etiqueta)", isPhysical ? "" : "Etiqueta escaneada por error");
    if (!reason || reason.trim().length < 3) return;
    const r = await callAdminAction(cancelReceptionDraft, { qr, reason, voidLabel: isPhysical });
    if (!r.ok) { setDraft(d => ({ ...d, message: r.message })); return; }
    window.location.assign("/admin/taller");
  }
  async function ensureDraft(): Promise<boolean> { return versionRef.current !== null || saveDraft(stateJson); }
  async function markPhysical() {
    if (!(await ensureDraft())) return;
    const r = await callAdminAction(markDraftPhysical, { qr });
    if (r.ok) { setPhysical(true); setDraft(d => ({ ...d, message: "Etiqueta marcada como pegada: ya no se libera sola." })); } else setDraft(d => ({ ...d, message: r.message }));
  }
  async function takeOver() {
    const reason = window.prompt("Motivo para continuar este borrador (solo administrador)", "");
    if (!reason || reason.trim().length < 3) return;
    const r = await callAdminAction(transferReceptionDraft, { qr, reason });
    if (r.ok) window.location.reload(); else setDraft(d => ({ ...d, message: r.message }));
  }
  async function registerNow(p: Part) {
    if (!registerPart) return;
    if (!p.locationId) { setDraft(d => ({ ...d, message: "Elija dónde queda la pieza para registrarla ahora." })); return; }
    if (versionRef.current === null && !(await saveDraft(stateJson))) return;
    const attrs = cleanPart(p); delete attrs.action; delete attrs.condition; delete attrs.qrCode; delete attrs.locationId; delete attrs.componentId;
    const r = await registerPart({ kind: p.kind, locationId: p.locationId, componentCondition: p.condition ?? "untested", ...(p.qrCode ? { qrCode: p.qrCode } : {}), snapshot: { ...attrs, kind: p.kind, fromReceptionQr: qr } });
    if (r) { update(p._k, { componentId: r.unitId, registeredCode: r.unitCode }); setPhysical(true); }
  }
  // Lotes y catálogo se cargan al abrir; si fallan, se puede recibir igual (sin lote, procesador pendiente).
  useEffect(() => {
    let live = true;
    void callAdminAction(listOpenLots, {}).then(r => { if (live && r.ok) setLots(r.data); }).catch(() => undefined);
    void callAdminAction(listCpuCatalog, {}).then(r => { if (live && r.ok) setCatalog(r.data); }).catch(() => undefined);
    void callAdminAction(getEquipmentCatalog, {}).then(r => { if (live && r.ok) setEquipment(r.data); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const update = (k: number, c: Partial<Part>) => setParts(v => v.map(p => p._k === k ? { ...p, ...c } : p));
  const add = (kind: PartKind) => setParts(v => [...v, { kind, _k: nextKey++, action: "keep", condition: "untested", installation: kind === "ram" || kind === "storage" ? "removable" : undefined }]);
  const rows = (kinds: PartKind[]) => parts.filter(p => kinds.includes(p.kind)).map((p, i) => <PartRow key={p._k} part={p} index={i} locations={places} onChange={c => update(p._k, c)} onRemoveRow={() => setParts(v => v.filter(x => x._k !== p._k))} onRegister={registerPart ? () => void registerNow(p) : undefined} />);
  const toggleWork = (w: string) => setWork(v => v.includes(w) ? v.filter(x => x !== w) : [...v, w]);
  // «Cargador recibido: No» y un cargador en accesorios se contradicen: con «No» no se ofrece ni se conserva una fila de cargador;
  // agregar un cargador marca «Sí».
  function charger(v: string) {
    set("charger")(v);
    if (v === "no") setParts(ps => ps.filter(p => p.kind !== "charger"));
  }
  function battery(v: string) {
    set("hasBattery")(v);
    if (v === "yes" && !parts.some(p => p.kind === "battery")) add("battery");
    if (v === "no") { setParts(ps => ps.filter(p => p.kind !== "battery")); setWork(w => w.includes("Instalar batería") ? w : [...w, "Instalar batería"]); }
  }
  async function checkSerial(serial: string) {
    setDupes([]); if (serial.trim().length < 3) return;
    try { const r = await callAdminAction(findSerialMatches, { serial }); if (r.ok) setDupes(r.data); } catch { /* la búsqueda es solo un aviso */ }
  }

  // Totales de RAM y disco: lo que llegó, lo que queda y lo que sale.
  const sum = (ps: Part[]) => ps.some(p => !p.capacityGb) ? null : ps.reduce((n, p) => n + (p.capacityGb ?? 0), 0);
  const gb = (v: number | null, kind: "ram" | "storage") => v === null ? "sin identificar" : kind === "ram" ? `${v} GB` : capacityLabel(v);
  const ram = parts.filter(p => p.kind === "ram"), disks = parts.filter(p => p.kind === "storage");
  const kept = parts.filter(p => p.action !== "remove"), removed = parts.filter(p => p.action === "remove");
  const allWork = [...work, ...(otherWork.trim() ? [otherWork.trim()] : [])];
  const placeName = (id?: string) => id ? places.find(l => l.id === id)?.path ?? "—" : "Ubicación pendiente";
  const lotName = lots.find(l => l.id === f.lot)?.lot_number;

  function submit() {
    if (!f.deviceType || !f.physical || (!desktop && !f.hasBattery)) { document.getElementById(!f.deviceType || !f.physical ? "paso-identificacion" : "paso-bateria")?.scrollIntoView(); return; }
    // RAM o disco soldado/integrado: su único dato es la capacidad y después no se puede revisar sacando la pieza.
    const noCap = parts.find(p => (p.kind === "ram" || p.kind === "storage") && (p.installation === "soldered" || p.installation === "integrated") && !p.componentId && !p.capacityGb);
    if (noCap) { setCostError(`Falta la capacidad de ${noCap.kind === "ram" ? "la RAM soldada" : "el disco soldado / integrado"}: elíjala en «Capacidad${noCap.kind === "ram" ? " GB" : " disco"}» (la observación no cuenta).`); document.getElementById(noCap.kind === "ram" ? "paso-ram" : "paso-almacenamiento")?.scrollIntoView(); return; }
    if (!f.existing && !costPending && !/^\d{1,15}$/.test(f.cost)) { setCostError("Escriba el costo de adquisición en pesos enteros o marque «Costo pendiente» (0 solo si fue donación)."); document.getElementById("paso-identificacion")?.scrollIntoView(); return; }
    setCostError("");
    void onReceive({
      qrCode: qr, locationId: f.location, condition: f.condition, ...(f.lot ? { lotId: f.lot } : {}), ...(commercial.mode !== "none" ? { productId: commercial.productId } : {}), ...(costPending ? { costPending: true } : f.cost ? { costCop: f.cost } : {}), ...(f.existing ? { existingUnitId: f.existing } : {}),
      snapshot: {
        brand: f.brand, model: f.model, serial: f.serial, source: f.source, physical: f.physical, deviceType: f.deviceType, screenInches: desktop ? null : inches, screenType: desktop ? "external" : f.screenType, screenNotes: f.screenNotes,
        powersOn: f.powersOn, video: f.video, screenStatus: f.screenStatus, faults: f.faults, needsSkin: f.needsSkin, hasBattery: desktop ? "no" : f.hasBattery, chargerReceived: f.charger, apparentBattery: "",
        ...(cpu ? { cpu } : {}), ...(noRam && !ram.length ? { noRam: true } : {}), ...(noStorage && !disks.length ? { noStorage: true } : {}),
        pendingWork: allWork, components: parts.map(cleanPart), notes: f.notes,
        ...(station ? { station } : {}),
        commercial: commercial.mode === "none" ? { mode: "none" } : { mode: commercial.mode, productId: commercial.productId, title: commercial.title },
      },
    });
  }

  return <form onSubmit={e => { e.preventDefault(); submit(); }} className="space-y-4 rounded-xl border border-border bg-white p-5 shadow-sm">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">Recepción · {qr}</h2><p className="text-sm text-slate-600">Registre lo observado. Deje «pendiente» lo que no sepa: nada de esto impide recibir un equipo dañado o incompleto.</p></div>
      <div className="flex flex-wrap items-center gap-3">{onPrefill && <label className="flex items-center gap-2 text-sm"><input type="checkbox" role="switch" aria-checked={!!prefill} checked={!!prefill} onChange={e => onPrefill(e.target.checked)} />Precargar datos del equipo anterior</label>}
        <ReceptionPhotos qr={qr} ensureDraft={ensureDraft} disabled={disabled || draft.state === "blocked" || !loaded} /></div></div>
    {draft.state === "blocked" && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{draft.owner ? <>Esta etiqueta la está registrando <strong>{draft.owner}</strong> (borrador abierto{draft.expiresAt ? `, vence ${new Date(draft.expiresAt).toLocaleString("es-CO")}` : ""}). No se puede registrar dos veces.</> : draft.message} {draft.physical && " La etiqueta ya está pegada: no vence."} <button type="button" className="ml-2 underline" onClick={() => void takeOver()}>Continuarla yo (administrador)</button>{draft.physical && <button type="button" className="ml-2 underline" onClick={() => void discard()}>Cancelar y anular la etiqueta (administrador)</button>}{!draft.physical && <button type="button" className="ml-2 underline" onClick={() => void discard()}>Liberarla (administrador)</button>}</p>}
    <nav aria-label="Pasos de la recepción" className="sticky top-0 z-10 -mx-2 flex gap-1 overflow-x-auto bg-white/95 px-2 py-2 text-xs backdrop-blur">{STEPS.map(([id, label], i) => <a key={id} href={`#paso-${id}`} className="shrink-0 rounded-full border border-border px-2.5 py-1 hover:bg-primary/10">{i + 1}. {label}</a>)}</nav>
    {template && <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm"><span>Datos copiados de <strong>{template.from}</strong>: lote, marca, modelo, procesador, procedencia, costo, pantalla, ubicación y piezas. Revíselos; el serial, el estado de cada pieza, las pruebas y las observaciones quedan en blanco. Cada pieza recibirá su propio código nuevo.</span>{onBlank && <button type="button" className="rounded-lg border border-primary/40 px-3 py-1.5 font-medium text-primary hover:bg-primary/10" onClick={onBlank}>Empezar en blanco</button>}</div>}
    <fieldset disabled={disabled || draft.state === "blocked" || !loaded} className="space-y-4">
      <section className={sectionClass}><Step n={1} id="identificacion" title="Identificación y compra" hint="El STU es la identidad del equipo; el serial del fabricante es un dato más." /><div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium sm:col-span-2">Lote de compra<select name="lot" className={inputClass} value={f.lot} onChange={e => set("lot")(e.target.value)}><option value="">Compra individual (sin lote)</option>{lots.map(l => <option key={l.id} value={l.id}>{l.lot_number}{l.supplier_name ? ` · ${l.supplier_name}` : ""} · {l.received}/{l.expected} recibidos</option>)}</select><span className="mt-1 block text-xs font-normal text-slate-500">Si la etiqueta se imprimió para un lote, el equipo queda en ese lote aunque no lo elija.</span></label>
        <label className="text-sm font-medium">Tipo de equipo<select name="deviceType" required aria-label="Tipo de equipo" className={inputClass} value={f.deviceType} onChange={e => { const v = e.target.value; setF(x => ({ ...x, deviceType: v, screenType: v === "desktop" ? "external" : x.screenType === "external" ? "unknown" : x.screenType })); if (v === "desktop") { setInches(null); setParts(ps => ps.filter(p => p.kind !== "battery")); setWork(w => w.filter(x => x !== "Instalar batería")); } }}>
          <option value="">Elija…</option>{deviceTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        <BrandModelPicker catalog={equipment} brand={f.brand} model={f.model} inputClass={inputClass} onBrand={set("brand")} onModel={set("model")} onCatalogChanged={loadEquipment}
          current={{ deviceType: f.deviceType, screenInches: inches, screenType: f.screenType }}
          onFill={t => { setF(x => ({ ...x, deviceType: t.deviceType ?? x.deviceType, screenType: t.deviceType === "desktop" ? "external" : t.screenType ?? x.screenType }));
            if (t.deviceType === "desktop") { setInches(null); setParts(ps => ps.filter(p => p.kind !== "battery")); setWork(w => w.filter(x => x !== "Instalar batería")); } else if (t.screenInches) setInches(Number(t.screenInches)); }} />
        <label className="text-sm font-medium">Serial (opcional)<input className={inputClass} name="serial" value={f.serial} onChange={e => set("serial")(e.target.value)} onBlur={e => void checkSerial(e.target.value)} /></label>
        <label className="text-sm font-medium">Procedencia (opcional)<input className={inputClass} name="source" value={f.source} onChange={e => set("source")(e.target.value)} /></label>
        {dupes.length > 0 && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900 sm:col-span-2">Ese serial ya existe en {dupes.map((d, i) => <span key={d.id}>{i ? ", " : ""}<Link className="font-semibold underline" href={`/admin/taller?unit=${d.id}`} target="_blank">{d.unit_code}</Link></span>)}. Revise si es el mismo equipo antes de seguir.</p>}
        <div className="text-sm font-medium"><label>Costo de adquisición COP<input className={inputClass} name="cost" inputMode="numeric" disabled={costPending} value={costPending ? "" : f.cost} onChange={e => set("cost")(e.target.value)} placeholder={costPending ? "Pendiente" : "0 solo si fue donación"} /></label>
          <label className="mt-1 flex items-center gap-2 font-normal"><input type="checkbox" checked={costPending} onChange={e => setCostPending(e.target.checked)} />Costo pendiente (aún no se conoce)</label></div>
        <label className="flex items-center gap-2 text-sm font-medium sm:col-span-2"><input type="checkbox" checked={physical} disabled={physical} onChange={() => void markPhysical()} />Ya pegué esta etiqueta en el equipo{physical && <span className="font-normal text-slate-600"> · no se libera sola; solo el administrador puede anularla</span>}</label>
        <label className="text-sm font-medium">STU de unidad ya recibida en Compras (opcional)<input className={inputClass} name="existing" value={f.existing} onChange={e => set("existing")(e.target.value)} /></label>
        <label className="text-sm font-medium">Estado físico<select name="physical" required className={inputClass} value={f.physical} onChange={e => set("physical")(e.target.value)}><option value="">Elija…</option>{physicalOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        <label className="text-sm font-medium">Clasificación general<select name="condition" className={inputClass} value={f.condition} onChange={e => set("condition")(e.target.value)}><option value="good">Bueno</option><option value="fair">Regular</option><option value="bad">Malo (luego se decide su destino)</option></select></label>
        {three("needsSkin", "¿Necesita skin?", f.needsSkin, set("needsSkin"))}
      </div></section>

      <section className={sectionClass}><Step n={2} id="procesador" title="Procesador" hint="Elija de las listas. Si solo sabe la familia, queda parcial; si no se puede ver, pendiente." />
        <CpuPicker value={cpu} catalog={catalog} onChange={setCpu} /></section>

      <section className={sectionClass}><Step n={3} id="diagnostico" title="Diagnóstico básico de ingreso" hint="Solo lo que se ve al recibir. Las pruebas completas se hacen en Revisión." /><div className="grid gap-3 sm:grid-cols-2">
        {three("powers", "Prende", f.powersOn, set("powersOn"))}
        <label className="text-sm font-medium">Estado de pantalla<select name="screenStatus" value={f.screenStatus} onChange={e => set("screenStatus")(e.target.value)} className={inputClass}><option value="unchecked">Pendiente de comprobar</option><option value="ok">Buen estado</option><option value="fault">Presenta falla</option></select></label>
        {three("video", "Da video", f.video, set("video"))}
        <label className="text-sm font-medium">Cargador recibido<select name="charger" value={f.charger} onChange={e => charger(e.target.value)} className={inputClass}><option value="unchecked">Pendiente de comprobar</option><option value="yes">Sí</option><option value="no">No</option><option value="not_applicable">No aplica</option></select></label>
        {!desktop && f.screenType !== "external" && <label className="text-sm font-medium">Pantalla (pulgadas)<Pick key={`in-${inches ?? ""}`} name="inches" label="Pantalla (pulgadas)" className={inputClass} value={inches} options={screenInchOptions} empty="Sin comprobar" show={o => `${o}"`} onPick={v => setInches(v ? Number(v) : null)} /></label>}
        {!desktop && <label className="text-sm font-medium">Tipo de pantalla<select name="screenType" className={inputClass} value={f.screenType} onChange={e => { set("screenType")(e.target.value); if (e.target.value === "external") setInches(null); }}><option value="unknown">Sin comprobar</option>{screenTypeOptions.filter(o => o.value !== "external").map(o => <option key={o.value} value={o.value}>{o.label}</option>)}{f.screenType === "special" && <option value="special">Especial</option>}</select></label>}
        <label className="text-sm font-medium sm:col-span-2">Fallas visibles o conocidas<textarea name="faults" rows={2} maxLength={2000} value={f.faults} onChange={e => set("faults")(e.target.value)} className={inputClass} placeholder="Ej.: golpe en la esquina, tecla suelta" /></label>
        <label className="text-sm font-medium sm:col-span-2">Observaciones de pantalla<input name="screenNotes" value={f.screenNotes} onChange={e => set("screenNotes")(e.target.value)} className={inputClass} /></label>
        <div className="text-sm font-medium sm:col-span-2">Trabajos pendientes<div className="mt-1 flex flex-wrap gap-2">{pendingWorkPresets.map(w => <button type="button" key={w} aria-pressed={work.includes(w)} onClick={() => toggleWork(w)} className={`rounded-full border px-3 py-1 font-normal ${work.includes(w) ? "border-primary bg-primary text-white" : "border-border bg-white"}`}>{w}</button>)}</div>
          <input aria-label="Otro trabajo pendiente" className={inputClass} maxLength={200} placeholder="Otro trabajo (opcional)" value={otherWork} onChange={e => setOtherWork(e.target.value)} /></div>
      </div></section>

      <section className={sectionClass}><Step n={4} id="ram" title="Memorias RAM" hint="Una fila por módulo. Conservar es lo predeterminado; retirar la pasa al inventario de piezas." />
        <div className="space-y-2">{rows(["ram"])}</div>
        <div className="flex flex-wrap items-center gap-3"><button type="button" className="rounded-lg border-2 border-dashed border-primary/40 px-3 py-2 font-medium text-primary hover:bg-primary/5" onClick={() => { setNoRam(false); add("ram"); }}>Agregar RAM</button>
          {!ram.length && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={noRam} onChange={e => setNoRam(e.target.checked)} />Llegó sin memoria RAM</label>}</div>
        {ram.length > 0 && <p className="text-sm">Llegó con <strong>{gb(sum(ram), "ram")}</strong> · queda instalada <strong>{gb(sum(ram.filter(p => p.action !== "remove")), "ram")}</strong> · se retira <strong>{gb(sum(ram.filter(p => p.action === "remove")), "ram")}</strong></p>}
      </section>

      <section className={sectionClass}><Step n={5} id="almacenamiento" title="Almacenamiento" hint="Tecnología, formato e interfaz son datos distintos: un M.2 puede ser SATA o NVMe." />
        <div className="space-y-2">{rows(["storage"])}</div>
        <div className="flex flex-wrap items-center gap-3"><button type="button" className="rounded-lg border-2 border-dashed border-primary/40 px-3 py-2 font-medium text-primary hover:bg-primary/5" onClick={() => { setNoStorage(false); add("storage"); }}>Agregar disco</button>
          {!disks.length && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={noStorage} onChange={e => setNoStorage(e.target.checked)} />Llegó sin almacenamiento</label>}</div>
      </section>

      <section className={sectionClass}><Step n={6} id="bateria" title="Batería" hint="No se piden salud ni ciclos: eso se mide después." />
        {desktop ? <p className="text-sm text-slate-600">No aplica: es una torre o equipo de escritorio.</p> : <>
        <label className="text-sm font-medium">¿Llegó con batería?<select aria-label="¿Llegó con batería?" required value={f.hasBattery} onChange={e => battery(e.target.value)} className={inputClass}><option value="">Elija…</option><option value="yes">Sí</option><option value="no">No</option></select></label>
        <div className="space-y-2">{rows(["battery"])}</div>
        {f.hasBattery === "no" && <p className="text-sm text-slate-600">Se anotó «Instalar batería» en trabajos pendientes; puede quitarlo en el paso 3.</p>}</>}
      </section>

      <section className={sectionClass}><Step n={7} id="otras" title="Accesorios aparte o ajenos al portátil" hint="Lo que llega por separado del equipo o que no es parte de un portátil: cargador, ratón, teclado, pantalla externa (torres y equipos de escritorio), forro… Cada uno recibe su propio código." />
        <div className="space-y-2">{rows(partKinds.filter(k => k !== "ram" && k !== "storage" && k !== "battery"))}</div>
        <div className="flex flex-wrap gap-2">{f.charger === "no" && <p className="w-full text-sm text-slate-600">No se ofrece cargador porque en el diagnóstico se marcó «Cargador recibido: No».</p>}{partKinds.filter(k => k !== "ram" && k !== "storage" && k !== "battery" && !(k === "charger" && f.charger === "no")).map(kind => <button type="button" key={kind} className="rounded-lg border-2 border-dashed border-primary/40 px-3 py-2 font-medium text-primary hover:bg-primary/5" onClick={() => { add(kind); if (kind === "charger" && f.charger === "unchecked") set("charger")("yes"); }}>Agregar {partKindNames[kind].toLowerCase()}</button>)}</div>
      </section>

      <section className={sectionClass}><Step n={8} id="ubicacion" title="Ubicación y observaciones" /><div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Ubicación física<select name="location" required value={f.location} onChange={e => set("location")(e.target.value)} className={inputClass}><option value="">Seleccione</option>{places.filter(l => !l.allowed || l.allowed.includes("computer")).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</select></label>
        <label className="text-sm font-medium sm:col-span-2">Observaciones<textarea name="notes" maxLength={4000} rows={2} value={f.notes} onChange={e => set("notes")(e.target.value)} className={inputClass} /></label></div></section>

      <section className={sectionClass}><Step n={9} id="comercial" title="Producto comercial (opcional)" hint="Asociar o crear el producto no publica nada ni deja el equipo disponible para venta. También se puede hacer después en la Fase 3." />
        <ReceptionCommercial value={commercial} onChange={setCommercial} disabled={disabled || draft.state === "blocked"} physical={{ brand: f.brand, model: f.model, cpu: cpu && cpu.status !== "pending" ? cpuLabel(cpu, catalog).replace(" (parcial)", "") : "", ramGb: ram.length ? sum(ram.filter(p => p.action !== "remove")) : noRam ? 0 : null, storage: disks.filter(p => p.action !== "remove").map(p => p.capacityGb ? `${p.technology ?? ""} ${capacityLabel(p.capacityGb)}`.trim() : "").filter(Boolean).join(" + "), screen: inches ? `${inches}"` : "", storageGb: sum(disks.filter(p => p.action !== "remove")), laptop: f.deviceType !== "desktop" }} />
      </section>

      <section className={`${sectionClass} bg-white`} aria-labelledby="paso-resumen-titulo"><div id="paso-resumen" className="scroll-mt-24"><h3 id="paso-resumen-titulo" className="font-semibold">10. Resumen antes de confirmar</h3></div>
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-slate-500">Equipo</dt><dd>{qr} · {deviceTypeOptions.find(o => o.value === f.deviceType)?.label ?? "Tipo sin elegir"} · {[f.brand, f.model].filter(Boolean).join(" ") || "Marca y modelo pendientes"} · estado {physicalOptions.find(o => o.value === f.physical)?.label.toLowerCase() ?? "sin elegir"}{f.serial && ` · serial ${f.serial}`}</dd>
          <dt className="text-slate-500">Compra</dt><dd>{lotName ?? "Compra individual"} · costo {costPending ? "pendiente" : f.cost ? `$ ${Number(f.cost).toLocaleString("es-CO")}` : "sin escribir"}</dd>
          <dt className="text-slate-500">Procesador</dt><dd>{cpuLabel(cpu, catalog)}</dd>
          <dt className="text-slate-500">Diagnóstico</dt><dd>Prende: {({ yes: "sí", no: "no", unchecked: "pendiente" } as Record<string, string>)[f.powersOn]} · pantalla: {({ ok: "bien", fault: "con falla", unchecked: "pendiente" } as Record<string, string>)[f.screenStatus]}{f.faults && ` · ${f.faults}`}</dd>
          <dt className="text-slate-500">Llegó con</dt><dd>{parts.length ? parts.map(p => partKindNames[p.kind] + (p.capacityGb ? ` ${p.kind === "ram" ? `${p.capacityGb} GB` : capacityLabel(p.capacityGb)}` : "")).join(", ") : "Sin piezas registradas"}{noRam && !ram.length && " · sin RAM"}{noStorage && !disks.length && " · sin disco"}</dd>
          <dt className="text-slate-500">Se conserva</dt><dd>{kept.length ? kept.map(p => partKindNames[p.kind]).join(", ") : "Nada"}</dd>
          <dt className="text-slate-500">Se retira</dt><dd>{removed.length ? removed.map(p => `${partKindNames[p.kind]} → ${placeName(p.locationId)}${p.qrCode ? ` (${p.qrCode})` : ""}`).join("; ") : "Nada"}</dd>
          <dt className="text-slate-500">Queda con</dt><dd>RAM {ram.length ? gb(sum(ram.filter(p => p.action !== "remove")), "ram") : noRam ? "0 GB" : "sin registrar"} · disco {disks.filter(p => p.action !== "remove").length ? gb(sum(disks.filter(p => p.action !== "remove")), "storage") : disks.length || noStorage ? "ninguno" : "sin registrar"} · batería {desktop ? "no aplica" : f.hasBattery === "yes" ? (parts.some(p => p.kind === "battery" && p.action !== "remove") ? "instalada" : "retirada") : f.hasBattery === "no" ? "no tiene" : "pendiente"}</dd>
          <dt className="text-slate-500">Ubicación</dt><dd>{f.location ? placeName(f.location) : <span className="text-red-700">Falta elegir</span>}</dd>
          <dt className="text-slate-500">Pendientes</dt><dd>{allWork.length ? allWork.join(", ") : "Ninguno"}</dd>
          <dt className="text-slate-500">Producto</dt><dd>{commercial.mode === "none" ? "Sin producto comercial asociado" : `${commercial.title} (no se publica)`}</dd>
          <dt className="text-slate-500">Registra</dt><dd>Su usuario, la fecha y hora, y {station ? <>la estación <strong>{station}</strong></> : "esta sesión (sin estación vinculada)"}</dd>
          <dt className="text-slate-500">Etiqueta</dt><dd>{physical ? "Pegada en el equipo (reservada sin vencimiento)" : "Reservada mientras haya borrador"}</dd>
        </dl>
        <p className="text-xs text-slate-600">Nada se mueve hasta confirmar. Al confirmar se asigna el QR, se crean los códigos de las piezas y las retiradas pasan al inventario en una sola operación; se registran su usuario, la fecha y la hora.</p>
      </section>
      {costError && <p role="alert" className="text-sm font-medium text-red-700">{costError}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="w-full rounded-lg bg-primary px-4 py-3 text-base font-semibold text-white shadow hover:opacity-90 disabled:opacity-50 sm:w-auto" type="submit">Registrar y asignar QR</button>
        <span aria-live="polite" className={`text-sm ${draft.state === "error" ? "text-red-700" : "text-slate-600"}`}>{draft.state === "saving" ? "Guardando borrador…" : draft.state === "saved" ? `Borrador guardado ${draft.savedAt ? new Date(draft.savedAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" }) : ""}${draft.message ? ` · ${draft.message}` : ""}` : draft.state === "error" ? draft.message : "Se guarda solo como borrador al escribir."}</span>
        {draft.version !== null && <button type="button" className="text-sm text-red-700 underline" onClick={() => void discard()}>Descartar borrador</button>}
      </div>
    </fieldset>
  </form>;
}
