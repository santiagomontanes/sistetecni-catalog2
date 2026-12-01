"use client";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/supabase/client";

const kinds = [["invoice", "Factura"], ["receipt", "Comprobante de pago"], ["auction", "Documento del remate"], ["other", "Otro"]] as const;
type Doc = { id: string; fileName: string; kind: string; bytes: number; notes: string | null; createdAt: string; createdBy: string; url: string };

// Soportes opcionales del lote: nunca bloquean registrar ni cerrar el lote.
export default function LotDocuments({ lotId }: { lotId: string }) {
  const [docs, setDocs] = useState<Doc[] | null>(null); const [kind, setKind] = useState("invoice"); const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState("");
  const auth = async () => ({ Authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token}` });
  const load = useCallback(async () => { try { const r = await fetch(`/api/admin/lots/documents?lot=${lotId}`, { headers: await auth(), cache: "no-store" }); if (r.ok) setDocs((await r.json()).documents); else setMsg("No se pudieron cargar los soportes."); } catch { setMsg("Sin conexión."); } }, [lotId]);
  useEffect(() => { void load(); }, [load]);
  async function upload(file: File) {
    setBusy(true); setMsg("Subiendo…");
    try {
      const body = new FormData(); body.set("lot", lotId); body.set("kind", kind); body.set("notes", notes); body.set("file", file);
      const r = await fetch("/api/admin/lots/documents", { method: "POST", headers: await auth(), body }); const j = await r.json();
      if (!r.ok) throw new Error(j.error); setNotes(""); setMsg("Soporte guardado."); await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : "No se guardó."); } finally { setBusy(false); }
  }
  async function remove(d: Doc) {
    const reason = window.prompt(`¿Por qué quita «${d.fileName}»? (queda registrado)`); if (!reason || reason.trim().length < 3) return;
    setBusy(true);
    try { const r = await fetch(`/api/admin/lots/documents?id=${d.id}&reason=${encodeURIComponent(reason.trim())}`, { method: "DELETE", headers: await auth() }); if (!r.ok) throw new Error(); await load(); setMsg("Soporte quitado."); }
    catch { setMsg("No se pudo quitar."); } finally { setBusy(false); }
  }
  return <div className="space-y-2 text-sm">
    {docs?.length ? <ul className="divide-y">{docs.map(d => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
      <a className="font-medium text-primary underline" href={d.url} target="_blank" rel="noreferrer">{d.fileName}</a>
      <span className="text-muted">{kinds.find(k => k[0] === d.kind)?.[1]} · {(d.bytes / 1024).toFixed(0)} KB · {d.createdBy} · {new Date(d.createdAt).toLocaleDateString("es-CO")}{d.notes ? ` · ${d.notes}` : ""}</span>
      <button type="button" disabled={busy} className="text-red-700 underline" onClick={() => void remove(d)}>Quitar</button></li>)}</ul>
      : docs && <p className="text-muted">Sin soportes. Son opcionales.</p>}
    <div className="flex flex-wrap items-end gap-2">
      <label>Tipo<select className="block rounded border px-2 py-1.5" value={kind} onChange={e => setKind(e.target.value)}>{kinds.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label>Nota (opcional)<input className="block rounded border px-2 py-1.5" maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Factura N.º 123" /></label>
      <label>Archivo (PDF o foto, máx. 10 MB)<input aria-label="Adjuntar soporte del lote" disabled={busy} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="block max-w-full" onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} /></label>
    </div>
    {msg && <p aria-live="polite">{msg}</p>}
  </div>;
}
