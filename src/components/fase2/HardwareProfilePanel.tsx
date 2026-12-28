"use client";

// Ficha técnica del equipo: ranuras de RAM y conexiones de almacenamiento. Todo es opcional (vacío = desconocido).
// La referencia del mismo modelo se ofrece como sugerencia: solo rellena el formulario; guardar sigue siendo decisión del técnico.
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { getHardwareProfile, retireHardwareReference, saveHardwareProfile, type HardwareProfile } from "@/app/admin/fase2/actions";

const field = "rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const ramTechs = ["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5", "LPDDR3", "LPDDR4", "LPDDR4X", "LPDDR5"];
export const portLabels: Record<string, string> = { sata25: "SATA 2,5 pulgadas", m2_sata: "M.2 solo SATA", m2_nvme: "M.2 NVMe", m2_sata_nvme: "M.2 SATA o NVMe", msata: "mSATA", unknown: "Conexión sin identificar", integrated: "Integrado (soldado)" };
const verification: Record<string, string> = { unknown: "Sin verificar", suggested: "Sugerido (por revisar)", verified: "Verificado en este equipo" };
type Port = { type: string; size?: string };
type Form = { ramTech: string; ramSolderedGb: string; ramSlots: string; ramMaxPerSlotGb: string; ramMaxTotalGb: string; ramRestrictions: string; ramVerification: string;
  storagePorts: Port[]; storageIntegrated: boolean; storageRestrictions: string; storageVerification: string; notes: string; variant: string };
const empty: Form = { ramTech: "", ramSolderedGb: "", ramSlots: "", ramMaxPerSlotGb: "", ramMaxTotalGb: "", ramRestrictions: "", ramVerification: "unknown", storagePorts: [], storageIntegrated: false, storageRestrictions: "", storageVerification: "unknown", notes: "", variant: "" };
const str = (v: unknown) => (v == null ? "" : String(v));

// Clave «marca|modelo|variante» → «marca · modelo · variante» para mostrarla.
export const modelKeyLabel = (k: string | null | undefined) => (k ?? "").split("|").filter(Boolean).join(" · ") || "sin marca y modelo";

