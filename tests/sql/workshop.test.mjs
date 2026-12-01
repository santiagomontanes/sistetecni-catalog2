// Persistencia y concurrencia reales. ÚNICAMENTE PostgreSQL local desechable; nunca lee .env.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const connectionString = "postgresql://postgres@127.0.0.1:55432/erp_test";
async function client(actor) {
  const c = new pg.Client({ connectionString }); await c.connect();
  if (actor) { await c.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]); await c.query("set role authenticated"); }
  return c;
}
async function command(c, action, payload, key = randomUUID()) {
  return (await c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) as result", [action, JSON.stringify(payload), key])).rows[0].result;
}
async function unit(c, id) { return (await c.query("select * from public.product_units where id=$1", [id])).rows[0]; }
async function version(c, id) { return Number((await unit(c, id)).row_version); }
const snapshot = (components = [{ kind: "ram", capacityGb: 1, generation: "DDR3", formFactor: "SO-DIMM" }]) => ({ brand: "PRUEBA SIN CLIENTE REAL", model: "Banco local", physical: "good", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", apparentBattery: "Sin probar", components });

test("taller: recorrido persistente, concurrencia, reversos, permisos y controles", async t => {
  const db = await client(); const actor = randomUUID(); const technician = randomUUID(); const viewer = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active) values($1,true,'admin',true),($2,false,'tecnico',true),($3,false,'viewer',true)", [actor, technician, viewer]);
  const a = await client(actor); const b = await client(technician); const denied = await client(viewer);
  try {
    await command(a, "configure", { enabled: true });
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const locationA = (await command(a, "location", { code: `T-${suffix}-A`, name: "Recepción de prueba" })).id;
    const locationB = (await command(a, "location", { code: `T-${suffix}-B`, name: "Estante pruebas", parentId: locationA })).id;
    const batch = await command(a, "qr_batch", { count: 4 });
    const qr = batch.labels[0].code;
    let computer;
    await t.test("QR libre asignado atómicamente: solo una sesión gana", async () => {
      const payload = { qrCode: qr, locationId: locationA, condition: "good", costCop: "100000", snapshot: snapshot() };
      const outcomes = await Promise.allSettled([command(a, "receive", payload), command(b, "receive", payload)]);
      assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
      const win = outcomes.find(x => x.status === "fulfilled"); computer = win.value.unitId;
      assert.equal((await db.query("select count(*) from public.workshop_qr_labels where code=$1 and unit_id=$2", [qr, computer])).rows[0].count, "1");
      assert.equal((await unit(db, computer)).spec_overrides.ramGb, 1);
      // QR = STU: la unidad nace con el mismo código impreso, sin un segundo identificador.
      assert.match(qr, /^STU-\d{6,}$/);
      assert.equal((await unit(db, computer)).unit_code, qr);
      assert.equal((await db.query("select count(distinct code) from public.workshop_qr_labels where batch_id=(select batch_id from public.workshop_qr_labels where code=$1)", [qr])).rows[0].count, "4");
      assert.equal((await db.query("select count(*) from public.product_units where installed_in_unit_id=$1", [computer])).rows[0].count, "1");
    });
    await t.test("recepción es inmutable; dos lecturas autorizadas recuperan el mismo STU", async () => {
      const [left, right] = await Promise.all([a.query("select erp_workshop_read($1) as d", [computer]), b.query("select erp_workshop_read($1) as d", [computer])]);
      assert.equal(left.rows[0].d.unit.id, right.rows[0].d.unit.id);
      await assert.rejects(db.query("update public.workshop_receipts set snapshot='{}' where unit_id=$1", [computer]), /append_only/);
      const receipt = (await db.query("select snapshot from public.workshop_receipts where unit_id=$1", [computer])).rows[0].snapshot;
      assert.equal(receipt.components[0].capacityGb, 1);
    });
    await t.test("movimiento con origen y destino y rechazo de edición obsoleta", async () => {
      const oldVersion = await version(db, computer);
      await command(a, "move", { unitId: computer, version: oldVersion, locationId: locationB, reason: "Paso a banco técnico" });
      await assert.rejects(command(b, "move", { unitId: computer, version: oldVersion, locationId: locationA, reason: "Edición obsoleta" }), /version_conflict/);
      const event = (await db.query("select * from workshop_events where unit_id=$1 and event_type='move' order by created_at desc limit 1", [computer])).rows[0];
      assert.equal(event.before_data.location_id, locationA); assert.equal(event.after_data.location_id, locationB);
    });
    const receivedRam = (await db.query("select id from product_units where installed_in_unit_id=$1", [computer])).rows[0].id;
    await t.test("retiro 1 GB e instalación 2 × 4 GB: sin doble disponibilidad", async () => {
      await command(a, "component_move", { unitId: computer, version: await version(db, computer), componentId: receivedRam, componentVersion: await version(db, receivedRam), direction: "remove", locationId: locationA, condition: "functional", reason: "Ampliación a 8 GB" });
      assert.equal((await unit(db, receivedRam)).installed_in_unit_id, null);
      assert.equal((await unit(db, receivedRam)).acquisition_cost_cop, "0");
      for (let i = 0; i < 2; i++) {
        const part = await command(a, "component_receive", { kind: "ram", locationId: locationA, costCop: "20000", componentCondition: "functional", snapshot: { kind: "ram", capacityGb: 4, generation: "DDR3" } });
        const payload = { unitId: computer, version: await version(db, computer), componentId: part.unitId, componentVersion: await version(db, part.unitId), direction: "install", reason: "Instalación módulo probado" };
        const key = randomUUID(); const first = await command(a, "component_move", payload, key); const second = await command(a, "component_move", payload, key);
        assert.deepEqual(first, second);
        assert.equal((await db.query("select count(*) from inventory_movements where unit_id=$1 and movement_type='adjustment'", [part.unitId])).rows[0].count, "1");
      }
      assert.equal((await unit(db, computer)).spec_overrides.ramGb, 8);
      assert.equal((await db.query("select sum(amount_cop) total from cost_entries where product_unit_id=$1", [computer])).rows[0].total, "40000");
      assert.equal((await db.query("select snapshot->'components'->0->>'capacityGb' original from workshop_receipts where unit_id=$1", [computer])).rows[0].original, "1");
    });
    await t.test("último componente concurrente y conservación de costos con retiro/reverso", async () => {
      const second = (await command(a, "receive", { qrCode: batch.labels[1].code, locationId: locationA, condition: "bad", snapshot: snapshot([]) })).unitId;
      // «Malo» ya no manda a la fase Bodega (decisión 2026-12-01): queda en recepción para decidir su destino. Sin costo = pendiente.
      assert.equal((await unit(db, second)).workshop_phase, "reception");
      assert.equal((await unit(db, second)).acquisition_cost_cop, null);
      assert.equal((await unit(db, second)).status, "received");
      const last = (await command(a, "component_receive", { kind: "ram", locationId: locationA, costCop: "7000", componentCondition: "functional", snapshot: { kind: "ram", capacityGb: 2, generation: "DDR3" } })).unitId;
      const partVersion = await version(db, last);
      const outcomes = await Promise.allSettled([command(a, "component_move", { unitId: computer, version: await version(db, computer), componentId: last, componentVersion: partVersion, direction: "install", reason: "Competencia sesión A" }), command(b, "component_move", { unitId: second, version: await version(db, second), componentId: last, componentVersion: partVersion, direction: "install", reason: "Competencia sesión B" })]);
      assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
      const winner = (await unit(db, last)).installed_in_unit_id;
      assert.ok([computer, second].includes(winner));
      const move = (await db.query("select id from workshop_events where event_type='component_move' and after_data->>'componentId'=$1 order by created_at desc limit 1", [last])).rows[0].id;
      await command(a, "component_move", { unitId: winner, version: await version(db, winner), componentId: last, componentVersion: await version(db, last), direction: "remove", locationId: locationA, condition: "functional", reason: "Reverso de prueba", reversalOf: move });
      assert.equal((await db.query("select sum(amount_cop) total from cost_entries where reference_id=$1", [last])).rows[0].total, "0");
      assert.equal((await unit(db, last)).acquisition_cost_cop, "7000");
      assert.equal((await unit(db, last)).installed_in_unit_id, null);
    });
    await t.test("controles obligatorios, instalación separada de prueba y stock comercial real", async () => {
      const product = (await db.query("insert into products(title,price,stock,erp_stock_enabled) values('TEST taller local',800000,0,true) returning id")).rows[0].id;
      await db.query("update product_units set product_id=$1 where id=$2", [product, computer]);
      await assert.rejects(command(a, "phase", { unitId: computer, version: await version(db, computer), phase: "ready" }), /required_checks_missing/);
      await command(a, "software", { unitId: computer, version: await version(db, computer), name: "Driver Booster", installed: true, tested: false });
      await assert.rejects(command(a, "phase", { unitId: computer, version: await version(db, computer), phase: "ready" }), /required_checks_missing/);
      const defs = (await db.query("select code from workshop_check_definitions where active and required")).rows;
      for (const d of defs) await command(a, "check", { unitId: computer, version: await version(db, computer), code: d.code, result: "passed", note: "Probado en entorno sintético" });
      await command(a, "phase", { unitId: computer, version: await version(db, computer), phase: "ready" });
      assert.equal((await unit(db, computer)).status, "available");
      assert.equal((await db.query("select stock from products where id=$1", [product])).rows[0].stock, 1);
      assert.equal((await unit(db, computer)).final_battery.result, "passed");
      assert.equal((await db.query("select snapshot->>'apparentBattery' battery from workshop_receipts where unit_id=$1", [computer])).rows[0].battery, "Sin probar");
    });
    await t.test("nuevo control obligatorio invalida disponibles y bloquea reserva/venta sin controles", async () => {
      await db.query("update product_units set status='reserved' where id=$1", [computer]);
      const control = `control_${suffix.toLowerCase()}`;
      await command(a, "check_definition", { code: control, label: "Control adicional prueba", required: true, active: true });
      await assert.rejects(db.query("update product_units set status='sold',sold_at=now() where id=$1", [computer]), /required_checks_missing/);
      await db.query("update product_units set status='inspection' where id=$1", [computer]);
      await assert.rejects(db.query("update product_units set status='reserved' where id=$1", [computer]), /required_checks_missing/);
      await command(a, "check", { unitId: computer, version: await version(db, computer), code: control, result: "passed", note: "Control nuevo aprobado" });
      await command(a, "phase", { unitId: computer, version: await version(db, computer), phase: "ready" });
      await command(a, "check_definition", { code: control, label: "Control adicional prueba", required: true, active: true });
      assert.equal((await unit(db, computer)).status, "inspection");
      assert.equal((await unit(db, computer)).workshop_phase, "final_check");
      await command(a, "check_definition", { code: control, label: "Control adicional prueba", required: false, active: false });
    });
    await t.test("corrección auditada preserva snapshot original y exige administrador", async () => {
      await assert.rejects(command(b, "correct_receipt", { unitId: computer, version: await version(db, computer), reason: "Dato de prueba", snapshot: snapshot() }), /permission_denied/);
      await command(a, "correct_receipt", { unitId: computer, version: await version(db, computer), reason: "Serial observado después", snapshot: { ...snapshot(), serial: "LOCAL-TEST" } });
      const receipts = (await db.query("select snapshot,correction_of,reason from workshop_receipts where unit_id=$1 order by created_at", [computer])).rows;
      assert.equal(receipts.length, 2); assert.equal(receipts[0].snapshot.serial, undefined); assert.equal(receipts[1].snapshot.serial, "LOCAL-TEST"); assert.ok(receipts[1].correction_of);
    });
    await t.test("corregir la unidad: solo administrador, con motivo, y queda el antes y el después", async () => {
      const fixes = { costCop: "320000", condition: "fair", serial: `SN-FIX-${suffix}`, brand: "MarcaFix", model: "ModeloFix" };
      await assert.rejects(command(b, "correct_unit", { unitId: computer, version: await version(db, computer), reason: "Sin permiso", ...fixes }), /permission_denied/);
      await assert.rejects(command(a, "correct_unit", { unitId: computer, version: await version(db, computer), reason: "  ", ...fixes }), /reason_required/);
      const before = await unit(db, computer);
      await command(a, "correct_unit", { unitId: computer, version: await version(db, computer), reason: "Se digitó mal al recibir", ...fixes });
      const after = await unit(db, computer);
      assert.equal(String(after.acquisition_cost_cop), "320000"); assert.equal(after.preliminary_condition, "fair"); assert.equal(after.serial_number, `SN-FIX-${suffix}`);
      const event = (await db.query("select before_data,after_data,reason from workshop_events where unit_id=$1 and event_type='correct_unit'", [computer])).rows[0];
      assert.equal(event.reason, "Se digitó mal al recibir"); assert.equal(event.before_data.serial_number, before.serial_number); assert.equal(event.after_data.serial_number, `SN-FIX-${suffix}`);
      const latest = (await db.query("select snapshot from workshop_receipts where unit_id=$1 order by created_at desc, id desc limit 1", [computer])).rows[0].snapshot;
      assert.equal(latest.brand, "MarcaFix"); assert.equal(latest.model, "ModeloFix");
    });
    await t.test("cada tipo de pieza tiene su propio código (STUD-, STUM-…), que es también su QR", async () => {
      const own = await command(a, "qr_batch", { count: 1 });
      assert.match(own.labels[0].code, /^STU-\d{6,}$/);
      const got = await command(a, "receive", { qrCode: own.labels[0].code, locationId: locationA, condition: "good", costCop: "0", snapshot: { ...snapshot(), components: [{ kind: "battery", notes: "6 celdas" }, { kind: "screen", notes: "14 pulgadas" }, { kind: "storage", capacityGb: 256 }, { kind: "usb", notes: "receptor" }] } });
      const parts = (await db.query("select id,asset_kind,unit_code from product_units where installed_in_unit_id=$1 order by asset_kind", [got.unitId])).rows;
      const code = k => parts.find(p => p.asset_kind === k).unit_code;
      assert.match(code("battery"), /^STUB-\d{4}$/); assert.match(code("screen"), /^STUP-\d{4}$/); assert.match(code("storage"), /^STUD-\d{4}$/); assert.match(code("usb"), /^STUSB-\d{4}$/);
      const labels = (await db.query("select code,kind,state,unit_id from workshop_qr_labels where unit_id = any($1)", [parts.map(p => p.id)])).rows;
      assert.equal(labels.length, 4); assert.ok(labels.every(l => l.state === "assigned" && parts.some(p => p.unit_code === l.code && p.asset_kind === l.kind)));
      const mouse = await command(a, "component_receive", { kind: "mouse", locationId: locationA, costCop: "15000", componentCondition: "functional", snapshot: { kind: "mouse", notes: "inalámbrico" } });
      const mouseCode = (await db.query("select unit_code from product_units where id=$1", [mouse.unitId])).rows[0].unit_code;
      assert.match(mouseCode, /^STUR-\d{4}$/);
      const second = await command(a, "component_receive", { kind: "mouse", locationId: locationA, componentCondition: "untested", snapshot: { kind: "mouse" } });
      assert.notEqual((await db.query("select unit_code from product_units where id=$1", [second.unitId])).rows[0].unit_code, mouseCode);
    });
    await t.test("etiquetas por tipo: qr_batch con kind, solo sirven para su tipo y el equipo exige etiqueta de equipo", async () => {
      const disks = await command(a, "qr_batch", { count: 3, kind: "storage" });
      assert.equal(disks.labels.length, 3); assert.ok(disks.labels.every(l => /^STUD-\d{4}$/.test(l.code) && l.kind === "storage"));
      assert.equal(new Set(disks.labels.map(l => l.code)).size, 3);
      await assert.rejects(command(a, "qr_batch", { count: 1, kind: "nave" }), /workshop_component_kind_invalid/);
      await assert.rejects(command(a, "component_receive", { qrCode: disks.labels[0].code, kind: "ram", locationId: locationA, componentCondition: "untested", snapshot: { kind: "ram" } }), /workshop_qr_kind_mismatch/);
      const okDisk = await command(a, "component_receive", { qrCode: disks.labels[0].code, kind: "storage", locationId: locationA, componentCondition: "untested", snapshot: { kind: "storage", capacityGb: 500 } });
      assert.equal((await db.query("select unit_code from product_units where id=$1", [okDisk.unitId])).rows[0].unit_code, disks.labels[0].code);
      await assert.rejects(command(a, "receive", { qrCode: disks.labels[1].code, locationId: locationA, condition: "good", costCop: "0", snapshot: snapshot() }), /workshop_qr_kind_mismatch/);
      const rams = await command(a, "qr_batch", { count: 1, kind: "ram" });
      assert.match(rams.labels[0].code, /^STUM-\d{4}$/);
    });
    await t.test("arreglo adicional: nombre y valor libres, suma al costo, solo el administrador lo anula", async () => {
      const extra = { unitId: computer, name: "Soldadura de bisagra", amountCop: "35000" };
      await assert.rejects(command(a, "extra_work", { ...extra, version: await version(db, computer), amountCop: "0" }), /extra_amount_invalid/);
      await assert.rejects(command(a, "extra_work", { ...extra, version: await version(db, computer), name: "ab" }), /extra_name_required/);
      await command(b, "extra_work", { ...extra, version: await version(db, computer) });
      await command(a, "extra_work", { ...extra, name: "Pegante y tornillos", amountCop: "5000", version: await version(db, computer) });
      const sum = async () => Number((await db.query("select coalesce(sum(amount_cop),0) s from cost_entries where product_unit_id=$1 and reference_type='workshop_extra'", [computer])).rows[0].s);
      assert.equal(await sum(), 40000);
      const list = (await a.query("select erp_workshop_extras($1) r", [computer])).rows[0].r;
      assert.equal(list.length, 2); assert.equal(list[0].reversed, false);
      await assert.rejects(command(b, "extra_work_reverse", { unitId: computer, version: await version(db, computer), costEntryId: list[0].id, reason: "Sin permiso" }), /permission_denied/);
      await command(a, "extra_work_reverse", { unitId: computer, version: await version(db, computer), costEntryId: list[0].id, reason: "Se cargó dos veces" });
      assert.equal(await sum(), 5000);
      await assert.rejects(command(a, "extra_work_reverse", { unitId: computer, version: await version(db, computer), costEntryId: list[0].id, reason: "Otra vez" }), /extra_already_reversed/);
      assert.equal((await a.query("select erp_workshop_extras($1) r", [computer])).rows[0].r[0].reversed, true);
    });
    await t.test("reparación: se envía y vuelve con motivo, y al volver se piden de nuevo los controles", async () => {
      await assert.rejects(command(a, "repair_send", { unitId: computer, version: await version(db, computer), reason: " " }), /reason_required/);
      await assert.rejects(command(a, "repair_return", { unitId: computer, version: await version(db, computer), reason: "Ya está" }), /not_in_repair/);
      await command(b, "repair_send", { unitId: computer, version: await version(db, computer), reason: "Pantalla rota" });
      assert.equal((await unit(db, computer)).workshop_phase, "repair");
      await assert.rejects(command(a, "repair_send", { unitId: computer, version: await version(db, computer), reason: "Otra vez" }), /already_in_repair/);
      await command(b, "repair_return", { unitId: computer, version: await version(db, computer), reason: "Se cambió la pantalla" });
      assert.equal((await unit(db, computer)).workshop_phase, "technical");
      assert.notEqual((await unit(db, computer)).status, "available");
      const events = (await db.query("select event_type,reason from workshop_events where unit_id=$1 and event_type like 'repair_%' order by created_at", [computer])).rows;
      assert.deepEqual(events.map(e => e.event_type), ["repair_send", "repair_return"]); assert.equal(events[1].reason, "Se cambió la pantalla");
      const failed = (await db.query("select count(*)::int n from workshop_checks where unit_id=$1 and note='Pendiente de repetir después de reparación'", [computer])).rows[0].n;
      assert.ok(failed > 0);
    });
    await t.test("QR anulado, RLS, escrituras directas, ubicaciones ocupadas y desactivación", async () => {
      await command(a, "qr_void", { code: batch.labels[2].code, reason: "Etiqueta dañada" });
      await assert.rejects(command(a, "receive", { qrCode: batch.labels[2].code, locationId: locationA, condition: "good", snapshot: snapshot() }), /qr_not_free/);
      await assert.rejects(command(denied, "qr_batch", { count: 1 }), /permission_denied/);
      await assert.rejects(denied.query("select erp_workshop_read($1)", [computer]), /permission_denied/);
      assert.equal((await denied.query("select count(*) from workshop_receipts")).rows[0].count, "0");
      await assert.rejects(a.query("update product_units set location_id=$1 where id=$2", [locationA, computer]), /workshop_use_command/);
      await assert.rejects(a.query("delete from workshop_locations where id=$1", [locationB]), /permission denied/);
      await assert.rejects(db.query("delete from workshop_locations where id=$1", [locationB]), /foreign key/);
      await command(a, "configure", { enabled: false });
      await assert.rejects(command(a, "qr_batch", { count: 1 }), /workshop_disabled/);
      assert.equal((await a.query("select erp_workshop_read($1) d", [computer])).rows[0].d.unit.id, computer);
      await command(a, "configure", { enabled: true });
    });
    await t.test("revisión de piezas: coincide, corrige, cambio pendiente bloquea la disponibilidad y se resuelve instalando el repuesto", async () => {
      const q = await command(a, "qr_batch", { count: 1 });
      const pc = (await command(a, "receive", { qrCode: q.labels[0].code, locationId: locationA, condition: "good", costCop: "100000", snapshot: { ...snapshot(), components: [{ kind: "ram", capacityGb: 2, generation: "DDR3" }, { kind: "battery", notes: "6 celdas" }] } })).unitId;
      const parts = (await db.query("select id,asset_kind,unit_code from product_units where installed_in_unit_id=$1", [pc])).rows;
      const ram = parts.find(x => x.asset_kind === "ram"); const battery = parts.find(x => x.asset_kind === "battery");
      const review = async extra => command(a, "part_review", { unitId: pc, version: await version(db, pc), ...extra });
      await assert.rejects(review({ verdict: "replace", kind: "battery", componentId: battery.id }), /review_note_required/);
      await assert.rejects(review({ verdict: "corrected", kind: "ram", componentId: ram.id, note: "x" }), /review_note_required/);
      await assert.rejects(review({ verdict: "corrected", kind: "ram", componentId: ram.id, note: "es de 4 GB", attributes: { foo: 1 } }), /review_attributes_invalid/);
      await assert.rejects(review({ verdict: "confirmed", kind: "battery", componentId: ram.id }), /component_missing/);
      await assert.rejects(denied.query("select public.erp_workshop_command('part_review','{}'::jsonb,gen_random_uuid())"), /permission_denied|permission/);
      await review({ verdict: "confirmed", kind: "ram", componentId: ram.id });
      await review({ verdict: "corrected", kind: "ram", componentId: ram.id, note: "es de 4 GB", attributes: { capacityGb: 4 } });
      assert.equal(Number((await db.query("select component_attributes->>'capacityGb' c from product_units where id=$1", [ram.id])).rows[0].c), 4);
      assert.equal(Number((await db.query("select spec_overrides->>'ramGb' c from product_units where id=$1", [pc])).rows[0].c), 4);
      // La evidencia de la recepción no cambia.
      assert.equal((await db.query("select snapshot->'components'->0->>'capacityGb' c from workshop_receipts where unit_id=$1 order by created_at limit 1", [pc])).rows[0].c, "2");
      await review({ verdict: "replace", kind: "battery", componentId: battery.id, note: "batería hinchada", replacementNote: "batería 6 celdas" });
      // Una pieza que falta (sin componente) también queda pendiente.
      const missing = await review({ verdict: "replace", kind: "mouse", note: "no trae ratón" });
      const list = (await a.query("select erp_workshop_part_reviews($1) r", [pc])).rows[0].r;
      assert.equal(list.length, 3);
      assert.equal(list.find(x => x.componentId === ram.id).verdict, "corrected");
      assert.equal(list.find(x => x.componentId === battery.id).replacementNote, "batería 6 celdas");
      assert.equal((await db.query("select erp_workshop_pending_parts($1) n", [pc])).rows[0].n, 2);
      const product = (await db.query("insert into products(title,price,stock,erp_stock_enabled) values('TEST revisión piezas',800000,0,true) returning id")).rows[0].id;
      await db.query("update product_units set product_id=$1 where id=$2", [product, pc]);
      await assert.rejects(command(a, "phase", { unitId: pc, version: await version(db, pc), phase: "ready" }), /workshop_parts_pending/);
      // Resolver la batería: repuesto funcional libre, retirar la vieja, instalar la nueva y dejar constancia.
      const spare = (await command(a, "component_receive", { kind: "battery", locationId: locationA, costCop: "40000", componentCondition: "functional", snapshot: { kind: "battery", notes: "nueva" } })).unitId;
      await assert.rejects(review({ verdict: "replaced", kind: "battery", componentId: battery.id, replacementId: spare }), /replacement_not_installed/);
      await command(a, "component_move", { unitId: pc, version: await version(db, pc), componentId: battery.id, componentVersion: Number((await unit(db, battery.id)).row_version), direction: "remove", locationId: locationA, condition: "defective", reason: "batería hinchada" });
      await command(a, "component_move", { unitId: pc, version: await version(db, pc), componentId: spare, componentVersion: Number((await unit(db, spare)).row_version), direction: "install", reason: "batería hinchada" });
      await review({ verdict: "replaced", kind: "battery", componentId: battery.id, replacementId: spare, note: "batería hinchada" });
      assert.equal((await db.query("select erp_workshop_pending_parts($1) n", [pc])).rows[0].n, 1);
      // La pieza que faltaba se descarta instalando el ratón libre que haya o dejándolo resuelto con otro repuesto.
      const mouse = (await command(a, "component_receive", { kind: "mouse", locationId: locationA, costCop: "10000", componentCondition: "functional", snapshot: { kind: "mouse" } })).unitId;
      await command(a, "component_move", { unitId: pc, version: await version(db, pc), componentId: mouse, componentVersion: Number((await unit(db, mouse)).row_version), direction: "install", reason: "no traía ratón" });
      await review({ verdict: "replaced", kind: "mouse", target: missing.target ?? (await a.query("select erp_workshop_part_reviews($1) r", [pc])).rows[0].r.find(x => x.kind === "mouse").target, replacementId: mouse, note: "no trae ratón" });
      assert.equal((await db.query("select erp_workshop_pending_parts($1) n", [pc])).rows[0].n, 0);
      // El historial es append-only.
      await assert.rejects(db.query("update workshop_part_reviews set note='x' where unit_id=$1", [pc]), /workshop_history_append_only/);
      await assert.rejects(db.query("delete from workshop_part_reviews where unit_id=$1", [pc]), /workshop_history_append_only/);
      // Repuesto por comprar: se reserva un código del tipo (STUW), se reutiliza al repetir y la etiqueta queda libre.
      const wifi = await review({ verdict: "replace", kind: "wifi", note: "sin tarjeta wifi", reserveCode: true });
      const wifiRow = (await a.query("select erp_workshop_part_reviews($1) r", [pc])).rows[0].r.find(x => x.kind === "wifi");
      assert.match(wifiRow.reservedCode, /^STUW-\d{4}$/);
      assert.deepEqual((await db.query("select state,kind from workshop_qr_labels where code=$1", [wifiRow.reservedCode])).rows[0], { state: "free", kind: "wifi" });
      await review({ verdict: "replace", kind: "wifi", target: wifiRow.target, note: "sin tarjeta wifi", reserveCode: true });
      assert.equal((await a.query("select erp_workshop_part_reviews($1) r", [pc])).rows[0].r.find(x => x.kind === "wifi").reservedCode, wifiRow.reservedCode);
      assert.equal((await db.query("select count(*)::int n from workshop_qr_labels where kind='wifi' and code=$1", [wifiRow.reservedCode])).rows[0].n, 1);
      // Cuando llega, entra con ese mismo código y se instala sin sacar al equipo de reparación.
      const arrived = (await command(a, "component_receive", { qrCode: wifiRow.reservedCode, kind: "wifi", locationId: locationA, costCop: "9000", componentCondition: "functional", snapshot: { kind: "wifi" } })).unitId;
      assert.equal((await unit(db, arrived)).unit_code, wifiRow.reservedCode);
      await command(a, "repair_send", { unitId: pc, version: await version(db, pc), reason: "Cambiar tarjeta wifi" });
      await command(a, "component_move", { unitId: pc, version: await version(db, pc), componentId: arrived, componentVersion: Number((await unit(db, arrived)).row_version), direction: "install", reason: "Cambiar tarjeta wifi" });
      assert.equal((await unit(db, pc)).workshop_phase, "repair");
      await review({ verdict: "replaced", kind: "wifi", target: wifiRow.target, replacementId: arrived, note: "sin tarjeta wifi" });
      assert.equal((await db.query("select erp_workshop_pending_parts($1) n", [pc])).rows[0].n, 0);
      await command(a, "repair_return", { unitId: pc, version: await version(db, pc), reason: "Se instaló la tarjeta wifi" });
      // Las pruebas siguientes parten con la configuración inicial.
      await db.query("update product_units set product_id=null where id=$1", [pc]);
    });
  } finally { await Promise.all([a.end(), b.end(), denied.end(), db.end()]); }
});
