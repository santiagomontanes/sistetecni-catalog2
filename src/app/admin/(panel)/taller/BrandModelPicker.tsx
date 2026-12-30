"use client";

// Marca y modelo desde la lista (se va alimentando). Si no está: se escribe; solo el administrador la agrega a la lista con la
// casilla. Al elegir un modelo de la lista, se ofrece rellenar lo que es igual en todas sus máquinas (tipo de equipo y
// pantalla); procesador, RAM, disco y estado se llenan para cada máquina.
import { useMemo, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { equipmentCatalogCommand, type CatalogModel, type EquipmentCatalog } from "@/app/admin/fase2/actions";
import { deviceTypeLabel, screenTypeLabel } from "@/lib/workshop/presets";

const OTHER = "__otra__";
const norm = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
export type ModelTemplate = Pick<CatalogModel, "deviceType" | "screenInches" | "screenType">;

export default function BrandModelPicker({ catalog, brand, model, inputClass, onBrand, onModel, onFill, current, onCatalogChanged }: {
  catalog: EquipmentCatalog | null; brand: string; model: string; inputClass: string;
  onBrand: (v: string) => void; onModel: (v: string) => void; onFill: (t: ModelTemplate) => void;
  current: { deviceType: string; screenInches: number | null; screenType: string }; onCatalogChanged: () => Promise<void> }) {
  const brands = useMemo(() => (catalog?.brands ?? []).filter(b => b.active), [catalog]);
  const listedBrand = brands.find(b => norm(b.name) === norm(brand));
  const models = (listedBrand?.models ?? []).filter(m => m.active);
  const listedModel = models.find(m => norm(m.name) === norm(model));
  // Solo la elección explícita de «Otra/Otro» queda fija; lo demás se deduce cuando la lista ya cargó.
  const [brandOther, setBrandOther] = useState(false);
  const [modelOther, setModelOther] = useState(false);
  const [offerFor, setOfferFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const isAdmin = !!catalog?.isAdmin;
  const showBrandInput = brandOther || (!!brand && !listedBrand);  // sin lista cargada, la marca escrita se ve en el campo
  const modelMenu = !!listedBrand && models.length > 0;
  const showModelInput = modelOther || !modelMenu || (!!model && !listedModel);

  const add = async (action: "brand_add" | "model_add", payload: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg("");
    const r = await callAdminAction(equipmentCatalogCommand, { action, payload, key: crypto.randomUUID() });
    setBusy(false);
    if (!r.ok) { setMsg(r.message); return false; }
    await onCatalogChanged(); setMsg(ok); return true;
  };
  const describe = (t: ModelTemplate) => [t.deviceType ? deviceTypeLabel(t.deviceType) : "", t.screenInches ? `${t.screenInches}"` : "", t.screenType && t.screenType !== "external" ? screenTypeLabel(t.screenType) : ""].filter(Boolean).join(" · ");
  const pickModel = (m: CatalogModel) => {
    onModel(m.name); setModelOther(false);
    const hasData = m.deviceType || m.screenInches || m.screenType;
    const differs = (m.deviceType && m.deviceType !== current.deviceType) || (m.screenInches && m.screenInches !== current.screenInches) || (m.screenType && m.screenType !== current.screenType);
    setOfferFor(hasData && differs ? m.id : null);
  };
  const offer = offerFor ? models.find(m => m.id === offerFor) : undefined;

  return <>
    <div className="text-sm font-medium">
      <label>Marca<select aria-label="Marca" className={inputClass} value={showBrandInput ? OTHER : listedBrand?.name ?? ""} onChange={e => {
        const v = e.target.value; setOfferFor(null);
        if (v === OTHER) { setBrandOther(true); onBrand(""); onModel(""); return; }
        setBrandOther(false); if (norm(v) !== norm(brand)) { onBrand(v); onModel(""); setModelOther(false); } }}>
        <option value="">Elija la marca…</option>{brands.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}<option value={OTHER}>Otra (no está en la lista)…</option></select></label>
      {showBrandInput && <>
        <input aria-label="Marca nueva" className={inputClass} placeholder="Escriba la marca" value={brand} onChange={e => onBrand(e.target.value)} />
        {isAdmin ? <label className="mt-1 flex items-center gap-2 font-normal"><input type="checkbox" disabled={busy || !brand.trim()} checked={busy}
          onChange={() => void add("brand_add", { name: brand }, `«${brand.trim()}» se agregó a la lista de marcas.`).then(ok => { if (ok) setBrandOther(false); })} />Añadir a la lista de marcas</label>
          : <span className="mt-1 block text-xs font-normal text-slate-500">No está en la lista: se guarda así y el administrador puede agregarla.</span>}</>}
    </div>
    <div className="text-sm font-medium">
      {modelMenu ? <label>Modelo<select aria-label="Modelo" className={inputClass} value={showModelInput ? OTHER : listedModel?.name ?? ""} onChange={e => {
        const v = e.target.value;
        if (v === OTHER) { setModelOther(true); setOfferFor(null); onModel(""); return; }
        const m = models.find(x => x.name === v); if (m) pickModel(m); else { onModel(""); setOfferFor(null); } }}>
        <option value="">Elija el modelo…</option>{models.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}<option value={OTHER}>Otro (no está en la lista)…</option></select></label>
        : <span>Modelo</span>}
      {showModelInput && <>
        <input aria-label={modelMenu ? "Modelo nuevo" : "Modelo"} className={inputClass} placeholder="Escriba el modelo" value={model} onChange={e => onModel(e.target.value)} />
        {isAdmin && listedBrand ? <label className="mt-1 flex items-center gap-2 font-normal"><input type="checkbox" disabled={busy || !model.trim()} checked={busy}
          onChange={() => void add("model_add", { brandId: listedBrand.id, name: model, deviceType: current.deviceType || undefined, screenInches: current.deviceType === "desktop" ? undefined : current.screenInches ?? undefined,
            screenType: current.deviceType === "desktop" ? "external" : current.screenType && current.screenType !== "unknown" ? current.screenType : undefined }, `«${model.trim()}» se agregó a la lista de modelos de ${listedBrand.name}.`).then(ok => { if (ok) setModelOther(false); })} />
          Añadir a la lista de modelos (guarda también el tipo de equipo y la pantalla de esta recepción)</label>
          : model.trim() && <span className="mt-1 block text-xs font-normal text-slate-500">No está en la lista: se guarda así{isAdmin ? "" : " y el administrador puede agregarlo"}.</span>}</>}
    </div>
    {offer && <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm text-sky-900 sm:col-span-2">
      <span>Este modelo ya está registrado: <strong>{describe(offer)}</strong>. ¿Rellenar esos datos? Procesador, RAM, disco y el estado de esta máquina se llenan aparte.</span>
      <button type="button" className="rounded-lg border border-sky-400 bg-white px-3 py-1.5 font-medium" onClick={() => { onFill(offer); setOfferFor(null); }}>Rellenar</button>
      <button type="button" className="text-sm underline" onClick={() => setOfferFor(null)}>No, gracias</button></div>}
    {msg && <p role="status" className="text-sm text-slate-700 sm:col-span-2">{msg}</p>}
  </>;
}