export default function HardwareProfilePanel({ unitId, isAdmin = false }: { unitId: string; isAdmin?: boolean }) {
  const [data, setData] = useState<HardwareProfile | null>(null);
  const [f, setF] = useState<Form>(empty);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fromData = (d: Record<string, unknown> | null): Form => d ? { ramTech: str(d.ram_tech ?? d.ramTech), ramSolderedGb: str(d.ram_soldered_gb ?? d.ramSolderedGb), ramSlots: str(d.ram_slots ?? d.ramSlots),
    ramMaxPerSlotGb: str(d.ram_max_per_slot_gb ?? d.ramMaxPerSlotGb), ramMaxTotalGb: str(d.ram_max_total_gb ?? d.ramMaxTotalGb), ramRestrictions: str(d.ram_restrictions ?? d.ramRestrictions),
    ramVerification: str(d.ram_verification ?? "unknown") || "unknown", storagePorts: ((d.storage_ports ?? d.storagePorts) as Port[] | undefined) ?? [], storageIntegrated: Boolean(d.storage_integrated ?? d.storageIntegrated),
    storageRestrictions: str(d.storage_restrictions ?? d.storageRestrictions), storageVerification: str(d.storage_verification ?? "unknown") || "unknown", notes: str(d.notes), variant: str(d.variant) } : empty;
  const load = useCallback(async () => { const r = await callAdminAction(getHardwareProfile, { unitId }); if (r.ok) { setData(r.data); setF(fromData(r.data.profile)); } }, [unitId]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return null;
  const set = (k: keyof Form, v: unknown) => setF({ ...f, [k]: v } as Form);
  const save = async (publish: boolean) => {
    setBusy(true); setMsg(null);
    const r = await callAdminAction(saveHardwareProfile, { payload: { unitId, version: data.profile?.row_version, ...f, publishReference: publish, reason: publish ? "Publicar referencia del modelo" : undefined }, key: crypto.randomUUID() });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? (publish ? "Ficha guardada y compartida como referencia del modelo." : "Ficha técnica guardada.") : r.message }); if (r.ok) await load();
  };
  const retire = async () => {
    const s = data.suggestion; if (!s) return;
    const reason = window.prompt(`¿Por qué retira la referencia «${modelKeyLabel(s.modelKey)}»? Dejará de sugerirse; ninguna ficha de equipo cambia.`);
    if (!reason || reason.trim().length < 3) { if (reason !== null) setMsg({ ok: false, text: "Escriba el motivo (mínimo 3 caracteres)." }); return; }
    setBusy(true); const r = await callAdminAction(retireHardwareReference, { modelKey: s.modelKey, reason, key: crypto.randomUUID() }); setBusy(false);
    setMsg({ ok: r.ok, text: r.ok ? "Referencia retirada. Ya no se sugiere." : r.message }); if (r.ok) await load();
  };
  const d = data.derived;
  return <details className="rounded-xl border border-border bg-white p-4 shadow-sm">
    <summary className="cursor-pointer font-semibold">Ficha técnica: ranuras de RAM y conexiones de almacenamiento {f.ramSlots === "" && f.storagePorts.length === 0 ? <span className="text-xs font-normal text-amber-800">· sin registrar (compatibilidad por verificar)</span> : null}</summary>
    <p className="mt-2 text-sm text-muted">Todo es opcional: deje vacío lo que no sepa. El planificador usa esta ficha para no recomendar compras incompatibles.</p>
    {data.suggestion && <div className="mt-2 rounded-lg bg-sky-50 p-2 text-sm">Hay una referencia verificada del modelo ({data.suggestion.fromUnit ?? "otro equipo"}, {data.suggestion.verifiedBy}).
      <button type="button" className={`${btn} ml-2`} onClick={() => { const s = fromData(data.suggestion!.data); setF({ ...s, ramVerification: s.ramTech || s.ramSlots ? "suggested" : f.ramVerification, storageVerification: s.storagePorts.length ? "suggested" : f.storageVerification, notes: f.notes, variant: f.variant }); }}>Usar como sugerencia</button>
      {isAdmin && <button type="button" className={`${btn} ml-2`} disabled={busy} onClick={() => void retire()}>Retirar referencia</button>}
      <span className="ml-2 text-xs text-muted">Revise en el equipo antes de marcar «verificado».</span></div>}
    <fieldset className="mt-3 grid gap-2 sm:grid-cols-4"><legend className="text-sm font-semibold">Memoria RAM</legend>
      <select aria-label="Tecnología de RAM compatible" className={field} value={f.ramTech} onChange={e => set("ramTech", e.target.value)}><option value="">Tecnología desconocida</option>{ramTechs.map(t => <option key={t}>{t}</option>)}</select>
      <input aria-label="RAM soldada GB" inputMode="numeric" placeholder={`Soldada GB (recepción: ${d.ramSolderedGb})`} className={field} value={f.ramSolderedGb} onChange={e => set("ramSolderedGb", e.target.value.replace(/[^\d.]/g, ""))} />
      <input aria-label="Ranuras extraíbles" inputMode="numeric" placeholder="Ranuras extraíbles" className={field} value={f.ramSlots} onChange={e => set("ramSlots", e.target.value.replace(/\D/g, ""))} />
      <input aria-label="Máximo por ranura GB" inputMode="numeric" placeholder="Máx. por ranura GB" className={field} value={f.ramMaxPerSlotGb} onChange={e => set("ramMaxPerSlotGb", e.target.value.replace(/\D/g, ""))} />
      <input aria-label="Máximo total de RAM GB" inputMode="numeric" placeholder="Máx. total GB" className={field} value={f.ramMaxTotalGb} onChange={e => set("ramMaxTotalGb", e.target.value.replace(/\D/g, ""))} />
      <input aria-label="Restricciones de RAM" placeholder="Restricciones conocidas" className={`${field} sm:col-span-2`} value={f.ramRestrictions} onChange={e => set("ramRestrictions", e.target.value)} />
      <select aria-label="Verificación de RAM" className={field} value={f.ramVerification} onChange={e => set("ramVerification", e.target.value)}>{Object.entries(verification).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <p className="text-xs text-muted sm:col-span-4">Instalados ahora: {d.ramModules.map(m => `${m.code} (${m.gb} GB)`).join(", ") || "ninguno extraíble"} · ranuras ocupadas {d.ramSlotsOccupied}{d.ramSlotsAvailable != null ? ` · disponibles ${d.ramSlotsAvailable}` : ""}</p>
    </fieldset>
    <fieldset className="mt-3 space-y-2"><legend className="text-sm font-semibold">Almacenamiento</legend>
      {f.storagePorts.map((p, i) => <div key={i} className="flex flex-wrap gap-2">
        <select aria-label={`Conexión ${i + 1}`} className={field} value={p.type} onChange={e => set("storagePorts", f.storagePorts.map((x, j) => j === i ? { ...x, type: e.target.value } : x))}>{Object.entries(portLabels).filter(([k]) => k !== "integrated").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input aria-label={`Tamaño de la conexión ${i + 1}`} placeholder="Tamaño (2280, 2242, 7 mm…)" className={field} value={p.size ?? ""} onChange={e => set("storagePorts", f.storagePorts.map((x, j) => j === i ? { ...x, size: e.target.value } : x))} />
        <button type="button" className={btn} onClick={() => set("storagePorts", f.storagePorts.filter((_, j) => j !== i))}>Quitar</button></div>)}
      <div className="flex flex-wrap items-center gap-2"><button type="button" className={btn} onClick={() => set("storagePorts", [...f.storagePorts, { type: "unknown" }])}>Agregar conexión</button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.storageIntegrated} onChange={e => set("storageIntegrated", e.target.checked)} /> Tiene almacenamiento integrado (eMMC soldado)</label></div>
      <div className="grid gap-2 sm:grid-cols-3"><input aria-label="Restricciones de almacenamiento" placeholder="Restricciones (ej.: M.2 sin NVMe)" className={`${field} sm:col-span-2`} value={f.storageRestrictions} onChange={e => set("storageRestrictions", e.target.value)} />
        <select aria-label="Verificación de almacenamiento" className={field} value={f.storageVerification} onChange={e => set("storageVerification", e.target.value)}>{Object.entries(verification).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <p className="text-xs text-muted">Ocupadas ahora: {d.storageOccupied.map(s => `${s.code} en ${portLabels[s.port] ?? s.port} (${s.gb ?? "?"} GB)`).join(", ") || "ninguna"}. Que un equipo tenga M.2 no significa que admita NVMe.</p>
    </fieldset>
    <div className="mt-3 grid gap-2 sm:grid-cols-3"><input aria-label="Variante del modelo" placeholder="Variante (ej.: i5 8.ª gen, sin GPU)" className={field} value={f.variant} onChange={e => set("variant", e.target.value)} />
      <input aria-label="Observaciones técnicas" placeholder="Observaciones" className={`${field} sm:col-span-2`} value={f.notes} onChange={e => set("notes", e.target.value)} />
      <p className="text-xs text-muted sm:col-span-3">La variante solo hace falta si el mismo modelo viene en versiones distintas por dentro. Referencia del modelo: <strong>{modelKeyLabel(data.modelKey)}</strong> (marca y modelo salen de la recepción).</p></div>
    <div className="mt-3 flex flex-wrap gap-2"><button type="button" className={btn} disabled={busy} onClick={() => void save(false)}>Guardar ficha</button>
      <button type="button" className={btn} disabled={busy} onClick={() => void save(true)}>Guardar y compartir como referencia del modelo</button></div>
    {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
  </details>;
}
