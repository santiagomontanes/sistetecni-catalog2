"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import { getAdminClient } from "@/supabase/admin";
import { locationQr, validateWorkshopCommand } from "@/lib/workshop/validation";
import { partKinds, labelKindFromCode, labelKindName } from "@/lib/workshop/partKinds";
import { MAX_CELLS, planSheets, sheetCellFit, sheetGeometry } from "@/lib/workshop/sheetTemplate";
import { buildLabelsPdf, buildLabelsPdfGroups, buildSheetLabelsPdf, type SheetLabel, CAPTION_MAX, type LabelGroup, LABEL_PRESETS, QR_CM_MAX, QR_CM_MIN, type LabelSpec } from "@/lib/workshop/labelsPdf";
import type { CpuEntry, OpenLot, UnitCosts, WorkshopData, WorkshopResult, WorkshopUnit } from "@/lib/workshop/types";

const messages: Record<string, string> = {
  print_job_invalid_step: "Ese trabajo de impresión ya está cerrado.",
  print_job_missing: "No encontré ese trabajo de impresión.",
  workshop_location_kind_not_allowed: "Esa ubicación no admite este tipo de elemento. Elija otra o pida al administrador ajustar sus restricciones.",
  workshop_location_kinds_invalid: "Tipos de elemento no válidos para la ubicación.",
  cost_allocation_exceeds_available: "Ese valor supera el costo que le queda al equipo. No se puede repartir más que el costo histórico.",
  cost_allocation_already_assigned: "Esa pieza ya tiene costo asignado. Para cambiarlo, reverse primero la asignación.",
  cost_allocation_not_from_source: "Esa pieza no salió de este equipo.",
  cost_allocation_source_cost_unknown: "El equipo no tiene costo de adquisición conocido. Defínalo antes de repartir.",
  cost_allocation_target_has_own_cost: "Esa pieza tiene costo de compra propio; no recibe costo del equipo.",
  cost_allocation_unit_locked: "Un equipo o pieza vendido o retirado no cambia de costo.",
  cost_allocation_not_active: "Esa asignación ya fue reversada.",
  cost_allocation_exceeds_historic: "No se puede bajar el costo del equipo por debajo de lo ya transferido a sus piezas.",
  cost_allocation_invalid: "Revise el valor: pesos enteros mayores a cero.",
  workshop_draft_physical: "La etiqueta ya está pegada en el equipo (o salió una pieza de él). Solo el administrador puede cancelar, anulando la etiqueta.",
  workshop_draft_photo_missing: "Esa foto ya no está en el borrador.",
  workshop_draft_photos_limit: "Máximo 30 fotos por borrador.",
  invalid_report_range: "Revise los filtros: la fecha inicial debe ser anterior a la final y el rango de máximo un año.",
  workshop_location_missing: "No existe esa ubicación. Revise la etiqueta o créela en «Preparar taller».",
  workshop_qr_reserved: "Otra persona está registrando esta etiqueta (borrador abierto). Pídale que la termine o la libere, o espere a que venza.",
  workshop_draft_required: "Guarde primero el borrador de la recepción para registrar piezas retiradas.",
  workshop_draft_part_invalid: "Esa pieza ya está enlazada a otro equipo o no salió de esta recepción.",
  workshop_draft_missing: "Ya no hay un borrador abierto para esa etiqueta.",
  workshop_draft_invalid: "El borrador es demasiado grande o no es válido.",
  workshop_cpu_invalid: "El procesador no coincide con el catálogo. Elija de las listas o márquelo como pendiente.",
  workshop_cpu_family_missing: "Esa familia no existe en el catálogo. Agréguela primero.",
  workshop_cpu_generation_invalid: "Elija una generación válida para esa familia.",
  workshop_cpu_duplicate: "Ese procesador ya está en el catálogo.",
  workshop_fixed_capacity_required: "Falta la capacidad de la RAM o del disco soldado / integrado: elíjala en «Capacidad» (la observación no cuenta).",
  workshop_part_fixed_cannot_remove: "Una pieza soldada o integrada no se puede retirar en la recepción.",
  workshop_part_installation_invalid: "Indique cómo está montada la pieza.",
  workshop_part_action_invalid: "Indique si la pieza se conserva o se retira.",
  workshop_lot_mismatch: "Esa etiqueta se imprimió para otro lote. Elija ese lote o use otra etiqueta.",
  workshop_lot_closed: "El lote está cerrado. Un administrador puede reabrirlo en Lotes y remates.",
  workshop_lot_missing: "El lote ya no existe. Recargue la página.",
  workshop_phase_retired: "Bodega ya no es una fase: traslade el equipo a la ubicación «Bodega» y elija otra fase.",
  workshop_disposition_invalid: "Elija un destino válido.",
  workshop_parts_pending: "Hay piezas con cambio pendiente (revisión de piezas o piezas de cambio: batería, pantalla, teclado). Instale el repuesto o anule la anotación antes de dejar el equipo disponible, reservarlo o venderlo.",
  workshop_review_note_required: "Escriba la anotación de la pieza (mínimo 3 letras).",
  workshop_review_attributes_invalid: "Indique al menos un dato real de la pieza para corregirla.",
  workshop_replacement_invalid: "Ese repuesto no está libre o no es del mismo tipo que la pieza.",
  workshop_replacement_not_installed: "El repuesto todavía no está instalado en este equipo.",
  workshop_disabled: "El taller está desactivado. Un administrador puede activarlo después de aplicar y verificar la migración.",
  workshop_version_conflict: "Otra sesión modificó esta unidad. Recargue la ficha y revise los cambios antes de guardar de nuevo.",
  workshop_qr_not_free: "La etiqueta ya fue asignada o anulada. No se creó otra unidad.",
  workshop_qr_missing: "QR no encontrado. Genere las etiquetas desde el taller.",
  workshop_required_checks_missing: "Faltan controles obligatorios aprobados o justificados como no aplicables.",
  workshop_product_required: "Asocie primero el producto del catálogo desde estética.",
  workshop_not_ready: "La unidad debe completar control final y pasar a lista para venta.",
  workshop_component_unavailable: "El componente no está disponible o aún no está probado como funcional.",
  workshop_cost_owned_by_purchase: "El costo de esta unidad viene de una compra registrada y no se puede corregir aquí.",
  workshop_cost_invalid: "El costo debe ser un número entero de pesos.",
  workshop_condition_invalid: "La clasificación debe ser Bueno, Regular o Malo.",
  workshop_component_not_installed: "Uno de los componentes ya no está instalado en este equipo. Recargue la ficha.",
  workshop_qr_kind_mismatch: "Esa etiqueta es de otro tipo de pieza (por ejemplo, una etiqueta de disco no sirve para una memoria). Use una etiqueta del mismo tipo o déjelo vacío para crear una nueva.",
  workshop_extra_name_required: "Escriba el nombre del arreglo (entre 3 y 120 letras).",
  workshop_extra_amount_invalid: "El valor debe ser un número entero de pesos mayor a 0.",
  workshop_extra_missing: "Ese arreglo adicional no existe en este equipo.",
  workshop_extra_already_reversed: "Ese arreglo adicional ya fue anulado.",
  workshop_already_in_repair: "El equipo ya está en reparación.",
  workshop_not_in_repair: "El equipo no está en reparación.",
  workshop_unit_locked_commercially: "La unidad está vendida, reservada o retirada; resuelva primero su estado comercial.",
  workshop_idempotency_conflict: "Este identificador de operación ya se usó con datos diferentes.",
  workshop_incompatible_ram: "La generación de RAM no coincide con la especificación verificada del equipo.",
  workshop_incompatible_ram_format: "El formato de RAM no coincide con el equipo.",
  workshop_incompatible_storage_interface: "La interfaz del disco no está entre las interfaces verificadas del equipo.",
  workshop_incompatible_charger_connector: "El conector del cargador no coincide con el verificado para el equipo.",
  workshop_incompatible_charger_voltage: "El voltaje del cargador no coincide con el requerido por el equipo.",
  workshop_location_required: "Seleccione una ubicación activa.",
  workshop_receive_existing_first: "Esta unidad aún usa el flujo anterior. Para incorporarla al taller, escanee un QR libre y registre su recepción indicando el STU de la unidad existente.",
};
function failure(error: unknown): WorkshopResult<never> {
  if (error instanceof z.ZodError) return { ok: false, error: "VALIDATION", message: error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const message = error instanceof Error ? error.message : "";
  const key = Object.keys(messages).find(k => message.includes(k));
  if (key) return { ok: false, error: key, message: messages[key] };
  if (/permiso|autenticado|Sesión|permission_denied/.test(message)) return { ok: false, error: "FORBIDDEN", message: "Su sesión no tiene permiso para esta operación." };
  return { ok: false, error: "WORKSHOP_ERROR", message: "No fue posible completar la operación. Revise los datos, permisos y la migración del taller. Puede reintentar sin duplicar la operación." };
}
export async function readWorkshop(input: { accessToken: unknown; unitId?: string; search?: string; offset?: number }): Promise<WorkshopResult<WorkshopData>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const parsed = z.object({ unitId: z.string().uuid().optional(), search: z.string().max(150).default(""), offset: z.number().int().min(0).max(100000).default(0) }).parse(input);
    const { data, error } = await client.rpc("erp_workshop_read", { p_unit_id: parsed.unitId ?? null, p_search: parsed.search, p_offset: parsed.offset });
    if (error) throw new Error(error.message);
    const result = data as WorkshopData;
    if (parsed.unitId) {
      const extras = await client.rpc("erp_workshop_extras", { p_unit: parsed.unitId });
      if (extras.error) throw new Error(extras.error.message);
      result.extras = extras.data as WorkshopData["extras"];
      const reviews = await client.rpc("erp_workshop_part_reviews", { p_unit: parsed.unitId });
      if (reviews.error) throw new Error(reviews.error.message);
      result.partReviews = reviews.data as WorkshopData["partReviews"];
    }
    return { ok: true, data: result };
  } catch (error) { return failure(error); }
}
export async function commandWorkshop(input: { accessToken: unknown; action: string; payload: unknown; key: string }): Promise<WorkshopResult<Record<string, unknown>>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.manage");
    const payload = validateWorkshopCommand(input.action, input.payload);
    if(input.action==="receive"&&"existingUnitId" in payload&&typeof payload.existingUnitId==="string"&&payload.existingUnitId.startsWith("STU-")){
      const unit=await client.from("product_units").select("id").eq("unit_code",payload.existingUnitId).single();
      if(unit.error||!unit.data)throw new Error("workshop_existing_unit_not_found");payload.existingUnitId=unit.data.id;
    }
    const key = z.string().uuid().parse(input.key);
    const { data, error } = await client.rpc("erp_workshop_command", { p_action: input.action, p_payload: payload, p_key: key });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as Record<string, unknown> };
  } catch (error) { return failure(error); }
}
// «custom»: medida, disposición y texto libres. Los demás son tamaños predefinidos (el texto opcional también se admite).
// Tipo de etiqueta: «computer» = STU-000123; cada tipo de pieza tiene su propio prefijo (STUD-, STUM-…).
const labelKind = z.enum(["computer", ...partKinds]);
const labelSize = z.enum(["small", "medium", "large", "ram", "piece", "custom"]);
const labelLook = { size: labelSize, qrCm: z.number().min(QR_CM_MIN).max(QR_CM_MAX).optional(), layout: z.enum(["square", "strip"]).optional(), caption: z.string().max(CAPTION_MAX).optional() };
type LabelLook = { size: z.infer<typeof labelSize>; qrCm?: number; layout?: "square" | "strip"; caption?: string };
function labelSpec(look: LabelLook): LabelSpec {
  const base: LabelSpec = look.size === "custom" ? { layout: look.layout ?? "square", qrCm: look.qrCm ?? 4 } : LABEL_PRESETS[look.size];
  return { ...base, ...(look.caption?.trim() ? { caption: look.caption } : {}) };
}
export interface LabelBatch { batchId: string; createdAt: string; total: number; free: number; assigned: number; void: number; first: string; last: string }
export interface LabelsPdfResult { pdfBase64: string; batchId: string; count: number; first: string; last: string }
async function pdfForCodes(codes: string[], look: LabelLook, batchId: string): Promise<LabelsPdfResult> {
  const sorted = [...codes].sort();
  const title = `Etiquetas SISTETECNI ${new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota" })}`;
  const bytes = await buildLabelsPdf(sorted, labelSpec(look), title);
  return { pdfBase64: Buffer.from(bytes).toString("base64"), batchId, count: sorted.length, first: sorted[0], last: sorted[sorted.length - 1] };
}
// Solo administrador (también se exige en SQL). Reserva N números STU y devuelve el PDF para imprimir. Si el PDF fallara, el lote queda
// registrado y se puede reimprimir desde «Lotes anteriores»; los STU no se pierden.
export async function createWorkshopLabelsPdf(input: { accessToken: unknown; count: number; kind?: string; size: string; qrCm?: number; layout?: string; caption?: string }): Promise<WorkshopResult<LabelsPdfResult>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "users.manage");
    const parsed = z.object({ count: z.number().int().min(1).max(200), kind: labelKind.default("computer"), ...labelLook }).parse(input);
    const { data, error } = await client.rpc("erp_workshop_command", { p_action: "qr_batch", p_payload: { count: parsed.count, kind: parsed.kind }, p_key: randomUUID() });
    if (error) throw new Error(error.message);
    const batch = data as { batchId: string; labels: { code: string }[] };
    return { ok: true, data: await pdfForCodes(batch.labels.map(l => l.code), parsed, batch.batchId) };
  } catch (error) { return failure(error); }
}
export async function reprintWorkshopLabelsPdf(input: { accessToken: unknown; batchId: string; size: string; qrCm?: number; layout?: string; caption?: string }): Promise<WorkshopResult<LabelsPdfResult>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const parsed = z.object({ batchId: z.string().uuid(), ...labelLook }).parse(input);
    const { data, error } = await client.from("workshop_qr_labels").select("code").eq("batch_id", parsed.batchId).eq("state", "free").order("code").limit(200);
    if (error) throw new Error(error.message);
    if (!data?.length) return { ok: false, error: "labels_none_free", message: "Este lote ya no tiene etiquetas libres para imprimir." };
    return { ok: true, data: await pdfForCodes(data.map(l => l.code as string), parsed, parsed.batchId) };
  } catch (error) { return failure(error); }
}
type Reprint = { codes: string; from?: number; to?: number };
type Failure = { ok: false; error: string; message: string };
const reprintShape = { codes: z.string().max(5000), from: z.number().int().min(1).max(999999999999).optional(), to: z.number().int().min(1).max(999999999999).optional() };
// Resuelve qué STU reimprimir (lista y/o rango) y comprueba que existan. Solo lee: no reserva números ni toca unidades.
async function resolveReprintCodes(client: Awaited<ReturnType<typeof requireErpPermission>>["client"], parsed: Reprint): Promise<{ codes: string[] } | Failure> {
  const wanted = new Set<string>();
  const code = (n: number) => `STU-${String(n).padStart(6, "0")}`;
  for (const token of parsed.codes.split(/[\s,;]+/).filter(Boolean)) {
    const match = /^(?:(stu(?:sb|bt|[dmcbpwrfto])?)-?)?(\d{1,12})$/i.exec(token);
    if (!match) return { ok: false, error: "labels_bad_code", message: `«${token.slice(0, 40)}» no es un código válido. Use el formato STU-000123, STUD-0001 o solo el número.` };
    wanted.add(match[1] && match[1].length > 3 ? `${match[1].toUpperCase()}-${match[2].padStart(4, "0")}` : code(Number(match[2])));
  }
  if (parsed.from || parsed.to) {
    const from = parsed.from ?? parsed.to!, to = parsed.to ?? parsed.from!;
    if (to < from || to - from >= 200) return { ok: false, error: "labels_bad_range", message: "El rango debe ir de menor a mayor y tener máximo 200 equipos." };
    for (let n = from; n <= to; n++) wanted.add(code(n));
  }
  if (!wanted.size) return { ok: false, error: "labels_empty", message: "Escriba al menos un STU o un rango." };
  if (wanted.size > 200) return { ok: false, error: "labels_too_many", message: "Máximo 200 etiquetas por PDF." };
  const { data, error } = await client.from("product_units").select("unit_code").in("unit_code", [...wanted]);
  if (error) throw new Error(error.message);
  const found = new Set((data ?? []).map(u => u.unit_code as string));
  const { data: labels, error: labelsError } = await client.from("workshop_qr_labels").select("code").in("code", [...wanted]).neq("state", "void");
  if (labelsError) throw new Error(labelsError.message);
  for (const l of labels ?? []) found.add(l.code as string);
  const missing = [...wanted].filter(c => !found.has(c));
  if (missing.length) return { ok: false, error: "labels_unit_not_found", message: `No existe ninguna etiqueta ni unidad vigente con: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? "…" : ""}. Las etiquetas nuevas se generan arriba.` };
  return { codes: [...found] };
}
// Reimpresión de etiquetas ya generadas, estén o no asignadas a un equipo (etiqueta rota, borrada, ilegible o nunca impresa).
export async function reprintUnitLabelsPdf(input: { accessToken: unknown; codes: string; from?: number; to?: number; size: string; qrCm?: number; layout?: string; caption?: string }): Promise<WorkshopResult<LabelsPdfResult>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const parsed = z.object({ ...reprintShape, ...labelLook }).parse(input);
    const resolved = await resolveReprintCodes(client, parsed);
    if ("ok" in resolved) return resolved;
    return { ok: true, data: await pdfForCodes(resolved.codes, parsed, "reimpresion") };
  } catch (error) { return failure(error); }
}
// Hoja combinada: varias líneas (nuevas y/o reimpresiones, cada una con su tamaño y texto) en un solo PDF.
// Primero se valida todo lo que se reimprime; solo después se reservan los números nuevos (solo administrador).
const jobLine = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("new"), count: z.number().int().min(1).max(200), kind: labelKind.default("computer"), ...labelLook }),
  z.object({ mode: z.literal("reprint"), ...reprintShape, ...labelLook }),
]);
export interface LabelsJobResult { pdfBase64: string; count: number; reserved: number; sheets?: number; jobId?: string; lines: { label: string; count: number }[] }
// Hoja adhesiva opcional: la cuadrícula la describe el operador y todas las líneas fluyen seguidas, saltando las celdas ya usadas.
const sheetShape = z.object({
  template: z.object({ paper: z.enum(["letter", "a4", "custom"]), paperWcm: z.number(), paperHcm: z.number(), rows: z.number().int(), cols: z.number().int(), labelWcm: z.number(), labelHcm: z.number(), marginTopCm: z.number(), marginLeftCm: z.number(), gapXcm: z.number(), gapYcm: z.number() }),
  used: z.array(z.number().int().min(0).max(MAX_CELLS)).max(MAX_CELLS).default([]),
  guides: z.boolean().default(false),
});
export async function createWorkshopLabelsJobPdf(input: { accessToken: unknown; lines: unknown; sheet?: unknown }): Promise<WorkshopResult<LabelsJobResult>> {
  try {
    const parsed = z.object({ lines: z.array(jobLine).min(1).max(10), sheet: sheetShape.optional() }).parse(input);
    // La hoja se valida antes de reservar números: un error de medidas no debe consumir consecutivos.
    if (parsed.sheet) {
      const geo = sheetGeometry(parsed.sheet.template);
      if (!geo.ok) return { ok: false, error: "labels_bad_sheet", message: geo.message };
      const fit = sheetCellFit(parsed.sheet.template);
      if (!fit.ok) return { ok: false, error: "labels_cell_too_small", message: fit.message };
    }
    const needsReserve = parsed.lines.some(l => l.mode === "new");
    const { client } = await requireErpPermission(input.accessToken, needsReserve ? "users.manage" : "inventory.read");
    if (parsed.lines.reduce((n, l) => n + (l.mode === "new" ? l.count : 0), 0) > 400) return { ok: false, error: "labels_too_many", message: "Máximo 400 etiquetas nuevas por hoja." };
    const resolved: (string[] | null)[] = [];
    for (const line of parsed.lines) {
      if (line.mode === "new") { resolved.push(null); continue; }
      const r = await resolveReprintCodes(client, line);
      if ("ok" in r) return r;
      resolved.push(r.codes.sort());
    }
    const groups: LabelGroup[] = []; const summary: LabelsJobResult["lines"] = []; let reserved = 0;
    for (const [i, line] of parsed.lines.entries()) {
      let codes = resolved[i];
      if (!codes) {
        const { data, error } = await client.rpc("erp_workshop_command", { p_action: "qr_batch", p_payload: { count: (line as { count: number }).count, kind: (line as { kind: string }).kind }, p_key: randomUUID() });
        if (error) throw new Error(error.message);
        codes = (data as { labels: { code: string }[] }).labels.map(l => l.code).sort(); reserved += codes.length;
      }
      groups.push({ codes, size: labelSpec(line) });
      summary.push({ label: `${line.mode === "new" ? "Nuevas" : "Reimpresión"} · ${codes[0]} a ${codes[codes.length - 1]}`, count: codes.length });
    }
    const title = `Etiquetas SISTETECNI ${new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota" })}`;
    const count = groups.reduce((n, g) => n + g.codes.length, 0);
    if (parsed.sheet) {
      // En hoja adhesiva cada etiqueta lleva el tipo de elemento salvo que la línea indique otro texto.
      const labels: SheetLabel[] = parsed.lines.flatMap((line, i) => groups[i].codes.map(code => {
        const kind = labelKindFromCode(code);
        return { code, caption: line.caption?.trim() || (kind ? labelKindName(kind) : undefined) };
      }));
      const bytes = await buildSheetLabelsPdf(labels, parsed.sheet.template, parsed.sheet.used, title, parsed.sheet.guides);
      const plan = planSheets(count, parsed.sheet.template.rows * parsed.sheet.template.cols, parsed.sheet.used);
      const jobId = await recordPrintJob(client, summary, groups.flatMap(g => g.codes), { ...parsed.sheet.template, used: parsed.sheet.used }, reserved);
      return { ok: true, data: { pdfBase64: Buffer.from(bytes).toString("base64"), count, reserved, sheets: plan.sheets, jobId, lines: summary } };
    }
    const bytes = await buildLabelsPdfGroups(groups, title);
    const jobId = await recordPrintJob(client, summary, groups.flatMap(g => g.codes), null, reserved);
    return { ok: true, data: { pdfBase64: Buffer.from(bytes).toString("base64"), count, reserved, jobId, lines: summary } };
  } catch (error) { return failure(error); }
}
export async function listWorkshopLabelBatches(input: { accessToken: unknown }): Promise<WorkshopResult<LabelBatch[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.from("workshop_qr_labels").select("batch_id,code,state,created_at").order("created_at", { ascending: false }).limit(2000);
    if (error) throw new Error(error.message);
    const batches = new Map<string, LabelBatch>();
    for (const row of data ?? []) {
      const b = batches.get(row.batch_id) ?? { batchId: row.batch_id, createdAt: row.created_at, total: 0, free: 0, assigned: 0, void: 0, first: row.code, last: row.code };
      b.total++; if (row.state === "free") b.free++; else if (row.state === "assigned") b.assigned++; else b.void++;
      if (row.code < b.first) b.first = row.code; if (row.code > b.last) b.last = row.code;
      batches.set(row.batch_id, b);
    }
    return { ok: true, data: [...batches.values()].slice(0, 12) };
  } catch (error) { return failure(error); }
}

