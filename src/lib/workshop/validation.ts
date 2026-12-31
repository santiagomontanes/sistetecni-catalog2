import { z } from "zod";
import { partKinds } from "./partKinds";

const optionalText = (max = 300) => z.string().trim().max(max).optional();
// Código de una pieza: el STU-000123 de siempre o el propio de su tipo (STUD-0001…). Los computadores siguen en STU-.
export const partCodePattern = /^STU(?:SB|BT|[DMCBPWRFTO])?-\d{4,}$/;
const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,15}$/, "Use pesos enteros, sin separadores").optional();
export const componentSchema = z.object({
  kind: z.enum(partKinds),
  capacityGb: z.number().positive().max(100000).nullable().optional(),
  generation: z.enum(["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"]).nullable().optional(),
  formFactor: optionalText(50), technology: z.enum(["HDD", "SSD"]).nullable().optional(),
  interface: z.enum(["SATA", "NVMe", "IDE", "SAS", "unknown"]).optional(),
  connector: optionalText(80), voltage: z.number().positive().nullable().optional(),
  current: z.number().positive().nullable().optional(), watts: z.number().positive().nullable().optional(),
  notes: optionalText(500),
  // Repuesto específico de un modelo (batería, pantalla, teclado): marca y modelo del computador al que sirve.
  forModel: optionalText(120),
  brand: optionalText(60), reference: optionalText(80), serial: optionalText(120), speedMhz: z.number().int().positive().max(20000).nullable().optional(),
  installation: z.enum(["removable", "soldered", "integrated", "unknown"]).optional(),
  // Batería: interna o extraíble (las dos se pueden retirar); para baterías no aplica soldada/integrada.
  batteryMount: z.enum(["internal", "external"]).optional(),
  // Pieza retirada mientras la recepción de su equipo seguía en borrador (el servidor exige el borrador propio de ese QR).
  fromReceptionQr: z.string().regex(/^STU-\d{6,}$/).optional(),
}).strict();
// Pieza tal como se recibe: además de sus datos, cómo está montada, si funciona y qué se hace con ella.
// Retirar exige que no esté soldada ni integrada; la etiqueta y la ubicación propias solo aplican a las retiradas.
export const receptionPartSchema = componentSchema.extend({
  condition: z.enum(["untested", "functional", "defective"]).optional(),
  action: z.enum(["keep", "remove"]).optional(),
  qrCode: z.string().regex(partCodePattern).optional(), locationId: uuid.optional(), componentId: uuid.optional(),
}).refine(p => p.componentId === undefined || p.action === "remove", { message: "Solo una pieza retirada puede estar ya registrada", path: ["componentId"] })
  .refine(p => p.action !== "remove" || (p.installation !== "soldered" && p.installation !== "integrated"), { message: "Una pieza soldada o integrada no se retira", path: ["action"] })
  .refine(p => p.action === "remove" || (p.qrCode === undefined && p.locationId === undefined), { message: "Etiqueta y ubicación propias solo para piezas retiradas", path: ["qrCode"] });
