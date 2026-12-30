"use client";

// Configuración final con la que se vende un equipo. Vive en el producto comercial (se define desde la recepción) y cada
// equipo puede personalizarse a pedido del cliente en lo que se puede cambiar: RAM física, disco y batería. El procesador y
// la tarjeta gráfica de un portátil no se cambian. La RAM virtual (memoria virtual de Windows) es solo un dato comercial.
// Sin <form>: este bloque se usa dentro del formulario de recepción.
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { getProductTarget, getUnitTarget, saveTargetConfig, type TargetConfig, type UnitTarget } from "@/app/admin/fase2/actions";
import { groupName } from "@/lib/fase2/types";

const field = "mt-1 block w-full rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const card = "rounded-xl border border-border bg-white p-4 shadow-sm";
export type Draft = { ramPhysicalGb: string; ramVirtualGb: string; storageGb: string; storageType: string; storageInterface: string; batteryRequired: boolean; notes: string };
export const toDraft = (c: Partial<TargetConfig> | null | undefined): Draft => ({ ramPhysicalGb: c?.ramPhysicalGb?.toString() ?? "", ramVirtualGb: c?.ramVirtualGb?.toString() ?? "", storageGb: c?.storageGb?.toString() ?? "",
  storageType: c?.storageType ?? "SSD", storageInterface: c?.storageInterface ?? "", batteryRequired: Boolean(c?.batteryRequired), notes: c?.notes ?? "" });
const num = (v: string) => (v.trim() === "" ? null : Number(v));
export const ifaceLabel: Record<string, string> = { "": "Cualquier conexión compatible", SATA: "SATA 2,5 pulgadas", NVMe: "M.2 NVMe", M2_SATA: "M.2 SATA" };
export const diskText = (gb: number | null | undefined) => (gb == null ? "" : gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);

// Resumen en una línea: «RAM 16 GB (8 físicas + 8 virtuales)»… La virtual solo aparece en el texto comercial.
export function targetSummary(c: Partial<TargetConfig> | null | undefined): string {
  if (!c) return "sin definir";
  const parts = [];
  if (c.ramPhysicalGb != null) parts.push(c.ramVirtualGb ? `RAM ${c.ramPhysicalGb + c.ramVirtualGb} GB (${c.ramPhysicalGb} físicas + ${c.ramVirtualGb} virtuales)` : `RAM ${c.ramPhysicalGb} GB`);
  if (c.storageGb != null) parts.push(`${c.storageType ?? "SSD"} ${diskText(c.storageGb)}${c.storageInterface ? ` ${ifaceLabel[c.storageInterface]}` : ""}`);
  if (c.batteryRequired) parts.push("con batería");
  return parts.join(" · ") || "sin definir";
}

