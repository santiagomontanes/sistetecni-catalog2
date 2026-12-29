// Taller · etapa 3: piezas de cambio (batería, pantalla, teclado). No detienen el paso 4; su costo entra al instalarlas.
// Solo PostgreSQL local desechable.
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
const ws = call("erp_workshop_command"), plan = call("erp_plan_command"), f2 = call("erp_fase2_command"), swap = call("erp_swap_command");
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const snap = (components, brand, model, extra = {}) => ({ brand, model, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components, ...extra });
const save = (c, payload) => one(c, "select erp_target_config_save($1::jsonb,$2) r", [JSON.stringify(payload), randomUUID()]);
const stage = (c, id) => one(c, "select erp_fase2_stage($1) r", [id]);

test("Taller · piezas de cambio", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID(), sup = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin sw'),($2,false,'tecnico',true,'Tec sw'),($3,false,'supervisor',true,'Sup sw')", [admin, tech, sup]);
  const a = await client(admin), T = await client(tech), S = await client(sup);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    const shelf = (await ws(a, "location", { code: `SW-${s}`, name: `Cambio ${s}` })).id;
    const prep = (await ws(a, "location", { code: `SW-A-${s}`, name: `Alistamiento sw ${s}` })).id;
    const ram8 = { kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM", installation: "soldered" };
    const receive = async (model, extra) => { const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code); return (await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "300000", snapshot: snap([ram8], "Lenovo", model, extra) })).unitId; };
    const product = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,1200000,true) returning id", [`Lenovo T480 ${s}`])).rows[0].id;
    await save(T, { scope: "product", id: product, ramPhysicalGb: 8 });
    const req = (await db.query("select code from workshop_test_definitions where active and required and 'laptop'=any(applies_to)")).rows.map(r => r.code);
    const model = `T480 ${s}`, key = `screen|lenovo t480 ${s.toLowerCase()}`;
    const pc = await receive(model);
    await db.query("update product_units set product_id=$2 where id=$1", [pc, product]);
    let swapScreen;

    await t.test("pantalla dañada: con la pieza de cambio pendiente el diagnóstico se aprueba", async () => {
      const d = (await f2(T, "diagnosis_start", { unitId: pc })).id;
      await f2(T, "power", { diagnosisId: d, result: "yes" });
      await f2(T, "results", { diagnosisId: d, results: req.map(test => ({ test, result: test === "screen" ? "failed" : "passed" })) });
      await assert.rejects(f2(T, "diagnosis_close", { diagnosisId: d, outcome: "approved" }), /fase2_required_tests_pending:screen/);
      await assert.rejects(swap(T, "swap_add", { unitId: pc, kind: "charger" }), /fase2_invalid_request/);
      swapScreen = (await swap(T, "swap_add", { unitId: pc, kind: "screen", note: "Pantalla con líneas" })).id;
      await assert.rejects(swap(T, "swap_add", { unitId: pc, kind: "screen" }), /swap_already_pending/);
      const alerts = await one(db, "select erp_fase2_alerts($1) r", [pc]);
      assert.equal(alerts.swapParts.length, 1); assert.equal(alerts.swapParts[0].forModel, `Lenovo ${model}`, "toma la marca y el modelo de la recepción");
      await f2(T, "diagnosis_close", { diagnosisId: d, outcome: "approved" });
    });

    await t.test("no detiene el paso 4: se termina la configuración final con la pantalla pendiente", async () => {
      assert.equal(await stage(db, pc), "hardware_verified");
      const r = await one(T, "select erp_unit_target($1) r", [pc]);
      assert.ok(r.result.needs.some(n => n.groupKey === key && n.swap), "aparece en las piezas que faltan");
      assert.equal((await plan(T, "fase2_finish", { unitId: pc, locationId: prep })).stage, "completed");
      const done = await one(db, "select checklist r from workshop_fase2_completions where unit_id=$1 and reopened_at is null", [pc]);
      assert.deepEqual(done.pendingSwaps.map(x => x.kind), ["screen"]);
      // Terminado, sigue en «Piezas que faltan» hasta que se instale.
      const g = (await one(S, "select erp_auto_needs() r")).groups.find(x => x.groupKey === key);
      assert.equal(g.required, 1); assert.equal(g.available, 0);
    });

    await t.test("instalar la pantalla: valida tipo, prueba y modelo; el costo entra una vez y no devuelve el equipo a técnico", async () => {
      const recv = async (kind, snapshot, cond = "functional", costCop = "150000") => (await ws(a, "component_receive", { kind, locationId: shelf, costCop, componentCondition: cond, snapshot: { kind, ...snapshot } }));
      const code = async r => one(db, "select unit_code r from product_units where id=$1", [r.unitId ?? r.id]);
      const kb = await code(await recv("keyboard", { forModel: `Lenovo ${model}` }));
      await assert.rejects(swap(T, "swap_install", { swapId: swapScreen, componentCode: kb }), /swap_kind_mismatch/);
      const untested = await code(await recv("screen", { forModel: `Lenovo ${model}` }, "untested"));
      await assert.rejects(swap(T, "swap_install", { swapId: swapScreen, componentCode: untested }), /swap_component_not_tested/);
      const other = await code(await recv("screen", { forModel: "HP 840 G5" }));
      await assert.rejects(swap(T, "swap_install", { swapId: swapScreen, componentCode: other }), /swap_model_mismatch/);
      const good = await code(await recv("screen", { forModel: `lenovo  t480 ${s}` }));
      assert.equal((await one(S, "select erp_auto_needs() r")).groups.find(x => x.groupKey === key).available, 1);
      const phase = await one(db, "select workshop_phase r from product_units where id=$1", [pc]);
      const costBefore = Number(await one(db, "select coalesce(sum(amount_cop),0) r from cost_entries where product_unit_id=$1", [pc]));
      const r = await swap(T, "swap_install", { swapId: swapScreen, componentCode: good.toLowerCase() });
      assert.equal(r.status, "installed");
      assert.equal(Number(await one(db, "select coalesce(sum(amount_cop),0) r from cost_entries where product_unit_id=$1", [pc])), costBefore + 150000);
      assert.equal(await one(db, "select installed_in_unit_id::text r from product_units where unit_code=$1", [good]), pc);
      assert.equal(await one(db, "select workshop_phase r from product_units where id=$1", [pc]), phase);
      assert.equal(await stage(db, pc), "completed");
      assert.equal((await one(db, "select erp_fase2_alerts($1) r", [pc])).swapParts.length, 0);
      await assert.rejects(swap(T, "swap_install", { swapId: swapScreen, componentCode: other }), /swap_not_pending/);
      const hist = await one(T, "select erp_unit_swap_parts($1) r", [pc]);
      assert.equal(hist[0].status, "installed"); assert.equal(hist[0].componentCode, good); assert.equal(hist[0].cost, null, "el técnico no ve costos");
      assert.equal((await one(a, "select erp_unit_swap_parts($1) r", [pc]))[0].cost, 150000);
    });

    await t.test("modelo distinto con motivo, y cancelar exige motivo", async () => {
      const k = (await swap(T, "swap_add", { unitId: pc, kind: "keyboard", forModel: `Lenovo ${model}` })).id;
      await assert.rejects(swap(T, "swap_cancel", { swapId: k }), /workshop_reason_required/);
      assert.equal((await swap(T, "swap_cancel", { swapId: k, reason: "El teclado sí funcionaba" })).status, "cancelled");
      const b = (await swap(T, "swap_add", { unitId: pc, kind: "battery" })).id;
      const [bat] = (await db.query("select unit_code from product_units where id=$1", [(await ws(a, "component_receive", { kind: "battery", locationId: shelf, costCop: "90000", componentCondition: "functional", snapshot: { kind: "battery", forModel: "Lenovo T470" } })).unitId])).rows;
      await assert.rejects(swap(T, "swap_install", { swapId: b, componentCode: bat.unit_code }), /swap_model_mismatch/);
      assert.equal((await swap(T, "swap_install", { swapId: b, componentCode: bat.unit_code, reason: "La de T470 es compatible con T480" })).status, "installed");
    });

    await t.test("la batería que pide el producto queda como pieza de cambio al terminar", async () => {
      const prod2 = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,1100000,true) returning id", [`Lenovo T480 bat ${s}`])).rows[0].id;
      await save(T, { scope: "product", id: prod2, ramPhysicalGb: 8, batteryRequired: true });
      const nb = await receive(model, { hasBattery: "no" });
      await db.query("update product_units set product_id=$2 where id=$1", [nb, prod2]);
      const d = (await f2(T, "diagnosis_start", { unitId: nb })).id;
      await f2(T, "power", { diagnosisId: d, result: "yes" });
      await f2(T, "results", { diagnosisId: d, results: req.map(test => ({ test, result: "passed" })) });
      await f2(T, "diagnosis_close", { diagnosisId: d, outcome: "approved" });
      assert.equal(await stage(db, nb), "hardware_verified", "la batería que falta no detiene el paso 4");
      await plan(T, "fase2_finish", { unitId: nb, locationId: prep });
      const sw = (await one(db, "select erp_fase2_alerts($1) r", [nb])).swapParts;
      assert.deepEqual(sw.map(x => [x.kind, x.source, x.forModel]), [["battery", "configuration", `Lenovo ${model}`]]);
      const r = await one(T, "select erp_unit_target($1) r", [nb]);
      assert.equal(r.result.needs.filter(n => n.kind === "battery").length, 1, "no se cuenta dos veces");
    });

    await t.test("permisos: sin sesión no se marca ni se lee", async () => {
      const anon = new pg.Client({ connectionString }); await anon.connect(); await anon.query("set role anon");
      try {
        await assert.rejects(anon.query("select erp_swap_command('swap_add','{}'::jsonb,gen_random_uuid())"));
        await assert.rejects(anon.query("select erp_unit_swap_parts($1)", [pc]));
        await assert.rejects(anon.query("select erp_unit_swap_needs($1)", [pc]));
      } finally { await anon.end(); }
      await assert.rejects(T.query("select erp_unit_swap_needs($1)", [pc]));
      await assert.rejects(T.query("select * from unit_swap_parts"));
    });
  } finally { await a.end(); await T.end(); await S.end(); await db.end(); }
});
