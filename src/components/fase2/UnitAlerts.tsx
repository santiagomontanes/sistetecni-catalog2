"use client";

// Alerta visible de averías activas y herramientas de prueba instaladas, cada vez que se abre o escanea un equipo.
import { useEffect, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { readFase2Unit } from "@/app/admin/fase2/actions";
import { faultStatusLabels, severityLabels, type Alerts } from "@/lib/fase2/types";

export default function UnitAlerts({ unitId, refresh }: { unitId: string; refresh?: unknown }) {
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  useEffect(() => { let live = true; void callAdminAction(readFase2Unit, { unitId }).then(r => { if (live && r.ok) setAlerts(r.data.alerts); }); return () => { live = false; }; }, [unitId, refresh]);
  if (!alerts || (alerts.openFaults === 0 && alerts.toolsInstalled === 0 && alerts.ownRemoved === 0)) return null;
  return <div role="alert" aria-label="Alertas del equipo" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
    {alerts.openFaults > 0 && <p><strong>⚠ {alerts.openFaults} avería(s) activa(s)</strong>{alerts.criticalFaults ? ` (${alerts.criticalFaults} bloqueante/s)` : ""}: {alerts.faults.map(f => `${f.description} · ${faultStatusLabels[f.status]} · ${severityLabels[f.severity]}`).join(" | ")}</p>}
    {alerts.toolsInstalled > 0 && <p>Tiene {alerts.toolsInstalled} herramienta(s) de prueba instalada(s).</p>}
    {alerts.ownRemoved > 0 && <p>Tiene {alerts.ownRemoved} pieza(s) propia(s) retirada(s) temporalmente.</p>}
  </div>;
}
