"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { locationLabelsPdf } from "@/app/admin/taller/actions";
import { locationChoices } from "@/lib/workshop/locations";
import type { WorkshopLocation } from "@/lib/workshop/types";
import { pdfUrl } from "./labelOptions";

// QR para pegar en estantes, niveles y cajones. Contiene «UBI:CÓDIGO»: al escanearlo se ve qué hay ahí o se mueve el equipo abierto.
// Reimprimir no cambia nada: el código de la ubicación es fijo.
export default function LocationLabels({ locations }: { locations: WorkshopLocation[] }) {
  const choices = useMemo(() => locationChoices(locations.filter(l => l.active)), [locations]);
  const [picked, setPicked] = useState<string[]>([]); const [size, setSize] = useState("medium");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [url, setUrl] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (!choices.length) return null;
  async function print() {
    setBusy(true); setError("");
    try { const r = await callAdminAction(locationLabelsPdf, { ids: picked, size }); if (!r.ok) setError(r.message); else setUrl(pdfUrl(r.data.pdfBase64)); }
    catch { setError("Sin conexión. Reintente."); } finally { setBusy(false); }
  }
  return <details className="rounded border p-3"><summary className="cursor-pointer text-lg font-semibold">Etiquetas QR de ubicaciones</summary>
    <p className="mt-1 text-sm text-slate-600">Péguelas en cada estante, nivel o cajón. Con un equipo abierto, escanear la ubicación ofrece moverlo ahí.</p>
    <div className="mt-2 flex flex-wrap gap-2 text-sm"><button type="button" className="underline" onClick={() => setPicked(choices.map(c => c.id))}>Todas</button><button type="button" className="underline" onClick={() => setPicked([])}>Ninguna</button></div>
    <div className="mt-2 grid max-h-56 gap-1 overflow-auto text-sm sm:grid-cols-2">{choices.map(c => <label key={c.id} className="flex items-center gap-2"><input type="checkbox" checked={picked.includes(c.id)} onChange={e => setPicked(p => e.target.checked ? [...p, c.id] : p.filter(x => x !== c.id))} />{c.path}</label>)}</div>
    <div className="mt-2 flex flex-wrap items-end gap-2"><label className="text-sm">Tamaño<select className="block rounded border px-2 py-1.5" value={size} onChange={e => setSize(e.target.value)}><option value="small">QR 3 cm</option><option value="medium">QR 4 cm</option><option value="large">QR 5 cm</option></select></label>
      <button type="button" disabled={busy || !picked.length} className="rounded bg-slate-900 px-3 py-2 text-white disabled:opacity-50" onClick={() => void print()}>{busy ? "Generando…" : `Generar ${picked.length || ""} etiquetas`}</button></div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {url && <div className="mt-2 space-y-2"><div className="flex gap-2"><button type="button" className="rounded border px-3 py-2" onClick={() => frame.current?.contentWindow?.print()}>Imprimir</button><a className="rounded border px-3 py-2" href={url} download="ubicaciones.pdf">Descargar PDF</a></div>
      <iframe ref={frame} title="Vista previa de etiquetas de ubicaciones" src={url} className="h-[60vh] w-full rounded border" /></div>}
  </details>;
}
