"use client";

// Piezas de cambio (batería, pantalla, teclado): se marcan en el diagnóstico, no detienen la configuración final (paso 4)
// y se instalan cuando llegan, escaneando la pieza. El costo de la pieza pasa al equipo solo al instalarla.
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { listSwapParts, swapCommand } from "@/app/admin/fase2/actions";
import { cop, swapKindLabels, type SwapKind, type SwapPart } from "@/lib/fase2/types";

const field = "rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const when = (d: string) => new Date(d).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" });

// «pending» (de las alertas ya leídas) evita una consulta más al abrir la ficha; el historial se pide solo al abrirlo.
export default function SwapParts({ unitId, defaultModel, onChanged, refresh, pending: given, places = [] }: { unitId: string; defaultModel?: string; onChanged?: () => void; refresh?: unknown; pending?: SwapPart[]; places?: { id: string; label: string }[] }) {
  const [items, setItems] = useState<SwapPart[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const load = useCallback(async () => { const r = await callAdminAction(listSwapParts, { unitId }); if (r.ok) setItems(r.data); }, [unitId]);
  const [wantAll, setWantAll] = useState(!given);
  useEffect(() => { if (wantAll) void load(); }, [load, refresh, wantAll]);

  const run = async (action: string, payload: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    const r = await callAdminAction(swapCommand, { action, payload, key: crypto.randomUUID() });
    setBusy(false);
    if (!r.ok) { setMsg({ tone: "error", text: r.message }); return false; }
    setMsg({ tone: "ok", text: ok }); if (wantAll) await load(); onChanged?.();
    return true;
  };

  const pending = given && !items ? given : (items ?? []).filter(s => s.status === "pending"), done = (items ?? []).filter(s => s.status !== "pending");
  return <section className="rounded-xl border border-border bg-white p-4 shadow-sm" aria-label="Piezas de cambio">
    <h3 className="font-semibold">Piezas de cambio: batería, pantalla, teclado ({pending.length} pendiente{pending.length === 1 ? "" : "s"})</h3>
    <p className="mt-1 text-xs text-muted">Si una de estas piezas está mala, márquela aquí en lugar de reportar una avería bloqueante. No impide aprobar el diagnóstico ni terminar el paso 4. Cuando llegue la pieza, escanéela aquí: su costo pasa al equipo en ese momento. Regístrela antes en «Registrar repuesto suelto» con «Para qué equipo».</p>
    {msg && <p role={msg.tone === "error" ? "alert" : "status"} className={`mt-2 rounded-lg px-3 py-2 text-sm ${msg.tone === "error" ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-800"}`}>{msg.text}</p>}

    <ul className="mt-3 space-y-3">{pending.map(s => <li key={s.id} className="rounded-lg border border-amber-300 bg-amber-50/50 p-3 text-sm">
      <p><strong>{swapKindLabels[s.kind]}</strong> para {s.forModel} · pendiente{s.source === "configuration" ? " (lo pide la configuración final)" : s.source === "reception_review" ? " (anotada en «Verificar las piezas de la recepción»)" : ""}</p>
      <p className="text-xs text-muted">{s.by ?? ""}{s.station ? ` (${s.station})` : ""} · {when(s.createdAt)}{s.note ? ` · ${s.note}` : ""}</p>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const form = e.currentTarget; const fd = new FormData(form);
        if (await run("swap_install", { swapId: s.id, componentCode: String(fd.get("code") ?? "").trim(), reason: fd.get("reason") || undefined, oldLocationId: fd.get("oldLocation") || undefined }, `${swapKindLabels[s.kind]} instalada en el equipo.`)) form.reset(); }}>
        <input name="code" required aria-label={`Código de la ${swapKindLabels[s.kind].toLowerCase()} que llegó`} placeholder={`Escanee la pieza (${s.kind === "battery" ? "STUB" : s.kind === "screen" ? "STUP" : "STUT"}-…)`} className={`${field} w-48`} />
        {s.replacesCode && <select name="oldLocation" required aria-label={`Dónde queda la pieza vieja ${s.replacesCode}`} className={field} defaultValue=""><option value="">Sale {s.replacesCode}: ¿dónde queda guardada?</option>{places.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>}
        <input name="reason" aria-label="Motivo si la pieza es de otro modelo" placeholder="Motivo (solo si es de otro modelo)" className={`${field} min-w-48 flex-1`} />
        <button className={btn} disabled={busy}>Instalar pieza</button>
        <button type="button" className={btn} disabled={busy} onClick={() => { const reason = window.prompt("¿Por qué ya no se cambia?"); if (reason) void run("swap_cancel", { swapId: s.id, reason }, "Pieza de cambio cancelada."); }}>Ya no se cambia</button>
      </form>
    </li>)}</ul>

    <form className="mt-3 flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); const form = e.currentTarget; const fd = new FormData(form);
      if (await run("swap_add", { unitId, kind: fd.get("kind"), forModel: fd.get("forModel") || undefined, note: fd.get("note") || undefined }, "Pieza marcada para cambiar. Aparece en «Piezas que faltan».")) form.reset(); }}>
      <select name="kind" required aria-label="Pieza para cambiar" className={field} defaultValue=""><option value="">Pieza para cambiar…</option>
        {(Object.keys(swapKindLabels) as SwapKind[]).map(k => <option key={k} value={k}>{swapKindLabels[k]}</option>)}</select>
      <input name="forModel" aria-label="Para qué equipo (marca y modelo)" placeholder={defaultModel ? `Para: ${defaultModel}` : "Para qué equipo (vacío: este)"} className={`${field} w-56`} />
      <input name="note" aria-label="Qué tiene la pieza" placeholder="Qué tiene (ej.: no carga, líneas)" className={`${field} min-w-48 flex-1`} />
      <button className={btn} disabled={busy}>Marcar para cambiar</button>
    </form>

    {(done.length > 0 || !wantAll) && <details className="mt-3 text-xs" onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) setWantAll(true); }}><summary className="cursor-pointer text-muted">Historial{items ? ` (${done.length})` : ""}</summary>
      <ul className="mt-1 space-y-1">{done.map(s => <li key={s.id}>{swapKindLabels[s.kind]} para {s.forModel} · {s.status === "installed" ? `instalada ${s.componentCode ?? ""}${s.cost != null ? ` · ${cop(s.cost)}` : ""}` : "cancelada"}
        {s.resolvedAt ? ` · ${when(s.resolvedAt)}` : ""}{s.resolvedBy ? ` · ${s.resolvedBy}` : ""}{s.resolveNote ? ` · ${s.resolveNote}` : ""}</li>)}</ul></details>}
  </section>;
}
