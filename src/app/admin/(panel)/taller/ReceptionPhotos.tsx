"use client";
/* eslint-disable @next/next/no-img-element -- Evidencia privada con URL firmada temporal. */
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/supabase/client";
import { compressPhoto } from "@/lib/operations/compressPhoto";

// «Agregar fotografías (opcional)»: no es un paso, no bloquea nada y no genera pendientes. Las fotos quedan en el borrador
// de esta etiqueta y pasan a la ficha del equipo al confirmar. Si falla una carga, la recepción sigue igual.
export default function ReceptionPhotos({ qr, ensureDraft, disabled }: { qr: string; ensureDraft: () => Promise<boolean>; disabled?: boolean }) {
  const [open, setOpen] = useState(false); const [photos, setPhotos] = useState<{ id: string; url: string }[]>([]); const [status, setStatus] = useState(""); const [busy, setBusy] = useState(false);
  const auth = async () => ({ Authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token}` });
  const load = useCallback(async () => { try { const r = await fetch(`/api/admin/workshop/draft-photos?qr=${qr}`, { headers: await auth(), cache: "no-store" }); if (r.ok) setPhotos((await r.json()).photos); } catch { /* opcional */ } }, [qr]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  async function upload(file: File) {
    setBusy(true); setStatus("Guardando foto…");
    try {
      if (!(await ensureDraft())) { setStatus("No se pudo guardar el borrador para adjuntar la foto. Puede seguir sin fotos."); return; }
      const body = new FormData(); body.set("qr", qr); body.set("file", await compressPhoto(file));
      const r = await fetch("/api/admin/workshop/draft-photos", { method: "POST", headers: await auth(), body });
      const result = await r.json(); if (!r.ok) throw new Error(result.error);
      setStatus("Foto guardada."); await load();
    } catch (e) { setStatus(e instanceof Error ? e.message : "No se guardó la foto. Puede continuar sin ella."); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    setBusy(true);
    try { const r = await fetch(`/api/admin/workshop/draft-photos?id=${id}`, { method: "DELETE", headers: await auth() }); if (!r.ok) throw new Error(); setPhotos(p => p.filter(x => x.id !== id)); setStatus("Foto quitada."); }
    catch { setStatus("No se pudo quitar la foto."); } finally { setBusy(false); }
  }
  if (!open) return <button type="button" disabled={disabled} className="rounded-lg border border-border bg-white px-3 py-2 text-sm hover:bg-surface" onClick={() => setOpen(true)}>📷 Agregar fotografías (opcional){photos.length ? ` · ${photos.length}` : ""}</button>;
  return <div className="space-y-2 rounded-lg border border-border bg-white p-3 text-sm">
    <div className="flex items-center justify-between"><strong>Fotografías de recepción (opcional)</strong><button type="button" className="underline" onClick={() => setOpen(false)}>Ocultar</button></div>
    <label className="block">Tomar foto o elegir archivo (se comprime sola si es muy grande). Golpes, rayones, serial o etiquetas: lo que usted considere útil.
      <input disabled={busy || disabled} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="mt-1 block max-w-full" onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} /></label>
    <div className="flex flex-wrap gap-2">{photos.map(p => <figure key={p.id} className="relative"><img src={p.url} alt="Foto de recepción" className="h-20 w-20 rounded object-cover" /><button type="button" disabled={busy} aria-label="Quitar foto" className="absolute -right-1 -top-1 rounded-full bg-white px-1.5 text-red-700 shadow" onClick={() => void remove(p.id)}>×</button></figure>)}</div>
    {status && <p aria-live="polite">{status}</p>}
  </div>;
}