export async function searchWorkshopComponents(input: { accessToken: unknown; query: string; offset: number }): Promise<WorkshopResult<{ items: WorkshopUnit[]; offset: number; pageSize: number }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const parsed = z.object({ query: z.string().max(150), offset: z.number().int().min(0).max(100000) }).parse(input);
    const { data, error } = await client.rpc("erp_workshop_components", { p_query: parsed.query, p_offset: parsed.offset });
    if (error) throw new Error(error.message);
    return { ok: true, data };
  } catch (error) { return failure(error); }
}

// Etiquetas vigentes con un número (98 → STU-000098, STUM-0098…) para elegir cuál cuando hay más de una.
export type LabelCandidate = { code: string; kind: string; state: "free" | "assigned"; unitCode: string | null };
export async function findLabelsByNumber(input: { accessToken: unknown; number: string }): Promise<WorkshopResult<LabelCandidate[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const parsed = z.object({ number: z.string().regex(/^\d{1,12}$/) }).parse(input);
    const { data, error } = await client.rpc("erp_label_candidates", { p_number: parsed.number });
    if (error) throw new Error(error.message);
    return { ok: true, data: ((data ?? []) as { code: string; kind: string; state: "free" | "assigned"; unitCode: string | null }[]).map(c => ({ code: c.code, kind: c.kind, state: c.state, unitCode: c.unitCode })) };
  } catch (error) { return failure(error); }
}

