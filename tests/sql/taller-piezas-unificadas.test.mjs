// Taller · un solo camino para las piezas de cambio (revisión de la recepción ↔ piezas de cambio), bloqueo de venta con
// piezas de cambio pendientes y solicitudes de compra desde «Piezas que faltan». Solo PostgreSQL local desechable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const connectionString = "postgresql://postgres@127.0.0.1:55432/erp_test";
async function client(actor) {
  const c = new pg.Client({ connectionString }); await c.connect();
  if (actor) {
    await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [actor, JSON.stringify({ sub: actor, role: "authenticated", session_id: randomUUID() })]);
    await c.query("set role authenticated");
  }
  return c;
}
const call = fn => async (c, action, payload, key = randomUUID()) => (await c.query(`select public.${fn}($1,$2::jsonb,$3::uuid) as r`, [action, JSON.stringify(payload), key])).rows[0].r;
const ws = call("erp_workshop_command"), plan = call("erp_plan_command"), swap = call("erp_swap_command");
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const version = async (db, id) => Number(await one(db, "select row_version r from product_units where id=$1", [id]));
const pending = (db, id) => one(db, "select erp_workshop_pending_parts($1) r", [id]);
const swaps = (db, id) => db.query("select * from unit_swap_parts where unit_id=$1 order by created_at", [id]).then(r => r.rows);

test("Taller · piezas de cambio unificadas y bloqueo de venta", async t => {
  const db = await client(); const admin = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin uni')", [admin]);
  const a = await client(admin);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    const shelf = (await ws(a, "location", { code: `UN-${s}`, name: `Unificado ${s}` })).id;
    const receive = async comps => { const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code);
      return (await ws(a, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "300000", snapshot: { brand: "Dell", model: `E7450 ${s}`, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components: comps } })).unitId; };
    const installedBattery = async pc => one(db, "select id r from product_units where installed_in_unit_id=$1 and asset_kind='battery'", [pc]);
    const review = async (pc, extra) => ws(a, "part_review", { unitId: pc, version: await version(db, pc), ...extra });
    const spare = async (kind, forModel = `Dell E7450 ${s}`) => (await ws(a, "component_receive", { kind, locationId: shelf, costCop: "70000", componentCondition: "functional", snapshot: { kind, forModel } }));
    const code = id => one(db, "select unit_code r from product_units where id=$1", [id]);

    await t.test("«cambiar» la batería en la revisión crea la pieza de cambio; instalarla saca la vieja y resuelve la revisión", async () => {
      const pc = await receive([{ kind: "battery", notes: "original" }]);
      const old = await installedBattery(pc); assert.ok(old);
      await review(pc, { verdict: "replace", kind: "battery", componentId: old, note: "Batería hinchada" });
      const [sw] = await swaps(db, pc);
      assert.deepEqual([sw.kind, sw.status, sw.source, sw.replaces_component_id, sw.for_model], ["battery", "pending", "reception_review", old, `Dell E7450 ${s}`]);
      assert.equal(await pending(db, pc), 1, "la revisión y la pieza de cambio cuentan una sola vez");
      assert.equal((await one(db, "select erp_fase2_alerts($1) r", [pc])).swapParts[0].replacesCode, await code(old));
      const nb = await spare("battery");
      await assert.rejects(swap(a, "swap_install", { swapId: sw.id, componentCode: nb.unitCode }), /swap_old_location_required/);
      await swap(a, "swap_install", { swapId: sw.id, componentCode: nb.unitCode, oldLocationId: shelf });
      const o = (await db.query("select installed_in_unit_id, location_id, component_condition from product_units where id=$1", [old])).rows[0];
      assert.deepEqual([o.installed_in_unit_id, o.location_id, o.component_condition], [null, shelf, "defective"]);
      assert.equal(await installedBattery(pc), nb.unitId);
      const last = (await one(a, "select erp_workshop_part_reviews($1) r", [pc])).find(x => x.componentId === old);
      assert.equal(last.verdict, "replaced");
      assert.equal(await pending(db, pc), 0);
    });

    await t.test("resolver en Reparación (revisión «cambiada») deja instalada la pieza de cambio", async () => {
      const pc = await receive([]);
      const r = await review(pc, { verdict: "replace", kind: "screen", note: "No trae pantalla" });
      const [sw] = await swaps(db, pc);
      assert.equal(sw.kind, "screen"); assert.match(sw.review_target, /^new:/);
      const scr = await spare("screen");
      await ws(a, "component_move", { unitId: pc, version: await version(db, pc), componentId: scr.unitId, componentVersion: await version(db, scr.unitId), direction: "install", reason: "pantalla nueva" });
      await review(pc, { verdict: "replaced", kind: "screen", target: r.target ?? sw.review_target, replacementId: scr.unitId, note: "No trae pantalla" });
      const [after] = await swaps(db, pc);
      assert.deepEqual([after.status, after.component_id], ["installed", scr.unitId]);
      assert.equal(await pending(db, pc), 0);
    });

    await t.test("«ya no se cambia» en piezas de cambio deja la revisión como confirmada", async () => {
      const pc = await receive([{ kind: "battery", notes: "original" }]);
      const old = await installedBattery(pc);
      await review(pc, { verdict: "replace", kind: "battery", componentId: old, note: "Parece floja" });
      const [sw] = await swaps(db, pc);
      await swap(a, "swap_cancel", { swapId: sw.id, reason: "Se probó y carga bien" });
      assert.equal((await one(a, "select erp_workshop_part_reviews($1) r", [pc])).find(x => x.componentId === old).verdict, "confirmed");
      assert.equal(await pending(db, pc), 0);
      assert.equal(await installedBattery(pc), old, "la batería original sigue en el equipo");
    });

    await t.test("una pieza de cambio pendiente impide dejar el equipo disponible", async () => {
      const pc = await receive([]);
      const product = (await db.query("insert into products(title,price,stock,erp_stock_enabled) values($1,900000,0,true) returning id", [`Dell venta ${s}`])).rows[0].id;
      await db.query("update product_units set product_id=$1 where id=$2", [product, pc]);
      for (const d of (await db.query("select code from workshop_check_definitions where active and required")).rows)
        await ws(a, "check", { unitId: pc, version: await version(db, pc), code: d.code, result: "passed", note: "Probado" });
      const k = (await swap(a, "swap_add", { unitId: pc, kind: "keyboard", note: "Teclas gastadas" })).id;
      await assert.rejects(ws(a, "phase", { unitId: pc, version: await version(db, pc), phase: "ready" }), /workshop_parts_pending/);
      await swap(a, "swap_cancel", { swapId: k, reason: "El cliente lo acepta así" });
      await ws(a, "phase", { unitId: pc, version: await version(db, pc), phase: "ready" });
      assert.equal(await one(db, "select status r from product_units where id=$1", [pc]), "available");
    });

    await t.test("solicitud de compra desde «Piezas que faltan» (sin plan)", async () => {
      const r = await plan(a, "request_create", { lines: [{ groupKey: `battery|dell e7450 ${s.toLowerCase()}`, quantity: 2 }] });
      const auto = await one(a, "select erp_auto_needs() r");
      const q = auto.requests.find(x => x.id === r.id);
      assert.equal(q.status, "draft"); assert.equal(q.lines[0].quantity, 2);
    });
  } finally { await a.end(); await db.end(); }
});
