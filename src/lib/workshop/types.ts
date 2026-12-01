export interface WorkshopUnit {
  id: string; unit_code: string; product_id: string | null; serial_number: string | null;
  asset_kind: "computer" | "ram" | "storage" | "charger" | "battery" | "screen" | "mouse" | "case" | "keyboard" | "usb" | "wifi" | "bluetooth" | "other"; installed_in_unit_id: string | null;
  workshop_phase: string | null; preliminary_condition: string | null; location_id: string | null;
  row_version: number; component_condition: string | null; component_attributes: Record<string, unknown>;
  spec_overrides: Record<string, unknown>; status: string; acquisition_cost_cop: number | null;
  auction_lot_id?: string | null; disposition?: "repair" | "parts" | "as_is" | "scrap" | null;
}
// Lote de compra abierto, tal como lo ve quien recibe (sin precios).
export interface OpenLot { id: string; lot_number: string; supplier_name: string | null; purchased_on: string; expected: number; received: number }
// allowed_kinds nulo = la ubicación acepta cualquier cosa (como siempre); si tiene lista, solo esos tipos al colocar algo ahí.
export interface WorkshopLocation { id: string; code: string; name: string; active: boolean; parent_id: string | null; allowed_kinds?: string[] | null }
export const locationAllows = (l: Pick<WorkshopLocation, "allowed_kinds"> | undefined, kind: string) => !l?.allowed_kinds || l.allowed_kinds.includes(kind);
export interface UnitCosts {
  unitId: string; assetKind: string; historicCop: string | null; allocatedCop: string | null; transferredOutCop?: string | null; residualCop?: string | null;
  recovered?: { id: string; unitCode: string; kind: string; installed: boolean; allocatedCop: string | null; eligible: boolean }[];
  ledger: { id: string; kind: "allocation" | "reversal"; sourceId: string; targetId: string; sourceCode: string; targetCode: string; amountCop: string; residualBefore: string; residualAfter: string; reason: string; createdAt: string; actor: string; reversed: boolean }[];
}
export interface WorkshopExtra { id: string; costNumber: string; description: string; amountCop: number; createdAt: string; reversed: boolean }
export interface WorkshopPartReview {
  id: string; target: string; kind: WorkshopUnit["asset_kind"]; componentId: string | null; verdict: "confirmed" | "corrected" | "replace" | "replaced";
  note: string | null; observed: Record<string, unknown>; replacementId: string | null; replacementCode: string | null; replacementNote: string | null; reservedCode: string | null; reservedUnitId: string | null; createdAt: string;
}
export interface WorkshopData {
  extras?: WorkshopExtra[];
  partReviews?: WorkshopPartReview[];
  enabled: boolean; unit: WorkshopUnit | null; units: WorkshopUnit[]; components: WorkshopUnit[];
  locations: WorkshopLocation[];
  definitions: { code: string; label: string; active: boolean; required: boolean }[];
  checks: { code: string; result: string; note: string | null; created_at: string }[];
  receipts: { id: string; snapshot: Record<string, unknown>; reason: string | null; correction_of: string | null; created_at: string }[];
  events: { id: string; event_type: string; reason: string | null; created_at: string; station?: string | null; session_id?: string | null; before_data: Record<string, unknown>; after_data: Record<string, unknown> }[];
  software: { id: string; name: string; edition: string | null; version: string | null; installed: boolean; tested: boolean; created_at: string }[];
  usb: { id: string; code: string; content: string; version: string | null; boot_modes: string[]; location_id: string | null; active: boolean }[];
  qr: { code: string; state: "free" | "assigned" | "void"; unit_id: string | null; kind?: string } | null;
}
export type WorkshopResult<T> = { ok: true; data: T } | { ok: false; error: string; message: string };

// Catálogo de procesadores: sin «model» es una familia (con sus generaciones válidas, si aplican); con «model» es un procesador concreto.
export interface CpuEntry { id: string; manufacturer: string; family: string; model: string | null; generation: number | null; generations: number[]; active: boolean }
