// Taller · etapa 2: configuración final en el producto comercial, personalización por equipo (pedido del cliente) y
// cálculo automático de piezas que faltan. La RAM virtual es solo comercial. Solo PostgreSQL local desechable.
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
const ws = call("erp_workshop_command"), plan = call("erp_plan_command"), f2 = call("erp_fase2_command");
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const snap = (components, brand, model) => ({ brand, model, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components });
const save = (c, payload) => one(c, "select erp_target_config_save($1::jsonb,$2) r", [JSON.stringify(payload), randomUUID()]);
const unitTarget = (c, id) => one(c, "select erp_unit_target($1) r", [id]);
const keys = r => (r?.needs ?? []).map(n => n.groupKey).sort();

test("Taller · configuración final del producto y necesidades automáticas", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID(), sup = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin cfg'),($2,false,'tecnico',true,'Tec cfg'),($3,false,'supervisor',true,'Sup cfg')", [admin, tech, sup]);
  const a = await client(admin), T = await client(tech), S = await client(sup);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    const shelf = (await ws(a, "location", { code: `CFG-${s}`, name: `Config ${s}` })).id;
    const receive = async (comps, model) => { const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code); return (await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "300000", snapshot: snap(comps, "Asus", model) })).unitId; };
    const product = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,1500000,true) returning id", [`Asus X450 16 GB ${s}`])).rows[0].id;
    const ram8 = { kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM", installation: "soldered" };
    const unit = await receive([ram8], `X450 ${s}`);
    await db.query("update product_units set product_id=$2 where id=$1", [unit, product]);
    await one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId: unit, ramTech: "DDR4", ramSolderedGb: 8, ramSlots: 1, ramMaxPerSlotGb: 16, ramMaxTotalGb: 24, ramVerification: "verified",
      storagePorts: [{ type: "m2_nvme" }], storageVerification: "verified" }), randomUUID()]);

    await t.test("sin configuración del producto no hay necesidades", async () => {
      const r = await unitTarget(T, unit);
      assert.equal(r.effective.source, null); assert.equal(r.result, null);
      assert.ok((await one(T, "select erp_auto_needs() r")).withoutTarget >= 1);
    });

    await t.test("el producto fija la configuración final; la RAM virtual no cuenta para piezas", async () => {
      const r1 = await save(T, { scope: "product", id: product, ramPhysicalGb: 16, ramVirtualGb: 8, storageGb: 512, storageType: "SSD", storageInterface: "NVMe" });
      assert.equal(r1.version, 1);
      const p = await one(T, "select erp_product_target($1) r", [product]);
      assert.deepEqual([p.config.ramPhysicalGb, p.config.ramVirtualGb, p.config.storageGb], [16, 8, 512]);
      const r = await unitTarget(T, unit);
      assert.equal(r.effective.source, "product");
      assert.deepEqual(keys(r.result), ["ram|DDR4|SODIMM|8", "storage|SSD|NVMe|512"], "8 soldados + un módulo de 8 = 16 físicos; SSD NVMe en la ranura libre");
      await assert.rejects(save(T, { scope: "product", id: product, version: 99, ramPhysicalGb: 16 }), /workshop_version_conflict/);
    });

    await t.test("necesidades automáticas: agrupa, cuenta el stock libre y excluye equipos con plan manual", async () => {
      const before = (await one(S, "select erp_auto_needs() r")).groups.find(g => g.groupKey === "ram|DDR4|SODIMM|8");
      assert.ok(before.required >= 1);
      await ws(a, "component_receive", { kind: "ram", locationId: shelf, costCop: "60000", componentCondition: "functional", snapshot: { kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM" } });
      const after = await one(S, "select erp_auto_needs() r");
      const g = after.groups.find(x => x.groupKey === "ram|DDR4|SODIMM|8");
      assert.equal(g.available, before.available + 1, "una RAM libre en bodega cuenta como disponible");
      assert.equal(g.shortageNow, Math.max(g.required - g.available, 0));
      assert.ok(after.units.some(u => u.unitId === unit && u.source === "product"));
      // Con un plan manual activo, el equipo sale del cálculo automático (no se cuenta dos veces).
      const other = await receive([ram8], `X450 ${s}`);
      await db.query("update product_units set product_id=$2 where id=$1", [other, product]);
      assert.ok((await one(S, "select erp_auto_needs() r")).units.some(u => u.unitId === other));
      const p = (await plan(S, "plan_create", { name: `Manual ${s}` })).id;
      const tg = (await plan(S, "plan_target", { planId: p, name: "32", ramGb: 24 })).targetId;
      await plan(S, "plan_assign", { planId: p, targetId: tg, unitIds: [other] });
      assert.ok(!(await one(S, "select erp_auto_needs() r")).units.some(u => u.unitId === other));
      assert.equal((await unitTarget(T, other)).effective.source, "plan");
    });

    await t.test("personalización por pedido del cliente: exige motivo, cambia las piezas y se puede quitar", async () => {
      await assert.rejects(save(T, { scope: "unit", id: unit, ramPhysicalGb: 24 }), /workshop_reason_required/);
      await save(T, { scope: "unit", id: unit, ramPhysicalGb: 24, ramVirtualGb: 0, storageGb: 1024, storageType: "SSD", storageInterface: "NVMe", reason: "Pedido del cliente: 24 GB y 1 TB" });
      let r = await unitTarget(T, unit);
      assert.equal(r.effective.source, "unit"); assert.equal(r.override.active, true);
      assert.deepEqual(keys(r.result), ["ram|DDR4|SODIMM|16", "storage|SSD|NVMe|1024"]);
      // Más de lo que admite el equipo queda bloqueado, no se compra.
      await save(T, { scope: "unit", id: unit, version: r.override.version, ramPhysicalGb: 32, reason: "Cliente pide 32 GB" });
      r = await unitTarget(T, unit);
      assert.equal(r.result.blocked[0].code, "ram_exceeds_max");
      await save(T, { scope: "unit_clear", id: unit, version: r.override.version, reason: "El cliente se arrepintió" });
      r = await unitTarget(T, unit);
      assert.equal(r.effective.source, "product"); assert.equal(r.override.active, false);
      await assert.rejects(save(T, { scope: "unit_clear", id: unit, version: r.override.version, reason: "otra vez" }), /fase2_override_missing/);
      assert.equal(Number(await one(db, "select count(*) r from target_config_events where ref_id=$1", [unit])), 3);
      await assert.rejects(db.query("delete from target_config_events where ref_id=$1", [unit]));
    });

    await t.test("baterías: se registran para un modelo y cuentan como disponibles aunque cambien mayúsculas o espacios", async () => {
      const prod2 = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,900000,true) returning id", [`Asus X550 bat ${s}`])).rows[0].id;
      await save(T, { scope: "product", id: prod2, batteryRequired: true });
      const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code);
      const noBat = (await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "250000", snapshot: { ...snap([ram8], "Asus", `X550 ${s}`), hasBattery: "no" } })).unitId;
      await db.query("update product_units set product_id=$2 where id=$1", [noBat, prod2]);
      const key = `battery|asus x550 ${s.toLowerCase()}`;
      assert.deepEqual(keys((await unitTarget(T, noBat)).result), [key]);
      const group = async () => (await one(S, "select erp_auto_needs() r")).groups.find(g => g.groupKey === key);
      assert.equal((await group()).available, 0);
      for (let i = 0; i < 3; i++) await ws(a, "component_receive", { kind: "battery", locationId: shelf, costCop: "80000", componentCondition: "functional", snapshot: { kind: "battery", notes: "Original 6 celdas", forModel: `  asus   X550 ${s} ` } });
      // Sin «para qué equipo» y con otra descripción no se reconoce; pendiente de prueba tampoco cuenta.
      await ws(a, "component_receive", { kind: "battery", locationId: shelf, costCop: "80000", componentCondition: "functional", snapshot: { kind: "battery", notes: `Batería Asus X550 ${s}` } });
      await ws(a, "component_receive", { kind: "battery", locationId: shelf, componentCondition: "untested", snapshot: { kind: "battery", forModel: `Asus X550 ${s}` } });
      const g = await group();
      assert.equal(g.available, 3); assert.equal(g.shortageNow, 0);
      assert.ok((await one(T, "select erp_known_models() r")).includes(`Asus X550 ${s}`));
    });

    await t.test("terminar la configuración final con la configuración del producto, sin plan manual", async () => {
      const prod3 = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,800000,true) returning id", [`Asus X450 8 GB ${s}`])).rows[0].id;
      const pc = await receive([ram8], `X450 ${s}`);
      await db.query("update product_units set product_id=$2 where id=$1", [pc, prod3]);
      const prep = (await ws(a, "location", { code: `CFG-A-${s}`, name: `Alistamiento ${s}` })).id;
      const d = (await f2(T, "diagnosis_start", { unitId: pc })).id;
      const req = (await db.query("select code from workshop_test_definitions where active and required and 'laptop'=any(applies_to)")).rows.map(r => r.code);
      await f2(T, "power", { diagnosisId: d, result: "yes" });
      await f2(T, "results", { diagnosisId: d, results: req.map(test => ({ test, result: "passed" })) });
      await f2(T, "diagnosis_close", { diagnosisId: d, outcome: "approved" });
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pc]), "config_pending");
      await assert.rejects(plan(T, "fase2_finish", { unitId: pc, locationId: prep }), /no_configuration/);
      await save(T, { scope: "product", id: prod3, ramPhysicalGb: 16 });
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pc]), "components_pending", "le falta un módulo de 8 GB");
      await assert.rejects(plan(T, "fase2_finish", { unitId: pc, locationId: prep }), /configuration_not_installed/);
      await save(T, { scope: "product", id: prod3, version: 1, ramPhysicalGb: 8 });
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pc]), "hardware_verified", "ya tiene lo que pide el producto");
      assert.equal((await plan(T, "fase2_finish", { unitId: pc, locationId: prep })).stage, "completed");
    });

    await t.test("permisos: sin sesión no se lee ni se guarda", async () => {
      const anon = new pg.Client({ connectionString }); await anon.connect(); await anon.query("set role anon");
      try {
        await assert.rejects(anon.query("select erp_auto_needs()"));
        await assert.rejects(anon.query("select erp_known_models()"));
        await assert.rejects(anon.query("select erp_needs_for_target($1,'{}'::jsonb)", [unit]));
      } finally { await anon.end(); }
    });
  } finally { await a.end(); await T.end(); await S.end(); await db.end(); }
});
