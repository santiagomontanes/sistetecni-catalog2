"use client";

// Lista de marcas y modelos de la recepción. Solo el administrador agrega, corrige o quita (quitar = deja de salir en el menú;
// las recepciones ya hechas no cambian). Cada modelo guarda el tipo de equipo y la pantalla para autorrellenar.
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { equipmentCatalogCommand, getEquipmentCatalog, type CatalogModel, type EquipmentCatalog } from "@/app/admin/fase2/actions";
import { deviceTypeOptions, screenInchOptions, screenTypeOptions } from "@/lib/workshop/presets";

const field = "rounded-lg border border-border bg-white px-2 py-1.5 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";

export default function EquipmentCatalogAdmin() {
  const [c, setC] = useState<EquipmentCatalog | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => { const r = await callAdminAction(getEquipmentCatalog, {}); if (r.ok) setC(r.data); }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (action: string, payload: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    const r = await callAdminAction(equipmentCatalogCommand, { action, payload, key: crypto.randomUUID() });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? ok : r.message }); if (r.ok) await load(); return r.ok;
  };
  if (!c) return <section className="rounded-xl border border-border bg-white p-4 shadow-sm"><p className="text-sm text-muted">Cargando marcas y modelos…</p></section>;
  if (!c.isAdmin) return null;
  const shown = c.brands.filter(b => !q.trim() || b.name.toLowerCase().includes(q.trim().toLowerCase()) || b.models.some(m => m.name.toLowerCase().includes(q.trim().toLowerCase())));

  return <section className="rounded-xl border border-border bg-white p-4 shadow-sm" aria-label="Marcas y modelos">
    <h2 className="font-semibold">Marcas y modelos de la recepción</h2>
    <p className="mt-1 text-sm text-muted">Solo el administrador agrega, corrige o quita. Quitar hace que deje de salir en el menú; las recepciones hechas no cambian. El tipo de equipo y la pantalla de cada modelo se usan para autorrellenar.</p>
    {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>}

    {(c.unlisted?.length ?? 0) > 0 && <details className="mt-3 rounded-lg border border-amber-300 bg-amber-50/50 p-3 text-sm" open>
      <summary className="cursor-pointer font-medium">Escritos en recepciones y que no están en la lista ({c.unlisted!.length})</summary>
      <ul className="mt-2 space-y-1">{c.unlisted!.map((u, i) => { const b = c.brands.find(x => x.name.trim().toLowerCase() === u.brand.trim().toLowerCase());
        return <li key={i} className="flex flex-wrap items-center gap-2"><span>{u.brand} {u.model || "(sin modelo)"} · {u.units} equipo(s)</span>
          {!b ? <button className={btn} disabled={busy} onClick={() => void run("brand_add", { name: u.brand }, `Marca «${u.brand}» agregada.`)}>Agregar la marca</button>
            : !b.active ? <button className={btn} disabled={busy} onClick={() => void run("brand_update", { id: b.id, active: true }, `Marca «${b.name}» vuelve a la lista.`)}>Volver a mostrar la marca</button>
            : u.model ? <button className={btn} disabled={busy} onClick={() => void run("model_add", { brandId: b.id, name: u.model }, `Modelo «${u.model}» agregado a ${b.name}.`)}>Agregar el modelo</button> : null}</li>; })}</ul>
    </details>}

    <div className="mt-3 flex flex-wrap gap-2">
      <input aria-label="Buscar marca o modelo" placeholder="Buscar marca o modelo" className={field} value={q} onChange={e => setQ(e.target.value)} />
      <form className="flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const form = e.currentTarget; const name = String(new FormData(form).get("name") ?? ""); if (await run("brand_add", { name }, `Marca «${name.trim()}» agregada.`)) form.reset(); }}>
        <input name="name" required aria-label="Marca nueva para la lista" placeholder="Marca nueva" className={field} /><button className={btn} disabled={busy}>Agregar marca</button></form>
    </div>

    <ul className="mt-3 divide-y divide-border">{shown.map(b => <li key={b.id} className="py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" className="font-medium underline" onClick={() => setOpen(open === b.id ? null : b.id)}>{b.name}</button>
        <span className="text-muted">{b.models.filter(m => m.active).length} modelo(s)</span>{!b.active && <span className="rounded bg-slate-200 px-2 py-0.5 text-xs">Quitada del menú</span>}
        <button className="ml-auto text-xs underline" disabled={busy} onClick={() => { const name = window.prompt("Nombre correcto de la marca", b.name); if (name && name.trim() !== b.name) void run("brand_update", { id: b.id, name, reason: "Corrección de nombre" }, "Marca corregida."); }}>Corregir</button>
        <button className="text-xs underline" disabled={busy} onClick={() => void run("brand_update", { id: b.id, active: !b.active }, b.active ? `«${b.name}» ya no sale en el menú.` : `«${b.name}» vuelve al menú.`)}>{b.active ? "Quitar del menú" : "Volver a mostrar"}</button>
      </div>
      {open === b.id && <div className="mt-2 space-y-2 pl-3">
        {b.models.map(m => <ModelRow key={m.id} m={m} busy={busy} onSave={(p, ok) => run("model_update", { id: m.id, ...p }, ok)} />)}
        <form className="flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const form = e.currentTarget; const fd = new FormData(form); const name = String(fd.get("name") ?? "");
          if (await run("model_add", { brandId: b.id, name, deviceType: fd.get("deviceType") || undefined, screenInches: fd.get("inches") || undefined, screenType: fd.get("screenType") || undefined }, `Modelo «${name.trim()}» agregado a ${b.name}.`)) form.reset(); }}>
          <input name="name" required aria-label={`Modelo nuevo de ${b.name}`} placeholder="Modelo nuevo" className={field} />
          <ModelFields /><button className={btn} disabled={busy}>Agregar modelo</button></form>
      </div>}
    </li>)}</ul>
  </section>;
}

