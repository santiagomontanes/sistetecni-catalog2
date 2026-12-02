// FASE 1 · ajustes: estación/sesión en cada evento, restricciones de ubicación, soportes del lote y costos de despiece.
// Solo PostgreSQL local desechable; nunca lee .env.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const connectionString = "postgresql://postgres@127.0.0.1:55432/erp_test";
async function client(actor, session) {
  const c = new pg.Client({ connectionString }); await c.connect();
  if (actor) {
    await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [actor, JSON.stringify({ sub: actor, role: "authenticated", ...(session ? { session_id: session } : {}) })]);
    await c.query("set role authenticated");
  }
  return c;
}
const command = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) as r", [action, JSON.stringify(payload), key])).rows[0].r;
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const version = async (c, id) => Number((await c.query("select row_version from product_units where id=$1", [id])).rows[0].row_version);
const snap = (components = []) => ({ brand: "Ajustes", physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components });
const allocate = (c, payload, key = randomUUID()) => one(c, "select erp_unit_cost_allocate($1::jsonb,$2) r", [JSON.stringify(payload), key]);

test("FASE 1 ajustes", async t => {
  const db = await client(); const admin = randomUUID(); const tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin aj'),($2,false,'tecnico',true,'Tec aj')", [admin, tech]);
  const deskSession = randomUUID();
  const a = await client(admin, randomUUID()); const desk = await client(tech, deskSession); const noLink = await client(tech, randomUUID()); const noSession = await client(tech);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await command(a, "configure", { enabled: true });
    const shelf = (await command(a, "location", { code: `AJ-E-${s}`, name: "Estante equipos" })).id;
    const drawer = (await command(a, "location", { code: `AJ-C-${s}`, name: "Cajonera RAM" })).id;
    const labels = (await command(a, "qr_batch", { count: 4 })).labels.map(l => l.code);

    await t.test("estación y sesión en cada evento con vínculo válido; sin vínculo solo la sesión; sin sesión nada; el pasado no se inventa", async () => {
      // Base compartida: lo que se compara es que estas acciones no agreguen estación a eventos pasados.
      const startedAt = (await db.query("select now() t")).rows[0].t;
      const oldStamped = Number((await db.query("select count(*) n from workshop_events where created_at < $1::timestamptz - interval '1 hour' and station is not null", [startedAt])).rows[0].n);
      const link = await one(desk, "select erp_station_link('create',$1::jsonb) r", [JSON.stringify({ station: `Mesa ${s}` })]);
      const pc = (await command(desk, "receive", { qrCode: labels[0], locationId: shelf, condition: "good", costCop: "200000", snapshot: snap([{ kind: "ram", capacityGb: 8, installation: "removable" }]) })).unitId;
      await command(desk, "move", { unitId: pc, version: await version(db, pc), locationId: shelf === drawer ? shelf : shelf, reason: "Mismo lugar, otro motivo" }).catch(() => undefined);
      const ram = (await db.query("select id,row_version from product_units where installed_in_unit_id=$1", [pc])).rows[0];
      await command(desk, "component_move", { unitId: pc, version: await version(db, pc), componentId: ram.id, componentVersion: Number(ram.row_version), direction: "remove", locationId: shelf, condition: "untested", reason: "Retiro en mesa" });
      const ev = (await db.query("select event_type,station,session_id,station_link_id from workshop_events where unit_id=$1 order by created_at", [pc])).rows;
      assert.ok(ev.length >= 2);
      assert.ok(ev.every(e => e.station === `Mesa ${s}` && e.session_id === deskSession && e.station_link_id === link.id), JSON.stringify(ev));
      const mv = (await db.query("select metadata from inventory_movements where unit_id=$1 order by created_at desc limit 1", [ram.id])).rows[0].metadata;
      assert.equal(mv.station, `Mesa ${s}`);
      await command(noLink, "correct_unit", { unitId: pc, version: await version(db, pc), serial: `SN-${s}`, reason: "Sin vínculo" }).catch(() => undefined);
      const pc2 = (await command(noLink, "receive", { qrCode: labels[1], locationId: shelf, condition: "good", costCop: "1", snapshot: snap() })).unitId;
      const e2 = (await db.query("select station,session_id from workshop_events where unit_id=$1", [pc2])).rows[0];
      assert.deepEqual([e2.station, typeof e2.session_id], [null, "string"]);
      const pc3 = (await command(noSession, "receive", { qrCode: labels[2], locationId: shelf, condition: "good", costCop: "1", snapshot: snap() })).unitId;
      assert.deepEqual((await db.query("select station,session_id from workshop_events where unit_id=$1", [pc3])).rows[0], { station: null, session_id: null });
      assert.equal(Number((await db.query("select count(*) n from workshop_events where created_at < $1::timestamptz - interval '1 hour' and station is not null", [startedAt])).rows[0].n), oldStamped, "eventos viejos sin estación inventada");
      await one(desk, "select erp_station_link('revoke',$1::jsonb) r", [JSON.stringify({ id: link.id, token: link.token })]);
      await command(desk, "move", { unitId: pc, version: await version(db, pc), locationId: drawer, reason: "Tras revocar" });
      assert.equal((await db.query("select station from workshop_events where unit_id=$1 and event_type='move' order by created_at desc limit 1", [pc])).rows[0].station, null, "vínculo revocado ya no cuenta");
    });

    await t.test("restricciones de ubicación: opcionales, solo administrador, se aplican al colocar y no a piezas instaladas", async () => {
      await assert.rejects(one(desk, "select erp_workshop_location_rules($1,$2::text[],'x x') r", [drawer, ["ram"]]), /permission|permiso/i);
      await assert.rejects(one(a, "select erp_workshop_location_rules($1,$2::text[],'mal') r", [drawer, ["nave"]]), /workshop_location_kinds_invalid/);
      await one(a, "select erp_workshop_location_rules($1,$2::text[],'Solo memorias') r", [drawer, ["ram"]]);
      await one(a, "select erp_workshop_location_rules($1,$2::text[],'Solo equipos') r", [shelf, ["computer"]]);
      await command(desk, "component_receive", { kind: "ram", locationId: drawer, componentCondition: "untested", snapshot: { kind: "ram" } });
      await assert.rejects(command(desk, "component_receive", { kind: "storage", locationId: drawer, componentCondition: "untested", snapshot: { kind: "storage" } }), /workshop_location_kind_not_allowed/);
      await assert.rejects(command(desk, "receive", { qrCode: labels[3], locationId: drawer, condition: "good", costCop: "1", snapshot: snap() }), /workshop_location_kind_not_allowed/);
      // Un equipo con piezas instaladas entra a un estante «solo equipos»: las piezas van con él.
      const pc = (await command(desk, "receive", { qrCode: labels[3], locationId: shelf, condition: "good", costCop: "1", snapshot: snap([{ kind: "storage", capacityGb: 256, installation: "removable" }]) })).unitId;
      assert.equal((await db.query("select location_id from product_units where installed_in_unit_id=$1", [pc])).rows[0].location_id, shelf);
      await assert.rejects(command(desk, "move", { unitId: pc, version: await version(db, pc), locationId: drawer, reason: "A la cajonera" }), /workshop_location_kind_not_allowed/);
      await one(a, "select erp_workshop_location_rules($1,null,'Sin restricción') r", [drawer]);
      await command(desk, "move", { unitId: pc, version: await version(db, pc), locationId: drawer, reason: "Ahora sí" });
      assert.equal((await db.query("select allowed_kinds from workshop_locations where id=$1", [drawer])).rows[0].allowed_kinds, null);
      await one(a, "select erp_workshop_location_rules($1,null,'Fin prueba') r", [shelf]);
    });

    await t.test("soportes del lote: opcionales, solo administrador, verificados en almacenamiento, se quitan con motivo", async () => {
      const lot = await one(a, "select erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ purchasedOn: "2026-11-30", machines: 1, totalPriceCop: "100" }), randomUUID()]);
      const path = `lots/${lot.id}/${randomUUID()}.pdf`;
      await assert.rejects(one(a, "select erp_lot_document_add($1,$2,'factura.pdf','invoice','application/pdf',100,null) r", [lot.id, path]), /document_upload_missing/);
      await db.query("insert into storage.objects(bucket_id,name) values('lot-documents',$1)", [path]);
      await assert.rejects(one(desk, "select erp_lot_document_add($1,$2,'factura.pdf','invoice','application/pdf',100,null) r", [lot.id, path]), /permission|permiso/i);
      await assert.rejects(one(a, "select erp_lot_document_add($1,$2,'x.pdf','invoice','application/pdf',100,null) r", [lot.id, `lots/${randomUUID()}/${randomUUID()}.pdf`]), /invalid_document_path/);
      const id = await one(a, "select erp_lot_document_add($1,$2,'Factura remate.pdf','invoice','application/pdf',100,'N.º 123') r", [lot.id, path]);
      assert.equal((await one(a, "select erp_lot_documents($1) r", [lot.id]))[0].fileName, "Factura remate.pdf");
      await assert.rejects(one(a, "select erp_lot_document_remove($1,'') r", [id]), /auction_reason_required/);
      assert.equal(await one(a, "select erp_lot_document_remove($1,'Archivo equivocado') r", [id]), path);
      assert.equal((await one(a, "select erp_lot_documents($1) r", [lot.id])).length, 0);
      assert.ok((await db.query("select removed_reason from auction_lot_documents where id=$1", [id])).rows[0].removed_reason, "queda registro");
    });

    await t.test("despiece: 200.000 → RAM 35.000 + SSD 40.000 + batería 25.000 → residual 100.000, sin exceder ni repetir", async () => {
      const [qr, other] = (await command(a, "qr_batch", { count: 2 })).labels.map(l => l.code);
      const pc = (await command(desk, "receive", { qrCode: qr, locationId: shelf, condition: "bad", costCop: "200000", snapshot: snap([
        { kind: "ram", capacityGb: 8, installation: "removable", action: "remove" }, { kind: "storage", capacityGb: 256, installation: "removable" }, { kind: "battery", installation: "removable" }, { kind: "charger", installation: "removable" }]) })).unitId;
      const pc2 = (await command(desk, "receive", { qrCode: other, locationId: shelf, condition: "good", costCop: "50000", snapshot: snap([{ kind: "ram", capacityGb: 4, installation: "removable" }]) })).unitId;
      const codes = (await db.query("select snapshot->'componentCodes' c from workshop_receipts where unit_id=$1", [pc])).rows[0].c;
      const id = async code => (await db.query("select id from product_units where unit_code=$1", [code])).rows[0].id;
      const [ram, ssd, bat, chg] = await Promise.all(codes.map(id));
      const before = await one(a, "select erp_unit_costs($1) r", [pc]);
      assert.deepEqual([before.historicCop, before.residualCop, before.recovered.length], ["200000", "200000", 4]);
      assert.ok(before.recovered.every(c => c.allocatedCop === null), "recuperadas quedan pendientes de asignación");
      await assert.rejects(allocate(desk, { sourceId: pc, targetId: ram, amountCop: "35000", reason: "técnico" }), /permission|permiso/i);
      await assert.rejects(allocate(a, { sourceId: pc, targetId: ram, amountCop: "35000" }), /workshop_reason_required/);
      const key = randomUUID();
      const first = await allocate(a, { sourceId: pc, targetId: ram, amountCop: "35000", reason: "Valor de mercado RAM" }, key);
      assert.deepEqual(await allocate(a, { sourceId: pc, targetId: ram, amountCop: "35000", reason: "Valor de mercado RAM" }, key), first, "idempotente");
      await allocate(a, { sourceId: pc, targetId: ssd, amountCop: "40000", reason: "SSD" });
      await allocate(a, { sourceId: pc, targetId: bat, amountCop: "25000", reason: "Batería" });
      const mid = await one(a, "select erp_unit_costs($1) r", [pc]);
      assert.deepEqual([mid.historicCop, mid.transferredOutCop, mid.residualCop, mid.allocatedCop], ["200000", "100000", "100000", "100000"]);
      const sum = Number(mid.residualCop) + mid.recovered.reduce((n, c) => n + Number(c.allocatedCop ?? 0), 0);
      assert.equal(sum, 200000, "la suma sigue siendo el costo histórico");
      await assert.rejects(allocate(a, { sourceId: pc, targetId: chg, amountCop: "100001", reason: "Demasiado" }), /cost_allocation_exceeds_available/);
      await assert.rejects(allocate(a, { sourceId: pc, targetId: ram, amountCop: "1", reason: "Otra vez" }), /cost_allocation_already_assigned/);
      const foreign = (await db.query("select id from product_units where installed_in_unit_id=$1", [pc2])).rows[0].id;
      await assert.rejects(allocate(a, { sourceId: pc, targetId: foreign, amountCop: "1", reason: "Pieza de otro" }), /cost_allocation_not_from_source/);
      await assert.rejects(db.query("update product_units set allocated_cost_cop=1 where id=$1", [chg]), /cost_allocation_use_function/);
      await assert.rejects(command(a, "correct_unit", { unitId: pc, version: await version(db, pc), costCop: "90000", reason: "Bajar costo bajo lo transferido" }), /cost_allocation_exceeds_historic/);
      // Corrección: reverso con motivo y nueva asignación; queda todo en el libro con antes/después.
      await allocate(a, { reverseId: first.id, reason: "La RAM valía menos" });
      await assert.rejects(allocate(a, { reverseId: first.id, reason: "Reverso doble" }), /cost_allocation_not_active/);
      await allocate(a, { sourceId: pc, targetId: ram, amountCop: "30000", reason: "Valor corregido" });
      const end = await one(a, "select erp_unit_costs($1) r", [pc]);
      assert.deepEqual([end.residualCop, end.ledger.length, end.ledger.filter(l => l.reversed).length], ["105000", 5, 1]);
      const ev = (await db.query("select before_data,after_data,actor_id,reason from workshop_events where unit_id=$1 and event_type='cost_transfer_in' order by created_at desc limit 1", [ram])).rows[0];
      assert.deepEqual([ev.before_data.allocatedCop, ev.after_data.allocatedCop, ev.actor_id, ev.reason], [null, 30000, admin, "Valor corregido"]);
      const u = (await db.query("select acquisition_cost_cop from product_units where id=$1", [pc])).rows[0];
      assert.equal(Number(u.acquisition_cost_cop), 200000, "el costo histórico no cambia");
      assert.equal(Number((await db.query("select count(*) n from cost_entries where product_unit_id = any($1::uuid[])", [[pc, ram, ssd, bat]])).rows[0].n), 0, "sin asientos contables nuevos");
    });
  } finally { await Promise.all([a.end(), desk.end(), noLink.end(), noSession.end(), db.end()]); }
});