// Lotes abiertos para la recepción: número, proveedor y avance, sin precios (también para técnicos).
export async function listOpenLots(input: { accessToken: unknown }): Promise<WorkshopResult<OpenLot[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.manage");
    const { data, error } = await client.rpc("erp_auction_lots_open");
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? []) as OpenLot[] };
  } catch (error) { return failure(error); }
}

// Catálogo de procesadores: lo leen quienes ven inventario; solo el administrador lo amplía o desactiva entradas.
export async function listCpuCatalog(input: { accessToken: unknown }): Promise<WorkshopResult<CpuEntry[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.from("workshop_cpu_catalog").select("id,manufacturer,family,model,generation,generations,active").order("manufacturer").order("family").order("model", { nullsFirst: true }).limit(2000);
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? []) as CpuEntry[] };
  } catch (error) { return failure(error); }
}
const cpuSave = z.union([
  z.object({ id: z.string().uuid(), active: z.boolean() }),
  z.object({ manufacturer: z.string().trim().min(2).max(40), family: z.string().trim().min(1).max(60), model: z.string().trim().min(1).max(80), generation: z.number().int().min(1).max(99).optional() }),
  z.object({ manufacturer: z.string().trim().min(2).max(40), family: z.string().trim().min(1).max(60), generations: z.array(z.number().int().min(1).max(99)).max(40) }),
]);
export async function saveCpuCatalog(input: { accessToken: unknown; entry: unknown }): Promise<WorkshopResult<{ id: string }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "users.manage");
    const entry = cpuSave.parse(input.entry);
    const { data, error } = await client.rpc("erp_workshop_cpu_save", { p_payload: entry });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as { id: string } };
  } catch (error) { return failure(error); }
}
// Posibles duplicados de serial antes de recibir: se muestran para revisar el equipo existente, no bloquean por sí solos.
export async function findSerialMatches(input: { accessToken: unknown; serial: string }): Promise<WorkshopResult<{ id: string; unit_code: string; asset_kind: string; status: string; installed_in_unit_id: string | null }[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const serial = z.string().trim().min(3).max(150).parse(input.serial);
    const { data, error } = await client.rpc("erp_workshop_serial_matches", { p_serial: serial });
    if (error) throw new Error(error.message);
    return { ok: true, data: data ?? [] };
  } catch (error) { return failure(error); }
}

