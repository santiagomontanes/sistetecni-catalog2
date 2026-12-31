"use client";
import { useState } from "react";
import Pick from "@/components/workshop/Pick";
import type { PartKind } from "@/lib/workshop/partKinds";
import { partKindNames, descriptiveKinds } from "@/lib/workshop/partKinds";
import { parseQr } from "@/lib/workshop/validation";
import { capacityLabel, chargerCurrentOptions, chargerVoltageOptions, chargerWattsOptions, installationOptions, storageInstallationOptions, partConditionOptions, ramCapacityOptions, ramFormatOptions, ramGenerationOptions, ramSpeedOptions, storageCapacityOptions, storageFormatOptions, storageInterfaceOptions, storageTechnologyOptions } from "@/lib/workshop/presets";

export interface Part {
  _k: number; kind: PartKind; notes?: string; capacityGb?: number | null; generation?: "DDR2" | "DDR3" | "DDR3L" | "DDR4" | "DDR5"; formFactor?: string;
  technology?: "HDD" | "SSD"; interface?: "SATA" | "NVMe" | "IDE" | "SAS" | "unknown"; connector?: string; voltage?: number | null; current?: number | null; watts?: number | null;
  brand?: string; reference?: string; serial?: string; speedMhz?: number | null;
  installation?: "removable" | "soldered" | "integrated" | "unknown"; batteryMount?: "internal" | "external"; condition?: "untested" | "functional" | "defective"; action?: "keep" | "remove"; qrCode?: string; locationId?: string;
  // Retiro ya confirmado mientras la recepción seguía en borrador: la pieza existe en inventario con este código.
  componentId?: string; registeredCode?: string;
}
const small = "rounded-lg border border-border bg-white p-2";
const fixed = (p: Part) => p.installation === "soldered" || p.installation === "integrated";
// RAM soldada: no se despieza, así que solo se registra su capacidad y, si se quiere, una observación.
const solderedRam = (p: Part) => p.kind === "ram" && p.installation === "soldered";
// Disco soldado o integrado: siempre SSD, solo capacidad (como la RAM soldada).
const fixedDisk = (p: Part) => p.kind === "storage" && (p.installation === "soldered" || p.installation === "integrated");
const SOLDERED_CLEAR: Partial<Part> = { generation: undefined, speedMhz: undefined, formFactor: undefined, brand: undefined, reference: undefined, serial: undefined, condition: undefined, action: "keep", qrCode: undefined, locationId: undefined };

