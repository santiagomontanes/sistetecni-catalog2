// FASE 1 · lote de compra enlazado, costos del lote y destino del equipo. ÚNICAMENTE PostgreSQL local desechable; nunca lee .env.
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
const lotUpdate = async (c, lot, payload, key = randomUUID()) => (await c.query("select public.erp_auction_lot_update($1,$2::jsonb,$3::uuid) as r", [lot, JSON.stringify(payload), key])).rows[0].r;
const unit = async (c, id) => (await c.query("select * from public.product_units where id=$1", [id])).rows[0];
const snap = (brand) => ({ brand, model: "Banco local", physical: "good", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components: [] });

test("FASE 1: lotes heterogéneos enlazados, costos del lote, destino y Bodega como ubicación", async t => {
  const db = await client(); const admin = randomUUID(); const tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active) values($1,true,'admin',true),($2,false,'tecnico',true)", [admin, tech]);
  const a = await client(admin); const b = await client(tech);
  try {
    await command(a, "configure", { enabled: true });
    const loc = (await command(a, "location", { code: `L1-${randomUUID().slice(0, 8).toUpperCase()}`, name: "Recepción lotes" })).id;
    const lot = (await a.query("select public.erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ supplier: "Remate prueba", purchasedOn: "2026-11-30", machines: 3, memories: 0, disks: 1, totalPriceCop: "1000000" }), randomUUID()])).rows[0].r;
    const codes = lot.labels.map(l => l.code);
    const other = (await a.query("select public.erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ purchasedOn: "2026-11-30", machines: 1, totalPriceCop: "50000" }), randomUUID()])).rows[0].r;
    let dell, hp;

    await t.test("la etiqueta impresa para el lote enlaza el equipo sin pedir nada; marcas distintas en el mismo lote", async () => {
      dell = (await command(b, "receive", { qrCode: codes[0], locationId: loc, condition: "good", costCop: "400000", snapshot: snap("Dell Latitude 5490") })).unitId;
      hp = (await command(b, "receive", { qrCode: codes[1], locationId: loc, condition: "bad", snapshot: snap("HP EliteBook 840 G5") })).unitId;
      assert.equal((await unit(db, dell)).auction_lot_id, lot.id);
      assert.equal((await unit(db, hp)).auction_lot_id, lot.id);
      assert.equal((await unit(db, hp)).workshop_phase, "reception", "Malo queda en recepción");
      assert.equal((await unit(db, hp)).acquisition_cost_cop, null, "costo pendiente, distinto de 0");
      const receipt = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [dell])).rows[0].snapshot;
      assert.equal(receipt.lotNumber, lot.lotNumber);
    });

    await t.test("no se mezcla con otro lote y un lote cerrado no recibe más", async () => {
      await assert.rejects(command(b, "receive", { qrCode: codes[2], lotId: other.id, locationId: loc, condition: "good", costCop: "1", snapshot: snap("Lenovo T480") }), /workshop_lot_mismatch/);
      const disk = (await command(b, "component_receive", { qrCode: codes[3], kind: "storage", locationId: loc, costCop: "50000", componentCondition: "untested", snapshot: { kind: "storage", capacityGb: 256, technology: "SSD" } })).unitId;
      assert.equal((await unit(db, disk)).auction_lot_id, lot.id, "la pieza suelta comprada en el lote también queda enlazada");
      await lotUpdate(a, other.id, { status: "closed", reason: "Lote completo" });
      const free = (await command(a, "qr_batch", { count: 1 })).labels[0].code;
      await assert.rejects(command(b, "receive", { qrCode: free, lotId: other.id, locationId: loc, condition: "good", costCop: "1", snapshot: snap("Lenovo T490") }), /workshop_lot_closed/);
    });

    await t.test("resumen: asignado, pendiente y diferencia frente al total más gastos", async () => {
      await lotUpdate(a, lot.id, { extraCostsCop: "20000", reason: "Transporte del remate" });
      const s = (await a.query("select * from erp_auction_lot_stats($1::uuid[])", [[lot.id]])).rows[0];
      assert.deepEqual({ computers: s.computers, components: s.components, assigned: s.assigned_cop, pending: s.pending_cost, difference: s.difference_cop },
        { computers: 2, components: 1, assigned: "450000", pending: 1, difference: "570000" });
      await assert.rejects(b.query("select * from erp_auction_lot_stats($1::uuid[])", [[lot.id]]), /permission|permiso/i, "el técnico no ve costos");
      const open = (await b.query("select * from erp_auction_lots_open()")).rows.find(r => r.id === lot.id);
      assert.deepEqual([open.expected, open.received], [3, 2]);
      assert.equal("total_price_cop" in open, false);
    });

    await t.test("ajuste del lote: motivo obligatorio, idempotente, auditado e inmutable", async () => {
      await assert.rejects(lotUpdate(a, lot.id, { machines: 4 }), /auction_reason_required/);
      await assert.rejects(lotUpdate(b, lot.id, { machines: 4, reason: "técnico" }), /permission|permiso/i);
      const key = randomUUID();
      const first = await lotUpdate(a, lot.id, { machines: 4, reason: "Llegó uno más" }, key);
      assert.deepEqual(await lotUpdate(a, lot.id, { machines: 4, reason: "Llegó uno más" }, key), first);
      await assert.rejects(lotUpdate(a, lot.id, { machines: 5, reason: "Llegó uno más" }, key), /auction_idempotency_conflict/);
      const ev = (await db.query("select * from auction_lot_events where operation_id=$1", [key])).rows[0];
      assert.deepEqual([ev.before_data.machines, ev.after_data.machines], [3, 4]);
      await assert.rejects(db.query("update auction_lot_events set reason='x' where id=$1", [ev.id]), /append_only/);
      await assert.rejects(lotUpdate(a, lot.id, { extraCostsCop: "-5", reason: "negativo" }), /auction_invalid_request/);
    });

    await t.test("destino con motivo, Bodega ya no es fase y el lote no se cambia por fuera del comando", async () => {
      const v = Number((await unit(db, hp)).row_version);
      await assert.rejects(command(b, "disposition", { unitId: hp, version: v, disposition: "parts" }), /workshop_reason_required/);
      await assert.rejects(command(b, "disposition", { unitId: hp, version: v, disposition: "tirar", reason: "valor raro" }), /workshop_disposition_invalid/);
      await command(b, "disposition", { unitId: hp, version: v, disposition: "parts", reason: "Placa quemada, se despieza" });
      assert.equal((await unit(db, hp)).disposition, "parts");
      await assert.rejects(command(b, "phase", { unitId: hp, version: Number((await unit(db, hp)).row_version), phase: "warehouse" }), /workshop_phase_retired/);
      await assert.rejects(db.query("update product_units set auction_lot_id=null where id=$1", [dell]), /workshop_use_command/);
      await assert.rejects(db.query("update product_units set disposition='scrap' where id=$1", [hp]), /workshop_use_command/);
    });

    await t.test("corrección del administrador: costo vuelve a pendiente y el equipo cambia de lote, con historial", async () => {
      await command(a, "correct_unit", { unitId: dell, version: Number((await unit(db, dell)).row_version), costPending: true, lotId: other.id, reason: "Era del otro remate" });
      const u = await unit(db, dell);
      assert.deepEqual([u.acquisition_cost_cop, u.auction_lot_id], [null, other.id]);
      const ev = (await db.query("select before_data,after_data from workshop_events where unit_id=$1 and event_type='correct_unit'", [dell])).rows[0];
      assert.deepEqual([ev.before_data.auction_lot_id, ev.after_data.auction_lot_id], [lot.id, other.id]);
    });
  } finally { await Promise.all([a.end(), b.end(), db.end()]); }
});
