"use client";
import { useEffect, useMemo, useState } from "react";
import { DEFAULT_SHEET, PAPERS, SHEET_PRESETS, placeLabels, planSheets, sheetCellFit, sheetGeometry, type SheetTemplate } from "@/lib/workshop/sheetTemplate";

const STORE = "sistetecni.taller.hojaAdhesiva";
const field = "block w-24 rounded border px-2 py-1.5";
export interface SheetChoice { template: SheetTemplate; used: number[]; guides: boolean }

// La plantilla se recuerda en este navegador (cada estación tiene su papel). Si no hay almacenamiento, se usa la carta de 30.
export function loadSheetTemplate(): SheetTemplate {
  try {
    const raw = window.localStorage.getItem(STORE);
    const t = raw ? (JSON.parse(raw) as SheetTemplate) : null;
    if (t && sheetGeometry(t).ok) return t;
  } catch { /* sin almacenamiento: plantilla por defecto */ }
  return DEFAULT_SHEET;
}

const numbers: [keyof SheetTemplate, string, number][] = [
  ["cols", "Columnas", 1], ["rows", "Filas", 1], ["labelWcm", "Ancho etiqueta (cm)", 0.01], ["labelHcm", "Alto etiqueta (cm)", 0.01],
  ["marginTopCm", "Margen superior (cm)", 0.01], ["marginLeftCm", "Margen izquierdo (cm)", 0.01], ["gapXcm", "Separación horizontal (cm)", 0.01], ["gapYcm", "Separación vertical (cm)", 0.01],
];

