"use server";

import { z } from "zod";
import { requireErpPermission } from "@/lib/erpAuth/auth";
import { buildLabelsPdf } from "@/lib/workshop/labelsPdf";

export type AuctionResult<T> = { ok: true; data: T } | { ok: false; error: string; message: string };
// Avance y costos del lote: costo nulo = pendiente, 0 = sin costo. diferencia = total + gastos − asignado.
export interface LotStats { computers: number; components: number; assignedCop: string; pendingCost: number; zeroCost: number; differenceCop: string; computersDefined: number; computersPending: number }
export interface AuctionLot { id: string; lotNumber: string; supplierName: string | null; purchasedOn: string; machines: number; memories: number; disks: number; totalPriceCop: string; notes: string | null; batchId: string; createdAt: string; labels: { code: string; state: string }[]; extraCostsCop: string; status: "open" | "closed"; receivedOn: string | null; stats: LotStats | null }
export interface AuctionCreated { lot: AuctionLot; pdfBase64: string }

const messages: Record<string, string> = {
  auction_units_1_to_200: "La suma de computadores, memorias y discos debe estar entre 1 y 200.",
  auction_invalid_request: "Revise los datos del remate: cantidades enteras y precio total en pesos sin decimales.",
  auction_cost_overwrite_required: "Hay equipos con costo ya confirmado. Para cambiarlos marque «Reemplazar costos confirmados» y escriba el motivo.",
  auction_cost_plan_changed: "El lote cambió desde que calculó el reparto. Vuelva a calcularlo y revíselo.",
  auction_cost_no_targets: "No hay equipos para repartir (todos tienen costo o no hay equipos recibidos).",
  auction_cost_negative: "Lo ya asignado supera el total del lote: no queda saldo para repartir. Revise los costos.",
  auction_cost_unit_invalid: "Un equipo no pertenece a este lote.",
  auction_cost_unit_locked: "Un equipo vendido o retirado no cambia de costo.",
  workshop_cost_owned_by_purchase: "Ese equipo tiene el costo de una compra formal; se corrige en Compras.",
  auction_reason_required: "Escriba el motivo del ajuste (mínimo 3 letras).",
  auction_lot_missing: "No encontré ese lote. Recargue la página.",
  auction_idempotency_conflict: "Este envío ya se usó con datos diferentes. Recargue la página e inténtelo de nuevo.",
  workshop_disabled: "El taller está desactivado. Un administrador puede activarlo en el taller.",
};
function failure(error: unknown): AuctionResult<never> {
  if (error instanceof z.ZodError) return { ok: false, error: "VALIDATION", message: error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const message = error instanceof Error ? error.message : "";
  const key = Object.keys(messages).find(k => message.includes(k));
  if (key) return { ok: false, error: key, message: messages[key] };
  if (/permiso|autenticado|Sesión|permission_denied|row-level/i.test(message)) return { ok: false, error: "FORBIDDEN", message: "Solo el administrador puede registrar remates y generar QR." };
  return { ok: false, error: "AUCTION_ERROR", message: "No fue posible registrar el remate. Revise los datos y la migración; puede reintentar sin duplicar." };
}
const count = z.number().int().min(0).max(200);
const input = z.object({
  supplier: z.string().trim().max(160).default(""), purchasedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  machines: count, memories: count, disks: count, totalPriceCop: z.string().regex(/^\d{1,12}$/), notes: z.string().trim().max(1000).default(""),
  size: z.enum(["small", "medium", "large", "ram"]), requestKey: z.string().uuid(),
}).refine(v => v.machines + v.memories + v.disks >= 1, { message: "Indique al menos una pieza", path: ["machines"] });

// Registra el remate y reserva un STU por cada computador, memoria o disco comprado. Solo administrador.
export async function createAuctionLot(args: { accessToken: unknown } & z.input<typeof input>): Promise<AuctionResult<AuctionCreated>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const v = input.parse(args);
    const payload: Record<string, unknown> = { purchasedOn: v.purchasedOn, machines: v.machines, memories: v.memories, disks: v.disks, totalPriceCop: v.totalPriceCop };
    if (v.supplier) payload.supplier = v.supplier;
    if (v.notes) payload.notes = v.notes;
    const { data, error } = await client.rpc("erp_auction_lot_create", { p_payload: payload, p_key: v.requestKey });
    if (error) throw new Error(error.message);
    const lot = data as AuctionLot;
    const codes = lot.labels.map(l => l.code);
    const bytes = await buildLabelsPdf(codes, v.size, `Remate ${lot.lotNumber} · ${new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota" })}`);
    return { ok: true, data: { lot, pdfBase64: Buffer.from(bytes).toString("base64") } };
  } catch (error) { return failure(error); }
}