// Borradores de recepción: el dueño guarda y recupera; mientras está vigente la etiqueta queda reservada para él.
export interface ReceptionDraft { id: string; qrCode: string; status: string; version: number; ownerName: string; mine: boolean; physical?: boolean; parts?: number; photos?: number; createdAt: string; updatedAt: string; expiresAt: string; summary: { brand?: string | null; model?: string | null; lot?: string | null }; payload?: Record<string, unknown> }
const draftQr = z.string().trim().regex(/^STU-\d{6,}$/);
export async function saveReceptionDraft(input: { accessToken: unknown; qr: string; payload: unknown; version: number | null }): Promise<WorkshopResult<ReceptionDraft>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.manage");
    const v = z.object({ qr: draftQr, payload: z.record(z.unknown()), version: z.number().int().positive().nullable() }).parse(input);
    if (JSON.stringify(v.payload).length > 80000) return { ok: false, error: "workshop_draft_invalid", message: messages.workshop_draft_invalid };
    const { data, error } = await client.rpc("erp_reception_draft_save", { p_qr: v.qr, p_payload: v.payload, p_version: v.version });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as ReceptionDraft };
  } catch (error) { return failure(error); }
}
export async function getReceptionDraft(input: { accessToken: unknown; qr: string }): Promise<WorkshopResult<ReceptionDraft | null>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.rpc("erp_reception_draft_get", { p_qr: draftQr.parse(input.qr) });
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? null) as ReceptionDraft | null };
  } catch (error) { return failure(error); }
}
export async function listReceptionDrafts(input: { accessToken: unknown }): Promise<WorkshopResult<ReceptionDraft[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.rpc("erp_reception_drafts_list");
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? []) as ReceptionDraft[] };
  } catch (error) { return failure(error); }
}
// Cancelar: temporal = dueño o administrador; física = solo administrador y anulando la etiqueta (voidLabel).
// Después se borran los archivos de fotos de borradores cerrados, para que no queden huérfanos.
export async function cancelReceptionDraft(input: { accessToken: unknown; qr: string; reason: string; voidLabel?: boolean }): Promise<WorkshopResult<ReceptionDraft>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.manage");
    const v = z.object({ qr: draftQr, reason: z.string().trim().min(3).max(1000), voidLabel: z.boolean().default(false) }).parse(input);
    const { data, error } = await client.rpc("erp_reception_draft_cancel", { p_qr: v.qr, p_reason: v.reason, p_void_label: v.voidLabel });
    if (error) throw new Error(error.message);
    await purgeDraftPhotos(client).catch(() => undefined);
    return { ok: true, data: data as ReceptionDraft };
  } catch (error) { return failure(error); }
}
type Rpc = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
async function purgeDraftPhotos(client: Rpc): Promise<number> {
  const { data, error } = await client.rpc("erp_draft_photos_to_purge");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { id: string; path: string }[];
  if (!rows.length) return 0;
  const removed = await getAdminClient().storage.from("workshop-private").remove(rows.map(r => r.path));
  if (removed.error) throw new Error(removed.error.message);
  const marked = await client.rpc("erp_draft_photos_mark_purged", { p_ids: rows.map(r => r.id) });
  if (marked.error) throw new Error(marked.error.message);
  return rows.length;
}
export async function markDraftPhysical(input: { accessToken: unknown; qr: string }): Promise<WorkshopResult<ReceptionDraft>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.manage");
    const { data, error } = await client.rpc("erp_reception_draft_mark_physical", { p_qr: draftQr.parse(input.qr) });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as ReceptionDraft };
  } catch (error) { return failure(error); }
}
export async function transferReceptionDraft(input: { accessToken: unknown; qr: string; reason: string }): Promise<WorkshopResult<ReceptionDraft>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "users.manage");
    const v = z.object({ qr: draftQr, reason: z.string().trim().min(3).max(1000) }).parse(input);
    const { data, error } = await client.rpc("erp_reception_draft_transfer", { p_qr: v.qr, p_reason: v.reason });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as ReceptionDraft };
  } catch (error) { return failure(error); }
}

