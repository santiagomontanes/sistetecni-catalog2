// FASE 2 · tipos compartidos entre la base de datos (erp_fase2_*, erp_plan_*) y la interfaz.

export type TestResult = "passed" | "failed" | "pending" | "not_applicable" | "unable";
export type PowerResult = "yes" | "no" | "no_boot" | "intermittent" | "pending";
export type FaultStatus = "detected" | "solution_pending" | "parts_pending" | "authorization_pending" | "corrective_pending" | "in_repair" | "verification_pending" | "solved";
export type Severity = "low" | "medium" | "high" | "critical";

export type TestDefinition = { code: string; category: string; label: string; required: boolean; active: boolean; applies_to: string[]; value_unit: string | null; sort: number };
export type CurrentResult = { test_code: string; result: TestResult; measured_value: number | null; measured_unit: string | null; note: string | null; method: string | null; source: string; created_at: string };
export type Diagnosis = { id: string; unit_id: string; kind: "diagnosis" | "final_verification"; status: "in_progress" | "approved" | "rejected" | "cancelled"; power_result: PowerResult;
  holder: string; mine: boolean; started_at: string; closed_at: string | null; close_note: string | null; missingRequired: string[]; station: string | null };
export type TempChange = { id: string; kind: "tool_installed" | "own_removed"; itemId: string; code: string; itemKind: string; attrs: Record<string, unknown>; custody: string | null; openedAt: string; by: string; station: string | null };
export type FaultEvent = { action: string; from: string | null; to: string | null; note: string | null; data: Record<string, unknown>; at: string; by: string; station: string | null };
export type Fault = { id: string; unit_id: string; test_code: string | null; category: string; description: string; severity: Severity; blocking: boolean; possible_solution: string | null;
  parts_needed: string | null; cause: string | null; status: FaultStatus; created_at: string; row_version: number; events: FaultEvent[] };
export type Alerts = { openFaults: number; criticalFaults: number; faults: { id: string; description: string; status: FaultStatus; severity: Severity }[]; toolsInstalled: number; ownRemoved: number; swapParts?: SwapPart[] };
// Pieza de cambio (batería, pantalla, teclado): no detiene el paso 4; su costo entra al instalarla.
export type SwapKind = "battery" | "screen" | "keyboard";
export type SwapPart = { id: string; kind: SwapKind; forModel: string; note: string | null; source: "diagnosis" | "configuration" | "reception_review"; replacesCode?: string | null; createdAt: string; by: string | null;
  status?: "pending" | "installed" | "cancelled"; resolvedAt?: string | null; resolvedBy?: string | null; resolveNote?: string | null; componentCode?: string | null; cost?: number | null; station?: string | null };
export const swapKindLabels: Record<SwapKind, string> = { battery: "Batería", screen: "Pantalla", keyboard: "Teclado" };
// Prueba → pieza de cambio que la cubre (igual que erp_swap_kind_for_test en la base).
export function swapKindForTest(code: string): SwapKind | null {
  if (["screen", "brightness", "dead_pixels", "screen_lines"].includes(code)) return "screen";
  if (code === "keyboard") return "keyboard";
  return code.startsWith("battery") ? "battery" : null;
}
export type Fase2Unit = { deviceType: "laptop" | "desktop"; diagnosis: Diagnosis | null; results: CurrentResult[]; tests: TestDefinition[];
  diagnoses: { id: string; kind: string; status: string; power: PowerResult; startedAt: string; closedAt: string | null; note: string | null }[];
  temp: TempChange[]; faults: Fault[]; alerts: Alerts };
export type Tool = { id: string; code: string; kind: string; attrs: Record<string, unknown>; condition: string | null; location: string | null;
  inUse: { changeId: string; unitId: string; unitCode: string; since: string; station: string | null; by: string } | null };

export type Stage = "diagnosis_pending" | "diagnosis_in_progress" | "corrective_pending" | "corrective_in_progress" | "repair_verification_pending" | "config_pending" | "config_planned"
  | "components_pending" | "components_reserved" | "assembly_in_progress" | "final_verification_pending" | "hardware_verified" | "completed";

export type LocatorItem = { id: string; code: string; serial: string | null; brand: string | null; model: string | null; cpu: { manufacturer?: string; family?: string; model?: string; generation?: number } | null;
  ramGb: number; ramTech: string | null; storage: { code: string; gb: number; type: string | null; interface: string | null }[]; battery: string; location: string | null; lot: string | null;
  product: string | null; phase: string | null; stage: Stage; status: string; forSale: boolean; alerts: Alerts };
