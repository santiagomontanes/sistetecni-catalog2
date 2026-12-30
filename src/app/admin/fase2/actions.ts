"use server";

// FASE 2 · acciones del servidor. Toda regla vive en la base (erp_fase2_command, erp_plan_command): aquí solo se valida la forma.
import { z } from "zod";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import type { ErpPermission } from "@/lib/erpAuth/types";
import { finishBlockLabels, type ComponentItem, type Dashboard, type Fase2Unit, type LocatorItem, type PlanList, type PlanRequest, type PlanSummary, type SwapPart, type Tool, type UpdatedCost } from "@/lib/fase2/types";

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
  fase2_already_completed: "Este equipo ya terminó la configuración final.",
  fase2_finish_blocked: "Todavía no se puede terminar la configuración final",
  fase2_plan_infeasible: "El plan tiene objetivos técnicamente imposibles (ranuras, máximo de RAM o conexión de disco). Cámbielos o quite esos equipos",
  fase2_request_unverified: "Hay piezas con compatibilidad sin verificar. Verifique la ficha técnica de los equipos o apruebe aceptándolo explícitamente con un motivo.",
  fase2_reference_requires_verified: "Para compartir la ficha con el modelo, marque como verificada la sección de RAM o de almacenamiento.",
  fase2_model_unknown: "El equipo no tiene marca y modelo registrados: no se puede crear una referencia por modelo.",
  fase2_port_invalid: "Tipo de conexión de almacenamiento no válido.",
  fase2_variant_invalid: "La variante admite hasta 80 caracteres y no puede llevar «|».",
  fase2_reference_missing: "No encontré esa referencia de modelo.",
  fase2_reference_retired: "Esa referencia ya estaba retirada.",
  fase2_product_missing: "No encontré ese producto comercial.",
  fase2_override_missing: "Este equipo no tiene una personalización activa.",
  fase2_sale_item_missing: "No encontré ese ítem de venta.",
  catalog_brand_exists: "Esa marca ya está en la lista.",
  catalog_model_exists: "Ese modelo ya está en la lista de esa marca.",
  catalog_name_required: "Escriba el nombre.",
  catalog_brand_missing: "Primero elija o agregue la marca.",
  catalog_missing: "No encontré esa marca o modelo.",
  catalog_invalid_request: "Datos no válidos.",
  swap_already_pending: "Esa pieza ya está marcada para cambiar en este equipo.",
  swap_old_location_required: "Indique dónde queda guardada la pieza vieja que sale del equipo.",
  swap_model_required: "Escriba la marca y el modelo del equipo para el que es la pieza.",
  swap_missing: "No encontré esa pieza de cambio.",
  swap_not_pending: "Esa pieza de cambio ya se instaló o se canceló.",
  swap_kind_mismatch: "Esa pieza es de otro tipo (por ejemplo, un teclado en lugar de una pantalla).",
  swap_component_not_tested: "Esa pieza no está marcada como Funcional. Pruébela antes de instalarla.",
  swap_model_mismatch: "Esa pieza se registró para otro modelo. Si sabe que es compatible, escriba el motivo y vuelva a instalarla.",
  workshop_component_missing: "No encontré una pieza con ese código.",
  workshop_component_unavailable: "Esa pieza no está disponible: ya está instalada, vendida o no está en existencias.",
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
const swapCmd = z.object({ action: z.enum(["swap_add", "swap_cancel", "swap_install"]), payload: z.record(z.unknown()), key: uuid });
export async function swapCommand(input: { accessToken: unknown; action: string; payload: Record<string, unknown>; key: string }) {
  try { const p = swapCmd.parse(input); return rpc<Record<string, unknown>>(input.accessToken, "inventory.manage", "erp_swap_command", { p_action: p.action, p_payload: p.payload, p_key: p.key }); }
  catch (error) { return failure(error); }
}
export async function listSwapParts(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<SwapPart[]>(input.accessToken, "inventory.read", "erp_unit_swap_parts", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
}
export type CatalogModel = { id: string; name: string; active: boolean; deviceType: "laptop" | "desktop" | null; screenInches: number | null; screenType: string | null };
export type CatalogBrand = { id: string; name: string; active: boolean; models: CatalogModel[] };
export type EquipmentCatalog = { isAdmin: boolean; brands: CatalogBrand[]; unlisted: { brand: string; model: string; units: number }[] | null };
export async function getEquipmentCatalog(input: { accessToken: unknown }) { return rpc<EquipmentCatalog>(input.accessToken, "inventory.read", "erp_equipment_catalog", {}); }
const catalogCmd = z.object({ action: z.enum(["brand_add", "brand_update", "model_add", "model_update"]), payload: z.record(z.unknown()), key: uuid });
export async function equipmentCatalogCommand(input: { accessToken: unknown; action: string; payload: Record<string, unknown>; key: string }) {
  try { const p = catalogCmd.parse(input); return rpc<{ id: string; name: string; active?: boolean }>(input.accessToken, "users.manage", "erp_equipment_catalog_command", { p_action: p.action, p_payload: p.payload, p_key: p.key }); }
  catch (error) { return failure(error); }
}
export type LifecycleEvent = { at: string; source: string; type: string; reason: string | null; by: string | null; station: string | null; detail: Record<string, unknown> | null };
export type Lifecycle = { unitId: string; code: string; kind: string; status: string; phase: string | null; deviceType: string | null; brand: string | null; model: string | null; serial: string | null;
  product: string | null; location: string | null; reception: { at: string; by: string | null; station: string | null; physical: string | null } | null; events: LifecycleEvent[] };
export async function getUnitLifecycle(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<Lifecycle>(input.accessToken, "inventory.read", "erp_unit_lifecycle", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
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
export type HardwareProfile = { profile: Record<string, unknown> | null; modelKey: string | null;
  derived: { ramSolderedGb: number; ramTech: string | null; ramModules: { code: string; gb: number }[]; ramSlotsOccupied: number; ramSlotsAvailable: number | null; storageOccupied: { code: string; port: string; gb: number }[] };
  suggestion: { modelKey: string; data: Record<string, unknown>; verifiedAt: string; verifiedBy: string; fromUnit: string | null } | null; events: { at: string; by: string; reason: string | null; station: string | null }[] };
export async function getHardwareProfile(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<HardwareProfile>(input.accessToken, "inventory.read", "erp_hardware_profile", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
}
export async function saveHardwareProfile(input: { accessToken: unknown; payload: Record<string, unknown>; key: string }) {
  try { return rpc<{ version: number }>(input.accessToken, "inventory.manage", "erp_hardware_profile_save", { p_payload: z.record(z.unknown()).parse(input.payload), p_key: uuid.parse(input.key) }); } catch (error) { return failure(error); }
}
export type HardwareReference = { modelKey: string; data: Record<string, unknown>; verifiedAt: string; verifiedBy: string | null; fromUnit: string | null; units: number;
  retiredAt: string | null; retiredBy: string | null; retireReason: string | null };
export async function listHardwareReferences(input: { accessToken: unknown }) { return rpc<HardwareReference[]>(input.accessToken, "users.manage", "erp_hardware_references", {}); }
export async function retireHardwareReference(input: { accessToken: unknown; modelKey: string; reason: string; key: string }) {
  try {
    const payload = { modelKey: z.string().min(3).max(300).parse(input.modelKey), reason: z.string().trim().min(3).max(1000).parse(input.reason) };
    return rpc<{ modelKey: string }>(input.accessToken, "users.manage", "erp_hardware_reference_retire", { p_payload: payload, p_key: uuid.parse(input.key) });
  } catch (error) { return failure(error); }
}
export type TargetConfig = { ramPhysicalGb: number | null; ramVirtualGb: number | null; storageGb: number | null; storageType: "SSD" | "HDD" | null; storageInterface: "SATA" | "NVMe" | "M2_SATA" | null;
  batteryRequired: boolean; notes?: string | null; reason?: string | null; active?: boolean; version: number; updatedAt: string };
export type NeedsResult = { needs: import("@/lib/fase2/types").Need[]; remove: { id: string; code: string; gb: number }[]; keep: { code: string; gb: number }[]; blocked: { kind: string; code: string; detail: string }[] };
export type UnitTarget = { unitId: string; productId: string | null; productTitle: string | null; product: TargetConfig | null; override: TargetConfig | null;
  effective: { source: "plan" | "unit" | "product" | null; planName?: string; targetName?: string; reason?: string; ramVirtualGb?: number | null; spec: Record<string, unknown> | null }; result: NeedsResult | null };
export type AutoNeeds = { units: { unitId: string; code: string; productTitle: string | null; source: "unit" | "product"; reason: string | null; needs: NeedsResult["needs"]; blocked: NeedsResult["blocked"] }[];
  groups: { groupKey: string; tech?: string | null; required: number; available: number; pendingPurchase: number; shortageNow: number; shortageProjected: number; compatibilityPending: boolean; unitCost: number | null; costSource: string; capital: number | null }[];
  withoutTarget: number; capitalRequired: number | null; capitalIncomplete: boolean; requests?: PlanRequest[] };
export async function getProductTarget(input: { accessToken: unknown; productId: string }) {
  try { return rpc<{ productId: string; title: string | null; config: TargetConfig | null }>(input.accessToken, "inventory.read", "erp_product_target", { p_product: uuid.parse(input.productId) }); } catch (error) { return failure(error); }
}
export async function getUnitTarget(input: { accessToken: unknown; unitId: string }) {
  try { return rpc<UnitTarget>(input.accessToken, "inventory.read", "erp_unit_target", { p_unit: uuid.parse(input.unitId) }); } catch (error) { return failure(error); }
}
export async function getAutoNeeds(input: { accessToken: unknown }) { return rpc<AutoNeeds>(input.accessToken, "inventory.read", "erp_auto_needs", {}); }
// Marca y modelo de los computadores ya recibidos: sugerencias para «para qué equipo» de un repuesto.
export async function listKnownModels(input: { accessToken: unknown }) { return rpc<string[]>(input.accessToken, "inventory.read", "erp_known_models", {}); }
const gb = z.union([z.number().int().min(0).max(32768), z.null()]);
const targetPayload = z.object({ scope: z.enum(["product", "unit", "unit_clear"]), id: uuid, version: z.number().int().positive().optional(), ramPhysicalGb: gb.optional(), ramVirtualGb: gb.optional(),
  storageGb: gb.optional(), storageType: z.enum(["SSD", "HDD"]).nullable().optional(), storageInterface: z.enum(["SATA", "NVMe", "M2_SATA"]).nullable().optional(), batteryRequired: z.boolean().optional(),
  notes: z.string().max(500).optional(), reason: z.string().max(500).optional() });
export async function saveTargetConfig(input: { accessToken: unknown; payload: z.input<typeof targetPayload>; key: string }) {
  try { return rpc<{ id: string; version: number }>(input.accessToken, "inventory.manage", "erp_target_config_save", { p_payload: targetPayload.parse(input.payload), p_key: uuid.parse(input.key) }); } catch (error) { return failure(error); }
}
export async function adjustSaleCost(input: { accessToken: unknown; payload: { saleItemId: string; amount: string; reason: string; resolvesPending?: boolean }; key: string }) {
  try {
    const payload = z.object({ saleItemId: uuid, amount: z.string().regex(/^-?\d{1,9}$/).refine(v => Number(v) !== 0, "El ajuste no puede ser 0"), reason: z.string().trim().min(3).max(1000), resolvesPending: z.boolean().optional() }).parse(input.payload);
    return rpc<{ id: string }>(input.accessToken, "profitability.manage", "erp_sale_cost_adjust", { p_payload: payload, p_key: uuid.parse(input.key) });
  } catch (error) { return failure(error); }
}
export async function setImportEnabled(input: { accessToken: unknown; enabled: boolean }) {
  return rpc<null>(input.accessToken, "users.manage", "erp_fase2_settings_set", { p_import_enabled: z.boolean().parse(input.enabled) });
}
