import { test } from "node:test";
import assert from "node:assert/strict";
import { collectionSummary, saleResult, soldUnitCost, type CostBasisItem, type SaleShipping } from "./updatedCost";

const item = (over: Partial<CostBasisItem> = {}): CostBasisItem => ({ saleItemId: "i", unitId: "u", method: "updated_cost", historic: 200000, transferredOut: 75000, installedParts: 110000,
  directCosts: 35000, updatedCost: 270000, provisional: false, pending: {}, capturedAt: "2026-12-02T00:00:00Z", adjustments: 0, pendingResolved: false, afterSalesCosts: 0, ...over });
const carrier = (over: Partial<NonNullable<SaleShipping>> = {}): SaleShipping => ({ carrier: "Interrapidísimo", status: "delivered", paymentMode: "cod", saleValue: 500000, collected: 500000,
  classified: true, reviewRequired: false, carrierWithheld: 35000, expectedNet: 465000, received: 465000, openDifferences: 0, deposits: 1, ...over });

test("ejemplo obligatorio: entrega personal → utilidad después de costos directos 230.000, definitiva", () => {
  const r = saleResult({ revenue: 500000, items: [item()], saleCosts: 0, shipping: null, manualItems: 0 });
  assert.deepEqual([r.unitCost, r.profit, r.status, r.method], [270000, 230000, "definitive", "updated_cost"]);
  assert.equal(r.margin, 46);
});

test("ejemplo obligatorio: Interrapidísimo con 35.000 reales → 195.000", () => {
  const r = saleResult({ revenue: 500000, items: [item()], saleCosts: 35000, shipping: carrier(), manualItems: 0 });
  assert.deepEqual([r.profit, r.status], [195000, "definitive"]);
  const c = collectionSummary(500000, carrier());
  assert.deepEqual([c.delivery, c.carrierDiscount, c.expected, c.consigned, c.pending], ["carrier", 35000, 465000, 465000, 0]);
});

test("descuento de la transportadora desconocido: provisional, nunca cero confirmado", () => {
  const r = saleResult({ revenue: 500000, items: [item()], saleCosts: 0, shipping: carrier({ classified: false, carrierWithheld: null, expectedNet: null }), manualItems: 0 });
  assert.equal(r.status, "provisional"); assert.ok(r.reasons.includes("carrier_discount_pending"));
  assert.equal(collectionSummary(500000, carrier({ classified: false, carrierWithheld: null })).carrierDiscount, null);
});

test("costos pendientes al vender: provisional hasta un ajuste que los resuelva", () => {
  assert.equal(saleResult({ revenue: 500000, items: [item({ provisional: true })], saleCosts: 0, shipping: null, manualItems: 0 }).status, "provisional");
  const fixed = saleResult({ revenue: 500000, items: [item({ provisional: true, pendingResolved: true, adjustments: 5000 })], saleCosts: 0, shipping: null, manualItems: 0 });
  assert.deepEqual([fixed.status, fixed.profit], ["definitive", 225000]);
});

test("falta el costo histórico: la utilidad se marca provisional y no se inventa un cero", () => {
  const r = saleResult({ revenue: 500000, items: [item({ historic: null, updatedCost: null, provisional: true })], saleCosts: 0, shipping: null, manualItems: 0 });
  assert.equal(r.status, "provisional"); assert.ok(r.reasons.includes("missing_acquisition_cost"));
  assert.equal(soldUnitCost(item({ updatedCost: null })), null);
});

test("ventas anteriores usan el método anterior sin volverse provisionales por eso", () => {
  const r = saleResult({ revenue: 300000, items: [item({ method: "legacy", updatedCost: null })], legacyUnitCost: 180000, saleCosts: 0, shipping: null, manualItems: 0 });
  assert.deepEqual([r.method, r.profit, r.status], ["legacy", 120000, "definitive"]);
});

test("el costo de posventa posterior suma una sola vez sobre el costo congelado", () => {
  assert.equal(soldUnitCost(item({ afterSalesCosts: 12000, adjustments: -2000 })), 280000);
});
