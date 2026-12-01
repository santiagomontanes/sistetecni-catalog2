"use client";
import { useCallback, useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { listPrintJobs, markPrintJob, type PrintJob } from "@/app/admin/taller/actions";

const names: Record<PrintJob["status"], string> = { generated: "PDF generado", requested: "Enviado a imprimir", confirmed: "Impresión confirmada", failed: "Salió mal" };

// Estado de impresión del trabajo recién generado y de los últimos. El navegador no sabe si el papel salió bien: se confirma a mano.
// Si salió mal, se reimprime con los MISMOS códigos (no se reservan números nuevos).
export default function PrintJobStatus({ jobId, refreshKey }: { jobId?: string; refreshKey: number }) {
  const [jobs, setJobs] = useState<PrintJob[]>([]); const [msg, setMsg] = useState("");
  const load = useCallback(async () => { try { const r = await callAdminAction(listPrintJobs, {}); if (r.ok) setJobs(r.data); } catch { /* informativo */ } }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  async function mark(id: string, step: "requested" | "confirmed" | "failed") {
    const note = step === "failed" ? window.prompt("¿Qué salió mal? (se reimprime con los mismos códigos)", "Se corrió la hoja") ?? "" : undefined;
    if (step === "failed" && note!.trim().length < 3) return;
    const r = await callAdminAction(markPrintJob, { id, step, ...(note ? { note } : {}) }).catch(() => null);
    setMsg(r?.ok ? "" : r?.message ?? "Sin conexión."); await load();
  }
  const current = jobs.find(j => j.id === jobId);
  return <div className="space-y-2 text-sm">
    {current && <div className="flex flex-wrap items-center gap-2 rounded bg-white p-2"><span>Estado: <strong>{names[current.status]}</strong></span>
      {current.status !== "confirmed" && <button type="button" className="rounded border px-2 py-1" onClick={() => void mark(current.id, "confirmed")}>Salió bien</button>}
      {(current.status === "generated" || current.status === "requested") && <button type="button" className="rounded border px-2 py-1 text-red-700" onClick={() => void mark(current.id, "failed")}>Salió mal</button>}
      {current.status === "failed" && <span className="text-amber-900">Reimprima en «Reimprimir QR anteriores» con {current.first} a {current.last}.</span>}</div>}
    {jobs.length > 0 && <details><summary className="cursor-pointer">Trabajos de impresión recientes</summary><ul className="mt-1 space-y-1">{jobs.map(j => <li key={j.id}>
      {new Date(j.pdfAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {j.labelCount} etiquetas ({j.first}…{j.last}){j.reserved ? ` · ${j.reserved} nuevas` : ""} · {j.by} · <strong>{names[j.status]}</strong>{j.note ? ` · ${j.note}` : ""}</li>)}</ul></details>}
    {msg && <p className="text-red-700">{msg}</p>}
  </div>;
}