export async function listAuctionLots(args: { accessToken: unknown }): Promise<AuctionResult<AuctionLot[]>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const { data, error } = await client.from("auction_lots").select("id,lot_number,supplier_name,purchased_on,machines,memories,disks,total_price_cop::text,notes,qr_batch_id,created_at,extra_costs_cop::text,status,received_on").order("created_at", { ascending: false }).limit(50);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const batchIds = rows.map(r => r.qr_batch_id as string);
    const labels = batchIds.length ? await client.from("workshop_qr_labels").select("batch_id,code,state").in("batch_id", batchIds).limit(5000) : { data: [], error: null };
    if (labels.error) throw new Error(labels.error.message);
    const statsRes = rows.length ? await client.rpc("erp_auction_lot_stats", { p_lot_ids: rows.map(r => r.id as string) }) : { data: [], error: null };
    if (statsRes.error) throw new Error(statsRes.error.message);
    const stats = new Map(((statsRes.data ?? []) as { lot_id: string; computers: number; components: number; assigned_cop: string; pending_cost: number; zero_cost: number; difference_cop: string; computers_defined: number; computers_pending: number }[])
      .map(x => [x.lot_id, { computers: x.computers, components: x.components, assignedCop: x.assigned_cop, pendingCost: x.pending_cost, zeroCost: x.zero_cost, differenceCop: x.difference_cop, computersDefined: x.computers_defined, computersPending: x.computers_pending } satisfies LotStats]));
    return { ok: true, data: rows.map(r => ({ extraCostsCop: String(r.extra_costs_cop ?? "0"), status: r.status === "closed" ? "closed" as const : "open" as const, receivedOn: r.received_on ?? null, stats: stats.get(r.id as string) ?? null, id: r.id, lotNumber: r.lot_number, supplierName: r.supplier_name, purchasedOn: r.purchased_on, machines: r.machines, memories: r.memories, disks: r.disks, totalPriceCop: String(r.total_price_cop), notes: r.notes, batchId: r.qr_batch_id, createdAt: r.created_at,
      labels: (labels.data ?? []).filter(l => l.batch_id === r.qr_batch_id).map(l => ({ code: l.code as string, state: l.state as string })).sort((a, b) => a.code.localeCompare(b.code)) })) };
  } catch (error) { return failure(error); }
}

// Reimpresión de un remate (todas sus etiquetas, estén o no usadas).
export async function reprintAuctionLot(args: { accessToken: unknown; lotId: string; size: string }): Promise<AuctionResult<{ pdfBase64: string; lotNumber: string; count: number }>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const v = z.object({ lotId: z.string().uuid(), size: z.enum(["small", "medium", "large", "ram"]) }).parse(args);
    const lot = await client.from("auction_lots").select("lot_number,qr_batch_id").eq("id", v.lotId).single();
    if (lot.error || !lot.data) return { ok: false, error: "NOT_FOUND", message: "No encontré ese remate." };
    const labels = await client.from("workshop_qr_labels").select("code").eq("batch_id", lot.data.qr_batch_id).order("code").limit(200);
    if (labels.error) throw new Error(labels.error.message);
    const codes = (labels.data ?? []).map(l => l.code as string);
    if (!codes.length) return { ok: false, error: "NO_LABELS", message: "Este remate no tiene etiquetas." };
    const bytes = await buildLabelsPdf(codes, v.size, `Remate ${lot.data.lot_number} · reimpresión`);
    return { ok: true, data: { pdfBase64: Buffer.from(bytes).toString("base64"), lotNumber: lot.data.lot_number, count: codes.length } };
  } catch (error) { return failure(error); }
}