export default function SheetPicker({ value, onChange, labels }: { value: SheetChoice; onChange: (v: SheetChoice) => void; labels: number }) {
  const { template: t, used } = value;
  const [reuse, setReuse] = useState(used.length > 0);
  const geo = useMemo(() => sheetGeometry(t), [t]);
  const fit = useMemo(() => sheetCellFit(t), [t]);
  const perSheet = geo.ok ? geo.perSheet : 0;
  const plan = geo.ok ? planSheets(labels, perSheet, used) : null;
  const filled = useMemo(() => (geo.ok ? new Set(placeLabels(Math.min(labels, perSheet), perSheet, used).filter(p => p.sheet === 0).map(p => p.cell)) : new Set<number>()), [geo.ok, labels, perSheet, used]);
  useEffect(() => { if (geo.ok) try { window.localStorage.setItem(STORE, JSON.stringify(t)); } catch { /* opcional */ } }, [geo.ok, t]);

  const set = (over: Partial<SheetTemplate>) => onChange({ ...value, template: { ...t, ...over }, used: [] });
  const toggle = (i: number) => onChange({ ...value, used: used.includes(i) ? used.filter(x => x !== i) : [...used, i].sort((a, b) => a - b) });
  const scale = geo.ok ? 300 / t.paperWcm : 1;

  return <div className="space-y-3 rounded border bg-white p-3">
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm">Hoja adhesiva<select className="block rounded border px-2 py-1.5" value={SHEET_PRESETS.find(p => JSON.stringify(p.template) === JSON.stringify(t))?.id ?? "custom"} onChange={e => { const p = SHEET_PRESETS.find(x => x.id === e.target.value); if (p) onChange({ ...value, template: p.template, used: [] }); }}>
        {SHEET_PRESETS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}<option value="custom">Personalizada (medidas abajo)</option></select></label>
      <label className="text-sm">Papel<select className="block rounded border px-2 py-1.5" value={t.paper} onChange={e => { const id = e.target.value as SheetTemplate["paper"]; set(id === "custom" ? { paper: id } : { paper: id, paperWcm: PAPERS[id].w, paperHcm: PAPERS[id].h }); }}>
        <option value="letter">Carta (21,59 × 27,94 cm)</option><option value="a4">A4 (21 × 29,7 cm)</option><option value="custom">Otro tamaño</option></select></label>
      {t.paper === "custom" && <>
        <label className="text-sm">Ancho papel (cm)<input type="number" step={0.01} className={field} value={t.paperWcm} onChange={e => set({ paperWcm: Number(e.target.value) })} /></label>
        <label className="text-sm">Alto papel (cm)<input type="number" step={0.01} className={field} value={t.paperHcm} onChange={e => set({ paperHcm: Number(e.target.value) })} /></label></>}
    </div>
    <details><summary className="cursor-pointer text-sm font-medium">Medidas de la cuadrícula</summary>
      <div className="mt-2 flex flex-wrap gap-3">{numbers.map(([k, label, step]) => <label key={k} className="text-sm">{label}<input type="number" min={0} step={step} className={field} value={t[k] as number} onChange={e => set({ [k]: Number(e.target.value) } as Partial<SheetTemplate>)} /></label>)}</div>
      <p className="mt-1 text-xs text-slate-600">Mida su hoja con regla: márgenes desde el borde del papel hasta la primera etiqueta; separación = espacio entre etiquetas vecinas.</p>
    </details>
    {!geo.ok && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-800">{geo.message}</p>}
    {geo.ok && !fit.ok && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-800">{fit.message}</p>}
    {geo.ok && <>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={reuse} onChange={e => { setReuse(e.target.checked); if (!e.target.checked) onChange({ ...value, used: [] }); }} />Voy a usar una hoja ya empezada (marcar las etiquetas que ya se despegaron)</label>
      <div className="flex flex-wrap items-start gap-4">
        <div role="group" aria-label="Primera hoja: toque las celdas ya usadas" className="relative shrink-0 border bg-slate-50 shadow-inner" style={{ width: t.paperWcm * scale, height: t.paperHcm * scale }}>
          {geo.cells.map(c => {
            const isUsed = used.includes(c.index), willPrint = filled.has(c.index);
            return <button key={c.index} type="button" disabled={!reuse} onClick={() => toggle(c.index)} aria-pressed={isUsed} aria-label={`Fila ${c.row + 1}, columna ${c.col + 1}${isUsed ? ", usada" : willPrint ? ", se imprime" : ", libre"}`}
              className={`absolute rounded-[2px] border text-[9px] leading-none ${isUsed ? "border-slate-400 bg-slate-300 line-through" : willPrint ? "border-primary bg-primary/20" : "border-slate-300 bg-white"} ${reuse ? "cursor-pointer hover:ring-2 hover:ring-primary/40" : ""}`}
              style={{ left: c.xCm * scale, top: c.yCm * scale, width: c.wCm * scale, height: c.hCm * scale }}>{isUsed ? "×" : ""}</button>;
          })}
        </div>
        <div className="space-y-1 text-sm">
          <p><span className="inline-block h-3 w-3 border border-primary bg-primary/20 align-middle" /> se imprime · <span className="inline-block h-3 w-3 border border-slate-400 bg-slate-300 align-middle" /> ya usada · <span className="inline-block h-3 w-3 border border-slate-300 bg-white align-middle" /> queda libre</p>
          <p><strong>{perSheet}</strong> etiquetas por hoja{used.length ? <> · <strong>{plan!.freeOnFirst}</strong> libres en la hoja empezada</> : null}.</p>
          {plan && labels > 0 && <p>Total <strong>{labels}</strong> etiquetas → <strong>{plan.sheets}</strong> {plan.sheets === 1 ? "hoja" : "hojas"}; sobran <strong>{plan.leftoverOnLast}</strong> espacios en la última.</p>}
          {fit.ok && <p className="text-slate-600">QR de {fit.qrCm.toFixed(1)} cm {fit.layout === "strip" ? "con el código al lado" : "con el código debajo"}; el tipo de elemento se agrega si cabe.</p>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={value.guides} onChange={e => onChange({ ...value, guides: e.target.checked })} />Dibujar bordes guía (para probar en papel común)</label>
        </div>
      </div>
    </>}
  </div>;
}
