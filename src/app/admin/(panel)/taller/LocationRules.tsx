"use client";
import { useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { setLocationRules } from "@/app/admin/taller/actions";
import { labelKindName, labelKinds } from "@/lib/workshop/partKinds";
import type { WorkshopLocation } from "@/lib/workshop/types";

// Restricción opcional: qué tipos se pueden guardar en esta ubicación. Sin marcar nada = acepta todo (como siempre).
// Solo afecta lo que se coloque desde ahora; lo que ya está ahí no se mueve.
export default function LocationRules({ location, onSaved }: { location: WorkshopLocation; onSaved: () => void }) {
  const [open, setOpen] = useState(false); const [kinds, setKinds] = useState<string[]>(location.allowed_kinds ?? []);
  const [reason, setReason] = useState(""); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  const label = location.allowed_kinds?.length ? `Solo: ${location.allowed_kinds.map(k => labelKindName(k as never)).join(", ")}` : "Acepta todo";
  if (!open) return <button type="button" className="text-xs underline" onClick={() => setOpen(true)} title="Tipos permitidos">{label}</button>;
  return <div className="mt-1 w-full space-y-2 rounded border bg-slate-50 p-2 text-xs">
    <div className="flex flex-wrap gap-2">{labelKinds.map(k => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={kinds.includes(k)} onChange={e => setKinds(v => e.target.checked ? [...v, k] : v.filter(x => x !== k))} />{labelKindName(k)}</label>)}</div>
    <div className="flex flex-wrap items-center gap-2">
      <input aria-label="Motivo de la restricción" className="rounded border px-2 py-1" placeholder="Motivo" value={reason} onChange={e => setReason(e.target.value)} />
      <button type="button" disabled={busy} className="rounded bg-slate-900 px-2 py-1 text-white" onClick={async () => {
        setBusy(true); setMsg("");
        try { const r = await callAdminAction(setLocationRules, { id: location.id, kinds, reason }); if (r.ok) { setOpen(false); onSaved(); } else setMsg(r.message); }
        catch { setMsg("Sin conexión."); } finally { setBusy(false); }
      }}>Guardar</button>
      <button type="button" className="underline" onClick={() => setOpen(false)}>Cancelar</button>
      <span className="text-slate-500">Sin marcar nada = acepta todo.</span>
    </div>
    {msg && <p className="text-red-700">{msg}</p>}
  </div>;
}
