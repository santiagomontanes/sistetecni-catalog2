import test from "node:test";
import assert from "node:assert/strict";
import { parseQr, partCodePattern, receiptSchema, validateWorkshopCommand } from "./validation";
import { kindPrefixes, partKinds } from "./partKinds";
test("QR admite texto o URL sin extraer datos sensibles", () => {
  assert.equal(parseQr("STU-000123"), "STU-000123");
  assert.equal(parseQr("https://erp.invalid/admin/taller?qr=STU-000123"), "STU-000123");
  assert.equal(parseQr("javascript:alert(1)"), null);
  assert.equal(parseQr("83"), "STU-000083");
  assert.equal(parseQr("stu 93"), "STU-000093");
  assert.equal(parseQr("STU-123"), "STU-000123");
  assert.equal(parseQr("STU-"), null);
  assert.equal(parseQr("abc"), null);
});
test("recepción admite desconocidos; disco M.2 no implica NVMe", () => {
  const value = receiptSchema.parse({ physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [{ kind: "storage", formFactor: "M.2" }, { kind: "ram", capacityGb: null }] });
  assert.equal(value.components[0].interface, undefined);
  assert.equal(value.components[1].capacityGb, null);
});
test("rechaza costo decimal, prueba sin instalación y omisión sin motivo", () => {
  assert.throws(() => validateWorkshopCommand("component_receive", { kind: "ram", locationId: "00000000-0000-4000-8000-000000000001", costCop: "12.5", componentCondition: "functional", snapshot: { kind: "ram" } }));
  const unit = { unitId: "00000000-0000-4000-8000-000000000001", version: 1 };
  assert.throws(() => validateWorkshopCommand("software", { ...unit, name: "Windows", installed: false, tested: true }));
  assert.throws(() => validateWorkshopCommand("check", { ...unit, code: "battery", result: "not_applicable" }));
  assert.throws(() => validateWorkshopCommand("component_move", { ...unit, componentId: unit.unitId, componentVersion: 1, direction: "remove", reason: "Ampliación" }));
});

test("la recepción exige costo o «pendiente» explícito, salvo al enlazar una unidad existente", () => {
  const base = { qrCode: "STU-000001", locationId: "00000000-0000-4000-8000-000000000001", condition: "good", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } };
  assert.throws(() => validateWorkshopCommand("receive", base));
  assert.ok(validateWorkshopCommand("receive", { ...base, costCop: "0" }));
  assert.ok(validateWorkshopCommand("receive", { ...base, existingUnitId: "STU-000002" }));
  assert.ok(validateWorkshopCommand("receive", { ...base, costPending: true }));
  assert.throws(() => validateWorkshopCommand("receive", { ...base, costPending: true, costCop: "5" }));
  assert.ok(validateWorkshopCommand("receive", { ...base, costCop: "0", lotId: "00000000-0000-4000-8000-000000000009" }));
  const unit = { unitId: "00000000-0000-4000-8000-000000000001", version: 1 };
  assert.throws(() => validateWorkshopCommand("phase", { ...unit, phase: "warehouse" }), "Bodega ya no es fase");
  assert.throws(() => validateWorkshopCommand("disposition", { ...unit, disposition: "parts" }), "destino sin motivo");
  assert.ok(validateWorkshopCommand("disposition", { ...unit, disposition: "parts", reason: "Se despieza" }));
});
test("código por tipo de pieza: el QR de un disco, una memoria o un USB se reconoce y se completa a 4 dígitos", () => {
  assert.equal(parseQr("STUD-0001"), "STUD-0001");
  assert.equal(parseQr("stum 12"), "STUM-0012");
  assert.equal(parseQr("STUSB-7"), "STUSB-0007");
  assert.equal(parseQr("stubt0003"), "STUBT-0003");
  assert.equal(parseQr("https://erp.invalid/admin/taller?qr=STUC-0004"), "STUC-0004");
  assert.equal(parseQr("STUX-0001"), null);
  for (const k of partKinds) assert.match(`${kindPrefixes[k]}-0001`, partCodePattern, k);
  assert.ok(validateWorkshopCommand("component_receive", { qrCode: "STUD-0001", kind: "storage", locationId: "00000000-0000-4000-8000-000000000001", componentCondition: "untested", snapshot: { kind: "storage" } }));
});

test("part_review: exige anotación al cambiar o corregir y el dato real al corregir", () => {
  const base = { unitId: "11111111-1111-4111-8111-111111111111", version: 1, kind: "battery" as const };
  const component = { componentId: "22222222-2222-4222-8222-222222222222" };
  assert.ok(validateWorkshopCommand("part_review", { ...base, ...component, verdict: "confirmed" }));
  assert.throws(() => validateWorkshopCommand("part_review", { ...base, ...component, verdict: "replace" }));
  assert.ok(validateWorkshopCommand("part_review", { ...base, verdict: "replace", note: "No trae batería" }));
  assert.throws(() => validateWorkshopCommand("part_review", { ...base, ...component, verdict: "corrected", note: "Es de 4 GB" }));
  assert.ok(validateWorkshopCommand("part_review", { ...base, ...component, verdict: "corrected", note: "Es de 4 GB", attributes: { capacityGb: 4 } }));
  assert.throws(() => validateWorkshopCommand("part_review", { ...base, verdict: "replaced" }));
  assert.throws(() => validateWorkshopCommand("part_review", { ...base, ...component, verdict: "corrected", note: "x y z", attributes: { otro: 1 } }));
});

test("recepción ampliada: pieza soldada no se retira; etiqueta y ubicación propias solo al retirar; procesador por estados", () => {
  const base = { qrCode: "STU-000001", locationId: "00000000-0000-4000-8000-000000000001", condition: "good", costPending: true };
  const snap = (components: unknown[], extra: Record<string, unknown> = {}) => ({ physical: "fair", screenType: "unknown", powersOn: "no", video: "unchecked", chargerReceived: "unchecked", components, ...extra });
  assert.throws(() => validateWorkshopCommand("receive", { ...base, snapshot: snap([{ kind: "ram", installation: "soldered", action: "remove" }]) }));
  assert.throws(() => validateWorkshopCommand("receive", { ...base, snapshot: snap([{ kind: "ram", action: "keep", qrCode: "STUM-0001" }]) }));
  assert.ok(validateWorkshopCommand("receive", { ...base, snapshot: snap([{ kind: "ram", capacityGb: 4, installation: "soldered" }, { kind: "ram", capacityGb: 4, action: "remove", qrCode: "STUM-0001", condition: "defective" }]) }));
  assert.ok(validateWorkshopCommand("receive", { ...base, snapshot: snap([], { cpu: { status: "partial", manufacturer: "Intel", family: "Core i5" }, hasBattery: "no", pendingWork: ["Instalar batería"], noRam: true }) }));
  assert.throws(() => validateWorkshopCommand("receive", { ...base, snapshot: snap([], { cpu: { status: "identified" } }) }), "identificado exige la fila del catálogo");
  assert.throws(() => validateWorkshopCommand("receive", { ...base, snapshot: snap([], { pendingWork: Array(21).fill("Algo") }) }));
  assert.ok(validateWorkshopCommand("receive", { ...base, snapshot: snap([], { commercial: { mode: "none" } }) }), "la decisión comercial viaja en la instantánea");
  assert.ok(validateWorkshopCommand("receive", { ...base, productId: "00000000-0000-4000-8000-000000000002", snapshot: snap([], { commercial: { mode: "created", productId: "00000000-0000-4000-8000-000000000002", title: "Dell 5490" } }) }));
});