export function Fields({ d, set, label }: { d: Draft; set: (d: Draft) => void; label: string }) {
  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 5);
  return <div className="grid gap-2 sm:grid-cols-3">
    <label className="text-sm font-medium">RAM física (GB)<input aria-label={`${label}: RAM física GB`} inputMode="numeric" placeholder="Ej.: 16" className={field} value={d.ramPhysicalGb} onChange={e => set({ ...d, ramPhysicalGb: digits(e.target.value) })} /></label>
    <label className="text-sm font-medium">RAM virtual (GB, solo comercial)<input aria-label={`${label}: RAM virtual GB`} inputMode="numeric" placeholder="Ej.: 8 (opcional)" className={field} value={d.ramVirtualGb} onChange={e => set({ ...d, ramVirtualGb: digits(e.target.value) })} /></label>
    <label className="text-sm font-medium">Disco (GB)<input aria-label={`${label}: disco GB`} inputMode="numeric" placeholder="Ej.: 512" className={field} value={d.storageGb} onChange={e => set({ ...d, storageGb: digits(e.target.value) })} /></label>
    <label className="text-sm font-medium">Tipo de disco<select aria-label={`${label}: tipo de disco`} className={field} value={d.storageType} onChange={e => set({ ...d, storageType: e.target.value })}><option value="SSD">SSD</option><option value="HDD">HDD</option></select></label>
    <label className="text-sm font-medium">Conexión del disco<select aria-label={`${label}: conexión del disco`} className={field} value={d.storageInterface} onChange={e => set({ ...d, storageInterface: e.target.value })}>{Object.entries(ifaceLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" checked={d.batteryRequired} onChange={e => set({ ...d, batteryRequired: e.target.checked })} /> Debe tener batería funcionando</label>
    <p className="text-xs text-slate-600 sm:col-span-3">La RAM virtual se configura en Windows: aparece en el texto comercial pero no cuenta para ranuras ni compras. Deje vacío lo que no se vaya a cambiar.</p>
  </div>;
}
export const payloadOf = (d: Draft) => ({ ramPhysicalGb: num(d.ramPhysicalGb), ramVirtualGb: num(d.ramVirtualGb), storageGb: num(d.storageGb), storageType: d.storageGb ? (d.storageType as "SSD" | "HDD") : null,
  storageInterface: d.storageGb && d.storageInterface ? (d.storageInterface as "SATA" | "NVMe" | "M2_SATA") : null, batteryRequired: d.batteryRequired });
export const invalid = (d: Draft) => (d.storageGb && Number(d.storageGb) < 16 ? "El disco debe ser de al menos 16 GB." : d.ramPhysicalGb === "0" ? "La RAM física no puede ser 0." : "");

// Recepción y Productos: configuración final del producto comercial.
export function ProductTargetEditor({ productId }: { productId: string }) {
  const [cfg, setCfg] = useState<TargetConfig | null | undefined>(undefined);
  const [d, setD] = useState<Draft>(toDraft(null));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { const r = await callAdminAction(getProductTarget, { productId }); if (r.ok) { setCfg(r.data.config); setD(toDraft(r.data.config)); } else setMsg({ ok: false, text: r.message }); }, [productId]);
  useEffect(() => { void load(); }, [load]);
  const save = async () => {
    const bad = invalid(d); if (bad) { setMsg({ ok: false, text: bad }); return; }
    setBusy(true); setMsg(null);
    const r = await callAdminAction(saveTargetConfig, { payload: { scope: "product" as const, id: productId, version: cfg?.version, ...payloadOf(d), notes: d.notes || undefined }, key: crypto.randomUUID() });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? "Configuración final del producto guardada. El sistema calcula solo las piezas que les faltan a sus equipos." : r.message }); if (r.ok) await load();
  };
  if (cfg === undefined) return <p className="text-sm text-slate-600">Cargando configuración final…</p>;
  // Va dentro del formulario de recepción: Enter no debe confirmar la recepción ni los cambios marcarla como editada.
  return <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50/50 p-3" role="group" aria-label="Configuración final del producto"
    onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} onChange={e => e.stopPropagation()}>
    <p className="text-sm font-semibold">Con lo que se vende este producto: RAM (física y virtual), disco y batería <span className="font-normal text-slate-600">· actual: {targetSummary(cfg)}</span></p>
    <Fields d={d} set={setD} label="Producto" />
    <input aria-label="Producto: notas de la configuración" placeholder="Notas (opcional)" className={field} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} />
    <button type="button" className={btn} disabled={busy} onClick={() => void save()}>Guardar configuración final del producto</button>
    {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}
  </div>;
}