// Ubicaciones: contenido al escanear su QR, pendientes de ubicación y etiquetas para pegar en estantes y cajones.
export interface LocationItem { id: string; unit_code: string; asset_kind: string; status: string; workshop_phase: string | null; component_condition: string | null; component_attributes: Record<string, unknown>; preliminary_condition: string | null; row_version: number; installedParts: number }
export interface LocationContents { location: { id: string; code: string; name: string; active: boolean; path: string }; children: { id: string; code: string; name: string; active: boolean; items: number }[]; items: LocationItem[]; recent: { unitId: string; unitCode: string; at: string; reason: string | null; direction: "in" | "out"; from: string | null; to: string | null }[] }
export async function getLocationContents(input: { accessToken: unknown; code: string }): Promise<WorkshopResult<LocationContents>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const code = z.string().trim().regex(/^(UBI:)?[A-Za-z0-9_-]{1,32}$/).parse(input.code);
    const { data, error } = await client.rpc("erp_workshop_location_contents", { p_code: code });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as LocationContents };
  } catch (error) { return failure(error); }
}
export async function listUnlocated(input: { accessToken: unknown }): Promise<WorkshopResult<{ id: string; unit_code: string; asset_kind: string; status: string; component_condition: string | null; created_at: string }[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.rpc("erp_workshop_unlocated");
    if (error) throw new Error(error.message);
    return { ok: true, data: data ?? [] };
  } catch (error) { return failure(error); }
}
export async function locationLabelsPdf(input: { accessToken: unknown; ids: string[]; size: string }): Promise<WorkshopResult<{ pdfBase64: string; count: number }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const v = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), size: z.enum(["small", "medium", "large"]) }).parse(input);
    const { data, error } = await client.from("workshop_locations").select("id,code,name,parent_id");
    if (error) throw new Error(error.message);
    const all = (data ?? []) as { id: string; code: string; name: string; parent_id: string | null }[];
    const path = (id: string | null, depth = 0): string => { const l = all.find(x => x.id === id); return !l ? "" : depth > 10 ? l.name : [path(l.parent_id, depth + 1), l.name].filter(Boolean).join(" > "); };
    const chosen = all.filter(l => v.ids.includes(l.id)).sort((a, b) => path(a.id).localeCompare(path(b.id), "es"));
    if (!chosen.length) return { ok: false, error: "workshop_location_missing", message: "No encontré esas ubicaciones." };
    // El QR lleva UBI:CÓDIGO; debajo va el nombre legible (si es largo, la parte final de la ruta).
    const bytes = await buildLabelsPdfGroups([{ codes: chosen.map(l => locationQr(l.code)), size: v.size, captions: chosen.map(l => { const p = path(l.id); return p.length > CAPTION_MAX ? `…${p.slice(-(CAPTION_MAX - 1))}` : p; }) }], "Ubicaciones SISTETECNI");
    return { ok: true, data: { pdfBase64: Buffer.from(bytes).toString("base64"), count: chosen.length } };
  } catch (error) { return failure(error); }
}

