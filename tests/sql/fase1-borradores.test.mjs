// FASE 1 · borradores de recepción y reserva de etiquetas. Solo PostgreSQL local desechable; nunca lee .env.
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
const command = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) as r", [action, JSON.stringify(payload), key])).rows[0].r;
const save = async (c, qr, payload, version = null) => (await c.query("select erp_reception_draft_save($1,$2::jsonb,$3) r", [qr, JSON.stringify(payload), version])).rows[0].r;
const get = async (c, qr) => (await c.query("select erp_reception_draft_get($1) r", [qr])).rows[0].r;
const cancel = async (c, qr, reason) => (await c.query("select erp_reception_draft_cancel($1,$2) r", [qr, reason])).rows[0].r;
const snap = (components = []) => ({ brand: "Prueba", physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components });

test("FASE 1: borradores reservan la etiqueta, se recuperan, se cancelan y cierran con la recepción", async t => {
  const db = await client(); const admin = randomUUID(); const ana = randomUUID(); const beto = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin'),($2,false,'tecnico',true,'Ana'),($3,false,'tecnico',true,'Beto')", [admin, ana, beto]);
  const a = await client(admin); const A = await client(ana); const B = await client(beto);
  try {
    await command(a, "configure", { enabled: true });
    const loc = (await command(a, "location", { code: `B-${randomUUID().slice(0, 8).toUpperCase()}`, name: "Recepción borradores" })).id;
    const [q1, q2, q3] = (await command(a, "qr_batch", { count: 3 })).labels.map(l => l.code);

    await t.test("una etiqueta en borrador queda reservada para quien la abrió", async () => {
      const d = await save(A, q1, { f: { brand: "Dell", model: "5490" } });
      assert.equal(d.version, 1);
      await assert.rejects(save(B, q1, { f: { brand: "otro" } }), /workshop_qr_reserved/);
      await assert.rejects(command(B, "receive", { qrCode: q1, locationId: loc, condition: "good", costCop: "1", snapshot: snap() }), /workshop_qr_reserved/);
      const seen = await get(B, q1);
      assert.equal(seen.ownerName, "Ana"); assert.equal(seen.payload, undefined, "otros no ven el contenido");
      assert.equal((await get(A, q1)).payload.f.brand, "Dell", "el dueño recupera su borrador");
    });

    await t.test("guardar con una versión vieja no pisa otra pestaña", async () => {
      const d2 = await save(A, q1, { f: { brand: "Dell", model: "5490", serial: "X" } }, 1);
      assert.equal(d2.version, 2);
      await assert.rejects(save(A, q1, { f: { brand: "viejo" } }, 1), /workshop_version_conflict/);
    });

    await t.test("cancelar exige motivo y al dueño (o administrador); libera la etiqueta y deja historial", async () => {
      await assert.rejects(cancel(B, q1, "no es mío"), /permission|permiso/i);
      await assert.rejects(cancel(A, q1, ""), /workshop_reason_required/);
      await cancel(A, q1, "Era otro equipo");
      assert.equal(await get(B, q1), null);
      assert.equal((await save(B, q1, { f: { brand: "HP" } })).mine, true, "ahora la toma Beto");
      const history = (await db.query("select status,close_reason from workshop_reception_drafts where qr_code=$1 order by created_at", [q1])).rows;
      assert.deepEqual(history.map(h => h.status), ["cancelled", "open"]);
      await cancel(a, q1, "Administrador libera la etiqueta");
    });

    await t.test("una reserva vencida la puede tomar otra persona", async () => {
      await save(A, q2, { f: {} });
      await db.query("update workshop_reception_drafts set expires_at=now()-interval '1 minute' where qr_code=$1 and status='open'", [q2]);
      assert.equal((await save(B, q2, { f: {} })).mine, true);
      assert.equal((await db.query("select count(*)::int n from workshop_reception_drafts where qr_code=$1 and status='expired'", [q2])).rows[0].n, 1);
      await cancel(B, q2, "Prueba de vencimiento");
    });

    await t.test("pieza retirada durante el borrador: se registra ya y se enlaza al cerrar, sin duplicarse", async () => {
      await save(A, q3, { f: { brand: "Lenovo" } });
      const partPayload = { kind: "ram", locationId: loc, componentCondition: "untested", snapshot: { kind: "ram", capacityGb: 8, fromReceptionQr: q3 } };
      await assert.rejects(command(B, "component_receive", partPayload), /workshop_draft_required/, "solo quien tiene el borrador");
      const part = (await command(A, "component_receive", partPayload)).unitId;
      const row = (await db.query("select installed_in_unit_id,location_id from product_units where id=$1", [part])).rows[0];
      assert.deepEqual(row, { installed_in_unit_id: null, location_id: loc }, "ya está en inventario con su ubicación");
      const key = randomUUID();
      const receivePayload = { qrCode: q3, locationId: loc, condition: "good", costCop: "200000", snapshot: snap([{ kind: "ram", capacityGb: 8, action: "remove", componentId: part }, { kind: "ram", capacityGb: 4 }]) };
      const r = await command(A, "receive", receivePayload, key);
      assert.deepEqual(await command(A, "receive", receivePayload, key), r, "doble envío con la misma clave: mismo resultado");
      await assert.rejects(command(A, "receive", receivePayload), /workshop_qr_not_free/, "otro envío no crea un segundo equipo");
      assert.equal((await db.query("select count(*)::int n from product_units where unit_code=$1", [q3])).rows[0].n, 1);
      const s = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].snapshot;
      assert.equal(s.componentCodes.length, 2); assert.equal(s.removedAtReception, 1);
      assert.equal((await db.query("select count(*)::int n from product_units where installed_in_unit_id=$1", [r.unitId])).rows[0].n, 1, "solo la conservada queda instalada");
      const ev = (await db.query("select after_data from workshop_events where unit_id=$1 and event_type='reception_removal'", [part])).rows[0];
      assert.equal(ev.after_data.fromComputerId, r.unitId);
      const draft = (await db.query("select status,unit_id from workshop_reception_drafts where qr_code=$1", [q3])).rows[0];
      assert.deepEqual(draft, { status: "completed", unit_id: r.unitId });
      const [q4] = (await command(a, "qr_batch", { count: 1 })).labels.map(l => l.code);
      await save(A, q4, { f: {} });
      await assert.rejects(command(A, "receive", { ...receivePayload, qrCode: q4 }), /workshop_draft_part_invalid/, "la misma pieza no se enlaza a dos equipos");
    });

    await t.test("en proceso: cada técnico ve sus borradores y el administrador todos", async () => {
      const [q5] = (await command(a, "qr_batch", { count: 1 })).labels.map(l => l.code);
      await save(B, q5, { f: { brand: "Asus" } });
      const mine = (await B.query("select erp_reception_drafts_list() r")).rows[0].r;
      assert.ok(mine.every(d => d.mine)); assert.ok(mine.some(d => d.qrCode === q5));
      const all = (await a.query("select erp_reception_drafts_list() r")).rows[0].r;
      assert.ok(all.some(d => d.qrCode === q5 && !d.mine));
      assert.ok(!(await A.query("select erp_reception_drafts_list() r")).rows[0].r.some(d => d.qrCode === q5));
      await assert.rejects(A.query("select * from workshop_reception_drafts"), /permission/i, "sin lectura directa de la tabla");
    });
  } finally { await Promise.all([a.end(), A.end(), B.end(), db.end()]); }
});
