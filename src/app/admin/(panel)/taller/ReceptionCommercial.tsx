"use client";
import { useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { finishRead } from "@/app/admin/estetica/actions";
import { createProduct, getProductByIdAdmin } from "@/supabase/db";
import { ProductTargetEditor } from "@/components/fase2/TargetConfig";

// Asociación comercial opcional en la recepción. Reutiliza lo mismo que la Fase 3: la búsqueda de productos de estética
// (erp_finish_read) y la creación de producto oculto en la tienda (createProduct con visibleWeb=false, stock 0).
// Asociar NO publica nada ni deja el equipo disponible: la unidad nace «received» y el stock web solo cuenta «available».
export type Commercial = { mode: "none" } | { mode: "existing" | "created"; productId: string; title: string };
export interface PhysicalSummary { brand: string; model: string; cpu: string; ramGb: number | null; storage: string; screen: string }
type Found = { id: string; title: string; brand: string | null; model: string | null };
type Spec = { cpu: string; ram: number; storage: string; screen: string; visibleWeb: boolean };
const field = "mt-1 block w-full rounded-lg border border-border bg-white px-3 py-2";

export default function ReceptionCommercial({ value, onChange, physical, disabled }: { value: Commercial; onChange: (v: Commercial) => void; physical: PhysicalSummary; disabled?: boolean }) {
  const [mode, setMode] = useState<"none" | "existing" | "create">(value.mode === "none" ? "none" : value.mode === "existing" ? "existing" : "create");
  const [query, setQuery] = useState(""); const [found, setFound] = useState<Found[]>([]); const [spec, setSpec] = useState<Spec | null>(null);
  const [draft, setDraft] = useState({ title: "", brand: "", model: "", price: "" }); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState("");
  const productId = value.mode === "none" ? "" : value.productId;
  useEffect(() => {
    if (mode !== "existing") return;
    const t = setTimeout(() => { void callAdminAction(finishRead, { unitId: null, query }).then((d: { products: Found[] }) => setFound(d.products ?? [])).catch(() => setMsg("No se pudo buscar productos.")); }, 300);
    return () => clearTimeout(t);
  }, [mode, query]);
  useEffect(() => { if (!productId) { setSpec(null); return; } let live = true; void getProductByIdAdmin(productId).then(p => { if (live && p) setSpec({ cpu: p.cpu, ram: p.ram, storage: p.storage, screen: p.screen, visibleWeb: p.visibleWeb }); }).catch(() => undefined); return () => { live = false; }; }, [productId]);
  function choose(m: typeof mode) {
    setMode(m); setMsg("");
    if (m === "none") onChange({ mode: "none" });
    if (m === "create") setDraft(d => ({ ...d, brand: d.brand || physical.brand, model: d.model || physical.model, title: d.title || [physical.brand, physical.model].filter(Boolean).join(" ") }));
  }
  async function create() {
    if (!draft.title.trim() || !draft.brand.trim() || !draft.model.trim()) { setMsg("Escriba nombre comercial, marca y modelo."); return; }
    if (draft.price && !/^\d{1,12}$/.test(draft.price)) { setMsg("Precio en pesos enteros, sin puntos."); return; }
    setBusy(true); setMsg("Creando producto…");
    try {
      const id = await createProduct({ title: draft.title.trim(), brand: draft.brand.trim(), model: draft.model.trim(), cpu: physical.cpu || "N/A", ram: physical.ramGb ?? 0, storage: physical.storage || "N/A", screen: physical.screen || "N/A", price: Number(draft.price || 0), stock: 0, images: [], featured: false, visibleWeb: false } as unknown as Parameters<typeof createProduct>[0]);
      onChange({ mode: "created", productId: id, title: draft.title.trim() });
      setMsg("Producto creado oculto en la tienda (sin imágenes). Se asociará al confirmar la recepción; publicarlo sigue siendo un paso aparte.");
    } catch { setMsg("No se pudo crear el producto. La recepción sigue intacta: puede continuar sin producto o reintentar."); }
    finally { setBusy(false); }
  }
  // Diferencias entre la ficha del producto (compartida) y este equipo físico: se muestran, nunca se corrigen solas.
  const diffs = spec ? ([["Procesador", spec.cpu, physical.cpu], ["RAM", spec.ram ? `${spec.ram} GB` : "", physical.ramGb === null ? "" : `${physical.ramGb} GB`], ["Almacenamiento", spec.storage, physical.storage], ["Pantalla", spec.screen, physical.screen]] as const)
    .filter(([, p, f]) => p && f && p !== "N/A" && p.toLowerCase().replace(/\s/g, "") !== f.toLowerCase().replace(/\s/g, "")) : [];

  return <fieldset disabled={disabled} className="space-y-3">
    <div className="flex flex-wrap gap-4 text-sm">{([["none", "Sin producto comercial (asociar después)"], ["existing", "Asociar producto existente"], ["create", "Crear producto nuevo"]] as const).map(([m, l]) =>
      <label key={m} className="flex items-center gap-2"><input type="radio" name="comercial" checked={mode === m} onChange={() => choose(m)} />{l}</label>)}</div>
    {mode === "none" && <p className="text-sm text-slate-600">Quedará «Sin producto comercial asociado». Puede asociarlo después en la Fase 3.</p>}
    {mode === "existing" && <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-sm font-medium">Buscar producto<input aria-label="Buscar producto comercial" className={field} value={query} onChange={e => setQuery(e.target.value)} placeholder="Dell Latitude 5490" /></label>
      <label className="text-sm font-medium">Producto<select aria-label="Producto comercial" className={field} value={productId} onChange={e => { const p = found.find(x => x.id === e.target.value); onChange(p ? { mode: "existing", productId: p.id, title: p.title } : { mode: "none" }); }}>
        <option value="">Elija…</option>{productId && !found.some(f => f.id === productId) && <option value={productId}>{value.mode !== "none" ? value.title : ""}</option>}{found.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
    </div>}
    {mode === "create" && <div className="grid gap-2 sm:grid-cols-4">
      {([["title", "Nombre comercial"], ["brand", "Marca del producto"], ["model", "Modelo del producto"], ["price", "Precio de venta COP (opcional)"]] as const).map(([k, l]) =>
        <label key={k} className="text-sm font-medium">{l}<input aria-label={l} className={field} inputMode={k === "price" ? "numeric" : undefined} value={draft[k]} onChange={e => setDraft({ ...draft, [k]: e.target.value })} disabled={value.mode === "created"} /></label>)}
      <p className="text-xs text-slate-600 sm:col-span-4">Se precargan procesador, RAM, almacenamiento y pantalla de este equipo ({[physical.cpu, physical.ramGb !== null ? `${physical.ramGb} GB` : "", physical.storage, physical.screen].filter(Boolean).join(" · ") || "sin datos aún"}). Fotos, acabados y publicación siguen en la Fase 3.</p>
      {value.mode !== "created" ? <button type="button" disabled={busy} onClick={() => void create()} className="rounded-lg border border-primary px-3 py-2 font-medium text-primary sm:col-span-2 sm:justify-self-start">Crear producto y asociarlo</button>
        : <button type="button" className="text-sm underline sm:col-span-2 sm:justify-self-start" onClick={() => choose("none")}>No asociar este producto</button>}
    </div>}
    {value.mode !== "none" && <p className="text-sm">Se asociará a <strong>{value.title}</strong>{spec && !spec.visibleWeb ? " (oculto en la tienda)" : ""}. La unidad no queda disponible para venta ni se publica. Las fotos del producto se suben después (paso 5 o Productos).</p>}
    {value.mode !== "none" && productId && <ProductTargetEditor key={productId} productId={productId} />}
    {diffs.length > 0 && <div role="note" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Diferencias con la ficha del producto (no se cambia el producto compartido):<ul className="list-disc pl-5">{diffs.map(([n, p, f]) => <li key={n}>{n}: producto «{p}», este equipo «{f}»</li>)}</ul></div>}
    {msg && <p aria-live="polite" className="text-sm text-slate-700">{msg}</p>}
  </fieldset>;
}
