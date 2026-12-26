// FASE 2 · localizador, planificación por lote, faltantes, reservas, solicitudes de compra, capital, instalación,
// costo actualizado, importación futura y cierre. Solo PostgreSQL local desechable.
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
const call = fn => async (c, action, payload, key = randomUUID()) => (await c.query(`select public.${fn}($1,$2::jsonb,$3::uuid) as r`, [action, JSON.stringify(payload), key])).rows[0].r;
const ws = call("erp_workshop_command"), f2 = call("erp_fase2_command"), plan = call("erp_plan_command");
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const ver = async (db, id) => Number(await one(db, "select row_version r from product_units where id=$1", [id]));
const ram = (gb, generation, installation = "removable") => ({ kind: "ram", capacityGb: gb, generation, formFactor: "SO-DIMM", installation });
const disk = (gb, technology, iface) => ({ kind: "storage", capacityGb: gb, technology, interface: iface, installation: "removable" });
const snap = (components, brand = "Lenovo", model = "T480") => ({ brand, model, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components });

test("FASE 2 · planificación, compras, instalación y cierre", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID(), sup = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin pl'),($2,false,'tecnico',true,'Tec pl'),($3,false,'supervisor',true,'Sup pl')", [admin, tech, sup]);
  const a = await client(admin, randomUUID()), T = await client(tech, randomUUID()), S = await client(sup, randomUUID());
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    // Base desechable compartida: las piezas sueltas de corridas anteriores se retiran para que los faltantes sean exactos.
    await db.query("update product_units set status='retired' where asset_kind<>'computer' and installed_in_unit_id is null and status not in ('retired','sold') and operational_use='stock'");
    const floor = (await ws(a, "location", { code: `PL-P-${s}`, name: `Piso ${s}` })).id;
    const shelf = (await ws(a, "location", { code: `PL-R-${s}`, name: `Repuestos ${s}` })).id;
    const prep = (await ws(a, "location", { code: `PL-A-${s}`, name: `Alistamiento ${s}` })).id;
    await f2(a, "location_purposes", { locationId: floor, purposes: ["fase2_pending"] });
    await f2(a, "location_purposes", { locationId: prep, purposes: ["ready_for_prep"] });
    const lot = (await a.query("select public.erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ supplier: "Remate F2", purchasedOn: "2026-12-01", machines: 3, totalPriceCop: "600000" }), randomUUID()])).rows[0].r;
    const labels = (await ws(a, "qr_batch", { count: 4 })).labels.map(l => l.code);
    const rec = (i, comps, lotId, brand, model) => ws(T, "receive", { qrCode: labels[i], locationId: floor, condition: "good", costCop: "200000", ...(lotId ? { lotId } : {}), snapshot: snap(comps, brand, model) });
    const pcA = (await rec(0, [ram(4, "DDR4", "soldered"), disk(256, "SSD", "SATA")], lot.id)).unitId;
    const pcB = (await rec(1, [ram(4, "DDR3"), disk(500, "HDD", "SATA")], lot.id, "HP", "ProBook 640")).unitId;
    const pcC = (await rec(2, [ram(8, "DDR5"), disk(512, "SSD", "NVMe")], lot.id, "Dell", "Latitude 5430")).unitId;
    const pcD = (await rec(3, [ram(4, "DDR4"), disk(256, "SSD", "SATA")], null)).unitId;
    const loose = (sn, cond, cost) => ws(a, "component_receive", { kind: sn.kind, locationId: shelf, costCop: cost, componentCondition: cond, snapshot: { ...sn, installation: undefined } }).then(r => r.unitId);
    const ddr4ok = await loose(ram(4, "DDR4"), "functional", "45000");
    await loose(ram(4, "DDR4"), "defective", "45000"); await loose(ram(4, "DDR4"), "untested", "45000");
    const tool = await loose(ram(4, "DDR4"), "functional", "45000");
    await f2(a, "tool_mark", { componentId: tool, reason: "Herramienta" });
    const ssd256 = await loose(disk(256, "SSD", "SATA"), "functional", "60000");

    // Plan individual de otro equipo que reserva la única DDR4 de 4 GB funcional.
    const other = (await plan(S, "plan_create", { name: `Individual ${s}` })).id;
    const ot = (await plan(S, "plan_target", { planId: other, name: "8 GB", ramGb: 8, storageGb: 256 })).targetId;
    await plan(S, "plan_assign", { planId: other, targetId: ot, unitIds: [pcD] });
    await plan(S, "reserve", { planId: other, unitId: pcD, componentId: ddr4ok, groupKey: "ram|DDR4|SODIMM|4" });

    let p, tAB, tC;
    await t.test("42-48 · plan por lote heterogéneo con varias configuraciones; RAM soldada; DDR3/4/5 y SATA/NVMe separados", async () => {
      p = (await plan(S, "plan_create", { name: `Lote ${s}`, lotId: lot.id })).id;
      tAB = (await plan(S, "plan_target", { planId: p, name: "8 GB + SSD 256", ramGb: 8, storageGb: 256, storageType: "SSD", quantity: 2 })).targetId;
      tC = (await plan(S, "plan_target", { planId: p, name: "16 GB + NVMe 512", ramGb: 16, storageGb: 512, storageType: "SSD", storageInterface: "NVMe", quantity: 1 })).targetId;
      await assert.rejects(plan(S, "plan_assign", { planId: p, targetId: tAB, unitIds: [pcD] }), /fase2_unit_not_in_lot/);
      await plan(S, "plan_assign", { planId: p, targetId: tAB, unitIds: [pcA, pcB] });
      await plan(S, "plan_assign", { planId: p, targetId: tC, unitIds: [pcC] });
      const sum = await one(S, "select erp_plan_summary($1) r", [p]);
      const uA = sum.units.find(u => u.unitId === pcA), uC = sum.units.find(u => u.unitId === pcC), uB = sum.units.find(u => u.unitId === pcB);
      assert.deepEqual(uA.needs.map(n => [n.groupKey, n.quantity]), [["ram|DDR4|SODIMM|4", 1]], "4 GB soldada + 4 GB = 8 GB; conserva su SSD");
      assert.deepEqual(uC.needs.map(n => n.groupKey), ["ram|DDR5|SODIMM|8"], "conserva el NVMe de 512");
      assert.deepEqual(uB.needs.map(n => n.groupKey).sort(), ["ram|DDR3|SODIMM|4", "storage|SSD|SATA|256"]);
      assert.equal(uB.remove.length, 1, "el HDD de 500 se retira");
      const g = Object.fromEntries(sum.groups.map(x => [x.groupKey, x]));
      assert.deepEqual(Object.keys(g).sort(), ["ram|DDR3|SODIMM|4", "ram|DDR4|SODIMM|4", "ram|DDR5|SODIMM|8", "storage|SSD|SATA|256"]);
      assert.equal(sum.lotUnitsWithoutPlan.length, 0);
    });

    await t.test("49-54 · faltantes: sin herramientas, defectuosas, sin probar ni reservas de otro plan; capital incompleto sin cotización", async () => {
      const sum = await one(S, "select erp_plan_summary($1) r", [p]);
      const g = Object.fromEntries(sum.groups.map(x => [x.groupKey, x]));
      assert.deepEqual([g["ram|DDR4|SODIMM|4"].available, g["ram|DDR4|SODIMM|4"].shortageNow], [0, 1]);
      assert.deepEqual([g["storage|SSD|SATA|256"].available, g["storage|SSD|SATA|256"].shortageNow], [1, 0]);
      for (const x of sum.groups) if (x.costSource === "pending_quote") assert.equal(x.capital, null, "sin precio no se vuelve 0");
      assert.equal(sum.capitalIncomplete, sum.groups.some(x => x.shortageNow > 0 && x.costSource === "pending_quote"));
      const tsum = await one(T, "select erp_plan_summary($1) r", [p]);
      assert.equal(tsum.groups[0].unitCost, null, "el técnico no ve costos"); assert.equal(tsum.capitalRequired, null);
      // Sin cotización el capital queda incompleto: se fuerza un grupo sin precio y luego se cotiza todo.
      await plan(S, "plan_price", { planId: p, groupKey: "ram|DDR3|SODIMM|4", unitCost: "30000", source: "quote" });
      await plan(S, "plan_price", { planId: p, groupKey: "ram|DDR5|SODIMM|8", unitCost: "90000", source: "manual" });
      await plan(S, "plan_price", { planId: p, groupKey: "ram|DDR4|SODIMM|4", unitCost: "45000", source: "quote" });
      const s2 = await one(S, "select erp_plan_summary($1) r", [p]);
      assert.equal(s2.capitalIncomplete, false); assert.equal(Number(s2.capitalRequired), 45000 + 30000 + 90000);
      assert.equal(s2.groups.find(x => x.groupKey === "ram|DDR3|SODIMM|4").costSource, "quote");
    });

    let req;
    await t.test("55-58 · solicitud de compra vinculada; aprobarla no crea inventario; compra parcial actualiza faltantes", async () => {
      const sum = await one(S, "select erp_plan_summary($1) r", [p]);
      const lines = sum.groups.filter(x => x.shortageNow > 0).map(x => ({ groupKey: x.groupKey, quantity: x.shortageNow, unitCost: x.unitCost, costSource: x.costSource }));
      req = await plan(S, "request_create", { planId: p, lines });
      assert.match(req.number, /^SOL-\d{6}$/); assert.equal(Number(req.budget), 165000);
      await plan(S, "request_submit", { requestId: req.id });
      await assert.rejects(plan(S, "request_status", { requestId: req.id, status: "approved" }), /erp_forbidden/);
      const before = Number(await one(db, "select count(*) r from product_units"));
      await assert.rejects(plan(a, "request_status", { requestId: req.id, status: "approved" }), /fase2_request_unverified/, "sin ranuras verificadas no se aprueba la compra definitiva");
      await plan(a, "request_status", { requestId: req.id, status: "approved", acceptUnverified: true, reason: "Modelos conocidos, se verificará al recibir" });
      assert.equal(Number(await one(db, "select count(*) r from product_units")), before, "aprobar no inventa piezas");
      assert.equal(Number(await one(db, "select count(*) r from lot_capital_entries where request_id=$1", [req.id])), 0, "ni registra capital");
      assert.equal((await one(S, "select erp_plan_summary($1) r", [p])).groups.find(x => x.groupKey === "ram|DDR3|SODIMM|4").shortageProjected, 0);
      const arrived = await loose(ram(4, "DDR3"), "functional", "30000");
      const line = (await one(S, "select erp_plan_summary($1) r", [p])).requests[0].lines.find(l => l.groupKey === "ram|DDR3|SODIMM|4");
      assert.equal((await plan(S, "request_receive_line", { requestId: req.id, lineId: line.id, componentId: arrived })).status, "partial");
      const g = (await one(S, "select erp_plan_summary($1) r", [p])).groups.find(x => x.groupKey === "ram|DDR3|SODIMM|4");
      assert.deepEqual([g.reserved, g.shortageNow, g.pendingPurchase], [1, 0, 0]);
      await assert.rejects(plan(S, "request_receive_line", { requestId: req.id, lineId: line.id, componentId: arrived }), /duplicate|unique|line_complete/);
    });

    await t.test("61, 51 · una pieza no cubre dos equipos ni se instala en otro plan", async () => {
      await assert.rejects(plan(S, "reserve", { planId: p, componentId: ddr4ok, groupKey: "ram|DDR4|SODIMM|4" }), /fase2_component_reserved/);
      await assert.rejects(ws(T, "component_move", { unitId: pcA, version: await ver(db, pcA), componentId: ddr4ok, componentVersion: await ver(db, ddr4ok), direction: "install", reason: "Intento" }), /fase2_component_reserved_other/);
      await assert.rejects(plan(S, "reserve", { planId: p, componentId: tool, groupKey: "ram|DDR4|SODIMM|4" }), /fase2_tool_not_installable/);
    });

    const passAll = async (c, diag, kind = "diagnosis") => {
      const req = (await db.query("select code from workshop_test_definitions where active and required and 'laptop'=any(applies_to)")).rows.map(r => r.code);
      await f2(c, "power", { diagnosisId: diag, result: "yes" });
      await f2(c, "results", { diagnosisId: diag, results: req.map(test => ({ test, result: "passed" })) });
      return f2(c, "diagnosis_close", { diagnosisId: diag, outcome: "approved" });
    };

    await t.test("59, 62-66, 68-70, 77, 80-81 · completar un equipo sin esperar al lote; costo actualizado; cierre", async () => {
      await passAll(T, (await f2(T, "diagnosis_start", { unitId: pcB })).id);
      const ddr3 = (await one(S, "select erp_plan_summary($1) r", [p])).requests[0].lines.length && (await one(db, "select component_id r from component_reservations where plan_id=$1 and group_key='ram|DDR3|SODIMM|4' and status='active'", [p]));
      await plan(S, "reserve", { planId: p, unitId: pcB, componentId: ssd256, groupKey: "storage|SSD|SATA|256" });
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pcB]), "components_pending", "plan en borrador con reservas parciales");
      const hdd = (await db.query("select id from product_units where installed_in_unit_id=$1 and asset_kind='storage'", [pcB])).rows[0].id;
      await ws(T, "component_move", { unitId: pcB, version: await ver(db, pcB), componentId: hdd, componentVersion: await ver(db, hdd), direction: "remove", locationId: shelf, condition: "functional", reason: "Retiro definitivo" });
      for (const c of [ddr3, ssd256]) await ws(T, "component_move", { unitId: pcB, version: await ver(db, pcB), componentId: c, componentVersion: await ver(db, c), direction: "install", reason: "Configuración definitiva" });
      assert.equal(Number(await one(db, "select count(*) r from component_reservations where component_id in ($1,$2) and status='consumed'", [ddr3, ssd256])), 2);
      assert.equal(await one(db, "select acquisition_cost_cop r from product_units where id=$1", [pcB]), "200000", "el costo histórico no cambia");
      let cost = await one(S, "select erp_unit_cost_view($1) r", [pcB]);
      assert.equal(Number(cost.updated), 200000 + 30000 + 60000);
      await ws(T, "component_move", { unitId: pcB, version: await ver(db, pcB), componentId: ddr3, componentVersion: await ver(db, ddr3), direction: "remove", locationId: shelf, condition: "functional", reason: "Reacomodo" });
      await ws(T, "component_move", { unitId: pcB, version: await ver(db, pcB), componentId: ddr3, componentVersion: await ver(db, ddr3), direction: "install", reason: "Reinstalar" });
      cost = await one(S, "select erp_unit_cost_view($1) r", [pcB]);
      assert.equal(Number(cost.updated), 290000, "reinstalar no duplica");
      await db.query("insert into cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,created_by) values('CST-'||lpad(nextval('cost_entry_number_seq')::text,6,'0'),'cost','transport',$1,'Flete Interrapidísimo',15000,$2)", [pcB, admin]);
      assert.equal(Number((await one(S, "select erp_unit_cost_view($1) r", [pcB])).updated), 290000, "el envío no es costo físico");
      await assert.rejects(one(T, "select erp_unit_cost_view($1) r", [pcB]), /erp_forbidden|permission/);
      await assert.rejects(plan(T, "fase2_finish", { unitId: pcB, locationId: prep }), /fase2_finish_blocked:hardware_not_reverified/);
      const fv = (await f2(T, "diagnosis_start", { unitId: pcB, kind: "final_verification" })).id;
      await f2(T, "tool_install", { diagnosisId: fv, toolId: tool });
      await assert.rejects(f2(T, "diagnosis_close", { diagnosisId: fv, outcome: "approved" }), /fase2_temp_changes_open/);
      const ch = (await one(T, "select erp_fase2_read($1) r", [pcB])).temp[0].id; await f2(T, "temp_close", { changeId: ch });
      await f2(T, "power", { diagnosisId: fv, result: "yes" });
      await f2(T, "results", { diagnosisId: fv, results: ["power_on", "boot", "ram_detect", "ram_test", "storage_detect", "storage_function", "stability"].map(test => ({ test, result: "passed" })) });
      await f2(T, "diagnosis_close", { diagnosisId: fv, outcome: "approved" });
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pcB]), "hardware_verified");
      await assert.rejects(plan(T, "fase2_finish", { unitId: pcB }), /destination_required/);
      const fin = await plan(T, "fase2_finish", { unitId: pcB, locationId: prep });
      assert.equal(fin.stage, "completed");
      const u = (await db.query("select status,workshop_phase,location_id from product_units where id=$1", [pcB])).rows[0];
      assert.deepEqual([u.status === "available", u.workshop_phase, u.location_id], [false, "aesthetic", prep], "no se publica; queda listo para alistamiento");
      assert.equal(await one(db, "select erp_fase2_stage($1) r", [pcA]), "diagnosis_pending", "los demás siguen pendientes");
    });

    await t.test("60 · cambiar el objetivo recalcula y libera reservas que sobran", async () => {
      const ddr5 = await loose(ram(8, "DDR5"), "functional", "90000");
      await plan(S, "reserve", { planId: p, unitId: pcC, componentId: ddr5, groupKey: "ram|DDR5|SODIMM|8" });
      await plan(S, "plan_target", { planId: p, targetId: tC, name: "8 GB + NVMe 512", ramGb: 8, storageGb: 512, storageType: "SSD", storageInterface: "NVMe" });
      assert.equal(await one(db, "select status r from component_reservations where component_id=$1 order by created_at desc limit 1", [ddr5]), "released");
      assert.equal((await one(S, "select erp_plan_summary($1) r", [p])).units.find(x => x.unitId === pcC).needs.length, 0);
      assert.ok(Number(await one(db, "select count(*) r from config_plan_versions where plan_id=$1", [p])) >= 8, "historial de versiones");
    });

    await t.test("78-79 · no se cierra con averías críticas ni herramientas puestas", async () => {
      const d = (await f2(T, "diagnosis_start", { unitId: pcC })).id;
      await passAll(T, d);
      await f2(T, "fault_create", { unitId: pcC, category: "Bisagra", description: `Bisagra rota ${s}`, severity: "critical", blocking: false });
      const d2 = (await f2(T, "diagnosis_start", { unitId: pcC, kind: "final_verification" })).id;
      await f2(T, "tool_install", { diagnosisId: d2, toolId: tool });
      const e = await plan(T, "fase2_finish", { unitId: pcC, locationId: prep }).catch(x => x);
      assert.match(String(e.message), /blocking_faults/); assert.match(String(e.message), /temp_changes_open/); assert.match(String(e.message), /diagnosis_in_progress/);
    });

    await t.test("35-41 · localizador de equipos y de piezas", async () => {
      const L = async f => one(T, "select erp_unit_locator($1::jsonb,0) r", [JSON.stringify(f)]);
      assert.equal((await L({ q: labels[1] })).items[0].id, pcB);
      assert.deepEqual((await L({ brand: "Dell", model: "5430", lotId: lot.id })).items.map(x => x.id), [pcC]);
      assert.ok((await L({ ramTech: "DDR4", ramGb: 8, storageType: "SATA", lotId: lot.id })).items.some(x => x.id === pcA) === false, "pcA tiene 4 GB hoy");
      assert.deepEqual((await L({ ramTech: "DDR3", ramGb: 8, lotId: lot.id, storageType: "SSD" })).items.map(x => x.id), [pcB]);
      assert.deepEqual((await L({ locationId: prep })).items.map(x => x.id), [pcB]);
      const withFault = await L({ fault: s });
      assert.deepEqual(withFault.items.map(x => x.id), [pcC]); assert.equal(withFault.items[0].alerts.openFaults, 1);
      const parts = await one(T, "select erp_component_locator($1::jsonb,0) r", [JSON.stringify({ kind: "ram", tech: "DDR4", gb: 4, loose: true })]);
      assert.equal(parts.items.some(x => x.id === tool), false, "sin herramientas");
      assert.equal(parts.items.find(x => x.id === ddr4ok).reservation.unitCode, labels[3]);
      assert.equal(parts.items[0].cost, null, "el técnico no ve costos");
      const pcCread = (await L({ q: labels[2] })).items[0];
      assert.equal(Number(pcCread.ramGb), 8, "la herramienta instalada no cuenta como configuración permanente");
    });

    await t.test("24 · contrato de importación: desactivado, vista previa, discrepancias, duplicados y sin aprobación automática", async () => {
      const report = { schema: "sistetecni.diagnostic/1", unit: { code: labels[0] }, software: { name: "SISTETECNI Diag", version: "0.1.0" }, executedAt: "2026-12-02T10:00:00Z",
        results: [{ test: "ram_detect", result: "passed", value: 4, unit: "GB" }, { test: "inventado", result: "passed" }] };
      await assert.rejects(plan(T, "import_preview", { unitId: pcA, report }), /fase2_import_disabled/);
      await a.query("select erp_fase2_settings_set(true)");
      const wrong = await plan(T, "import_preview", { unitId: pcB, report });
      assert.ok(wrong.discrepancies.some(d => d.type === "unit_mismatch"));
      await assert.rejects(plan(T, "import_decide", { importId: wrong.id, decision: "apply" }), /fase2_import_mismatch/);
      await assert.rejects(plan(T, "import_preview", { unitId: pcA, report }), /fase2_import_duplicate/, "el mismo archivo no entra dos veces");
      const good = await plan(T, "import_preview", { unitId: pcA, report: { ...report, executedAt: "2026-12-02T11:00:00Z" } });
      assert.deepEqual(good.discrepancies.map(d => d.type), ["unknown_test"]);
      const d = (await f2(T, "diagnosis_start", { unitId: pcA })).id;
      await plan(T, "import_decide", { importId: good.id, decision: "apply" });
      const r = (await db.query("select source,software_version,reviewed_by from workshop_test_results where diagnosis_id=$1", [d])).rows;
      assert.deepEqual(r.map(x => [x.source, x.software_version]), [["imported", "0.1.0"]]);
      assert.equal(await one(db, "select status r from workshop_diagnoses where id=$1", [d]), "in_progress", "importar no aprueba");
      await a.query("select erp_fase2_settings_set(false)");
    });

    await t.test("capital: solo el administrador registra aportes; el resumen distingue presupuesto, aporte y pagos", async () => {
      await assert.rejects(plan(S, "capital_entry", { lotId: lot.id, planId: p, kind: "capital_contribution", amount: "100000" }), /erp_forbidden/);
      await plan(a, "capital_entry", { lotId: lot.id, planId: p, kind: "capital_contribution", amount: "100000", note: "Aporte socio" });
      await plan(a, "capital_entry", { lotId: lot.id, planId: p, kind: "purchase_made", amount: "30000" });
      const cap = (await one(S, "select erp_plan_summary($1) r", [p])).capital;
      assert.equal(Number(cap.initial), 600000); assert.equal(Number(cap.contributed), 100000); assert.equal(Number(cap.purchasesMade), 30000);
      assert.equal(Number(cap.approvedBudget), 165000);
    });

    await t.test("dashboard real de la FASE 2", async () => {
      const d = await one(T, "select erp_fase2_dashboard($1::jsonb) r", [JSON.stringify({ lotId: lot.id })]);
      assert.equal(d.stages.completed, 1); assert.ok(d.toolsTotal >= 1); assert.equal(d.capitalPendingApproval, null, "sin costos para el técnico");
      assert.equal(d.lots.find(l => l.id === lot.id).completed, 1);
      // Resumen técnico junto a cada equipo pendiente (marca, CPU, RAM y discos).
      assert.ok(d.pendingList.length >= 1, "hay equipos pendientes en el lote");
      for (const u of d.pendingList) {
        assert.ok(u.profile && "brand" in u.profile && "cpu" in u.profile && "ramGb" in u.profile && Array.isArray(u.profile.storage), `resumen de ${u.code}`);
      }
    });
  } finally { await a.end(); await T.end(); await S.end(); await db.end(); }
});