// Ajuste del lote con motivo (cantidad esperada, gastos adicionales, fecha de recepción, cerrar o reabrir). Solo administrador; queda auditado.
const adjust = z.object({ lotId: z.string().uuid(), requestKey: z.string().uuid(), reason: z.string().trim().min(3).max(1000),
  machines: z.number().int().min(0).max(200).optional(), extraCostsCop: z.string().regex(/^\d{1,12}$/).optional(),
  receivedOn: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional(), status: z.enum(["open", "closed"]).optional() });
export async function updateAuctionLot(args: { accessToken: unknown } & z.input<typeof adjust>): Promise<AuctionResult<{ id: string }>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const { lotId, requestKey, ...rest } = adjust.parse(args);
    const payload = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    const { error } = await client.rpc("erp_auction_lot_update", { p_lot: lotId, p_payload: payload, p_key: requestKey });
    if (error) throw new Error(error.message);
    return { ok: true, data: { id: lotId } };
  } catch (error) { return failure(error); }
}

// Equipos del lote con su costo actual (nulo = pendiente).
export interface LotUnit { id: string; unitCode: string; costCop: string | null; status: string; fromPurchase: boolean }
export async function listLotUnits(args: { accessToken: unknown; lotId: string }): Promise<AuctionResult<LotUnit[]>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const lotId = z.string().uuid().parse(args.lotId);
    const { data, error } = await client.from("product_units").select("id,unit_code,acquisition_cost_cop,status,purchase_id").eq("auction_lot_id", lotId).eq("asset_kind", "computer").order("unit_code").limit(200);
    if (error) throw new Error(error.message);
    return { ok: true, data: (data ?? []).map(u => ({ id: u.id as string, unitCode: u.unit_code as string, costCop: u.acquisition_cost_cop == null ? null : String(u.acquisition_cost_cop), status: u.status as string, fromPurchase: !!u.purchase_id })) };
  } catch (error) { return failure(error); }
}
// Vista previa del reparto equitativo: no escribe nada.
export interface EqualPlan { amountCop: string; scope: "pending" | "all"; units: { unitId: string; unitCode: string; currentCop: string | null; costCop: string }[] }
export async function previewEqualCosts(args: { accessToken: unknown; lotId: string; scope: "pending" | "all" }): Promise<AuctionResult<EqualPlan>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const v = z.object({ lotId: z.string().uuid(), scope: z.enum(["pending", "all"]) }).parse(args);
    const { data, error } = await client.rpc("erp_auction_lot_equal_plan", { p_lot: v.lotId, p_scope: v.scope });
    if (error) throw new Error(error.message);
    return { ok: true, data: data as EqualPlan };
  } catch (error) { return failure(error); }
}
// Aplicar costos: manual (por equipo, vacío = pendiente) o el reparto equitativo ya revisado. Auditado; sin asientos contables.
const costsInput = z.object({ lotId: z.string().uuid(), requestKey: z.string().uuid(), reason: z.string().trim().min(3).max(1000), mode: z.enum(["manual", "equal"]),
  scope: z.enum(["pending", "all"]).optional(), overwrite: z.boolean().optional(),
  units: z.array(z.object({ unitId: z.string().uuid(), costCop: z.string().regex(/^\d{1,12}$/).nullable() })).min(1).max(200) });
export async function applyLotCosts(args: { accessToken: unknown } & z.input<typeof costsInput>): Promise<AuctionResult<{ changed: number }>> {
  try {
    const { client } = await requireErpPermission(args.accessToken, "users.manage");
    const { lotId, requestKey, ...payload } = costsInput.parse(args);
    const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
    const { data, error } = await client.rpc("erp_auction_lot_costs", { p_lot: lotId, p_payload: clean, p_key: requestKey });
    if (error) throw new Error(error.message);
    return { ok: true, data: { changed: (data as { changed: number }).changed } };
  } catch (error) { return failure(error); }
}
