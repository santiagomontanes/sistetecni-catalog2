"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { callAdminAction } from "@/lib/callAdminAction";
import { commandWorkshop, createWorkshopLabelsJobPdf, findLabelsByNumber, readWorkshop, searchWorkshopComponents, type LabelCandidate } from "@/app/admin/taller/actions";
import { defaultSizeFor, pdfUrl } from "./labelOptions";
import { parseLocationQr, parseQr } from "@/lib/workshop/validation";
import { locationAllows, type WorkshopData, type WorkshopUnit } from "@/lib/workshop/types";
import CameraScanner from "./CameraScanner";
import LabelsPanel from "./LabelsPanel";
import LocationsPanel from "./LocationsPanel";
import CpuCatalogPanel from "./CpuCatalogPanel";
import DraftsPanel from "./DraftsPanel";
import PartLabelReceive from "./PartLabelReceive";
import ReceptionDashboard from "./ReceptionDashboard";
import LocationView, { UNLOCATED } from "./LocationView";
import LocationLabels from "./LocationLabels";
import { findLocation, locationChoices, locationPath } from "@/lib/workshop/locations";
import ReceptionForm, { type ReceptionTemplate } from "./ReceptionForm";
import StationLink from "@/components/workshop/StationLink";
import UnitPhotos from "@/components/workshop/UnitPhotos";
import UnitFinish from "@/components/workshop/UnitFinish";
import { partKinds, partKindNames, unitName, labelKindFromCode, labelKindName } from "@/lib/workshop/partKinds";
import ExtraWork from "@/components/workshop/ExtraWork";
import PartsReview, { type ReviewPayload, type SwapRequest } from "@/components/workshop/PartsReview";
import RepairParts from "@/components/workshop/RepairParts";
import type { PartKind } from "@/lib/workshop/partKinds";
import { screenInchOptions, screenTypeOptions, ramCapacityOptions, ramGenerationOptions, ramFormatOptions, storageCapacityOptions, storageFormatOptions, chargerVoltageOptions, chargerCurrentOptions, chargerWattsOptions, capacityLabel } from "@/lib/workshop/presets";
import UnitCorrection from "@/components/workshop/UnitCorrection";
import Fase2UnitPanel from "@/components/fase2/Fase2UnitPanel";
import { UnitTargetPanel } from "@/components/fase2/TargetConfig";
import { listKnownModels } from "@/app/admin/fase2/actions";
import UnitAlerts from "@/components/fase2/UnitAlerts";
import SwapParts from "@/components/fase2/SwapParts";
import UnitLifecycle from "@/components/workshop/UnitLifecycle";
import { deviceTypeLabel } from "@/lib/workshop/presets";
import Fase2Management, { isFase2Tab, type Fase2Tab } from "@/components/fase2/Fase2Management";
import { getErpProfile } from "@/supabase/auth";
import UnitDisposition from "@/components/workshop/UnitDisposition";
import UnitCostsPanel from "@/components/workshop/UnitCostsPanel";

