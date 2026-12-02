"use server";

// FASE 2 · acciones del servidor. Toda regla vive en la base (erp_fase2_command, erp_plan_command): aquí solo se valida la forma.
import { z } from "zod";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import type { ErpPermission } from "@/lib/erpAuth/types";
import { finishBlockLabels, type ComponentItem, type Dashboard, type Fase2Unit, type LocatorItem, type PlanList, type PlanSummary, type Tool, type UpdatedCost } from "@/lib/fase2/types";

export type Fase2Result<T> = { ok: true; data: T } | { ok: false; error: string; message: string };

const messages: Record<string, string> = {
  workshop_disabled: "El taller está desactivado. El administrador debe activarlo.",
  workshop_idempotency_conflict: "Esa operación ya se registró con otros datos. Recargue y vuelva a intentarlo.",
  workshop_version_conflict: "Otra persona cambió este registro. Recargue antes de continuar.",
  workshop_reason_required: "Escriba el motivo o la observación (mínimo 3 caracteres).",
  workshop_unit_missing: "No encontré ese computador.",
  erp_forbidden: "Su usuario no tiene permiso para esta acción.",
  fase2_diagnosis_held: "Otro técnico tiene abierto el diagnóstico de este equipo",
  fase2_diagnosis_not_holder: "Este diagnóstico lo lleva otro técnico. Tómelo con motivo para continuar.",
  fase2_diagnosis_closed: "Ese diagnóstico ya está cerrado.",
  fase2_diagnosis_missing: "No hay un diagnóstico abierto para este equipo.",
  fase2_tool_in_use: "Esa herramienta está instalada en otro equipo",
  fase2_tool_defective: "Esa herramienta está marcada como defectuosa. No se puede usar en pruebas.",
  fase2_tool_missing: "Ese código no corresponde a una herramienta de prueba.",
  fase2_tool_not_installable: "Las herramientas de prueba no se instalan de forma definitiva ni se reservan.",
  fase2_tool_installed_part: "Esa pieza está instalada en un equipo. Retírela antes de convertirla en herramienta.",
  fase2_tool_in_use_mark: "La herramienta está instalada en un equipo.",
  fase2_component_reserved_other: "Esa pieza está reservada para otro equipo o plan.",
  fase2_component_reserved: "Esa pieza ya está reservada.",
  fase2_component_not_matching: "Esa pieza no coincide con lo que necesita el grupo (tipo, tecnología, formato o capacidad) o no está funcional.",
  fase2_component_not_in_unit: "Esa pieza no está instalada en este equipo.",
  fase2_component_fixed: "Es una pieza soldada o integrada: no se retira.",
  fase2_component_already_out: "Esa pieza ya está fuera del equipo temporalmente.",
  fase2_custody_required: "Indique dónde queda guardada la pieza mientras dura la prueba.",
  fase2_temp_changes_open: "Hay herramientas de prueba o piezas propias fuera de lugar. Devuélvalas antes de cerrar.",
  fase2_power_not_ok: "Para aprobar, el equipo debe encender.",
  fase2_required_tests_pending: "Faltan pruebas obligatorias por aprobar",
  fase2_blocking_faults: "Hay averías activas que impiden aprobar.",
  fase2_reject_requires_fault: "Para dejarlo pendiente de correctivo, registre al menos una avería.",
  fase2_na_requires_note: "«No aplica» necesita una justificación corta.",
  fase2_test_unknown: "Esa prueba no existe o está desactivada",
  fase2_fault_status_requires_flow: "«Solucionada» y «Pendiente de verificación» solo se alcanzan registrando el correctivo y verificándolo.",
  fase2_fault_solved_use_reopen: "La avería está solucionada. Para cambiarla, reábrala con motivo.",
  fase2_fault_not_pending_verification: "Primero registre el correctivo.",
  fase2_procedure_required: "Describa el procedimiento realizado.",
  fase2_fault_description_required: "Describa el problema (mínimo 3 caracteres).",
  fase2_plan_missing: "No encontré ese plan.",
  fase2_plan_closed: "Ese plan está cerrado.",
  fase2_plan_not_draft: "El plan ya estaba aprobado.",
  fase2_unit_not_in_lot: "Ese equipo no pertenece al lote del plan",
  fase2_unit_not_in_plan: "Ese equipo no está en el plan.",
  fase2_request_invalid_status: "Ese cambio de estado no es válido para la solicitud.",
  fase2_line_complete: "Esa línea ya está recibida completa.",
  fase2_import_disabled: "La importación de informes está desactivada hasta que exista el software de diagnóstico.",
  fase2_import_duplicate: "Ese informe ya se importó.",
  fase2_import_mismatch: "El informe es de otro equipo o trae resultados inválidos. Solo el administrador puede aplicarlo, con motivo.",
  fase2_import_invalid: "El archivo no cumple el formato sistetecni.diagnostic/1.",
  fase2_already_completed: "Este equipo ya completó la FASE 2.",
  fase2_finish_blocked: "Todavía no se puede cerrar la FASE 2",
};