// Panel de la FASE 1: indicadores reales con filtros. Sin dinero (lo ve quien tiene inventory.read).
export interface ReceptionDashboard {
  range: { from: string; to: string }; receivedToday: number; receivedWeek: number; receivedInRange: number; inProgress: number;
  openLots: { id: string; lotNumber: string; supplier: string | null; expected: number; received: number }[];
  recoveredByKind: Record<string, number>; looseParts: { kind: string; condition: string; count: number }[];
  partsUntested: number; partsDefective: number; partsUnlocated: number; computers: number; computersNoLocation: number; computersNoProduct: number;
  computersNotPowering: number; computersPendingWork: number; computersCostPending: number; computersBadNoDisposition: number;
  freeLabels: Record<string, number>; byUser: { actorId: string; name: string; received: number }[];
  elapsed: { receptions: number; avgMinutes: number | null; medianMinutes: number | null }; actors: { id: string; name: string }[];
}
const dashFilters = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), actorId: z.string().uuid().optional(), lotId: z.string().uuid().optional(), locationId: z.string().uuid().optional(), brand: z.string().trim().max(60).optional(), condition: z.enum(["good", "fair", "bad"]).optional() });
export async function getReceptionDashboard(input: { accessToken: unknown; filters: unknown }): Promise<WorkshopResult<ReceptionDashboard>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const filters = Object.fromEntries(Object.entries(dashFilters.parse(input.filters)).filter(([, v]) => v !== undefined && v !== ""));
    const { data, error } = await client.rpc("erp_workshop_reception_dashboard", { p_filters: filters });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as ReceptionDashboard };
  } catch (error) { return failure(error); }
}