const field = "w-full rounded-lg border border-border bg-white px-3 py-2 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";
const button = "rounded-lg border border-border bg-white px-3 py-2 font-medium shadow-sm hover:bg-surface disabled:opacity-50";
const primary = "rounded-lg bg-primary px-4 py-2 font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50";
const card = "rounded-xl border border-border bg-white p-4 shadow-sm";
const badge = "inline-flex items-center rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium";
// Un solo sistema: los pasos del taller. «paso» es el número visible (y el de la dirección ?paso=N).
const modelSpecificKinds: string[] = ["battery", "screen", "keyboard"];
const PHASES = [
  { id: "1", paso: "1", label: "Recepción", hint: "Ingresar equipos" },
  { id: "2", paso: "2", label: "Diagnóstico", hint: "Pruebas (con piezas de prueba si hace falta), averías, planes y compras" },
  { id: "R", paso: "3", label: "Reparación", hint: "Solo si hace falta reparar" },
  { id: "F", paso: "4", label: "Configuración final", hint: "Piezas definitivas, programas y verificación final" },
  { id: "3", paso: "5", label: "Diseño y acabado", hint: "Skin, limpieza y fotos" },
] as const;
type PhaseId = (typeof PHASES)[number]["id"];
// La pantalla comercial se guarda como texto: «14" LED FHD» o, si es táctil, «14" LED FHD táctil».
const TOUCH = " táctil";
const splitScreen = (v: unknown) => { const t = v == null ? "" : String(v); return t.endsWith(TOUCH) ? { base: t.slice(0, -TOUCH.length), touch: true } : { base: t, touch: false }; };
const phaseLabels: Record<string, string> = { reception: "Recepción", diagnosis: "Diagnóstico", technical: "Preparación técnica", aesthetic: "Estética", repair: "En reparación", final_check: "Control final", ready: "Lista para venta", warehouse: "Bodega (antigua: elija otra fase)" };
export default function WorkshopPage() {
  const [data, setData] = useState<WorkshopData | null>(null);
  const [unitId, setUnitId] = useState<string>(); const [search, setSearch] = useState(""); const [offset, setOffset] = useState(0);
  const [qr, setQr] = useState(""); const [locCode, setLocCode] = useState<string | null>(null);
  const qrOpen = useRef(""); qrOpen.current = qr;
  const [station, setStation] = useState<string | null>(null); const [status, setStatus] = useState("Conectando…"); const [error, setError] = useState("");
  const [knownModels, setKnownModels] = useState<string[]>([]); const [looseNotice, setLooseNotice] = useState("");
  // Solo las piezas propias de un modelo (batería, pantalla, teclado) llevan «Para qué equipo»; RAM y discos sirven a cualquier equipo compatible.
  const [looseKind, setLooseKind] = useState<string>(partKinds[0]);
  const modelsLoaded = useRef(false);
  // La lista de modelos se pide solo al abrir «Registrar repuesto suelto» (no al cargar la página).
  const loadKnownModels = () => { if (modelsLoaded.current) return; modelsLoaded.current = true; void callAdminAction(listKnownModels, {}).then(r => { if (r.ok) setKnownModels(r.data); else modelsLoaded.current = false; }); };
  const [busy, setBusy] = useState(false); const [phase, setPhase] = useState<PhaseId>("1"); const [fase2Tab, setFase2Tab] = useState<Fase2Tab>("panel");
  const [formEpoch,setFormEpoch]=useState(0);
  // Último computador recibido: sirve de plantilla para el siguiente equipo igual (se recuerda en este navegador).
  const [lastReception, setLastReception] = useState<ReceptionTemplate>(); const [blankForm, setBlankForm] = useState(false);
  // Precarga del equipo anterior: interruptor visible, recordado en este navegador (encendido por defecto, como antes).
  const [prefill, setPrefillState] = useState(true);
  useEffect(() => { try { if (window.localStorage.getItem("sistetecni.taller.precarga") === "no") setPrefillState(false); } catch { /* opcional */ } }, []);
  const setPrefill = (on: boolean) => { setPrefillState(on); setBlankForm(!on); try { window.localStorage.setItem("sistetecni.taller.precarga", on ? "si" : "no"); } catch { /* opcional */ } };
  useEffect(() => { try { const raw = window.localStorage.getItem("taller:ultima-recepcion"); if (raw) setLastReception(JSON.parse(raw) as ReceptionTemplate); } catch { /* sin almacenamiento: no hay plantilla */ } }, []);
  const [componentQuery, setComponentQuery] = useState(""); const [componentOffset, setComponentOffset] = useState(0);
  const [componentResults, setComponentResults] = useState<WorkshopUnit[] | null>(null);
  const dirty = useRef(false); const retry = useRef<{ signature: string; key: string } | undefined>(undefined);
  const currentVersion = useRef<number | undefined>(undefined);
  const lastError = useRef("");
  const [savedCorrection, setSavedCorrection] = useState<string | null>(null);
  const load = useCallback(async (force = false) => {
    try {
      const result = await callAdminAction(readWorkshop, { unitId, search, offset });
      if (!result.ok) { setError(result.message); setStatus("Error de conexión"); return; }
      if (!force && dirty.current && currentVersion.current !== undefined && result.data.unit?.row_version !== currentVersion.current) { setStatus("Hay cambios de otra sesión. Guarde para detectar conflictos o recargue."); return; }
      if (!dirty.current || force) { setData(result.data); currentVersion.current = result.data.unit?.row_version; }
      if(force){setFormEpoch(v=>v+1);setError("");}
      setStatus("Conectado · datos guardados en servidor");
    } catch { setStatus("Sin conexión · se reintentará"); }
  }, [unitId, search, offset]);
  useEffect(() => { const params = new URLSearchParams(window.location.search); const paso = PHASES.find(p => p.paso === params.get("paso")); if (paso) setPhase(paso.id); const vista = params.get("vista"); if (isFase2Tab(vista)) setFase2Tab(vista); const initial = params.get("unit"); if (initial) setUnitId(initial); const code = params.get("qr"); if (code) { setSearch(code); setQr(code); } }, []);
  useEffect(() => { dirty.current = false; void load(true); const timer = setInterval(() => void load(), 5000); const reconnect = () => void load(); window.addEventListener("online", reconnect); return () => { clearInterval(timer); window.removeEventListener("online", reconnect); }; }, [load]);
  // Lleva a un paso del taller (por número visible), p. ej. al terminar el diagnóstico.
  const goToPaso = useCallback((paso: string) => { const ph = PHASES.find(p => p.paso === paso); if (ph) { setPhase(ph.id); window.scrollTo({ top: 0, behavior: "smooth" }); } }, []);
  const selectUnit = useCallback((id: string) => { if(dirty.current&&!window.confirm("Hay campos sin guardar. ¿Descartarlos y abrir la unidad seleccionada?"))return; dirty.current = false; setQr(""); setSavedCorrection(null); setUnitId(id); setPhase(p => (p === "1" ? "2" : p)); window.history.replaceState(null, "", `/admin/taller?unit=${encodeURIComponent(id)}`); }, []);
  const closeUnit = useCallback(() => { if (dirty.current && !window.confirm("Hay campos sin guardar. ¿Descartarlos y cerrar la ficha?")) return; dirty.current = false; setUnitId(undefined); const paso = PHASES.find(p => p.id === phase)?.paso ?? "1"; window.history.replaceState(null, "", `/admin/taller?paso=${paso}`); }, [phase]);
  const [candidates, setCandidates] = useState<LabelCandidate[] | null>(null);
  const openCode = useCallback((code: string) => { setQr(code); setSearch(code); setBlankForm(false); dirty.current = false; setCandidates(null); }, []);
  // Solo número («98»): si hay varias etiquetas con ese número, se listan para elegir; si hay una, se abre; si no, se toma como equipo.
  const scan = useCallback((raw: string) => {
    const place = parseLocationQr(raw); if (place) { setLocCode(place); dirty.current = false; return; }
    if (/^\s*\d{1,12}\s*$/.test(raw) && Number(raw) > 0) {
      void (async () => {
        const r = await callAdminAction(findLabelsByNumber, { number: raw.trim() });
        const list = r.ok ? r.data : [];
        if (list.length > 1) { setCandidates(list); return; }
        if (list.length === 1) { openCode(list[0].code); return; }
        const code = parseQr(raw); if (!code) { setError("Código QR no válido. Use el código STU impreso."); return; }
        openCode(code);
      })();
      return;
    }
    const code = parseQr(raw); if (!code) { setError("Código QR no válido. Use el código STU impreso."); return; } openCode(code);
  }, [openCode]);
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => { void getErpProfile().then(p => setIsAdmin(p?.role === "admin")).catch(() => undefined); }, []);
  const [prepOpen, setPrepOpen] = useState(false); const [labelPreset, setLabelPreset] = useState<{ size: "ram"; n: number; kind: "ram" }>();
  const relay = useRef<((value: string) => void) | null>(null);
  const scanAndRelay = useCallback((raw: string) => { scan(raw); relay.current?.(raw); }, [scan]);
  // Solo cuenta la respuesta del QR escaneado: mientras llega, «data» aún trae el QR anterior (p. ej. el recién recibido, ya asignado).
  const qrInfo = data?.qr && data.qr.code === qr ? data.qr : null;
  useEffect(() => { if (qr && qrInfo?.state === "free") setPhase("1"); }, [qrInfo, qr]);
  useEffect(() => { if (qrInfo?.state === "assigned" && qrInfo.unit_id && qr) selectUnit(qrInfo.unit_id); }, [qrInfo, qr, selectUnit]);
  // Repuestos sueltos: varias piezas iguales de una vez (cada una con su propio código). Sin etiqueta impresa.
  async function registerLoose(quantity: number, payload: Record<string, unknown>) {
    const n = Math.min(Math.max(Math.trunc(quantity) || 1, 1), 20);
    if (n > 1 && payload.qrCode) { setError("Con una etiqueta ya impresa se registra una sola pieza. Deje la etiqueta vacía para registrar varias."); return; }
    const codes: string[] = []; setLooseNotice("");
    for (let i = 0; i < n; i++) {
      const r = await command("component_receive", payload);
      if (!r) { if (i > 0) setError(`${lastError.current ? `${lastError.current}. ` : ""}Se registraron ${i} de ${n} (${codes.join(", ")}). Registre solo las que faltan.`); return; }
      codes.push(String(r.unitCode ?? ""));
    }
    setLooseNotice(n > 1 ? `Se registraron ${n} piezas: ${codes.join(", ")}` : `Se registró ${codes[0]}`);
  }
  async function command(action: string, payload: Record<string, unknown>) {
    if (busy) return undefined;
    setBusy(true); setError(""); lastError.current = ""; setStatus("Guardando…");
    const signature = JSON.stringify({ action, payload });
    if (retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID() };
    try {
      const result = await callAdminAction(commandWorkshop, { action, payload, key: retry.current.key });
      if (!result.ok) { lastError.current = result.message; setError(result.message); setStatus(result.error === "workshop_version_conflict" ? "Conflicto: recargue y revise" : "Error al guardar · puede reintentar"); return undefined; }
      retry.current = undefined; dirty.current = false; setComponentResults(null); setStatus("Guardado"); await load(true);
      return result.data;
    } catch { lastError.current = "se perdió la conexión; reintente"; setError("Se perdió la conexión. Reintente la misma operación; el servidor evita duplicados."); setStatus("Error de conexión"); return undefined; }
    finally { setBusy(false); }
  }
  // Cambiar una pieza = retirar la vieja (si había), instalar el repuesto y dejar constancia; cada paso es idempotente y usa la versión que devuelve el anterior.
  async function swapPart(req: SwapRequest) {
    if (!unit) return;
    let version = unit.row_version;
    if (req.oldComponent) {
      if (!unit.location_id) { setError("El equipo no tiene ubicación: asígnele una antes de retirar la pieza vieja."); return; }
      const removed = await command("component_move", { unitId: unit.id, version, componentId: req.oldComponent.id, componentVersion: req.oldComponent.row_version, direction: "remove", locationId: unit.location_id, condition: "defective", reason: req.note });
      if (!removed) return; version = Number(removed.version);
    }
    const installedNow = await command("component_move", { unitId: unit.id, version, componentId: req.replacement.id, componentVersion: req.replacement.row_version, direction: "install", reason: req.note });
    if (!installedNow) return;
    await command("part_review", { unitId: unit.id, version: Number(installedNow.version), verdict: "replaced", kind: req.kind, ...(req.oldComponent ? { componentId: req.oldComponent.id } : {}), ...(req.target ? { target: req.target } : {}), replacementId: req.replacement.id, note: req.note });
  }
  // Llegó el repuesto por comprar: entra al inventario con el código que ya se le había reservado.
  async function receiveSpare(a: { kind: PartKind; code: string; costCop?: string; condition: "functional" | "untested" }) {
    if (!unit?.location_id) { setError("El equipo no tiene ubicación: asígnele una para guardar el repuesto."); return; }
    await command("component_receive", { qrCode: a.code, kind: a.kind, locationId: unit.location_id, ...(a.costCop ? { costCop: a.costCop } : {}), componentCondition: a.condition, snapshot: { kind: a.kind } });
  }
  async function printPartLabel(code: string, kind: PartKind) {
    const result = await callAdminAction(createWorkshopLabelsJobPdf, { lines: [{ mode: "reprint", codes: code, size: defaultSizeFor(kind) }] });
    if (!result.ok) { setError(result.message); return; }
    window.open(pdfUrl(result.data.pdfBase64), "_blank", "noopener");
  }
  const unit = data?.unit;
  async function findComponents(offset = 0) {
    try {
      const result = await callAdminAction(searchWorkshopComponents, { query: componentQuery, offset });
      if (!result.ok) { setError(result.message); return; }
      setComponentResults(result.data.items); setComponentOffset(offset);
    } catch { setError("No se pudo consultar repuestos. Verifique la conexión y reintente."); }
  }
  const cfgForm = useRef<HTMLFormElement>(null);
  const looseCapacities = [...new Set<number>([...ramCapacityOptions, ...storageCapacityOptions])].sort((a, b) => a - b);
  // Cada tamaño y tipo, en resolución normal y FHD (Full HD 1920×1080).
  const screenOptions = [...screenInchOptions.flatMap(i => screenTypeOptions.filter(o => o.value !== "external").flatMap(o => [`${i}" ${o.label}`, `${i}" ${o.label} FHD`])), "Externa (torre o escritorio)"];
  const [bulkStatus, setBulkStatus] = useState("");
  const readConfiguration = (fd: FormData) => { const base = String(fd.get("screen") ?? ""); return { cpu: String(fd.get("cpu") ?? ""), screen: base && fd.get("touch") === "on" ? base + TOUCH : base }; };
  const copyConfiguration = (sourceId: string) => {
    const form = cfgForm.current; const source = data?.units.find(u => u.id === sourceId); if (!form || !source) return;
    const o = source.spec_overrides; const set = (name: string, value: unknown) => { const el = form.elements.namedItem(name); if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.value = value == null ? "" : String(value); };
    const sc = splitScreen(o.screen); set("cpu", o.cpu); set("screen", sc.base);
    const touch = form.elements.namedItem("touch"); if (touch instanceof HTMLInputElement) touch.checked = sc.touch;
    dirty.current = true; setStatus(`Datos copiados de ${source.unit_code}. Revisa y guarda.`);
  };
  async function applyToOthers() {
    const form = cfgForm.current; if (!form || !unit || busy) return;
    const fd = new FormData(form); const reason = String(fd.get("reason") ?? "").trim();
    const codes = [...new Set(String(fd.get("others") ?? "").toUpperCase().match(/STU-\d{6,}/g) ?? [])].filter(c => c !== unit.unit_code);
    if (reason.length < 3) { setBulkStatus("Escribe primero el motivo del cambio."); return; }
    if (!codes.length) { setBulkStatus("Escribe al menos un STU de otro equipo (STU-000123)."); return; }
    if (!window.confirm(`Aplicar esta CPU y pantalla a ${codes.length} equipo(s)?`)) return;
    setBusy(true); const configuration = readConfiguration(fd); const done: string[] = [], failed: string[] = [];
    try {
      for (const code of codes) {
        try {
          let target = data?.units.find(u => u.unit_code === code);
          if (!target) { const found = await callAdminAction(readWorkshop, { search: code, offset: 0 }); target = found.ok ? found.data.units.find(u => u.unit_code === code) : undefined; }
          if (!target || target.asset_kind !== "computer") { failed.push(`${code} (no es un equipo)`); continue; }
          const r = await callAdminAction(commandWorkshop, { action: "configuration", payload: { unitId: target.id, version: target.row_version, configuration, reason }, key: crypto.randomUUID() });
          (r.ok ? done : failed).push(r.ok ? code : `${code} (${r.message})`);
        } catch { failed.push(`${code} (sin conexión)`); }
      }
    } finally { setBusy(false); }
    setBulkStatus(`${done.length} actualizado(s)${done.length ? ": " + done.join(", ") : ""}.${failed.length ? " No se pudo: " + failed.join("; ") + "." : ""}`);
  }
  const componentChoices = componentResults ?? data?.components.filter(c => !c.installed_in_unit_id) ?? [];
  const versioned = (extra: Record<string, unknown>) => ({ unitId: unit?.id, version: unit?.row_version, ...extra });
  const locations = data?.locations ?? [];
  const locationName = (id: string | null) => (id && locationPath(locations, id)) || "Sin ubicación";
  const kindNames: Record<string, string> = partKindNames;
  const conditionNames: Record<string, string> = { functional: "funcional", untested: "pendiente de prueba", defective: "defectuoso" };
  const componentLabel = (c: WorkshopUnit, where?: "installed" | "spare") => {
    const a = c.component_attributes; const detail = [a.capacityGb != null ? `${a.capacityGb} GB` : null, a.generation ?? a.interface ?? null].filter(Boolean).join(" ");
    const base = `${kindNames[c.asset_kind] ?? c.asset_kind}${detail ? " " + detail : ""} · ${conditionNames[c.component_condition ?? ""] ?? c.component_condition ?? "sin estado"}`;
    return where === "spare" ? `${base} — ${unitName(c)} · en ${locationName(c.location_id)}` : `${base} — ${unitName(c)}`;
  };
  const locationOptions = <><option value="">Seleccione ubicación</option>{locationChoices(locations).filter(l => !unit || locationAllows(locations.find(x => x.id === l.id), unit.asset_kind)).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</>;
  return <div className="space-y-5" onChange={() => { dirty.current = true; setStatus("Cambios sin guardar"); }}>
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold">Taller operativo</h1><p className="text-sm text-slate-600" role="status">{status}</p></div><button className={button} onClick={() => { if (!dirty.current || window.confirm("Descartar campos sin guardar y recuperar la versión del servidor?")) { dirty.current = false; void load(true); } }}>Recargar ficha</button></div>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {data && !data.enabled && <div className="rounded border border-amber-300 bg-amber-50 p-4"><p>El módulo está desactivado. Los datos existentes siguen disponibles.</p><button disabled={busy} className={button} onClick={() => { if (window.confirm("Activar el taller en este entorno después de verificar migraciones y pruebas?")) void command("configure", { enabled: true }); }}>Activar taller (solo administrador)</button></div>}
    <div className="flex flex-wrap gap-3"><form className="flex gap-2" onSubmit={e => { e.preventDefault(); scanAndRelay(String(new FormData(e.currentTarget).get("code"))); }}><input name="code" aria-label="Código QR" placeholder="STU-…, UBI:… o URL" className={field} /><button className={primary}>Abrir QR</button></form><CameraScanner onScan={scanAndRelay} /><select aria-label="Ver una ubicación" className={field} value="" onChange={e => { if (e.target.value) setLocCode(e.target.value); }}><option value="">Ver una ubicación…</option><option value={UNLOCATED}>Pendientes de ubicación</option>{locationChoices(locations).map(l => <option key={l.id} value={locations.find(x => x.id === l.id)?.code}>{l.path}</option>)}</select><Link className={button} href="/admin/inventario">Inventario existente</Link></div>
    {candidates && <div className="w-full rounded-lg border border-border bg-white p-3 text-sm"><p className="font-medium">Varias etiquetas terminan en ese número. ¿Cuál quiere?</p><div className="mt-2 flex flex-wrap gap-2">{candidates.map(c => <button key={c.code} type="button" className={button} onClick={() => openCode(c.code)}>{c.code} · {labelKindName(labelKindFromCode(c.code) ?? "other")}{c.state === "assigned" ? ` · ${c.unitCode ?? "asignada"}` : " · libre (para registrar)"}</button>)}<button type="button" className="text-sm underline" onClick={() => setCandidates(null)}>Cancelar</button></div></div>}
    {locCode && <LocationView code={locCode} unit={unit ?? null} unitLocation={unit ? locationName(unit.location_id) : ""} onMove={async (locationId, reason) => !!(await command("move", versioned({ locationId, reason })))} onOpen={id => { setLocCode(null); selectUnit(id); }} onClose={() => setLocCode(null)} onCode={setLocCode} />}
    <div onChange={e => e.stopPropagation()}><StationLink unitId={unitId ?? null} onSelect={id => { if (!qrOpen.current) selectUnit(id); }} onRefresh={() => void load()} onScan={scan} sender={relay} onStation={setStation} /></div>
    {qr && qrInfo?.state === "void" && <p className="rounded bg-red-50 p-3">Etiqueta anulada. No puede reutilizarse.</p>}
    {qr && data && !data.qr && <p className="rounded bg-amber-50 p-3">No existe esta etiqueta. Compruebe el código impreso.</p>}
    <div role="tablist" aria-label="Fases del taller" className="grid grid-cols-2 gap-2 lg:grid-cols-5">{PHASES.map(ph => <button key={ph.id} role="tab" type="button" aria-selected={phase === ph.id} onClick={() => setPhase(ph.id)} className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${phase === ph.id ? "border-primary bg-primary text-white shadow" : "border-border bg-white hover:bg-surface"}`}><span aria-hidden className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${phase === ph.id ? "bg-white text-primary" : "bg-surface text-slate-700"}`}>{ph.paso}</span><span><span className="block font-semibold">{ph.label}<span className="sr-only">{" "}Paso {ph.paso}</span></span><span className={`block text-xs ${phase === ph.id ? "text-white/80" : "text-slate-500"}`}>{ph.hint}</span></span></button>)}</div>
    {qr && qrInfo?.state === "free" && qrInfo.kind && qrInfo.kind !== "computer" && <PartLabelReceive code={qr} kind={qrInfo.kind as PartKind} locations={locations} disabled={busy || !data?.enabled} onReceive={async payload => { const r = await command("component_receive", payload); if (typeof r?.unitId === "string") selectUnit(r.unitId); }} />}
    {qr && qrInfo?.state === "free" && (!qrInfo.kind || qrInfo.kind === "computer") && data && <ReceptionForm key={`${qr}:${blankForm}:${prefill}`} qr={qr} station={station} locations={locations} disabled={busy || !data.enabled} prefill={prefill} onPrefill={lastReception ? setPrefill : undefined} template={!prefill || blankForm || !qr.startsWith("STU-") ? undefined : lastReception} onBlank={() => setBlankForm(true)} registerPart={async payload => { const r = await command("component_receive", payload); return typeof r?.unitId === "string" ? { unitId: r.unitId, unitCode: String(r.unitCode ?? "") } : null; }} onReceive={async payload => {
      const result = await command("receive", payload);
      if (typeof result?.unitId === "string") {
        const snapshot = (payload.snapshot ?? {}) as Record<string, unknown>;
        const next: ReceptionTemplate = { from: String(result.unitCode ?? qr), ...(payload.costCop ? { costCop: String(payload.costCop) } : {}), ...(payload.lotId ? { lotId: String(payload.lotId) } : {}), ...(payload.locationId ? { locationId: String(payload.locationId) } : {}), snapshot: { brand: snapshot.brand, model: snapshot.model, source: snapshot.source, cpu: snapshot.cpu, screenInches: snapshot.screenInches, screenType: snapshot.screenType, screenNotes: snapshot.screenNotes, components: snapshot.components } };
        setLastReception(next); setBlankForm(false);
        try { window.localStorage.setItem("taller:ultima-recepcion", JSON.stringify(next)); } catch { /* opcional */ }
        selectUnit(result.unitId);
      }
    }} />}
    {unit && <section className={`space-y-4 ${card}`} key={`${unit.id}:${formEpoch}`}>
      <div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><h2 className="text-xl font-bold">{unitName(unit)}</h2><button type="button" className={`${button} ml-auto text-sm`} onClick={closeUnit}>Cerrar ficha</button><span className="text-slate-600">{unit.serial_number ?? "Serial desconocido"}</span></div><div className="flex flex-wrap gap-2 text-sm"><span className={`${badge} !bg-primary/10 text-primary`}>{phaseLabels[unit.workshop_phase ?? ""] ?? "Sin fase"}</span>{unit.asset_kind === "computer" && (() => { const snap = (data?.receipts ?? []).at(-1)?.snapshot as Record<string, unknown> | undefined; const t = typeof snap?.deviceType === "string" ? snap.deviceType : snap?.screenType === "external" ? "desktop" : snap ? "laptop" : null; return t ? <span className={badge}>{deviceTypeLabel(t)}</span> : null; })()}<span className={badge}>📍 {locationName(unit.location_id)}</span><span className={badge}>Estado comercial: {unit.status}</span><span className={badge}>Versión {unit.row_version}</span></div><p className="text-sm">RAM actual: {String(unit.spec_overrides.ramGb ?? "Desconocida")} GB</p></div>
      <LifecycleDetails unitId={unit.id} />
      <details className="rounded-xl border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Costos (histórico, residual y despiece)</summary><div className="mt-2"><UnitCostsPanel key={`${unit.id}:${unit.row_version}`} unitId={unit.id} /></div></details>
      <UnitDisposition unit={unit} lotNumber={[...(data?.receipts ?? [])].reverse().map(r => r.snapshot.lotNumber).find((n): n is string => typeof n === "string")} disabled={busy || !data?.enabled} onDecide={async payload => { await command("disposition", versioned(payload)); }} />
      <div hidden={phase !== "1"} className="space-y-4">
      {unit.asset_kind === "computer" && <UnitAlerts unitId={unit.id} refresh={unit.row_version} />}
      <div onChange={e => e.stopPropagation()}><UnitPhotos unitId={unit.id} onSaved={() => void load()} /></div>
      <details className={card} open={savedCorrection === unit.id || undefined}><summary className="cursor-pointer font-semibold">Evidencia original y correcciones de recepción</summary>{data?.receipts.map(r => <div key={r.id} className="my-2 rounded bg-slate-50 p-3"><p>{r.correction_of ? `Corrección: ${r.reason}` : "Instantánea original"} · {new Date(r.created_at).toLocaleString("es-CO")}</p><pre className="overflow-auto text-xs">{JSON.stringify(r.snapshot, null, 2)}</pre></div>)}{unit.asset_kind === "computer" && <UnitCorrection unit={unit} installed={(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id)} snapshot={data?.receipts.at(-1)?.snapshot as Record<string, unknown> | undefined} locations={locations} disabled={busy || !data?.enabled} saved={savedCorrection === unit.id} onCorrect={async payload => { const ok = await command("correct_unit", versioned(payload)); if (ok) setSavedCorrection(unit.id); return ok ? null : (lastError.current || "revise la conexión e intente otra vez"); }} />}</details>
      </div>
      <fieldset disabled={busy || !data?.enabled} className="grid gap-4 sm:grid-cols-2">
        <form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("move", versioned({ locationId: fd.get("location"), reason: fd.get("reason") })); }} className="space-y-2"><label>Trasladar a<select name="location" required className={field}>{locationOptions}</select></label><input name="reason" placeholder="Motivo del traslado" minLength={3} required className={field} /><button className={button}>Guardar movimiento</button></form>
        {unit.asset_kind === "computer" && unit.workshop_phase !== "repair" && <form onSubmit={e => { e.preventDefault(); const phase = new FormData(e.currentTarget).get("phase"); if (phase !== "ready" || window.confirm("Habilitar comercialmente esta unidad con producto y controles completos?")) void command("phase", versioned({ phase })); }} className="space-y-2"><label>Fase de trabajo<select name="phase" defaultValue={unit.workshop_phase ?? "reception"} className={field}>{Object.entries(phaseLabels).filter(([value]) => value !== "repair" && (value !== "warehouse" || unit.workshop_phase === "warehouse")).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label><button className={button}>Cambiar fase</button><p className="text-sm text-slate-600">Disponible exige producto y todos los controles obligatorios. Los cambios de hardware exigen repetir controles.</p></form>}
      </fieldset>
      <div hidden={phase !== "2"} className="space-y-4">
      {unit.asset_kind === "computer" && phase === "2" && <div onChange={e => e.stopPropagation()}><UnitTargetPanel unitId={unit.id} /></div>}
      {unit.asset_kind === "computer" && phase === "2" && <div onChange={e => e.stopPropagation()}><Fase2UnitPanel mode="diagnosis" onGoTo={goToPaso} unitId={unit.id} isAdmin={isAdmin} onChanged={() => void load()}
        parts={(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id)} places={locations.filter(l => l.active !== false).map(l => ({ id: l.id, label: locationPath(locations, l.id) || l.name, purposes: (l as { purposes?: string[] | null }).purposes }))} /></div>}
      {unit.asset_kind === "computer" && <PartsReview installed={(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id)} reviews={data?.partReviews ?? []} disabled={busy || !data?.enabled}
        onReview={async (payload: ReviewPayload) => { await command("part_review", versioned({ ...payload })); }} />}
      {unit.asset_kind === "computer" && <ExtraWork extras={data?.extras ?? []} disabled={busy || !data?.enabled} onAdd={async p => { await command("extra_work", versioned(p)); }} onReverse={async (costEntryId, reason) => { await command("extra_work_reverse", versioned({ costEntryId, reason })); }} />}
      {unit.asset_kind === "computer" && <>
        <details className={card}><summary className="cursor-pointer text-base font-semibold">Datos comerciales del equipo: CPU y pantalla</summary><form ref={cfgForm} className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("configuration", versioned({ configuration: readConfiguration(fd), reason: fd.get("reason") })); }}><label className="sm:col-span-2">Copiar datos de un equipo igual (opcional)<select aria-label="Copiar de otro equipo" defaultValue="" onChange={e => { copyConfiguration(e.target.value); e.target.value = ""; }} className={field}><option value="">Elegir equipo ya configurado…</option>{(data?.units ?? []).filter(u => u.asset_kind === "computer" && u.id !== unit.id && (u.spec_overrides.cpu || u.spec_overrides.screen)).map(u => <option key={u.id} value={u.id}>{u.unit_code} · {String(u.spec_overrides.cpu ?? "sin CPU")}</option>)}</select></label><input name="cpu" defaultValue={String(unit.spec_overrides.cpu ?? "")} placeholder="CPU" className={field} /><div className="space-y-1"><select name="screen" aria-label="Pantalla final" defaultValue={splitScreen(unit.spec_overrides.screen).base} className={field}><option value="">Pantalla sin definir</option>{[...screenOptions, ...(splitScreen(unit.spec_overrides.screen).base && !screenOptions.includes(splitScreen(unit.spec_overrides.screen).base) ? [splitScreen(unit.spec_overrides.screen).base] : [])].map(o => <option key={o}>{o}</option>)}</select><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="touch" defaultChecked={splitScreen(unit.spec_overrides.screen).touch} /> Pantalla táctil</label></div><input name="reason" minLength={3} required placeholder="Motivo del cambio" className={field} /><button disabled={busy || !data?.enabled} className={primary}>Guardar datos comerciales</button><label className="sm:col-span-2">Aplicar esta CPU y pantalla a otros equipos iguales (opcional)<textarea name="others" rows={2} placeholder="STU-000127, STU-000128, STU-000129" className={field} /></label><button type="button" disabled={busy || !data?.enabled} onClick={() => void applyToOthers()} className={button}>Aplicar a esos STU</button>{bulkStatus && <p role="status" className="text-sm sm:col-span-2">{bulkStatus}</p>}</form></details>
      </>}
      {unit.asset_kind !== "computer" && !unit.installed_in_unit_id && <form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("component_test", versioned({ condition: fd.get("condition"), reason: fd.get("reason") })); }} className="flex flex-wrap gap-2"><select name="condition" className="rounded-lg border border-border p-2"><option value="functional">Funcional</option><option value="defective">Defectuoso</option><option value="untested">Pendiente de prueba</option></select><input name="reason" required minLength={3} placeholder="Resultado de prueba" className="rounded-lg border border-border p-2" /><button disabled={busy || !data?.enabled} className={button}>Registrar prueba del repuesto</button></form>}
      </div>
      {unit.asset_kind === "computer" && <div hidden={phase !== "F"} className="space-y-4">
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">Paso 4: instale las piezas definitivas (RAM, discos), los programas y haga la verificación final con todo puesto. No use piezas de prueba aquí.</p>
      {phase === "F" && <div onChange={e => e.stopPropagation()}><UnitTargetPanel unitId={unit.id} /></div>}
      {phase === "F" && <div onChange={e => e.stopPropagation()}><Fase2UnitPanel mode="final" onGoTo={goToPaso} unitId={unit.id} isAdmin={isAdmin} onChanged={() => void load()}
        parts={(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id)} places={locations.filter(l => l.active !== false).map(l => ({ id: l.id, label: locationPath(locations, l.id) || l.name, purposes: (l as { purposes?: string[] | null }).purposes }))} /></div>}
        <details open className={card}><summary className="cursor-pointer text-base font-semibold">Componentes instalados y repuestos</summary><p className="text-sm text-slate-600">La compatibilidad desconocida debe comprobarse manualmente; no se deduce por número de ranuras. Cada pieza tiene su propio STU.</p><h4 className="mt-3 font-medium">Instalados en {unit.unit_code}</h4>{!(data?.components ?? []).some(c => c.installed_in_unit_id === unit.id) && <p className="text-sm">Este equipo no tiene piezas instaladas.</p>}
          {(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id).map(c => <form key={c.id} className="my-2 flex flex-wrap items-center gap-2 rounded-lg border bg-surface/40 p-3" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("component_move", versioned({ componentId: c.id, componentVersion: c.row_version, direction: "remove", locationId: fd.get("location"), condition: fd.get("condition"), reason: fd.get("reason") })); }}><p className="w-full">{componentLabel(c, "installed")} <span className="text-sm text-slate-600">(pieza de {unit.unit_code})</span></p><select aria-label="Destino componente" required name="location" className="rounded-lg border border-border p-2">{locationOptions}</select><select aria-label="Estado componente retirado" name="condition" className="rounded-lg border border-border p-2"><option value="untested">Pendiente de prueba</option><option value="functional">Funcional</option><option value="defective">Defectuoso</option></select><input name="reason" required minLength={3} placeholder="Motivo de retiro" className="rounded-lg border border-border p-2" /><button disabled={busy || !data?.enabled} className="rounded-lg border border-red-300 px-3 py-2 font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">Retirar</button></form>)}
          <h4 className="mt-4 font-medium">Repuestos sueltos en bodega (para instalar en {unit.unit_code})</h4><p className="text-sm text-slate-600">Son piezas que no están dentro de ningún equipo; no pertenecen a otros computadores.</p><form onChange={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); void findComponents(); }} className="my-3 flex flex-wrap gap-2"><input aria-label="Buscar repuestos" value={componentQuery} onChange={e => setComponentQuery(e.target.value)} placeholder="Buscar STU, DDR, capacidad o interfaz" className="rounded-lg border border-border p-2" /><button className={button}>Buscar repuestos</button>{componentResults && <><button type="button" disabled={componentOffset === 0} className={button} onClick={() => void findComponents(Math.max(0, componentOffset - 50))}>50 anteriores</button><button type="button" disabled={componentResults.length < 50} className={button} onClick={() => void findComponents(componentOffset + 50)}>50 siguientes</button></>}</form>
          <form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const c = componentChoices.find(c => c.id === fd.get("component")); if (c) void command("component_move", versioned({ componentId: c.id, componentVersion: c.row_version, direction: "install", reason: fd.get("reason") })); }} className="my-3 flex flex-wrap gap-2"><select name="component" required aria-label="Componente a instalar" className="max-w-full rounded-lg border border-border p-2"><option value="">Elegir repuesto suelto funcional…</option>{componentChoices.filter(c => !c.installed_in_unit_id && c.component_condition === "functional").map(c => <option value={c.id} key={c.id}>{componentLabel(c, "spare")}</option>)}</select><input name="reason" minLength={3} required placeholder="Motivo / compatibilidad comprobada" className="rounded-lg border border-border p-2" /><button disabled={busy || !data?.enabled} className={primary}>Instalar / asignar</button></form>
        </details>
        <details className={card}><summary className="cursor-pointer text-base font-semibold">Sistema y programas instalados / probados</summary><form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("software", versioned({ name: fd.get("name"), edition: fd.get("edition"), softwareVersion: fd.get("version"), installed: fd.get("installed") === "on", tested: fd.get("tested") === "on" })); }} className="grid gap-2 py-3 sm:grid-cols-2"><input list="software-names" name="name" required placeholder="Programa" className={field} /><datalist id="software-names">{["Windows","Office","Brave","Driver Booster","Lector PDF","WinRAR"].map(n => <option key={n}>{n}</option>)}</datalist><input name="edition" placeholder="Edición / variante autorizada" className={field} /><input name="version" placeholder="Versión" className={field} /><label><input type="checkbox" name="installed" defaultChecked /> Instalado</label><label><input type="checkbox" name="tested" /> Probado</label><button disabled={busy || !data?.enabled} className={button}>Registrar instalación</button></form><p className="text-sm">Instalar Driver Booster no acredita controladores correctos. No se suministran licencias ni activaciones.</p>{data?.software.map(s => <p key={s.id}>{s.name} {s.edition} {s.version} · {s.installed ? "Instalado" : "No instalado"} · {s.tested ? "Probado" : "Sin probar"}</p>)}</details>
        <details open className={card}><summary className="cursor-pointer text-base font-semibold">Controles finales</summary><div className="grid gap-3 md:grid-cols-2">{data?.definitions.filter(d => d.active).map(d => { const check = data.checks.find(c => c.code === d.code); return <form key={d.code} className={`space-y-2 rounded-lg border border-l-4 p-3 ${check?.result === "passed" ? "border-l-green-600" : check?.result === "not_applicable" ? "border-l-slate-400" : "border-l-amber-500"}`} onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("check", versioned({ code: d.code, result: fd.get("result"), note: fd.get("note") })); }}><label>{d.label} {d.required ? "(obligatorio)" : "(opcional)"}<select name="result" defaultValue={check?.result ?? "failed"} className={field}><option value="failed">Pendiente / falló</option><option value="passed">Probado y aprobado</option><option value="not_applicable">No aplica (justificar)</option></select></label><input name="note" defaultValue={check?.note ?? ""} placeholder="Resultado medido / justificación" className={field} /><p className="text-xs">Último guardado: <span className={`${badge} ${check?.result === "passed" ? "!bg-green-100 text-green-800" : check?.result === "not_applicable" ? "" : "!bg-amber-100 text-amber-800"}`}>{check?.result === "passed" ? "Aprobado" : check?.result === "not_applicable" ? "No aplica" : check ? "Falló / pendiente" : "Sin probar"}</span></p><button disabled={busy || !data.enabled} className={primary}>Guardar prueba</button></form>; })}</div></details>
      </div>}
      {unit.asset_kind === "computer" && <div hidden={phase !== "R"} className="space-y-4">
        <section className={card}>
          <h3 className="font-semibold">Reparación</h3>
          <p className="text-sm text-slate-600">Aquí se resuelven los cambios de pieza anotados en la revisión (batería, disco, pantalla…) y los arreglos mayores.</p>
          <RepairParts installed={(data?.components ?? []).filter(c => c.installed_in_unit_id === unit.id)} spares={(data?.components ?? []).filter(c => !c.installed_in_unit_id && c.status !== "retired")} reviews={data?.partReviews ?? []} disabled={busy || !data?.enabled}
            onReview={async (payload: ReviewPayload) => { await command("part_review", versioned({ ...payload })); }} onSwap={swapPart} onArrival={receiveSpare} onPrint={printPartLabel} />
          {unit.workshop_phase === "repair" ? (
            <form className="mt-3 space-y-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("repair_return", versioned({ reason: fd.get("reason") })); }}>
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">Este equipo está en reparación.</p>
              <label className="block text-sm font-medium">¿Qué se hizo? (obligatorio)<input name="reason" required minLength={3} className={field} placeholder="Ej.: se cambió la pantalla" /></label>
              <button disabled={busy || !data?.enabled} className={primary}>Volver de reparación</button>
              <p className="text-xs text-slate-500">Al volver pasa a Preparación técnica y se piden de nuevo los controles obligatorios.</p>
            </form>
          ) : (
            <form className="mt-3 space-y-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("repair_send", versioned({ reason: fd.get("reason") })); }}>
              <label className="block text-sm font-medium">¿Qué hay que arreglar? (obligatorio)<input name="reason" required minLength={3} className={field} placeholder="Ej.: pantalla rota" defaultValue={(data?.partReviews ?? []).filter(r => r.verdict === "replace").map(r => `Cambiar ${(kindNames[r.kind] ?? r.kind).toLowerCase()}${r.note ? ` (${r.note})` : ""}`).join("; ")} /></label>
              <button disabled={busy || !data?.enabled} className={primary}>Enviar a reparación</button>
            </form>
          )}
          <p className="mt-3 text-sm text-slate-600">Un arreglo sin pieza va en «Arreglo adicional» (paso 2). Si una pieza no estaba anotada, anótela primero en el paso 2 · Diagnóstico. Si solo falta un repuesto de quitar y poner (batería, pantalla, teclado), el equipo puede seguir al paso 4 mientras llega.</p>
        </section>
        {phase === "R" && <div onChange={e => e.stopPropagation()}><SwapParts unitId={unit.id} onChanged={() => void load()} places={locations.filter(l => l.active !== false).map(l => ({ id: l.id, label: locationPath(locations, l.id) || l.name }))} /></div>}
      </div>}
      {unit.asset_kind === "computer" && <div hidden={phase !== "3"} className="space-y-4">
        {phase === "3" && <div onChange={e => e.stopPropagation()}><SwapParts unitId={unit.id} onChanged={() => void load()} places={locations.filter(l => l.active !== false).map(l => ({ id: l.id, label: locationPath(locations, l.id) || l.name }))} /></div>}
        <div onChange={e => e.stopPropagation()}><UnitFinish unitId={unit.id} unitCode={unit.unit_code} onSaved={() => void load()} /></div>
      </div>}
      <details className={card}><summary className="cursor-pointer font-semibold">Historial de movimientos y cambios</summary>{data?.events.map(e => <div key={e.id} className="border-b py-2"><p>{new Date(e.created_at).toLocaleString("es-CO")} · {e.event_type} · {e.reason}{e.station ? ` · estación ${e.station}` : ""}{e.session_id ? ` · sesión …${e.session_id.slice(-6)}` : ""}</p>{e.event_type === "move" && <p>{locationName(String(e.before_data.location_id))} → {locationName(String(e.after_data.location_id))}</p>}{e.event_type === "component_move" && <button disabled={busy || !data?.enabled} className="text-sm underline" onClick={() => {
        const component = data?.components.find(c => c.id === e.after_data.componentId);
        if (!component) { setError("El componente ya no está en esta ficha ni disponible. Abra su ubicación actual antes de corregir."); return; }
        const direction = e.after_data.direction === "install" ? "remove" : "install";
        const reason = window.prompt(`Reversar movimiento ${component.unit_code}. Motivo obligatorio:`)?.trim(); if (!reason) return;
        let locationId: string | undefined;
        if (direction === "remove") { const typed = window.prompt("¿En qué ubicación quedará el componente? Escriba el lugar completo, por ejemplo: Mueble A › Estante 1")?.trim() ?? ""; const place = findLocation(locations, typed); locationId = place?.active ? place.id : undefined; if (!locationId) { setError("No encontré esa ubicación activa. Escríbala como aparece en la lista, por ejemplo: Mueble A › Estante 1."); return; } }
        void command("component_move", versioned({ componentId: component.id, componentVersion: component.row_version, direction, ...(locationId ? { locationId } : {}), condition: "untested", reason, reversalOf: e.id }));
      }}>Reversar con historial</button>}</div>)}</details>
    </section>}
    {!unit && (phase === "2" || phase === "R" || phase === "F" || phase === "3") && <form className={`flex flex-wrap items-center gap-2 ${card}`} onChange={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); scan(String(new FormData(e.currentTarget).get("stu"))); }}><label className="text-sm">¿De qué unidad? Escribe su STU<input name="stu" aria-label="STU de la unidad" placeholder="STU-000126" className={`${field} mt-1`} /></label><button className={button}>Abrir unidad</button></form>}
    <div hidden={phase !== "1"} className="space-y-5">
    {!qr && !unit && <ReceptionDashboard locations={locations} onLocation={setLocCode} onPrepare={() => setPrepOpen(true)} />}
    {!qr && <DraftsPanel onOpen={scan} />}
    <details className={card} open={prepOpen || (!!data && data.locations.length === 0)} onToggle={e => setPrepOpen(e.currentTarget.open)}><summary className="cursor-pointer font-medium">Preparar taller: etiquetas QR y ubicaciones</summary><div className="mt-4 space-y-5">
      <LabelsPanel enabled={!!data?.enabled} hasLocations={locations.length > 0} presetSize={labelPreset} />
      <LocationsPanel locations={locations} disabled={busy || !data?.enabled} command={command} onReload={() => void load(true)} />
      <LocationLabels locations={locations} />
      <CpuCatalogPanel />
      <form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); if (window.confirm("¿Anular definitivamente esta etiqueta libre? Ese número STU no se podrá reutilizar.")) void command("qr_void", { code: String(fd.get("code")).trim().toUpperCase(), reason: String(fd.get("reason")) }); }} className={`space-y-2 ${card}`}><h2 className="text-lg font-semibold">3. Anular una etiqueta libre</h2><p className="text-sm text-slate-600">Si una etiqueta se dañó o se perdió antes de pegarla, anúlela con su código STU.</p><input name="code" placeholder="STU-000126" required className={field} /><input name="reason" placeholder="Motivo (ej: etiqueta dañada)" minLength={3} required className={field} /><button disabled={busy || !data?.enabled} className={button}>Anular etiqueta</button></form>
    </div></details>
    <details className={card} onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) loadKnownModels(); }}><summary>Registrar repuesto suelto</summary><form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const kind = String(fd.get("kind")); const qrRaw = String(fd.get("qr") ?? "").trim(); const qrCode = qrRaw ? parseQr(qrRaw) : null; if (qrRaw && !qrCode) { setError("Etiqueta no válida. Escriba el STU impreso o solo su número."); return; } void registerLoose(Number(fd.get("quantity") || 1), { ...(qrCode ? { qrCode } : {}), kind, locationId: fd.get("location"), ...(fd.get("cost") ? { costCop: String(fd.get("cost")) } : {}), componentCondition: fd.get("condition"), snapshot: { kind, ...(fd.get("description") ? { notes: String(fd.get("description")) } : {}), ...(String(fd.get("forModel") ?? "").trim() ? { forModel: String(fd.get("forModel")).trim() } : {}), ...(fd.get("capacity") ? { capacityGb: Number(fd.get("capacity")) } : {}), ...(kind === "ram" && fd.get("generation") ? { generation: String(fd.get("generation")) } : {}), formFactor: String(fd.get("format") ?? ""), connector: String(fd.get("connector") ?? ""), ...(kind === "storage" && fd.get("interface") ? { interface: String(fd.get("interface")) } : {}), ...(kind === "storage" && fd.get("technology") ? { technology: String(fd.get("technology")) } : {}), ...(kind === "charger" ? Object.fromEntries(["voltage","current","watts"].filter(k=>fd.get(k)).map(k=>[k,Number(fd.get(k))])) : {}) } }); }}><div className="flex flex-wrap items-center gap-2 sm:col-span-2"><input name="qr" aria-label="Etiqueta QR del repuesto" placeholder="Etiqueta QR ya impresa (STU o número, opcional)" className={`${field} min-w-72 flex-1`} /><button type="button" className={button} onClick={() => { setPrepOpen(true); setLabelPreset(p => ({ size: "ram", kind: "ram", n: (p?.n ?? 0) + 1 })); setTimeout(() => document.getElementById("etiquetas-qr")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}>Crear etiquetas QR para memorias RAM</button><span className="basis-full text-xs text-muted">Si pone una etiqueta libre, el repuesto queda con ese STU. Si la deja vacía se le asigna un número nuevo, como antes.</span></div><select name="kind" aria-label="Tipo repuesto" className={field} value={looseKind} onChange={e => setLooseKind(e.target.value)}>{partKinds.map(k => <option key={k} value={k}>{partKindNames[k]}</option>)}</select><input name="description" aria-label="Descripción de la pieza" placeholder="Descripción (batería, pantalla, ratón, forro, teclado)" className={field} />{modelSpecificKinds.includes(looseKind) && <input name="forModel" list="modelos-conocidos" aria-label="Para qué equipo (marca y modelo)" placeholder="Para qué equipo: marca y modelo" className={field} />}<datalist id="modelos-conocidos">{knownModels.map(m => <option key={m} value={m} />)}</datalist><select name="capacity" aria-label="Capacidad" className={field}><option value="">Capacidad desconocida / no aplica</option>{looseCapacities.map(c => <option key={c} value={c}>{capacityLabel(c)}</option>)}</select><select name="generation" aria-label="Generación" className={field}><option value="">Generación desconocida / no aplica</option>{ramGenerationOptions.map(g => <option key={g}>{g}</option>)}</select><select name="format" aria-label="Formato" className={field}><option value="">Formato desconocido / no aplica</option>{[...ramFormatOptions, ...storageFormatOptions].map(f => <option key={f}>{f}</option>)}</select><input name="connector" placeholder="Conector" className={field} /><select name="interface" aria-label="Interfaz" className={field}><option value="">Interfaz desconocida / no aplica</option><option>SATA</option><option>NVMe</option><option>IDE</option><option>SAS</option></select><select name="technology" aria-label="Tecnología de disco suelto" className={field}><option value="">Tecnología desconocida / no aplica</option><option>HDD</option><option>SSD</option></select>{([["voltage","Voltaje V del cargador",chargerVoltageOptions,"V"],["current","Corriente A del cargador",chargerCurrentOptions,"A"],["watts","Potencia W del cargador",chargerWattsOptions,"W"]] as const).map(([name,label,options,unit])=><select key={name} name={name} aria-label={label} className={field}><option value="">{label} (opcional)</option>{options.map(o => <option key={o} value={o}>{o} {unit}</option>)}</select>)}<p className="text-xs text-muted sm:col-span-2">Complete sólo atributos conocidos del tipo elegido. No se infiere compatibilidad de ranuras o conectores incompletos.</p><input name="cost" inputMode="numeric" placeholder="Costo COP de cada una (vacío = desconocido)" className={field} /><input name="quantity" type="number" min={1} max={20} defaultValue={1} aria-label="Cantidad de piezas iguales" className={field} /><p className="text-xs text-muted sm:col-span-2">Cantidad: se registran piezas iguales, cada una con su propio código (deje la etiqueta vacía). «Para qué equipo» solo aparece en batería, pantalla y teclado: escoja el modelo de la lista. La RAM y los discos no van atados a un equipo: se cuentan por sus características (por ejemplo DDR3L 8 GB) y sirven a cualquier equipo compatible. Solo las piezas marcadas «Funcional» cuentan como disponibles.</p><select name="condition" aria-label="Estado repuesto" className={field}><option value="untested">Pendiente de prueba</option><option value="functional">Funcional</option><option value="defective">Defectuoso</option></select><select name="location" aria-label="Ubicación repuesto" required className={field}>{locationOptions}</select><button disabled={busy || !data?.enabled} className={button}>Registrar repuesto</button>{looseNotice && <p role="status" className="text-sm text-emerald-700 sm:col-span-2">{looseNotice}</p>}</form></details>
    </div>
    <div hidden={phase !== "2"} className="space-y-5">
    {!unit && !qr && phase === "2" && <div className={card} onChange={e => e.stopPropagation()}><Fase2Management initialTab={fase2Tab} onTabChange={setFase2Tab} onOpenUnit={selectUnit} /></div>}
    <details className={card}><summary>Memorias USB reutilizables</summary><form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void command("usb", { code: fd.get("code"), content: fd.get("content"), version: fd.get("version"), ...(fd.get("location") ? { locationId: fd.get("location") } : {}), bootModes: [fd.get("uefi") ? "UEFI" : null, fd.get("legacy") ? "Legacy" : null].filter(Boolean), active: true }); }}><input name="code" required placeholder="Código USB" className={field} /><input name="content" required placeholder="Contenido / imagen autorizada" className={field} /><input name="version" placeholder="Versión" className={field} /><select name="location" aria-label="Ubicación USB" className={field}>{locationOptions}</select><label><input type="checkbox" name="uefi" /> UEFI verificado en esta imagen</label><label><input type="checkbox" name="legacy" /> Legacy verificado en esta imagen</label><button disabled={busy || !data?.enabled} className={button}>Guardar herramienta</button></form>{data?.usb.map(t => <p key={t.id}>{t.code} · {t.content} {t.version} · {t.boot_modes.join(" / ")} · {locationName(t.location_id)}</p>)}</details>
    <details className={card}><summary>Configurar controles obligatorios (solo administrador)</summary><p className="text-sm">Agregar o modificar un control obligatorio retira temporalmente las unidades disponibles del taller hasta repetir la validación final.</p><form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); if (window.confirm("Guardar este control y requerir nueva validación de las unidades disponibles?")) void command("check_definition", { code: fd.get("code"), label: fd.get("label"), required: fd.get("required") === "on", active: fd.get("active") === "on" }); }}><input name="code" required pattern="[a-z0-9_]{1,50}" placeholder="Código: bluetooth" className={field} /><input name="label" required placeholder="Nombre visible" className={field} /><label><input type="checkbox" name="required" defaultChecked /> Obligatorio</label><label><input type="checkbox" name="active" defaultChecked /> Activo</label><button disabled={busy || !data?.enabled} className={button}>Guardar control</button></form></details>
    </div>
    <section className="space-y-3"><h2 className="text-lg font-semibold">Unidades y componentes del taller <span className="text-sm font-normal text-slate-500">· toca una para abrirla</span></h2><form className="flex gap-2" onSubmit={e => { e.preventDefault(); dirty.current = false; setSearch(String(new FormData(e.currentTarget).get("search"))); setOffset(0); }}><input name="search" placeholder="Buscar STU o serial" className={field} /><button className={button}>Buscar</button></form><div className="grid gap-2 md:grid-cols-2">{data?.units.map(u => <button key={u.id} onClick={() => selectUnit(u.id)} className="flex flex-col gap-1 rounded-xl border border-border bg-white p-3 text-left shadow-sm hover:border-primary hover:bg-surface"><span className="flex items-center justify-between gap-2"><strong>{u.unit_code}</strong><span className={badge}>{u.asset_kind === "computer" ? "Equipo" : partKindNames[u.asset_kind]}</span></span><span className="text-sm text-slate-600">{phaseLabels[u.workshop_phase ?? ""] ?? (u.component_condition === "functional" ? "Funcional" : u.component_condition === "defective" ? "Defectuoso" : "Pendiente de prueba")} · {locationName(u.location_id)}</span></button>)}</div>{data?.units.length === 0 && <p>No hay unidades en esta página.</p>}<div className="flex gap-2"><button disabled={offset === 0} className={button} onClick={() => setOffset(v => Math.max(0, v - 50))}>Anterior</button><button disabled={(data?.units.length ?? 0) < 50} className={button} onClick={() => setOffset(v => v + 50)}>Siguiente</button></div></section>
  </div>;
}

// Hoja de vida dentro de la ficha: se carga solo al abrirla (no suma consultas al abrir el equipo).
function LifecycleDetails({ unitId }: { unitId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-xl border border-border p-3" onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
    <summary className="cursor-pointer text-sm font-medium">Hoja de vida: quién lo recibió y todo lo que le ha pasado</summary>
    {open && <div className="mt-2"><UnitLifecycle unitId={unitId} /></div>}</details>;
}