function failure(error: unknown): Fase2Result<never> {
  if (error instanceof z.ZodError) return { ok: false, error: "VALIDATION", message: error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const message = error instanceof Error ? error.message : "";
  const key = Object.keys(messages).sort((a, b) => b.length - a.length).find(k => message.includes(k));
  if (key) {
    const detail = message.split(`${key}:`)[1]?.trim();
    if (key === "fase2_finish_blocked" && detail) return { ok: false, error: key, message: `${messages[key]}: ${detail.split(",").map(d => finishBlockLabels[d] ?? d).join(" · ")}.` };
    return { ok: false, error: key, message: detail ? `${messages[key]}: ${detail}.` : messages[key] };
  }
  if (/permiso|autenticado|Sesión|permission/.test(message)) return { ok: false, error: "FORBIDDEN", message: "Su sesión no tiene permiso para esta operación." };
  return { ok: false, error: "FASE2_ERROR", message: "No fue posible completar la operación. Puede reintentar: no se duplica." };
}

const uuid = z.string().uuid();
async function rpc<T>(token: unknown, permission: ErpPermission, fn: string, args: Record<string, unknown>): Promise<Fase2Result<T>> {
  try {
    const { client } = await requireErpPermission(token, permission);
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(error.message);
    return { ok: true, data: data as T };
  } catch (error) { return failure(error); }
}

const command = z.object({ action: z.string().regex(/^[a-z_]{3,40}$/), payload: z.record(z.unknown()), key: uuid });
export async function fase2Command(input: { accessToken: unknown; action: string; payload: Record<string, unknown>; key: string }) {
  try { const p = command.parse(input); return rpc<Record<string, unknown>>(input.accessToken, "inventory.manage", "erp_fase2_command", { p_action: p.action, p_payload: p.payload, p_key: p.key }); }
  catch (error) { return failure(error); }
}
export async function planCommand(input: { accessToken: unknown; action: string; payload: Record<string, unknown>; key: string }) {
  try { const p = command.parse(input); return rpc<Record<string, unknown>>(input.accessToken, "inventory.manage", "erp_plan_command", { p_action: p.action, p_payload: p.payload, p_key: p.key }); }
  catch (error) { return failure(error); }
}
export async function readFase2Unit(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<Fase2Unit>(input.accessToken, "inventory.read", "erp_fase2_read", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
}
export async function listTools(input: { accessToken: unknown }) { return rpc<Tool[]>(input.accessToken, "inventory.read", "erp_fase2_tools", {}); }
export async function getDashboard(input: { accessToken: unknown; filters: Record<string, string> }) {
  try { return rpc<Dashboard>(input.accessToken, "inventory.read", "erp_fase2_dashboard", { p_filters: z.record(z.string().max(80)).parse(input.filters) }); } catch (error) { return failure(error); }
}
const filters = z.record(z.union([z.string().max(120), z.number(), z.boolean()]));
export async function locateUnits(input: { accessToken: unknown; filters: Record<string, unknown>; offset: number }) {
  try { return rpc<{ total: number; offset: number; items: LocatorItem[] }>(input.accessToken, "inventory.read", "erp_unit_locator", { p_filters: filters.parse(input.filters), p_offset: z.number().int().min(0).max(100000).parse(input.offset) }); }
  catch (error) { return failure(error); }
}
export async function locateComponents(input: { accessToken: unknown; filters: Record<string, unknown>; offset: number }) {
  try { return rpc<{ total: number; items: ComponentItem[] }>(input.accessToken, "inventory.read", "erp_component_locator", { p_filters: filters.parse(input.filters), p_offset: z.number().int().min(0).max(100000).parse(input.offset) }); }
  catch (error) { return failure(error); }
}
export async function getPlans(input: { accessToken: unknown }) { return rpc<PlanList>(input.accessToken, "inventory.read", "erp_plans_list", {}); }
export async function getPlan(input: { accessToken: unknown; planId: string }) {
  try { return rpc<PlanSummary>(input.accessToken, "inventory.read", "erp_plan_summary", { p_plan: uuid.parse(input.planId) }); } catch (error) { return failure(error); }
}
export async function getUnitCost(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<UpdatedCost>(input.accessToken, "profitability.view", "erp_unit_cost_view", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
}
export async function setImportEnabled(input: { accessToken: unknown; enabled: boolean }) {
  return rpc<null>(input.accessToken, "users.manage", "erp_fase2_settings_set", { p_import_enabled: z.boolean().parse(input.enabled) });
}