// Restricciones opcionales de ubicación (solo administrador). Lista vacía = sin restricción.
export async function setLocationRules(input: { accessToken: unknown; id: string; kinds: string[]; reason: string }): Promise<WorkshopResult<{ id: string }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "users.manage");
    const v = z.object({ id: z.string().uuid(), kinds: z.array(z.enum(["computer", ...partKinds])).max(13), reason: z.string().trim().min(3).max(500) }).parse(input);
    const { error } = await client.rpc("erp_workshop_location_rules", { p_id: v.id, p_kinds: v.kinds.length ? v.kinds : null, p_reason: v.reason });
    if (error) throw new Error(error.message);
    return { ok: true, data: { id: v.id } };
  } catch (error) { return failure(error); }
}
// Costos de despiece: lectura para quien ve inventario; transferir o reversar solo el administrador. Sin asientos contables.
export async function getUnitCosts(input: { accessToken: unknown; unitId: string }): Promise<WorkshopResult<UnitCosts>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.rpc("erp_unit_costs", { p_unit: z.string().uuid().parse(input.unitId) });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as UnitCosts };
  } catch (error) { return failure(error); }
}
const allocation = z.union([
  z.object({ sourceId: z.string().uuid(), targetId: z.string().uuid(), amountCop: z.string().regex(/^[1-9]\d{0,11}$/), reason: z.string().trim().min(3).max(1000) }),
  z.object({ reverseId: z.string().uuid(), reason: z.string().trim().min(3).max(1000) }),
]);
export async function allocateUnitCost(input: { accessToken: unknown; payload: unknown; key: string }): Promise<WorkshopResult<{ id: string }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "users.manage");
    const payload = allocation.parse(input.payload);
    const { data, error } = await client.rpc("erp_unit_cost_allocate", { p_payload: payload, p_key: z.string().uuid().parse(input.key) });
    if (error) throw new Error(error.message);
    return { ok: true, data: { id: (data as { id: string }).id } };
  } catch (error) { return failure(error); }
}

