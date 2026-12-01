"use client";
import { useMemo, useState } from "react";
import type { CpuEntry } from "@/lib/workshop/types";

// Valor que viaja en la instantánea. El servidor vuelve a tomar los datos del catálogo, así que nunca se guarda una combinación inválida.
export type CpuValue = { status: "identified"; catalogId: string } | { status: "partial"; manufacturer: string; family?: string; generation?: number } | { status: "pending" };
const select = "mt-1 block w-full rounded-lg border border-border bg-white px-3 py-2";

export function cpuLabel(v: CpuValue | undefined, catalog: CpuEntry[]): string {
  if (!v || v.status === "pending") return "Pendiente de identificar";
  if (v.status === "identified") { const c = catalog.find(x => x.id === v.catalogId); return c ? `${c.manufacturer} ${c.family} ${c.model}${c.generation ? ` (${c.generation}.ª gen)` : ""}` : "Identificado"; }
  return `${v.manufacturer}${v.family ? ` ${v.family}` : ""}${v.generation ? ` ${v.generation}.ª gen` : ""} (parcial)`;
}

// Fabricante → familia → modelo. Si el modelo no está, se registra como parcial (y la generación solo si la familia la usa).
export default function CpuPicker({ value, catalog, onChange }: { value: CpuValue | undefined; catalog: CpuEntry[]; onChange: (v: CpuValue) => void }) {
  const active = useMemo(() => catalog.filter(c => c.active), [catalog]);
  const chosen = value?.status === "identified" ? active.find(c => c.id === value.catalogId) : undefined;
  const [manufacturer, setManufacturer] = useState(chosen?.manufacturer ?? (value?.status === "partial" ? value.manufacturer : ""));
  const [family, setFamily] = useState(chosen?.family ?? (value?.status === "partial" ? value.family ?? "" : ""));
  const [filter, setFilter] = useState("");
  const manufacturers = [...new Set(active.map(c => c.manufacturer))];
  const families = active.filter(c => c.model === null && c.manufacturer === manufacturer);
  const familyRow = families.find(f => f.family === family);
  const models = active.filter(c => c.model !== null && c.manufacturer === manufacturer && c.family === family && c.model.toLowerCase().includes(filter.trim().toLowerCase()));
  const partial = (over: Partial<{ manufacturer: string; family: string; generation: number }>) => {
    const m = over.manufacturer ?? manufacturer; const f = over.family ?? family;
    if (!m) { onChange({ status: "pending" }); return; }
    onChange({ status: "partial", manufacturer: m, ...(f ? { family: f } : {}), ...(over.generation ? { generation: over.generation } : {}) });
  };

  return <div className="grid gap-3 sm:grid-cols-2">
    <label className="text-sm font-medium">Fabricante<select aria-label="Fabricante del procesador" className={select} value={manufacturer} onChange={e => { setManufacturer(e.target.value); setFamily(""); partial({ manufacturer: e.target.value, family: "" }); }}>
      <option value="">Pendiente de identificar</option>{manufacturers.map(m => <option key={m}>{m}</option>)}</select></label>
    <label className="text-sm font-medium">Familia<select aria-label="Familia del procesador" className={select} value={family} disabled={!manufacturer} onChange={e => { setFamily(e.target.value); setFilter(""); partial({ family: e.target.value }); }}>
      <option value="">Sin precisar</option>{families.map(f => <option key={f.id}>{f.family}</option>)}</select></label>
    {family && <>
      <label className="text-sm font-medium">Modelo<input aria-label="Buscar modelo" className={select} placeholder="Escriba para filtrar, ej.: 8350U" value={filter} onChange={e => setFilter(e.target.value)} />
        <select aria-label="Modelo del procesador" className={select} value={value?.status === "identified" ? value.catalogId : ""} onChange={e => e.target.value ? onChange({ status: "identified", catalogId: e.target.value }) : partial({})}>
          <option value="">{models.length ? "No sé el modelo exacto" : "Sin modelos en el catálogo"}</option>{models.map(m => <option key={m.id} value={m.id}>{m.model}{m.generation ? ` · ${m.generation}.ª gen` : ""}</option>)}</select></label>
      {value?.status !== "identified" && familyRow && familyRow.generations.length > 0 && <label className="text-sm font-medium">Generación (si se conoce)<select aria-label="Generación del procesador" className={select} value={value?.status === "partial" ? value.generation ?? "" : ""} onChange={e => partial({ generation: Number(e.target.value) || undefined })}>
        <option value="">No se sabe</option>{familyRow.generations.map(g => <option key={g} value={g}>{g}.ª generación</option>)}</select></label>}
    </>}
    <p className="text-xs text-slate-600 sm:col-span-2">Queda como: <strong>{cpuLabel(value, catalog)}</strong>. Si el modelo no aparece, déjelo parcial; el administrador lo agrega al catálogo en «Preparar taller».</p>
  </div>;
}
