// FASE 1 · cierre: etiquetas físicas, fotos del borrador, costos del lote y cola de lecturas del celular. Solo PostgreSQL local desechable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const connectionString = "postgresql://postgres@127.0.0.1:55432/erp_test";
async function client(actor, session = randomUUID()) {
  const c = new pg.Client({ connectionString }); await c.connect();
  if (actor) {
    await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [actor, JSON.stringify({ sub: actor, role: "authenticated", session_id: session })]);
    await c.query("set role authenticated");
  }
  return c;
}
const command = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) as r", [action, JSON.stringify(payload), key])).rows[0].r;
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const snap = (over = {}) => ({ brand: "Cierre", physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components: [], ...over });

test("FASE 1 cierre", async t => {
  const db = await client(); const admin = randomUUID(); const ana = randomUUID(); const beto = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin'),($2,false,'tecnico',true,'Ana'),($3,false,'tecnico',true,'Beto')", [admin, ana, beto]);
  const a = await client(admin); const A = await client(ana); const B = await client(beto);
  try {
    await command(a, "configure", { enabled: true });
    const loc = (await command(a, "location", { code: `CI-${randomUUID().slice(0, 8).toUpperCase()}`, name: "Cierre" })).id;
    const labels = (await command(a, "qr_batch", { count: 6 })).labels.map(l => l.code);

    await t.test("etiqueta pegada: la reserva no vence, nadie más la usa y cancelar exige anularla (administrador)", async () => {
      const qr = labels[0];
      await one(A, "select erp_reception_draft_save($1,'{\"f\":{}}'::jsonb,null) r", [qr]);
      await one(A, "select erp_reception_draft_mark_physical($1) r", [qr]);
      await db.query("update workshop_reception_drafts set expires_at=now()-interval '1 day' where qr_code=$1 and status='open'", [qr]);
      await assert.rejects(one(B, "select erp_reception_draft_save($1,'{}'::jsonb,null) r", [qr]), /workshop_qr_reserved/, "vencida pero física");
      await assert.rejects(command(B, "receive", { qrCode: qr, locationId: loc, condition: "good", costCop: "1", snapshot: snap() }), /workshop_qr_reserved/);
      await assert.rejects(one(A, "select erp_reception_draft_cancel($1,'no la quiero') r", [qr]), /permission|permiso/i, "el técnico no libera una etiqueta física");
      await assert.rejects(one(a, "select erp_reception_draft_cancel($1,'sin anular') r", [qr]), /workshop_draft_physical/, "no vuelve a quedar libre");
      await one(a, "select erp_reception_draft_cancel($1,'Equipo devuelto al proveedor',true) r", [qr]);
      assert.equal((await db.query("select state from workshop_qr_labels where code=$1", [qr])).rows[0].state, "void");
    });

    await t.test("una pieza retirada durante el borrador vuelve física la etiqueta y sobrevive a la cancelación", async () => {
      const qr = labels[1];
      await one(A, "select erp_reception_draft_save($1,'{\"f\":{}}'::jsonb,null) r", [qr]);
      const part = (await command(A, "component_receive", { kind: "ram", locationId: loc, componentCondition: "untested", snapshot: { kind: "ram", capacityGb: 4, fromReceptionQr: qr } })).unitId;
      const d = await one(A, "select erp_reception_draft_get($1) r", [qr]);
      assert.equal(d.physical, true); assert.equal(Number(d.parts), 1);
      await one(a, "select erp_reception_draft_cancel($1,'Se canceló la compra',true) r", [qr]);
      assert.equal((await db.query("select count(*)::int n from product_units where id=$1 and installed_in_unit_id is null", [part])).rows[0].n, 1, "la pieza sigue en inventario");
    });

    await t.test("traspaso explícito del borrador por el administrador", async () => {
      const qr = labels[2];
      await one(A, "select erp_reception_draft_save($1,'{\"f\":{\"brand\":\"Dell\"}}'::jsonb,null) r", [qr]);
      await assert.rejects(one(B, "select erp_reception_draft_transfer($1,'me lo paso') r", [qr]), /permission|permiso/i);
      const moved = await one(a, "select erp_reception_draft_transfer($1,'Ana salió de turno') r", [qr]);
      assert.equal(moved.mine, true); assert.equal(moved.payload.f.brand, "Dell");
      await one(a, "select erp_reception_draft_cancel($1,'fin de prueba') r", [qr]);
    });

    await t.test("fotos del borrador: pasan a la ficha del equipo correcto; las de un borrador cancelado quedan para borrar", async () => {
      const qr = labels[3];
      const draft = await one(A, "select erp_reception_draft_save($1,'{\"f\":{}}'::jsonb,null) r", [qr]);
      const path = `drafts/${draft.id}/${randomUUID()}.jpg`;
      await assert.rejects(one(A, "select erp_draft_photo_add($1,$2,'image/jpeg',100) r", [qr, path]), /photo_upload_missing/);
      await db.query("insert into storage.objects(bucket_id,name) values('workshop-private',$1)", [path]);
      await assert.rejects(one(B, "select erp_draft_photo_add($1,$2,'image/jpeg',100) r", [qr, path]), /workshop_draft_required/, "otro empleado no agrega fotos a mi borrador");
      await assert.rejects(one(A, "select erp_draft_photo_add($1,$2,'image/jpeg',100) r", [qr, `drafts/${randomUUID()}/${randomUUID()}.jpg`]), /invalid_photo_path/);
      await one(A, "select erp_draft_photo_add($1,$2,'image/jpeg',100) r", [qr, path]);
      assert.equal((await one(A, "select erp_draft_photos($1) r", [qr])).length, 1);
      const r = await command(A, "receive", { qrCode: qr, locationId: loc, condition: "good", costCop: "5", snapshot: snap() });
      const rs = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].snapshot;
      assert.equal(rs.receivedBy, ana, "queda quién recibió"); assert.ok(rs.sessionId, "y desde qué sesión (del token, no del cliente)");
      const photo = (await db.query("select unit_id,context,receipt_id from erp_unit_photos where path=$1", [path])).rows[0];
      assert.equal(photo.unit_id, r.unitId); assert.equal(photo.context, "reception"); assert.ok(photo.receipt_id);
      // Borrador cancelado con foto: aparece para purgar y se marca.
      const qr2 = labels[4];
      const d2 = await one(A, "select erp_reception_draft_save($1,'{\"f\":{}}'::jsonb,null) r", [qr2]);
      const p2 = `drafts/${d2.id}/${randomUUID()}.png`;
      await db.query("insert into storage.objects(bucket_id,name) values('workshop-private',$1)", [p2]);
      const photoId = await one(A, "select erp_draft_photo_add($1,$2,'image/png',100) r", [qr2, p2]);
      await one(A, "select erp_reception_draft_cancel($1,'Escaneada por error') r", [qr2]);
      const purge = await one(A, "select erp_draft_photos_to_purge() r");
      assert.ok(purge.some(x => x.path === p2));
      assert.equal(await one(A, "select erp_draft_photos_mark_purged($1::uuid[]) r", [[photoId]]), 1);
      assert.ok(!(await one(A, "select erp_draft_photos_to_purge() r")).some(x => x.path === p2));
      // Recibir sin fotos funciona igual (ya cubierto en las demás pruebas) y no genera pendientes de fotos.
    });

    await t.test("costos del lote: reparto equitativo exacto y revisable, manual sin sobrescribir sin permiso, pendientes", async () => {
      const lot = await one(a, "select erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ purchasedOn: "2026-11-30", machines: 3, totalPriceCop: "1000" }), randomUUID()]);
      await one(a, "select erp_auction_lot_update($1,$2::jsonb,$3) r", [lot.id, JSON.stringify({ extraCostsCop: "1", reason: "Flete" }), randomUUID()]);
      const ids = [];
      for (const code of lot.labels.map(l => l.code)) ids.push((await command(A, "receive", { qrCode: code, locationId: loc, condition: "good", costPending: true, snapshot: snap() })).unitId);
      const plan = await one(a, "select erp_auction_lot_equal_plan($1,'pending') r", [lot.id]);
      assert.equal(plan.amountCop, "1001");
      assert.deepEqual(plan.units.map(u => u.costCop), ["334", "334", "333"], "el residuo va de a $1 a los primeros");
      assert.equal((await db.query("select count(*)::int n from product_units where auction_lot_id=$1 and acquisition_cost_cop is not null", [lot.id])).rows[0].n, 0, "la vista previa no escribe");
      await assert.rejects(one(A, "select erp_auction_lot_equal_plan($1,'pending') r", [lot.id]), /permission|permiso/i);
      const tampered = plan.units.map((u, i) => ({ unitId: u.unitId, costCop: i === 0 ? "1" : u.costCop }));
      await assert.rejects(one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify({ mode: "equal", scope: "pending", units: tampered, reason: "Reparto" }), randomUUID()]), /auction_cost_plan_changed/);
      const key = randomUUID(); const payload = { mode: "equal", scope: "pending", units: plan.units.map(u => ({ unitId: u.unitId, costCop: u.costCop })), reason: "Reparto equitativo revisado" };
      await one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify(payload), key]);
      assert.equal((await one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify(payload), key])).changed, 3, "idempotente");
      const s = (await a.query("select * from erp_auction_lot_stats($1::uuid[])", [[lot.id]])).rows[0];
      assert.deepEqual([s.assigned_cop, s.difference_cop, s.computers_defined, s.computers_pending], ["1001", "0", 3, 0]);
      await assert.rejects(one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify({ mode: "manual", units: [{ unitId: ids[0], costCop: "500" }], reason: "Ajuste" }), randomUUID()]), /auction_cost_overwrite_required/);
      await one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify({ mode: "manual", units: [{ unitId: ids[0], costCop: "500" }, { unitId: ids[1], costCop: null }], overwrite: true, reason: "Factura real del primero; el segundo queda pendiente" }), randomUUID()]);
      const ev = (await db.query("select before_data,after_data,reason from workshop_events where unit_id=$1 and event_type='cost_assign' order by created_at desc limit 1", [ids[0]])).rows[0];
      assert.equal(String(ev.before_data.acquisition_cost_cop), "334"); assert.equal(String(ev.after_data.acquisition_cost_cop), "500");
      const pend = await one(a, "select erp_auction_lot_equal_plan($1,'pending') r", [lot.id]);
      assert.deepEqual([pend.amountCop, pend.units.length, pend.units[0].costCop], ["168", 1, "168"], "el saldo se calcula sobre lo ya asignado");
      assert.equal((await db.query("select acquisition_cost_cop from product_units where id=$1", [ids[1]])).rows[0].acquisition_cost_cop, null, "pendiente sigue siendo nulo, no cero");
      await assert.rejects(one(A, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [lot.id, JSON.stringify({ mode: "manual", units: [{ unitId: ids[1], costCop: "1" }], reason: "técnico" }), randomUUID()]), /permission|permiso/i);
      const other = await one(a, "select erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ purchasedOn: "2026-11-30", machines: 1, totalPriceCop: "10" }), randomUUID()]);
      await assert.rejects(one(a, "select erp_auction_lot_costs($1,$2::jsonb,$3) r", [other.id, JSON.stringify({ mode: "manual", units: [{ unitId: ids[1], costCop: "1" }], reason: "otro lote" }), randomUUID()]), /auction_cost_unit_invalid/);
      assert.equal(Number((await db.query("select count(*) n from cost_entries where product_unit_id = any($1::uuid[])", [ids])).rows[0].n), 0, "no crea asientos contables duplicados");
    });

    await t.test("producto asociado en la recepción: no publica, no suma existencias, la unidad queda recibida", async () => {
      const product = (await db.query("insert into products(title,price,stock,visible_web) values($1,700000,0,false) returning id,stock,visible_web", [`Producto cierre ${randomUUID()}`])).rows[0];
      const [qr] = (await command(a, "qr_batch", { count: 1 })).labels.map(l => l.code);
      const r = await command(A, "receive", { qrCode: qr, locationId: loc, condition: "good", costCop: "10", productId: product.id, snapshot: snap({ commercial: { mode: "existing", productId: product.id, title: "x" } }) });
      const u = (await db.query("select product_id,status from product_units where id=$1", [r.unitId])).rows[0];
      assert.deepEqual([u.product_id, u.status], [product.id, "received"]);
      const after = (await db.query("select stock,visible_web from products where id=$1", [product.id])).rows[0];
      assert.deepEqual([after.stock, after.visible_web], [product.stock, product.visible_web]);
    });

    await t.test("50 QR de computadores por adelantado: únicos, STU y sin inventario ficticio", async () => {
      const before = Number((await db.query("select count(*) n from product_units")).rows[0].n);
      const codes = (await command(a, "qr_batch", { count: 50 })).labels.map(l => l.code);
      assert.equal(new Set(codes).size, 50);
      assert.ok(codes.every(c => /^STU-\d{6,}$/.test(c)));
      assert.ok(Number((await db.query("select count(*) n from product_units")).rows[0].n) >= before, "no se borra nada");
      assert.equal(Number((await db.query("select count(*) n from product_units where unit_code = any($1)", [codes])).rows[0].n), 0, "ninguna unidad creada por generar etiquetas");
    });

    await t.test("escanear una etiqueta de pieza la reconoce con su tipo (libre o asignada)", async () => {
      const [ram] = (await command(a, "qr_batch", { count: 1, kind: "ram" })).labels.map(l => l.code);
      const free = await one(B, "select erp_workshop_read(null,$1,0)->'qr' r", [ram.toLowerCase()]);
      assert.deepEqual([free.kind, free.state], ["ram", "free"]);
      const part = (await command(B, "component_receive", { qrCode: ram, kind: "ram", locationId: loc, componentCondition: "untested", snapshot: { kind: "ram" } })).unitId;
      const assigned = await one(B, "select erp_workshop_read(null,$1,0)->'qr' r", [ram]);
      assert.deepEqual([assigned.state, assigned.unit_id], ["assigned", part]);
      assert.equal(await one(B, "select erp_workshop_read(null,'STUX-0001',0)->'qr' r"), null);
    });

    await t.test("celular: dos lecturas seguidas llegan en orden, un reintento no se duplica y otro empleado no puede unirse", async () => {
      const desk = await client(ana, randomUUID()); const phone = await client(ana, randomUUID()); const intruder = await client(beto, randomUUID());
      try {
        const link = await one(desk, "select erp_station_link('create',$1::jsonb) r", [JSON.stringify({ station: "Mesa 1" })]);
        await assert.rejects(one(intruder, "select erp_station_link('join',$1::jsonb) r", [JSON.stringify({ code: link.code })]), /link_invalid_or_expired/);
        const joined = await one(phone, "select erp_station_link('join',$1::jsonb) r", [JSON.stringify({ code: link.code })]);
        const mob = { id: joined.id, token: joined.token };
        const scanId = randomUUID();
        await one(phone, "select erp_station_link('scan',$1::jsonb) r", [JSON.stringify({ ...mob, value: labels[5], scanId })]);
        await one(phone, "select erp_station_link('scan',$1::jsonb) r", [JSON.stringify({ ...mob, value: labels[5], scanId })]);
        await one(phone, "select erp_station_link('scan',$1::jsonb) r", [JSON.stringify({ ...mob, value: "UBI:ESTANTE-1", scanId: randomUUID() })]);
        const read = await one(desk, "select erp_station_link('read',$1::jsonb) r", [JSON.stringify({ id: link.id, token: link.token })]);
        assert.deepEqual(read.scans.map(s => s.value), [labels[5], "UBI:ESTANTE-1"]);
        assert.equal(read.scanSeq, 2); assert.equal(read.role, "desktop");
        await assert.rejects(one(intruder, "select erp_station_link('read',$1::jsonb) r", [JSON.stringify({ id: link.id, token: link.token })]), /link_invalid_or_expired/, "ni con el token de otro");
        await one(desk, "select erp_station_link('revoke',$1::jsonb) r", [JSON.stringify({ id: link.id, token: link.token })]);
        await assert.rejects(one(phone, "select erp_station_link('scan',$1::jsonb) r", [JSON.stringify({ ...mob, value: "STU-000001" })]), /link_invalid_or_expired/, "revocado");
      } finally { await Promise.all([desk.end(), phone.end(), intruder.end()]); }
    });
  } finally { await Promise.all([a.end(), A.end(), B.end(), db.end()]); }
});