// Trabajo de impresión: quién generó la hoja y qué códigos contenía. Si no se puede registrar, el PDF se entrega igual
// (los números ya quedaron reservados y se recuperan en «Lotes anteriores»), pero sin seguimiento de impresión.
async function recordPrintJob(client: Rpc, lines: unknown, codes: string[], sheet: unknown, reserved: number): Promise<string | undefined> {
  const { data, error } = await client.rpc("erp_label_print_job_record", { p_lines: lines, p_codes: codes, p_sheet: sheet, p_reserved: reserved });
  return error ? undefined : (data as string);
}
export interface PrintJob { id: string; status: "generated" | "requested" | "confirmed" | "failed"; labelCount: number; reserved: number; first: string; last: string; pdfAt: string; confirmedAt: string | null; failedAt: string | null; note: string | null; by: string; mine: boolean }
export async function listPrintJobs(input: { accessToken: unknown }): Promise<WorkshopResult<PrintJob[]>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const { data, error } = await client.rpc("erp_label_print_jobs", { p_limit: 10 });
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? []) as PrintJob[] };
  } catch (error) { return failure(error); }
}
export async function markPrintJob(input: { accessToken: unknown; id: string; step: "requested" | "confirmed" | "failed"; note?: string }): Promise<WorkshopResult<{ status: string }>> {
  try {
    const { client } = await requireErpPermission(input.accessToken, "inventory.read");
    const v = z.object({ id: z.string().uuid(), step: z.enum(["requested", "confirmed", "failed"]), note: z.string().trim().max(500).optional() }).parse(input);
    const { data, error } = await client.rpc("erp_label_print_job_mark", { p_id: v.id, p_step: v.step, p_note: v.note ?? null });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as { status: string } };
  } catch (error) { return failure(error); }
}
