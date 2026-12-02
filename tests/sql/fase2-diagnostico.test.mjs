// FASE 2 · herramientas de prueba, configuración temporal, diagnóstico manual y averías. Solo PostgreSQL local desechable.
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
const ws = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) as r", [action, JSON.stringify(payload), key])).rows[0].r;
const f2 = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_fase2_command($1,$2::jsonb,$3::uuid) as r", [action, JSON.stringify(payload), key])).rows[0].r;
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const snap = (components = [], extra = {}) => ({ brand: "Fase2", model: "T", physical: "good", powersOn: "unchecked", video: "unchecked", screenType: "standard", chargerReceived: "yes", components, ...extra });

test("FASE 2 · diagnóstico", async t => {
  const db = await client(); const admin = randomUUID(), ana = randomUUID(), beto = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin f2'),($2,false,'tecnico',true,'Ana f2'),($3,false,'tecnico',true,'Beto f2')", [admin, ana, beto]);
  const a = await client(admin, randomUUID()), A = await client(ana, randomUUID()), B = await client(beto, randomUUID());
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    const shelf = (await ws(a, "location", { code: `F2-E-${s}`, name: "Piso recepción F2" })).id;
    const drawer = (await ws(a, "location", { code: `F2-H-${s}`, name: "Cajón herramientas F2" })).id;
    const labels = (await ws(a, "qr_batch", { count: 3 })).labels.map(l => l.code);
    const receive = (qr, comps, extra) => ws(A, "receive", { qrCode: qr, locationId: shelf, condition: "good", costCop: "200000", snapshot: snap(comps, extra) });
    const pc = (await receive(labels[0], [{ kind: "ram", capacityGb: 8, generation: "DDR4", installation: "removable" }, { kind: "storage", capacityGb: 256, technology: "SSD", interface: "SATA", installation: "removable" }])).unitId;
    const pc2 = (await receive(labels[1], [{ kind: "ram", capacityGb: 4, generation: "DDR4", installation: "soldered" }])).unitId;
    const pc3 = (await receive(labels[2], [])).unitId;
    const parts = async unit => (await db.query("select id,asset_kind,component_attributes a from product_units where installed_in_unit_id=$1 order by asset_kind", [unit])).rows;

    const tools = {};
    await t.test("1-2 · herramientas: dos SSD SATA, un NVMe y dos RAM; solo el administrador las marca", async () => {
      const spec = [["ssd1", "storage", { kind: "storage", capacityGb: 240, technology: "SSD", interface: "SATA" }], ["ssd2", "storage", { kind: "storage", capacityGb: 120, technology: "SSD", interface: "SATA" }],
        ["nvme", "storage", { kind: "storage", capacityGb: 256, technology: "SSD", interface: "NVMe" }], ["ddr3", "ram", { kind: "ram", capacityGb: 4, generation: "DDR3L" }], ["ddr4", "ram", { kind: "ram", capacityGb: 8, generation: "DDR4" }]];
      for (const [k, kind, sn] of spec) tools[k] = (await ws(a, "component_receive", { kind, locationId: drawer, costCop: "50000", componentCondition: "functional", snapshot: sn })).unitId;
      await assert.rejects(f2(A, "tool_mark", { componentId: tools.ssd1, reason: "Para pruebas" }), /erp_forbidden/);
      for (const id of Object.values(tools)) await f2(a, "tool_mark", { componentId: id, reason: "Herramienta de la estación" });
      const list = await one(A, "select erp_fase2_tools() r");
      assert.equal(list.filter(x => Object.values(tools).includes(x.id)).length, 5);
    });

    await t.test("7-8 · una herramienta no se instala definitivamente ni se vende", async () => {
      const v = Number(await one(db, "select row_version r from product_units where id=$1", [pc]));
      const tv = Number(await one(db, "select row_version r from product_units where id=$1", [tools.ddr4]));
      await assert.rejects(ws(A, "component_move", { unitId: pc, version: v, componentId: tools.ddr4, componentVersion: tv, direction: "install", reason: "Intento" }), /tool_not_installable|workshop_/);
      await assert.rejects(db.query("update product_units set status='available' where id=$1", [tools.ddr4]), /not_commercial|workshop_/);
      await assert.rejects(db.query("update product_units set operational_use='stock' where id=$1", [tools.ddr4]), /fase2_use_command/);
    });

    let diag;
    await t.test("10-11 · iniciar diagnóstico; un segundo técnico no lo toma sin motivo", async () => {
      diag = (await f2(A, "diagnosis_start", { unitId: pc })).id;
      assert.equal(await one(db, "select workshop_phase r from product_units where id=$1", [pc]), "diagnosis");
      assert.equal((await f2(A, "diagnosis_start", { unitId: pc })).resumed, true, "el mismo técnico lo retoma");
      await assert.rejects(f2(B, "diagnosis_start", { unitId: pc }), /fase2_diagnosis_held:Ana f2/);
      const read = await one(A, "select erp_fase2_read($1) r", [pc]);
      assert.equal(read.diagnosis.id, diag); assert.equal(read.deviceType, "laptop"); assert.ok(read.tests.length >= 20);
      const st = await one(db, "select station is null and session_id is not null r from workshop_diagnoses where id=$1", [diag]);
      assert.equal(st, true, "sesión validada en el servidor, sin estación inventada");
    });

    await t.test("3-4 · asignar una herramienta; no puede estar en dos equipos", async () => {
      await f2(A, "tool_install", { diagnosisId: diag, toolId: tools.nvme });
      const d2 = (await f2(B, "diagnosis_start", { unitId: pc3 })).id;
      await assert.rejects(f2(B, "tool_install", { diagnosisId: d2, toolId: tools.nvme }), new RegExp(`fase2_tool_in_use:${labels[0]}`));
      await f2(B, "tool_install", { diagnosisId: d2, toolId: tools.ddr4 });
      assert.equal(await one(db, "select installed_in_unit_id r from product_units where id=$1", [tools.nvme]), null, "la configuración permanente no cambia");
      assert.equal(Number(await one(db, "select count(*) r from cost_entries where product_unit_id in ($1,$2)", [pc, pc3])), 0, "no transfiere costos");
    });

    await t.test("15 · retiro temporal del disco propio, custodiado; sin despiece", async () => {
      const disk = (await parts(pc)).find(p => p.asset_kind === "storage").id;
      await assert.rejects(f2(A, "own_remove", { diagnosisId: diag, componentId: disk }), /fase2_custody_required/);
      await f2(A, "own_remove", { diagnosisId: diag, componentId: disk, custodyLocationId: drawer });
      assert.equal(await one(db, "select installed_in_unit_id r from product_units where id=$1", [disk]), pc, "sigue en la configuración permanente");
      const soldered = (await parts(pc2))[0].id;
      const d = (await f2(A, "diagnosis_start", { unitId: pc2 })).id;
      await assert.rejects(f2(A, "own_remove", { diagnosisId: d, componentId: soldered, custodyLocationId: drawer }), /fase2_component_fixed/, "RAM soldada no se retira");
    });

    await t.test("19-23 · resultados manuales; no aplica exige justificación; no se aprueba con obligatorias pendientes ni herramientas puestas", async () => {
      const required = (await db.query("select code from workshop_test_definitions where active and required and 'laptop'=any(applies_to) order by sort")).rows.map(r => r.code);
      await assert.rejects(f2(A, "results", { diagnosisId: diag, results: [{ test: "camera", result: "not_applicable" }] }), /fase2_na_requires_note/);
      await f2(A, "power", { diagnosisId: diag, result: "yes" });
      const key = randomUUID();
      const payload = { diagnosisId: diag, results: required.filter(c => c !== "keyboard").map(test => ({ test, result: "passed" })).concat([{ test: "camera", result: "not_applicable", note: "Sin cámara de fábrica" }, { test: "keyboard", result: "pending" }]) };
      await f2(A, "results", payload, key); await f2(A, "results", payload, key);
      assert.equal(Number(await one(db, "select count(*) r from workshop_test_results where diagnosis_id=$1 and test_code='keyboard'", [diag])), 1, "el reintento no duplica");
      await assert.rejects(f2(A, "diagnosis_close", { diagnosisId: diag, outcome: "approved" }), /fase2_temp_changes_open/);
      const temps = await one(A, "select erp_fase2_read($1) r", [pc]);
      for (const c of temps.temp) await f2(A, "temp_close", { changeId: c.id, note: "Fin de pruebas" });
      await assert.rejects(f2(A, "diagnosis_close", { diagnosisId: diag, outcome: "approved" }), /fase2_required_tests_pending:keyboard/);
      await f2(A, "results", { diagnosisId: diag, results: [{ test: "keyboard", result: "failed", note: "Tecla Enter" }] });
      await assert.rejects(f2(A, "diagnosis_close", { diagnosisId: diag, outcome: "approved" }), /fase2_required_tests_pending:keyboard/, "fallida no es aprobada");
    });

    let fault1, fault2;
    await t.test("25-32 · averías: varias, sin solución conocida, alertas; solucionar solo con verificación", async () => {
      fault1 = await f2(A, "fault_create", { unitId: pc, diagnosisId: diag, test: "keyboard", category: "Teclado", description: "No responde la tecla Enter", severity: "high" });
      fault2 = await f2(A, "fault_create", { unitId: pc, diagnosisId: diag, category: "Pantalla", description: "Mancha en la esquina", severity: "low", blocking: false, possibleSolution: "Limpieza" });
      assert.equal(fault1.status, "solution_pending"); assert.equal(fault2.status, "corrective_pending");
      const alerts = (await one(A, "select erp_fase2_read($1) r", [pc])).alerts;
      assert.equal(alerts.openFaults, 2); assert.equal(alerts.criticalFaults, 1);
      await assert.rejects(f2(A, "fault_update", { faultId: fault1.id, version: 1, status: "solved" }), /fase2_fault_status_requires_flow/);
      const c1 = await f2(A, "fault_corrective", { faultId: fault1.id, version: 1, cause: "Suciedad bajo la tecla", procedure: "Limpieza de contactos", minutes: 15 });
      assert.equal(c1.status, "verification_pending");
      assert.equal(Number(await one(db, "select count(*) r from cost_entries where product_unit_id=$1", [pc])), 0, "sin repuestos ni gastos no hay movimientos");
      await assert.rejects(f2(A, "fault_verify", { faultId: fault1.id, version: c1.version, passed: true }), /workshop_reason_required/);
      const v1 = await f2(A, "fault_verify", { faultId: fault1.id, version: c1.version, passed: true, note: "Teclado probado completo", retest: [{ test: "keyboard", result: "passed" }] });
      assert.equal(v1.status, "solved");
      const c2 = await f2(A, "fault_corrective", { faultId: fault2.id, version: 1, procedure: "Cambio de lámina", costCop: "20000" });
      assert.equal(Number(await one(db, "select sum(amount_cop) r from cost_entries where product_unit_id=$1 and category='repair' and reference_type='workshop_fault'", [pc])), 20000);
      const v2 = await f2(A, "fault_verify", { faultId: fault2.id, version: c2.version, passed: false, note: "Sigue la mancha" });
      assert.equal(v2.status, "corrective_pending");
      const r = await f2(A, "fault_update", { faultId: fault1.id, version: v1.version, status: "detected" }).catch(e => e);
      assert.match(String(r.message ?? r), /fase2_fault_solved_use_reopen/);
      const re = await f2(A, "fault_reopen", { faultId: fault1.id, version: v1.version, reason: "Volvió a fallar" });
      assert.equal(re.status, "detected");
      assert.equal(Number(await one(db, "select count(*) r from workshop_fault_events where fault_id=$1", [fault1.id])), 4, "historial conservado");
      await assert.rejects(db.query("update workshop_fault_events set note='x' where fault_id=$1", [fault1.id]), /append_only/);
    });

    await t.test("aprobar con todo en regla; las averías no bloqueantes no impiden", async () => {
      await f2(A, "results", { diagnosisId: diag, results: [{ test: "keyboard", result: "passed" }] });
      await assert.rejects(f2(A, "diagnosis_close", { diagnosisId: diag, outcome: "approved" }), /fase2_blocking_faults/);
      const f = (await one(A, "select erp_fase2_read($1) r", [pc])).faults.find(x => x.id === fault1.id);
      const c = await f2(A, "fault_corrective", { faultId: f.id, version: f.row_version, procedure: "Cambio de membrana" });
      await f2(A, "fault_verify", { faultId: f.id, version: c.version, passed: true, note: "Probado" });
      assert.equal((await f2(A, "diagnosis_close", { diagnosisId: diag, outcome: "approved" })).status, "approved");
    });

    await t.test("6 · una sesión interrumpida conserva la herramienta instalada", async () => {
      const B2 = await client(beto, randomUUID());
      const tl = await one(B2, "select erp_fase2_tools() r");
      assert.equal(tl.find(x => x.id === tools.ddr4).inUse.unitCode, labels[2]);
      await B2.end();
    });

    await t.test("17-18, 33 · equipo que no enciende: falla activa y diagnóstico rechazado tras devolver herramientas", async () => {
      const d = (await one(B, "select erp_fase2_read($1) r", [pc3])).diagnosis.id;
      await f2(B, "power", { diagnosisId: d, result: "no", note: "Sin luz de carga", checks: ["Otro cargador"] });
      await assert.rejects(f2(B, "diagnosis_close", { diagnosisId: d, outcome: "rejected" }), /fase2_temp_changes_open/);
      const tc = (await one(B, "select erp_fase2_read($1) r", [pc3])).temp[0];
      await f2(B, "temp_close", { changeId: tc.id, condition: "functional" });
      await assert.rejects(f2(B, "diagnosis_close", { diagnosisId: d, outcome: "rejected" }), /fase2_reject_requires_fault/);
      const fault = await f2(B, "fault_create", { unitId: pc3, diagnosisId: d, test: "power_on", category: "Alimentación", description: "No enciende", severity: "critical" });
      await f2(B, "fault_escalate", { faultId: fault.id, version: 1, reason: "Requiere revisar tarjeta madre", partsNeeded: "Posible jack de carga" });
      assert.equal((await f2(B, "diagnosis_close", { diagnosisId: d, outcome: "rejected", note: "Pendiente de correctivo" })).status, "rejected");
      const fa = await one(B, "select erp_fase2_read($1) r", [pc3]);
      assert.equal(fa.faults[0].status, "parts_pending"); assert.equal(fa.alerts.criticalFaults, 1);
      assert.equal(await one(db, "select power_result r from workshop_diagnoses where id=$1", [d]), "no");
      assert.equal(await one(db, "select result r from workshop_test_results where diagnosis_id=$1 and test_code='power_on' order by created_at desc limit 1", [d]), "failed");
    });

    await t.test("5, 9 · herramienta defectuosa al devolver no se vuelve a instalar", async () => {
      const d = (await one(A, "select erp_fase2_read($1) r", [pc2])).diagnosis.id;
      const ch = await f2(A, "tool_install", { diagnosisId: d, toolId: tools.ssd1 });
      await f2(A, "temp_close", { changeId: ch.changeId, condition: "defective", note: "No la reconoce ningún equipo" });
      await assert.rejects(f2(A, "tool_install", { diagnosisId: d, toolId: tools.ssd1 }), /fase2_tool_defective/);
    });

    await t.test("permisos: un vendedor no diagnostica; el catálogo lo cambia solo el administrador", async () => {
      const seller = randomUUID(); await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,false,'vendedor',true,'Vend f2')", [seller]);
      const V = await client(seller, randomUUID());
      await assert.rejects(f2(V, "diagnosis_start", { unitId: pc2 }), /erp_forbidden|permission/);
      await V.end();
      await assert.rejects(f2(A, "test_definition", { code: "lid_logo", category: "Estética", label: "Logo de la tapa" }), /erp_forbidden/);
      await f2(a, "test_definition", { code: `x_${s.toLowerCase()}`, category: "Otras", label: "Prueba agregada", appliesTo: ["desktop"] });
      assert.equal((await one(A, "select erp_fase2_read($1) r", [pc2])).tests.some(x => x.code === `x_${s.toLowerCase()}`), false, "solo aplica a escritorio");
    });
  } finally { await a.end(); await A.end(); await B.end(); await db.end(); }
});
