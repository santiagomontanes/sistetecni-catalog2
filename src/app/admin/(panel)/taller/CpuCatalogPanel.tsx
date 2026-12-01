"use client";
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { listCpuCatalog, saveCpuCatalog } from "@/app/admin/taller/actions";
import { getErpProfile } from "@/supabase/auth";
import type { CpuEntry } from "@/lib/workshop/types";

const field = "mt-1 block w-full rounded border px-3 py-2";

// Catálogo de procesadores para la recepción. El administrador agrega los modelos que ve llegar; nada se borra, se desactiva.
export default function CpuCatalogPanel() {
  const [admin, setAdmin] = useState(false);
  const [list, setList] = useState<CpuEntry[]>([]);
  const [form, setForm] = useState({ manufacturer: "Intel", family: "", model: "", generation: "" });
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState("");
  const load = useCallback(async () => { const r = await callAdminAction(listCpuCatalog, {}); if (r.ok) setList(r.data); }, []);
  useEffect(() => { void getErpProfile().then(p => setAdmin(p?.role === "admin")); }, []);
  useEffect(() => { if (admin) void load(); }, [admin, load]);
  if (!admin) return null;
  const families = list.filter(c => c.model === null && c.manufacturer === form.manufacturer && c.active);
  const fam = families.find(f => f.family === form.family);
  async function save(entry: Record<string, unknown>, done: string) {
    setBusy(true); setMsg("");
    try { const r = await callAdminAction(saveCpuCatalog, { entry }); setMsg(r.ok ? done : r.message); if (r.ok) await load(); }
    catch { setMsg("Sin conexión. Reintente."); } finally { setBusy(false); }
  }
  const models = list.filter(c => c.model !== null);
  return <details className="rounded border p-3"><summary className="cursor-pointer text-lg font-semibold">Catálogo de procesadores ({models.length} modelos)</summary>
    <p className="mt-1 text-sm text-slate-600">La recepción solo ofrece lo que está aquí. Agregue el modelo exacto cuando lo vea en un equipo (p. ej. Core i5 · 8350U · 8.ª).</p>
    <form className="mt-3 grid gap-2 sm:grid-cols-5" onSubmit={e => { e.preventDefault(); void save({ manufacturer: form.manufacturer, family: form.family, model: form.model.trim(), ...(form.generation ? { generation: Number(form.generation) } : {}) }, `Agregado ${form.family} ${form.model}.`).then(() => setForm(f => ({ ...f, model: "", generation: "" }))); }}>
      <fieldset disabled={busy} className="contents">
        <label className="text-sm">Fabricante<select className={field} value={form.manufacturer} onChange={e => setForm({ ...form, manufacturer: e.target.value, family: "" })}>{[...new Set(list.map(c => c.manufacturer))].map(m => <option key={m}>{m}</option>)}</select></label>
        <label className="text-sm">Familia<select className={field} required value={form.family} onChange={e => setForm({ ...form, family: e.target.value, generation: "" })}><option value="">Elegir…</option>{families.map(f => <option key={f.id}>{f.family}</option>)}</select></label>
        <label className="text-sm">Modelo<input className={field} required maxLength={80} placeholder="8350U" value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
        {fam && fam.generations.length > 0 && <label className="text-sm">Generación<select className={field} required value={form.generation} onChange={e => setForm({ ...form, generation: e.target.value })}><option value="">Elegir…</option>{fam.generations.map(g => <option key={g} value={g}>{g}.ª</option>)}</select></label>}
        <button className="self-end rounded bg-slate-900 px-3 py-2 text-white disabled:opacity-50">Agregar modelo</button>
      </fieldset>
    </form>
    {msg && <p role="status" className="mt-2 text-sm">{msg}</p>}
    <ul className="mt-3 max-h-64 space-y-1 overflow-auto text-sm">{models.map(m => <li key={m.id} className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1"><span className={m.active ? "" : "text-slate-400 line-through"}>{m.manufacturer} {m.family} {m.model}{m.generation ? ` · ${m.generation}.ª` : ""}</span>
      <button type="button" disabled={busy} className="text-xs underline" onClick={() => void save({ id: m.id, active: !m.active }, m.active ? "Desactivado: ya no se ofrece en recepción." : "Reactivado.")}>{m.active ? "Desactivar" : "Reactivar"}</button></li>)}</ul>
  </details>;
}