// Ficha del equipo (pasos 2 y 4): qué configuración final aplica, qué le falta y personalización por pedido del cliente.
export function UnitTargetPanel({ unitId, onGoToPlans }: { unitId: string; onGoToPlans?: () => void }) {
  const [t, setT] = useState<UnitTarget | null>(null);
  const [d, setD] = useState<Draft>(toDraft(null));
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await callAdminAction(getUnitTarget, { unitId });
    if (r.ok) { setT(r.data); setD(toDraft(r.data.override?.active ? r.data.override : r.data.product)); } else setMsg({ ok: false, text: r.message });
  }, [unitId]);
  useEffect(() => { void load(); }, [load]);
  if (!t) return msg ? <p className="text-sm text-red-700">{msg.text}</p> : null;
  const run = async (scope: "unit" | "unit_clear") => {
    if (reason.trim().length < 3) { setMsg({ ok: false, text: "Escriba el motivo (ej.: pedido del cliente)." }); return; }
    const bad = scope === "unit" ? invalid(d) : ""; if (bad) { setMsg({ ok: false, text: bad }); return; }
    setBusy(true); setMsg(null);
    const r = await callAdminAction(saveTargetConfig, { payload: { scope: scope as "unit" | "unit_clear", id: unitId, version: t.override?.version, reason, ...(scope === "unit" ? payloadOf(d) : {}) }, key: crypto.randomUUID() });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? (scope === "unit" ? "Personalización guardada." : "Volvió a la configuración del producto.") : r.message }); if (r.ok) { setReason(""); await load(); }
  };
  const e = t.effective, res = t.result;
  const current = e.source === "unit" ? t.override : e.source === "product" ? t.product : null;
  return <details className={card} open>
    <summary className="cursor-pointer font-semibold">Configuración final de este equipo {e.source == null && <span className="text-xs font-normal text-amber-800">· sin definir</span>}</summary>
    <div className="mt-2 space-y-2 text-sm">
      {e.source === "plan" ? <p>Este equipo está en el plan manual <strong>{e.planName}</strong> (objetivo «{e.targetName}»): el plan manda sobre la configuración del producto.{onGoToPlans && <button type="button" className="ml-2 underline" onClick={onGoToPlans}>Ver planes</button>}</p>
        : <p>{e.source === "unit" ? <>Personalizada para este equipo ({e.reason}): </> : e.source === "product" ? <>Del producto <strong>{t.productTitle}</strong>: </> : null}
          <strong>{e.source ? targetSummary(current) : t.productId ? "el producto no tiene configuración final; defínala en la recepción o aquí abajo como personalización." : "el equipo no tiene producto comercial asociado."}</strong></p>}
      {res && <div className="rounded-lg bg-surface p-2">
        {res.needs.length === 0 && res.blocked.length === 0 && res.remove.length === 0 ? <p className="text-emerald-700">Ya cumple la configuración final: no le falta ninguna pieza.</p> : <>
          {res.needs.length > 0 && <p><span className="font-medium">Le falta instalar:</span> {res.needs.map(n => `${groupName(n.groupKey)}${n.compatibilityPending ? " (verificar compatibilidad en la ficha técnica)" : ""}`).join(" · ")}</p>}
          {res.remove.length > 0 && <p><span className="font-medium">Se retira:</span> {res.remove.map(r => `${r.code} (${r.gb} GB)`).join(" · ")}</p>}
          {res.blocked.map(b => <p key={b.code} className="font-medium text-red-700">No se puede: {b.detail}</p>)}</>}
      </div>}
      <details><summary className="cursor-pointer font-medium">Personalizar para este equipo (pedido del cliente)</summary>
        <div className="mt-2 space-y-2">
          <p className="text-xs text-slate-600">Solo se personaliza lo que se puede cambiar: RAM, disco y batería. El procesador y la tarjeta gráfica de un portátil no se cambian.</p>
          <Fields d={d} set={setD} label="Equipo" />
          <input aria-label="Motivo de la personalización" placeholder="Motivo (ej.: el cliente pide 24 GB y 1 TB)" className={field} value={reason} onChange={ev => setReason(ev.target.value)} />
          <div className="flex flex-wrap gap-2"><button type="button" className={btn} disabled={busy} onClick={() => void run("unit")}>Guardar personalización</button>
            {t.override?.active && <button type="button" className={btn} disabled={busy} onClick={() => void run("unit_clear")}>Volver a la configuración del producto</button>}</div>
        </div></details>
      {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-emerald-700" : "text-red-700"}>{msg.text}</p>}
    </div>
  </details>;
}
