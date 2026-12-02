// Rentabilidad de una venta con el costo actualizado del computador (decisión del propietario, 2026-12-02):
//   costo actualizado = histórico − transferido a piezas retiradas + piezas instaladas + gastos directos
//   utilidad después de costos directos = ingreso − costo actualizado (congelado al vender) − ajustes autorizados − costos de comercialización
// No es utilidad neta: no descuenta gastos generales ni impuestos.

export type CostBasisItem = {
  saleItemId: string; unitId: string; method: "updated_cost" | "legacy";
  historic: number | null; transferredOut: number | null; installedParts: number | null; directCosts: number | null; updatedCost: number | null;
  provisional: boolean | null; pending: Record<string, unknown> | null; capturedAt: string | null;
  adjustments: number; pendingResolved: boolean; afterSalesCosts: number;
};
export type SaleShipping = {
  carrier: string; status: string; paymentMode: "cod" | "prepaid"; saleValue: number; collected: number; classified: boolean; reviewRequired: boolean;
  carrierWithheld: number | null; expectedNet: number | null; received: number; openDifferences: number; deposits: number;
} | null;
export type ProvisionalReason = "missing_acquisition_cost" | "pending_unit_costs" | "carrier_discount_pending" | "transport_review" | "deposit_difference" | "manual_items_review" | "legacy_method";

export const provisionalReasonLabels: Record<ProvisionalReason, string> = {
  missing_acquisition_cost: "Falta el costo de compra de un equipo",
  pending_unit_costs: "Hay costos de piezas pendientes de asignar",
  carrier_discount_pending: "Descuento de Interrapidísimo aún desconocido",
  transport_review: "Transporte pendiente de revisión",
  deposit_difference: "Diferencia de consignación sin revisar",
  manual_items_review: "Ítems manuales por revisar",
  legacy_method: "Venta anterior al costo actualizado (método anterior)",
};

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

export function normalizeBasisItem(raw: Record<string, unknown>): CostBasisItem {
  return {
    saleItemId: String(raw.saleItemId), unitId: String(raw.unitId), method: raw.method === "updated_cost" ? "updated_cost" : "legacy",
    historic: num(raw.historic), transferredOut: num(raw.transferredOut), installedParts: num(raw.installedParts), directCosts: num(raw.directCosts),
    updatedCost: num(raw.updatedCost), provisional: raw.provisional == null ? null : Boolean(raw.provisional), pending: (raw.pending as Record<string, unknown>) ?? null,
    capturedAt: (raw.capturedAt as string) ?? null, adjustments: Number(raw.adjustments ?? 0), pendingResolved: Boolean(raw.pendingResolved), afterSalesCosts: Number(raw.afterSalesCosts ?? 0),
  };
}
export function normalizeShipping(raw: Record<string, unknown> | null | undefined): SaleShipping {
  if (!raw) return null;
  return { carrier: String(raw.carrier), status: String(raw.status), paymentMode: raw.paymentMode === "prepaid" ? "prepaid" : "cod", saleValue: Number(raw.saleValue ?? 0),
    collected: Number(raw.collected ?? 0), classified: Boolean(raw.classified), reviewRequired: Boolean(raw.reviewRequired), carrierWithheld: num(raw.carrierWithheld),
    expectedNet: num(raw.expectedNet), received: Number(raw.received ?? 0), openDifferences: Number(raw.openDifferences ?? 0), deposits: Number(raw.deposits ?? 0) };
}

/** Costo de un equipo vendido según el método nuevo: congelado al vender + ajustes autorizados + posventa posterior. Null si falta el histórico. */
export function soldUnitCost(item: CostBasisItem): number | null {
  if (item.updatedCost == null) return null;
  return item.updatedCost + item.adjustments + item.afterSalesCosts;
}

export function saleResult(input: { revenue: number; items: CostBasisItem[]; legacyUnitCost?: number; legacyMissing?: boolean; saleCosts: number; shipping: SaleShipping; manualItems: number }) {
  const reasons = new Set<ProvisionalReason>();
  const allUpdated = input.items.length > 0 && input.items.every(i => i.method === "updated_cost");
  let unitCost = 0;
  if (allUpdated) {
    for (const i of input.items) {
      const c = soldUnitCost(i);
      if (c == null) reasons.add("missing_acquisition_cost"); else unitCost += c;
      if (i.provisional && !i.pendingResolved) reasons.add(i.historic == null ? "missing_acquisition_cost" : "pending_unit_costs");
    }
  } else {
    unitCost = input.legacyUnitCost ?? 0;
    if (input.legacyMissing) reasons.add("missing_acquisition_cost");
    if (input.items.length > 0) reasons.add("legacy_method");
  }
  const sh = input.shipping;
  if (sh && !sh.classified) reasons.add("carrier_discount_pending");
  if (sh?.reviewRequired) reasons.add("transport_review");
  if (sh && sh.openDifferences > 0) reasons.add("deposit_difference");
  if (input.manualItems > 0) reasons.add("manual_items_review");
  const knownCost = unitCost + input.saleCosts;
  const profit = input.revenue - knownCost;
  // «legacy_method» solo informa el método: no vuelve provisional una venta cerrada con costeo completo.
  const blocking = [...reasons].filter(r => r !== "legacy_method");
  return { method: allUpdated ? "updated_cost" as const : "legacy" as const, unitCost, knownCost, profit, margin: input.revenue > 0 ? Math.round((profit / input.revenue) * 10000) / 100 : null,
    status: blocking.length ? "provisional" as const : "definitive" as const, reasons: [...reasons] };
}

/** Lo que el recaudo deja en la cuenta: distingue precio, cobros adicionales, recaudo, descuento, esperado, consignado y diferencia. */
export function collectionSummary(price: number, sh: SaleShipping) {
  if (!sh) return { delivery: "personal" as const, price, extraCharges: 0, collected: null, carrierDiscount: 0, expected: null, consigned: null, pending: null };
  const extra = Math.max(sh.saleValue - price, 0);
  return { delivery: "carrier" as const, price, extraCharges: extra, collected: sh.paymentMode === "cod" ? sh.collected : null,
    carrierDiscount: sh.classified ? sh.carrierWithheld : null, expected: sh.expectedNet, consigned: sh.received,
    pending: sh.expectedNet == null ? null : Math.max(sh.expectedNet - sh.received, 0) };
}
