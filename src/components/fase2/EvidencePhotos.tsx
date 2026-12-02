"use client";
/* eslint-disable @next/next/no-img-element -- Evidencia privada con URL temporal: sin caché ni derivados Next. */
// Foto opcional de una prueba, avería, correctivo o verificación. Nunca es obligatoria ni bloquea nada.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/supabase/client";
import { compressPhoto } from "@/lib/operations/compressPhoto";

type Photo = { id: string; url: string; context: string; contextRef: string | null };
export default function EvidencePhotos({ unitId, context, refId, label = "Foto (opcional)" }: { unitId: string; context: "diagnosis_test" | "fault" | "corrective" | "verification"; refId: string; label?: string }) {
  const [photos, setPhotos] = useState<Photo[]>([]); const [status, setStatus] = useState(""); const [busy, setBusy] = useState(false);
  const auth = async () => `Bearer ${(await supabase.auth.getSession()).data.session?.access_token}`;
  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/workshop/photos?unit=${unitId}`, { headers: { Authorization: await auth() }, cache: "no-store" });
    if (r.ok) setPhotos(((await r.json()).photos as Photo[]).filter(p => p.context === context && p.contextRef === refId));
  }, [unitId, context, refId]);
  useEffect(() => { void load(); }, [load]);
  async function upload(file: File) {
    setBusy(true); setStatus("Guardando foto…");
    try {
      const body = new FormData(); body.set("unit", unitId); body.set("context", context); body.set("ref", refId); body.set("file", await compressPhoto(file));
      const r = await fetch("/api/admin/workshop/photos", { method: "POST", headers: { Authorization: await auth() }, body });
      if (!r.ok) throw new Error((await r.json()).error); await load(); setStatus("Foto guardada.");
    } catch (e) { setStatus(e instanceof Error ? e.message : "No se guardó la foto."); } finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <label className="cursor-pointer rounded border border-border px-2 py-1">{label}<input aria-label={label} disabled={busy} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only"
      onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} /></label>
    {photos.map(p => <a key={p.id} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt="Evidencia" className="h-10 w-10 rounded object-cover" /></a>)}
    {status && <span role="status" className="text-muted">{status}</span>}
  </div>;
}