// Una pieza física. «Conservar» es lo predeterminado: registrarla no la retira. Retirar pide (opcional) la etiqueta impresa y su ubicación.
export function PartRow({ part, index, locations, onChange, onRemoveRow, onRegister }: { part: Part; index: number; locations: { id: string; path: string; allowed?: string[] | null }[]; onChange: (c: Partial<Part>) => void; onRemoveRow: () => void; onRegister?: () => void }) {
  const removing = part.action === "remove";
  if (part.componentId) return <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm">
    <span className="rounded-full bg-emerald-600/10 px-2.5 py-0.5 font-semibold text-emerald-800">{partKindNames[part.kind]} #{index + 1}</span>
    <span>Retiro ya registrado como <strong>{part.registeredCode}</strong> · {locations.find(l => l.id === part.locationId)?.path ?? "ubicación pendiente"}. Se enlaza a este equipo al confirmar la recepción.</span>
  </div>;
  return <div className={`space-y-2 rounded-lg border p-3 ${removing ? "border-amber-300 bg-amber-50/60" : "border-border bg-white"}`}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-sm font-semibold text-primary">{partKindNames[part.kind]} #{index + 1}</span>
      {solderedRam(part) && <>
        <Pick label="Capacidad GB" className={`${small} ${part.capacityGb ? "" : "border-amber-500"}`} value={part.capacityGb} options={ramCapacityOptions} empty="Elija la capacidad (obligatoria)…" show={o => `${o} GB`} onPick={v => onChange({ capacityGb: v ? Number(v) : null })} />
        <input aria-label="Observación de la RAM soldada" className={`w-64 ${small}`} maxLength={500} placeholder="Observación (opcional; la capacidad va en «Capacidad GB»)" defaultValue={part.notes ?? ""} onChange={e => onChange({ notes: e.target.value })} /></>}
      {part.kind === "ram" && !solderedRam(part) && <>
        <Pick label="Capacidad GB" className={small} value={part.capacityGb} options={ramCapacityOptions} empty="Capacidad desconocida" show={o => `${o} GB`} onPick={v => onChange({ capacityGb: v ? Number(v) : null })} />
        <Pick label="Generación RAM" className={small} value={part.generation} options={ramGenerationOptions} empty="DDR desconocida" onPick={v => onChange({ generation: (v || undefined) as Part["generation"] })} />
        <Pick label="Velocidad RAM" className={small} value={part.speedMhz} options={ramSpeedOptions} empty="Velocidad desconocida" show={o => `${o} MHz`} onPick={v => onChange({ speedMhz: v ? Number(v) : null })} />
        <Pick label="Formato" className={small} value={part.formFactor} options={ramFormatOptions} empty="Formato desconocido" onPick={v => onChange({ formFactor: v })} /></>}
      {fixedDisk(part) && <>
        <Pick label="Capacidad disco" className={`${small} ${part.capacityGb ? "" : "border-amber-500"}`} value={part.capacityGb} options={storageCapacityOptions} empty="Elija la capacidad (obligatoria)…" show={o => capacityLabel(Number(o))} onPick={v => onChange({ capacityGb: v ? Number(v) : null })} />
        <span className="text-sm text-slate-600">SSD soldado / integrado</span></>}
      {part.kind === "storage" && !fixedDisk(part) && <>
        <Pick label="Tecnología disco" className={small} value={part.technology} options={storageTechnologyOptions} empty="Tecnología desconocida" onPick={v => onChange({ technology: (v || undefined) as Part["technology"] })} />
        <Pick label="Capacidad disco" className={small} value={part.capacityGb} options={storageCapacityOptions} empty="Capacidad desconocida" show={o => capacityLabel(Number(o))} onPick={v => onChange({ capacityGb: v ? Number(v) : null })} />
        <Pick label="Interfaz disco" className={small} value={part.interface} options={storageInterfaceOptions} empty="Interfaz desconocida" onPick={v => onChange({ interface: (v || undefined) as Part["interface"] })} />
        <Pick label="Formato" className={small} value={part.formFactor} options={storageFormatOptions} empty="Formato desconocido" onPick={v => onChange({ formFactor: v })} />
        {part.formFactor === "M.2" && !part.interface && <span className="text-xs text-amber-800">M.2 puede ser SATA o NVMe: indique la interfaz si la conoce.</span>}</>}
      {part.kind === "charger" && <>
        <Pick label="Voltaje (V)" className={small} value={part.voltage} options={chargerVoltageOptions} empty="Voltaje desconocido" show={o => `${o} V`} onPick={v => onChange({ voltage: v ? Number(v) : null })} />
        <Pick label="Corriente (A)" className={small} value={part.current} options={chargerCurrentOptions} empty="Corriente desconocida" show={o => `${o} A`} onPick={v => onChange({ current: v ? Number(v) : null })} />
        <Pick label="Potencia (W)" className={small} value={part.watts} options={chargerWattsOptions} empty="Potencia desconocida" show={o => `${o} W`} onPick={v => onChange({ watts: v ? Number(v) : null })} /></>}
      {descriptiveKinds.includes(part.kind) && <input aria-label="Descripción" className={`w-64 ${small}`} placeholder="Opcional: ej. batería 6 celdas" defaultValue={part.notes ?? ""} onChange={e => onChange({ notes: e.target.value })} />}
      <button type="button" className="ml-auto rounded-lg px-2 py-1 text-sm text-red-700 hover:bg-red-50" onClick={onRemoveRow}>Quitar fila</button>
    </div>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {part.kind === "battery" ? <select aria-label="Tipo de batería" className={small} value={part.batteryMount ?? ""} onChange={e => { const v = e.target.value as "" | "internal" | "external"; onChange({ batteryMount: v || undefined, installation: v ? "removable" : "unknown" }); }}>
        <option value="">Tipo sin identificar</option><option value="external">Extraíble</option><option value="internal">Interna</option></select>
      : <select aria-label="Instalación" className={small} value={part.installation ?? "unknown"} onChange={e => { const installation = e.target.value as Part["installation"]; onChange({ installation, ...(part.kind === "ram" && installation === "soldered" ? SOLDERED_CLEAR
          : part.kind === "storage" && installation === "integrated" ? { technology: "SSD", interface: undefined, formFactor: undefined, action: "keep", qrCode: undefined, locationId: undefined }
          : installation === "soldered" || installation === "integrated" ? { action: "keep", qrCode: undefined, locationId: undefined } : {}) }); }}>
        {(part.kind === "storage" ? storageInstallationOptions : installationOptions).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        {part.kind === "storage" && part.installation === "soldered" && <option value="soldered">Soldado / integrado</option>}</select>}
      {solderedRam(part) ? <span className="text-slate-600">Soldada: queda en el equipo; no se retira ni se despieza.</span> : <>
      <select aria-label="Estado de la pieza" className={small} value={part.condition ?? "untested"} onChange={e => onChange({ condition: e.target.value as Part["condition"] })}>
        {partConditionOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      <OptionalFields part={part} onChange={onChange} />
      <fieldset className="flex items-center gap-3 rounded-lg border border-border bg-white px-2 py-1"><legend className="sr-only">Acción</legend>
        <label className="flex items-center gap-1"><input type="radio" name={`accion-${part._k}`} checked={!removing} onChange={() => onChange({ action: "keep", qrCode: undefined, locationId: undefined })} />Conservar instalada</label>
        <label className={`flex items-center gap-1 ${fixed(part) ? "text-slate-400" : ""}`} title={fixed(part) ? "Soldada o integrada: no se retira" : undefined}><input type="radio" name={`accion-${part._k}`} checked={removing} disabled={fixed(part)} onChange={() => onChange({ action: "remove" })} />Retirar</label>
      </fieldset></>}
    </div>
    {removing && <div className="flex flex-wrap items-end gap-2 text-sm">
      <label>Etiqueta QR de la pieza (opcional)<input aria-label="Etiqueta de la pieza retirada" className={`block w-44 ${small}`} placeholder="Escanee o escriba" defaultValue={part.qrCode ?? ""} onBlur={e => { const code = e.target.value.trim() ? parseQr(e.target.value) : null; e.target.value = code ?? e.target.value; onChange({ qrCode: code ?? undefined }); }} /></label>
      <label>Dónde queda<select aria-label="Ubicación de la pieza retirada" className={`block ${small}`} value={part.locationId ?? ""} onChange={e => onChange({ locationId: e.target.value || undefined })}>
        <option value="">Ubicación pendiente</option>{locations.filter(l => !l.allowed || l.allowed.includes(part.kind)).map(l => <option key={l.id} value={l.id}>{l.path}</option>)}</select></label>
      {onRegister && <button type="button" className="rounded-lg border border-amber-500 bg-white px-3 py-2 font-medium text-amber-900 hover:bg-amber-100" onClick={onRegister}>Ya la saqué: registrar ahora</button>}
      <span className="text-xs text-slate-600">Sin etiqueta se le asigna un código nuevo de su tipo. Queda «{partConditionOptions.find(o => o.value === (part.condition ?? "untested"))?.label}» y solo se instala en otro equipo si funciona.</span>
    </div>}
  </div>;
}

// Para enviar: sin campos vacíos ni datos de retiro en piezas conservadas.
export function cleanPart(part: Part): Record<string, unknown> {
  const { _k, registeredCode, ...rest } = part; void _k; void registeredCode;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== "" && v !== null) out[k] = typeof v === "string" ? v.trim() : v;
  for (const k of ["capacityGb", "voltage", "current", "watts", "speedMhz"] as const) if (part[k] === null) out[k] = null;
  if (part.action !== "remove") { delete out.qrCode; delete out.locationId; delete out.componentId; out.action = "keep"; }
  // Ya registrada: el servidor la enlaza por su id; su etiqueta y ubicación ya quedaron guardadas.
  if (part.componentId) { delete out.qrCode; delete out.locationId; }
  return out;
}

// Marca, referencia y serial son opcionales por separado: se marca la casilla del dato que se quiere anotar y aparece su campo.
// Desmarcarla oculta el campo y borra lo escrito.
const optionalFields = [["brand", "Marca", "w-32"], ["reference", "Referencia", "w-40"], ["serial", "Serial", "w-40"]] as const;
function OptionalFields({ part, onChange }: { part: Part; onChange: (c: Partial<Part>) => void }) {
  const [shown, setShown] = useState<Record<string, boolean>>(() => Object.fromEntries(optionalFields.map(([k]) => [k, !!part[k]])));
  return <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 sm:w-auto">
    {optionalFields.map(([k, label, width]) => <span key={k} className="flex items-center gap-2">
      <label className="flex items-center gap-1"><input type="checkbox" aria-label={`Anotar ${label.toLowerCase()}`} checked={!!shown[k]} onChange={e => { setShown(v => ({ ...v, [k]: e.target.checked })); if (!e.target.checked) onChange({ [k]: undefined } as Partial<Part>); }} />{label}</label>
      {shown[k] && <input aria-label={`${label} de la pieza`} className={`${width} ${small}`} placeholder={label} maxLength={k === "brand" ? 60 : k === "reference" ? 80 : 120} defaultValue={part[k] ?? ""} onChange={e => onChange({ [k]: e.target.value } as Partial<Part>)} />}
    </span>)}
  </div>;
}