const yesNo = z.enum(["yes", "no", "unchecked"]);
export const cpuSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("identified"), catalogId: uuid }),
  z.object({ status: z.literal("partial"), manufacturer: z.string().trim().min(2).max(40), family: optionalText(60), generation: z.number().int().min(1).max(99).optional() }),
  z.object({ status: z.literal("pending") }),
]);
export const receiptSchema = z.object({
  brand: optionalText(100), model: optionalText(150), serial: optionalText(150), source: optionalText(200),
  physical: z.enum(["new", "good", "fair", "bad", "perfect", "unknown"]),
  // Portátil o torre: lo elige quien recibe (antes se deducía de «pantalla externa»).
  deviceType: z.enum(["laptop", "desktop"]).optional(),
  cpu: cpuSchema.optional(), screenStatus: z.enum(["ok", "fault", "unchecked"]).optional(), faults: optionalText(2000),
  pendingWork: z.array(z.string().trim().min(2).max(200)).max(20).optional(), needsSkin: yesNo.optional(), hasBattery: yesNo.optional(),
  noRam: z.boolean().optional(), noStorage: z.boolean().optional(),
  station: optionalText(80),
  // Decisión comercial tomada en la recepción (informativa; el producto real va en productId del comando).
  commercial: z.union([z.object({ mode: z.literal("none") }), z.object({ mode: z.enum(["existing", "created"]), productId: uuid, title: z.string().trim().max(200) })]).optional(),
  screenInches: z.number().positive().max(100).nullable().optional(),
  screenType: z.enum(["standard", "slim", "small", "special", "external", "unknown"]), screenNotes: optionalText(500),
  powersOn: z.enum(["yes", "no", "unchecked"]), video: z.enum(["yes", "no", "unchecked"]),
  apparentBattery: optionalText(500), chargerReceived: z.enum(["yes", "no", "unchecked", "not_applicable"]),
  // RAM o disco soldado/integrado: la capacidad es obligatoria (la observación no la reemplaza).
  components: z.array(receptionPartSchema).max(30).refine(ps => ps.every(p => !["ram", "storage"].includes(p.kind) || !["soldered", "integrated"].includes(p.installation ?? "") || p.componentId || (p.capacityGb ?? 0) > 0),
    { message: "Falta la capacidad de la RAM o del disco soldado / integrado." }), notes: optionalText(4000),
}).strict();
const unitVersion = { unitId: uuid, version: z.number().int().nonnegative() };
const reason = z.string().trim().min(3).max(1000);
const schemas = {
  configure: z.object({ enabled: z.boolean() }), qr_batch: z.object({ count: z.number().int().min(1).max(200) }),
  qr_void: z.object({ code: z.string().regex(partCodePattern), reason }),
  location: z.union([z.object({ code: z.string().trim().regex(/^[A-Z0-9_-]{1,32}$/), name: z.string().trim().min(1).max(120), parentId: uuid.optional() }), z.object({ id: uuid, active: z.boolean() })]),
  receive: z.object({ qrCode: z.string().regex(/^STU-\d{6,}$/), existingUnitId: z.union([uuid,z.string().regex(/^STU-\d{6,}$/)]).optional(), productId: uuid.optional(), lotId: uuid.optional(), locationId: uuid, costCop: money, costPending: z.literal(true).optional(), condition: z.enum(["good", "fair", "bad"]), snapshot: receiptSchema })
    // El costo se escribe o se marca «pendiente» a propósito (desconocido ≠ 0; 0 = donación). Decisión 2026-12-01.
    .refine(v => v.existingUnitId !== undefined || v.costCop !== undefined || v.costPending === true, { path: ["costCop"], message: "Escriba el costo o marque «costo pendiente» (0 solo si fue donación)" })
    .refine(v => !(v.costPending && v.costCop !== undefined), { path: ["costPending"], message: "Escriba el costo o márquelo pendiente, no ambos" }),
  component_receive: z.object({ qrCode: z.string().regex(partCodePattern).optional(), kind: z.enum(partKinds), lotId: uuid.optional(), locationId: uuid, costCop: money, componentCondition: z.enum(["untested", "functional", "defective"]), snapshot: componentSchema }),
  move: z.object({ ...unitVersion, locationId: uuid, reason }),
  phase: z.object({ ...unitVersion, phase: z.enum(["reception", "diagnosis", "technical", "aesthetic", "final_check", "ready"]), reason: reason.optional() }),
  // Bodega ya no es fase (es una ubicación). El destino del equipo se decide con motivo.
  disposition: z.object({ ...unitVersion, disposition: z.enum(["repair", "parts", "as_is", "scrap"]), reason }),
  correct_unit: z.object({ ...unitVersion, reason, costCop: money, costPending: z.literal(true).optional(), lotId: z.union([uuid, z.literal("")]).optional(), condition: z.enum(["good", "fair", "bad"]).optional(), locationId: uuid.optional(), serial: z.string().trim().max(120).optional(), brand: optionalText(100), model: optionalText(100), source: optionalText(200), deviceType: z.enum(["laptop", "desktop"]).optional(), physical: z.enum(["new", "good", "fair", "bad"]).optional(),
    components: z.array(z.object({ id: uuid, attributes: z.object({ capacityGb: z.number().positive().max(100000).nullable().optional(), generation: z.enum(["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"]).nullable().optional(), formFactor: optionalText(50), technology: z.enum(["HDD", "SSD"]).nullable().optional(), interface: z.enum(["SATA", "NVMe", "IDE", "SAS", "unknown"]).optional(), connector: optionalText(80), voltage: z.number().positive().nullable().optional(), current: z.number().positive().nullable().optional(), watts: z.number().positive().nullable().optional() }) })).max(20).optional() }),
  extra_work: z.object({ ...unitVersion, name: z.string().trim().min(3).max(120), amountCop: z.string().regex(/^[1-9]\d{0,14}$/, "Use pesos enteros mayores a 0, sin separadores") }),
  extra_work_reverse: z.object({ ...unitVersion, costEntryId: uuid, reason }),
  repair_send: z.object({ ...unitVersion, reason }),
  repair_return: z.object({ ...unitVersion, reason }),
  correct_receipt: z.object({ ...unitVersion, snapshot: receiptSchema, reason }),
  configuration: z.object({ ...unitVersion, configuration: z.object({ cpu: optionalText(150), screen: optionalText(150), ramGeneration: z.enum(["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"]).nullable().optional(), ramFormFactor: optionalText(50), storageInterfaces: z.array(z.enum(["SATA", "NVMe", "IDE", "SAS"])).max(4).optional(), chargerVoltage: z.number().positive().nullable().optional(), chargerConnector: optionalText(80) }).strict(), reason }),
  check: z.object({ ...unitVersion, code: z.string().regex(/^[a-z0-9_]{1,50}$/), result: z.enum(["passed", "failed", "not_applicable"]), note: optionalText(2000) }).refine(v => v.result !== "not_applicable" || (v.note?.length ?? 0) >= 3, "Justifique por qué no aplica"),
  check_definition: z.object({ code: z.string().regex(/^[a-z0-9_]{1,50}$/), label: z.string().min(1).max(100), required: z.boolean(), active: z.boolean() }),
  software: z.object({ ...unitVersion, name: z.string().trim().min(1).max(100), edition: optionalText(100), softwareVersion: optionalText(100), installed: z.boolean(), tested: z.boolean(), notes: optionalText(2000) }).refine(v => !v.tested || v.installed, "No se puede probar software no instalado"),
  part_review: z.object({ ...unitVersion, verdict: z.enum(["confirmed", "corrected", "replace", "replaced"]), kind: z.enum(partKinds), componentId: uuid.optional(), target: z.string().regex(/^new:[0-9a-f-]{36}$/).optional(),
    note: z.string().trim().max(1000).optional(), attributes: componentSchema.omit({ kind: true }).partial().optional(), replacementId: uuid.optional(), replacementNote: z.string().trim().max(300).optional(), reserveCode: z.boolean().optional() })
    .refine(v => v.verdict === "confirmed" || v.verdict === "replaced" || (v.note?.length ?? 0) >= 3, "Escriba la anotación (mínimo 3 letras)")
    .refine(v => v.verdict !== "corrected" || Object.keys(v.attributes ?? {}).length > 0, "Indique el dato real que corrige")
    .refine(v => v.verdict === "corrected" || v.verdict === "confirmed" ? !!v.componentId : true, "Falta la pieza que se verifica")
    .refine(v => v.verdict !== "replaced" || !!v.replacementId, "Falta el repuesto instalado"),
  component_test: z.object({ ...unitVersion, condition: z.enum(["untested", "functional", "defective"]), reason }),
  component_move: z.object({ ...unitVersion, componentId: uuid, componentVersion: z.number().int().nonnegative(), direction: z.enum(["install", "remove"]), locationId: uuid.optional(), condition: z.enum(["untested", "functional", "defective"]).optional(), reason, reversalOf: uuid.optional() }).refine(v => v.direction !== "remove" || v.locationId, "Indique ubicación de destino"),
  usb: z.object({ code: z.string().trim().min(1).max(50), locationId: uuid.optional(), content: z.string().trim().min(1).max(1000), version: optionalText(100), bootModes: z.array(z.enum(["UEFI", "Legacy"])).max(2), active: z.boolean() }),
};
export type WorkshopAction = keyof typeof schemas;
export function validateWorkshopCommand(action: string, payload: unknown) {
  if (!Object.prototype.hasOwnProperty.call(schemas, action)) throw new Error("Acción desconocida");
  return schemas[action as WorkshopAction].parse(payload);
}
export function parseQr(value: string): string | null {
  const trimmed = value.trim();
  if (/^STU-\d{6,}$/i.test(trimmed)) return trimmed.toUpperCase();
  // Código de pieza por tipo (STUD-0001, STUM-12…): se completa a 4 dígitos.
  const part = /^(STU(?:SB|BT|[DMCBPWRFTO]))[-\s]?(\d{1,12})$/i.exec(trimmed);
  if (part) return `${part[1].toUpperCase()}-${part[2].padStart(4, "0")}`;
  // Solo el número (83, 000083) o «STU 83»: se completa a STU-000083.
  const short = /^(?:stu[-\s]?)?(\d{1,12})$/i.exec(trimmed);
  if (short) return `STU-${short[1].padStart(6, "0")}`;
  try { const url = new URL(trimmed); const qr = url.searchParams.get("qr"); return qr && (/^STU-\d{6,}$/i.test(qr) || partCodePattern.test(qr.toUpperCase())) ? qr.toUpperCase() : null; } catch { return null; }
}

// QR de una ubicación: «UBI:CÓDIGO». Los dos puntos no existen en códigos de equipo o pieza, así que no hay confusión.
export function parseLocationQr(value: string): string | null {
  const m = /^\s*UBI:([A-Z0-9_-]{1,32})\s*$/i.exec(value);
  return m ? m[1].toUpperCase() : null;
}
export const locationQr = (code: string) => `UBI:${code}`;
