"use client";

// Hoja de vida de un computador o pieza: todo lo que le ha pasado, en orden, con quién y desde qué estación.
import { useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { getUnitLifecycle, type Lifecycle, type LifecycleEvent } from "@/app/admin/fase2/actions";
import { deviceTypeLabel, physicalLabel } from "@/lib/workshop/presets";
import { cop } from "@/lib/fase2/types";

const phaseNames: Record<string, string> = { reception: "Recepción", diagnosis: "Diagnóstico", technical: "Preparación técnica", aesthetic: "Diseño y acabado", final_check: "Revisión final", ready: "Lista para venta", repair: "Reparación", warehouse: "Bodega" };
const statusNames: Record<string, string> = { inspection: "En revisión", available: "Disponible", reserved: "Reservado", sold: "Vendido", repair: "En reparación", warranty: "En garantía", returned: "Devuelto", retired: "Retirado" };
const swapNames: Record<string, string> = { battery: "batería", screen: "pantalla", keyboard: "teclado" };
const titles: Record<string, string> = {
  receipt: "Recepción", receipt_correction: "Corrección de la recepción", move: "Traslado", phase: "Cambio de fase", component_move: "Pieza", check: "Control final",
  software: "Programa instalado", configuration: "Datos comerciales (CPU y pantalla)", disposition: "Destino del equipo", correct_unit: "Corrección de la recepción", part_review: "Verificación de piezas",
  extra_work: "Arreglo adicional", extra_work_reverse: "Arreglo adicional anulado", repair_send: "Enviado a reparación", repair_return: "Volvió de reparación", hardware_profile: "Ficha técnica actualizada",
  "fase2.diagnosis_start": "Diagnóstico iniciado", "fase2.diagnosis_close": "Diagnóstico cerrado", "fase2.diagnosis_takeover": "Diagnóstico tomado por otro técnico", "fase2.tool_install": "Herramienta de prueba instalada",
  "fase2.tool_return": "Herramienta de prueba devuelta", "fase2.own_remove": "Pieza propia retirada temporalmente", "fase2.own_reinstall": "Pieza propia reinstalada", "fase2.finish": "Configuración final terminada",
  "fase2.reopen": "Configuración final reabierta", "fase2.swap_add": "Pieza marcada para cambiar", "fase2.swap_install": "Pieza de cambio instalada", "fase2.swap_cancel": "Pieza de cambio cancelada",
  "fase2.import_apply": "Informe de diagnóstico importado", status: "Estado comercial", sale: "Venta", "cost.cost": "Costo", "cost.reversal": "Costo revertido",
  "fault.created": "Avería reportada", "fault.updated": "Avería actualizada", "fault.corrective": "Correctivo registrado", "fault.verified": "Avería solucionada y verificada", "fault.verify_failed": "Avería: sigue fallando",
  "fault.reopened": "Avería reabierta", "fault.escalated": "Avería dejada para el encargado",
};
const when = (d: string) => new Date(d).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" });

function detailText(e: LifecycleEvent): string {
  const d = e.detail ?? {};
  const parts: string[] = [];
  if (e.type === "receipt" || e.type === "receipt_correction") parts.push([d.brand, d.model].filter(Boolean).join(" "), d.deviceType ? deviceTypeLabel(String(d.deviceType)) : "", d.physical ? `estado ${physicalLabel(String(d.physical)).toLowerCase()}` : "", d.cost != null ? `costo ${cop(Number(d.cost))}` : "");
  if (d.location) parts.push(`a ${d.location}`);
  if (d.phase) parts.push(phaseNames[String(d.phase)] ?? String(d.phase));
  if (e.type === "component_move" || d.component) parts.push(`${d.direction === "remove" ? "retirada" : d.direction === "install" ? "instalada" : ""} ${d.component ?? ""}`.trim());
  if (e.type.startsWith("fase2.swap") && d.kind) parts.push(swapNames[String(d.kind)] ?? String(d.kind));
  if (d.label) parts.push(String(d.label));
  if (d.fault) parts.push(String(d.fault));
  if (e.type === "status") parts.push(`${statusNames[String(d.from)] ?? d.from ?? "—"} → ${statusNames[String(d.to)] ?? d.to}`);
  if (e.type === "sale") parts.push(`venta ${d.sale ?? ""}${d.customer ? ` · ${d.customer}` : ""}${d.warrantyMonths ? ` · garantía ${d.warrantyMonths} meses` : ""}${d.price != null ? ` · ${cop(Number(d.price))}` : ""}`);
  if (e.type.startsWith("cost.") && d.amount != null) parts.push(cop(Number(d.amount)));
  return parts.filter(Boolean).join(" · ");
}

export default function UnitLifecycle({ unitId }: { unitId: string }) {
  const [data, setData] = useState<Lifecycle | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { let live = true; void callAdminAction(getUnitLifecycle, { unitId }).then(r => { if (!live) return; if (r.ok) setData(r.data); else setErr(r.message); }); return () => { live = false; }; }, [unitId]);
  if (err) return <p className="text-sm text-red-700">{err}</p>;
  if (!data) return <p className="text-sm text-muted">Cargando hoja de vida…</p>;
  return <div className="space-y-3" aria-label="Hoja de vida">
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
      <dt className="text-muted">Equipo</dt><dd>{data.code}{data.deviceType ? ` · ${deviceTypeLabel(data.deviceType)}` : ""}{[data.brand, data.model].filter(Boolean).length ? ` · ${[data.brand, data.model].filter(Boolean).join(" ")}` : ""}{data.serial ? ` · serial ${data.serial}` : ""}</dd>
      {data.reception && <><dt className="text-muted">Recibido por</dt><dd>{data.reception.by ?? "—"} · {when(data.reception.at)}{data.reception.station ? ` · estación ${data.reception.station}` : ""}{data.reception.physical ? ` · estado ${physicalLabel(data.reception.physical).toLowerCase()}` : ""}</dd></>}
      <dt className="text-muted">Hoy</dt><dd>{statusNames[data.status] ?? data.status}{data.phase ? ` · ${phaseNames[data.phase] ?? data.phase}` : ""}{data.location ? ` · ${data.location}` : ""}{data.product ? ` · ${data.product}` : ""}</dd>
    </dl>
    <ol className="relative space-y-3 border-l-2 border-primary/20 pl-4">{data.events.map((e, i) => <li key={i} className="text-sm">
      <span aria-hidden className="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full border-2 border-white bg-primary" />
      <p><strong>{titles[e.type] ?? e.type}</strong>{detailText(e) ? ` · ${detailText(e)}` : ""}</p>
      <p className="text-xs text-muted">{when(e.at)}{e.by ? ` · ${e.by}` : ""}{e.station ? ` · estación ${e.station}` : ""}{e.reason ? ` · ${e.reason}` : ""}</p>
    </li>)}</ol>
    {data.events.length === 0 && <p className="text-sm text-muted">Sin movimientos registrados.</p>}
  </div>;
}