export type ComponentItem = { id: string; code: string; kind: string; attrs: Record<string, unknown>; condition: string | null; status: string; installedIn: string | null; location: string | null;
  origin: string | null; reservation: { planId: string; unitCode: string | null } | null; cost: number | null };

export type Need = { kind: string; tech: string; form: string; gb: number | null; quantity: number; groupKey: string; compatibilityPending: boolean };
export type PlanUnit = { planUnitId: string; unitId: string; code: string; targetId: string; target: string; status: string; stage: Stage; needs: Need[];
  keep: { code: string; gb: number }[]; remove: { id: string; code: string; gb: number }[]; profile: Record<string, unknown>; reserved: { id: string; componentId: string; code: string; groupKey: string }[];
  blocked: { kind: string; code: string; detail: string }[]; hardware: Record<string, unknown> | null };
export type Group = { groupKey: string; kind: string; tech: string; form: string; gb: string | null; required: number; compatibilityPending: boolean; reserved: number; available: number;
  pendingPurchase: number; shortageNow: number; shortageProjected: number; unitCost: number | null; costSource: string; capital: number | null;
  costDate: string | null; lastPurchase: { cost: number; date: string } | null; average: { cost: number; count: number; from: string; to: string } | null; suppliers: string[] };
export type Target = { id: string; name: string; ram_total_gb: number | null; storage_gb: number | null; storage_type: string | null; storage_interface: string | null; battery_required: boolean;
  other_parts: string | null; product_id: string | null; quantity: number | null; assigned: number; completed: number; productStock: number; productTitle: string | null };
export type PlanRequest = { id: string; number: string; status: string; budget: number | null; incomplete: boolean; requestedAt: string;
  lines: { id: string; groupKey: string; quantity: number; received: number; unitCost: number | null; source: string | null }[] };
export type Capital = { initial: number | null; correctives: number; reservedPartsValue: number; approvedBudget: number; budget: number | null; financingRequested: number | null;
  contributed: number | null; ownCash: number | null; purchasesMade: number | null; paymentsMade: number | null };
export type PlanSummary = { plan: { id: string; name: string; status: string; lot_id: string | null; version: number; notes: string | null }; targets: Target[]; units: PlanUnit[]; groups: Group[];
  capitalIncomplete: boolean; capitalRequired: number | null; infeasible: { code: string; blocked: { code: string; detail: string }[] }[]; compatibilityPending: boolean; lotUnitsWithoutPlan: { unitId: string; code: string; profile: Record<string, unknown>; stage: Stage }[];
  requests: PlanRequest[]; capital: Capital | null; versions: { version: number; action: string; reason: string | null; at: string; by: string }[] };
export type PlanList = { plans: { id: string; name: string; status: string; lotId: string | null; lot: string | null; units: number; completed: number; updatedAt: string }[];
  lots: { id: string; number: string; supplier: string | null; purchasedOn: string | null; units: number }[] };
export type Dashboard = { stages: Partial<Record<Stage, number>>; pendingInConfiguredLocations: number;
  pendingList: { id: string; code: string; stage: Stage; location: string | null; alerts: Alerts; profile?: UnitSpecs | null }[]; notPowering: number; openFaults: number; correctivesDone: number;
  toolsTotal: number; toolsInstalled: number; toolsOverdue: number; toolsDefective: number; plansOpen: number; requests: Record<string, number>; capitalPendingApproval: number | null;
  lots: { id: string; number: string; units: number; completed: number }[] };
export type UpdatedCost = { historic: number | null; transferredOut: number; installedParts: number; directCosts: number; updated: number | null; provisional: boolean; pending: Record<string, unknown> };

export const resultLabels: Record<TestResult, string> = { passed: "Aprobada", failed: "Falla", pending: "Pendiente", not_applicable: "No aplica", unable: "No se pudo comprobar" };
export const powerLabels: Record<PowerResult, string> = { yes: "Sí enciende", no: "No enciende", no_boot: "Enciende, pero no inicia", intermittent: "Intermitente", pending: "Pendiente de comprobar" };
export const faultStatusLabels: Record<FaultStatus, string> = { detected: "Detectada", solution_pending: "Pendiente de determinar solución", parts_pending: "Pendiente de repuesto",
  authorization_pending: "Pendiente de autorización", corrective_pending: "Pendiente de correctivo", in_repair: "En reparación", verification_pending: "Pendiente de verificación", solved: "Solucionada" };
