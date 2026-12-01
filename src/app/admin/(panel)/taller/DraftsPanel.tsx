"use client";
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { listReceptionDrafts, type ReceptionDraft } from "@/app/admin/taller/actions";

// Recepciones en proceso: borradores abiertos con su etiqueta reservada. Cada técnico ve los suyos; el administrador, todos.
export default function DraftsPanel({ onOpen }: { onOpen: (qr: string) => void }) {
  const [drafts, setDrafts] = useState<ReceptionDraft[] | null>(null);
  const load = useCallback(async () => { try { const r = await callAdminAction(listReceptionDrafts, {}); if (r.ok) setDrafts(r.data); } catch { /* se reintenta con el botón */ } }, []);
  useEffect(() => { void load(); }, [load]);
  if (!drafts?.length) return null;
  return <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4">
    <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">Recepciones en proceso ({drafts.length})</h2><button type="button" className="text-sm underline" onClick={() => void load()}>Actualizar</button></div>
    <ul className="divide-y divide-amber-200 text-sm">{drafts.map(d => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span><a className="font-semibold text-primary underline" href={`/admin/taller?qr=${d.qrCode}`} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onOpen(d.qrCode); }}>{d.qrCode}</a> · {[d.summary.brand, d.summary.model].filter(Boolean).join(" ") || "sin marca aún"}{!d.mine && ` · ${d.ownerName}`}{d.physical && " · etiqueta pegada"}{d.photos ? ` · ${d.photos} fotos` : ""}</span>
      <span className="text-slate-600">guardado {new Date(d.updatedAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {d.physical ? "reserva sin vencimiento" : `reserva hasta ${new Date(d.expiresAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}`}</span>
    </li>)}</ul>
  </section>;
}