function ModelFields({ m }: { m?: CatalogModel }) {
  return <>
    <select name="deviceType" aria-label="Tipo de equipo del modelo" defaultValue={m?.deviceType ?? ""} className={field}><option value="">Tipo sin definir</option>{deviceTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
    <select name="inches" aria-label="Pulgadas del modelo" defaultValue={m?.screenInches ?? ""} className={field}><option value="">Pulgadas sin definir</option>{screenInchOptions.map(o => <option key={o} value={o}>{o}&quot;</option>)}
      {m?.screenInches && !screenInchOptions.includes(m.screenInches as never) && <option value={m.screenInches}>{m.screenInches}&quot;</option>}</select>
    <select name="screenType" aria-label="Tipo de pantalla del modelo" defaultValue={m?.screenType ?? ""} className={field}><option value="">Pantalla sin definir</option>{screenTypeOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
  </>;
}

function ModelRow({ m, busy, onSave }: { m: CatalogModel; busy: boolean; onSave: (p: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  return <form className={`flex flex-wrap items-center gap-2 text-sm ${m.active ? "" : "opacity-60"}`} onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget);
    void onSave({ name: fd.get("name"), deviceType: fd.get("deviceType") || "", screenInches: fd.get("inches") || "", screenType: fd.get("screenType") || "" }, `Modelo «${String(fd.get("name")).trim()}» guardado.`); }}>
    <input name="name" required aria-label={`Nombre del modelo ${m.name}`} defaultValue={m.name} className={`${field} w-40`} />
    <ModelFields m={m} />
    <button className={btn} disabled={busy}>Guardar</button>
    <button type="button" className="text-xs underline" disabled={busy} onClick={() => void onSave({ active: !m.active }, m.active ? `«${m.name}» ya no sale en el menú.` : `«${m.name}» vuelve al menú.`)}>{m.active ? "Quitar del menú" : "Volver a mostrar"}</button>
  </form>;
}