export const severityLabels: Record<Severity, string> = { low: "Baja", medium: "Media", high: "Alta", critical: "Crítica" };
export const stageLabels: Record<Stage, string> = { diagnosis_pending: "Pendiente de diagnóstico", diagnosis_in_progress: "Diagnóstico en proceso", corrective_pending: "Pendiente de correctivo",
  corrective_in_progress: "Correctivo en proceso", repair_verification_pending: "Pendiente de verificar reparación", config_pending: "Pendiente de definir configuración",
  config_planned: "Configuración planificada", components_pending: "Pendiente de componentes", components_reserved: "Componentes reservados", assembly_in_progress: "Ensamble de hardware en proceso",
  final_verification_pending: "Pendiente de verificación final", hardware_verified: "Hardware verificado · listo para cerrar", completed: "Configuración final terminada — listo para el paso 5" };
export const locationPurposeLabels: Record<string, string> = { fase2_pending: "Pendientes de diagnóstico", diagnosis_station: "Estación de pruebas", corrective: "Pendientes de correctivo", warehouse: "Bodega",
  parts_pending: "Pendientes de componentes", verification: "Pendientes de verificación", ready_for_prep: "Listos para alistamiento", tool_storage: "Herramientas de prueba" };
export const finishBlockLabels: Record<string, string> = { diagnosis_not_approved: "No tiene un diagnóstico aprobado", diagnosis_in_progress: "Hay un diagnóstico abierto",
  blocking_faults: "Hay averías activas que impiden continuar", corrective_not_verified: "Hay correctivos sin verificar", temp_changes_open: "Hay herramientas o piezas propias por devolver",
  hardware_not_reverified: "Se cambió hardware después del último diagnóstico aprobado: haga la verificación final", no_configuration: "No tiene configuración final: defínala en el producto (paso 1), personalícela en este equipo o asígnelo a un plan",
  configuration_not_installed: "La RAM o el almacenamiento definitivos no están instalados como en el plan", other_parts_pending: "Faltan otros componentes requeridos que no son piezas de cambio (el administrador puede autorizarlo con motivo)",
  open_faults_need_note: "Quedan averías no bloqueantes: escriba una nota que las documente", destination_required: "Elija la ubicación de destino" };

// Nombre legible de un grupo de piezas: "ram|DDR4|SODIMM|8" → "RAM DDR4 SODIMM 8 GB".
// Batería, pantalla y teclado: «shown» es el modelo tal como se escribió (la clave va en minúsculas).
export function groupName(key: string, shown?: string | null): string {
  const [kind, k2, form, gb] = key.split("|");
  const tech = ["battery", "screen", "keyboard"].includes(kind) && shown ? shown : k2;
  if (kind === "ram") return `RAM ${tech === "?" ? "(tecnología por verificar)" : tech} ${form} ${gb} GB`;
  if (kind === "storage") return `${tech} ${form === "?" ? "(interfaz por verificar)" : form === "M2_SATA" ? "M.2 SATA" : form} ${Number(gb) >= 1000 ? `${Number(gb) / 1000} TB` : `${gb} GB`}`;
  if (kind === "battery") return `Batería ${tech}`;
  if (kind === "screen") return `Pantalla ${tech}`;
  if (kind === "keyboard") return `Teclado ${tech}`;
  return key;
}
export const cop = (v: number | string | null | undefined) => (v == null ? "—" : `$${Number(v).toLocaleString("es-CO")}`);

// Resumen técnico corto de un equipo (marca y modelo, procesador, RAM y disco) para listas.
export type UnitSpecs = Pick<LocatorItem, "brand" | "model" | "cpu" | "ramGb" | "ramTech" | "storage">;
export function specParts(p: Partial<UnitSpecs> | null | undefined) {
  if (!p) return { name: "", cpu: "", ram: "", disk: "" };
  const name = [p.brand, p.model].filter(Boolean).join(" ");
  const c = p.cpu;
  const cpu = c ? [c.manufacturer, c.family, c.model, c.generation ? `${c.generation}.ª gen` : ""].filter(Boolean).join(" ") : "";
  const ram = Number(p.ramGb) > 0 ? `RAM ${Number(p.ramGb)} GB${p.ramTech ? ` ${p.ramTech}` : ""}` : "Sin RAM";
  const disk = (p.storage ?? []).map(d => [String(d.type ?? "").toUpperCase(), d.interface && d.interface !== d.type ? String(d.interface).toUpperCase() : "", `${Number(d.gb)} GB`].filter(Boolean).join(" ")).join(" + ") || "Sin disco";
  return { name, cpu, ram, disk };
}
