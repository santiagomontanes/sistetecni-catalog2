// FASE 1 · recepción ampliada: procesador, piezas conservadas/retiradas, soldadas, batería y seriales. Solo PostgreSQL local desechable.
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
const unit = async (c, id) => (await c.query("select * from public.product_units where id=$1", [id])).rows[0];
const parts = async (c, id) => (await c.query("select * from public.product_units where installed_in_unit_id=$1 order by unit_code", [id])).rows;
const snap = (over = {}) => ({ brand: "Prueba", model: "Banco", physical: "good", powersOn: "yes", video: "yes", screenType: "unknown", chargerReceived: "unchecked", components: [], ...over });
const ram = (gb, over = {}) => ({ kind: "ram", capacityGb: gb, generation: "DDR4", formFactor: "SO-DIMM", installation: "removable", ...over });

test("FASE 1: recepción con piezas conservadas y retiradas, procesador y seriales", async t => {
  const db = await client(); const admin = randomUUID(); const tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active) values($1,true,'admin',true),($2,false,'tecnico',true)", [admin, tech]);
  const a = await client(admin); const b = await client(tech);
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  try {
    await command(a, "configure", { enabled: true });
    const loc = (await command(a, "location", { code: `R-${suffix}`, name: "Recepción" })).id;
    const drawer = (await command(a, "location", { code: `C-${suffix}`, name: "Cajonera RAM" })).id;
    const labels = (await command(a, "qr_batch", { count: 8 })).labels.map(l => l.code);
    const receive = (qr, s, over = {}) => command(b, "receive", { qrCode: qr, locationId: loc, condition: "good", costCop: "300000", snapshot: snap(s), ...over });

    await t.test("dos RAM de 4 GB: conserva una y retira otra a su cajón, sin darla por funcional", async () => {
      const r = await receive(labels[0], { components: [ram(4), ram(4, { action: "remove", locationId: drawer })] });
      const pc = await unit(db, r.unitId);
      assert.equal(pc.spec_overrides.ramGb, 4, "RAM actual solo cuenta lo instalado");
      assert.equal((await parts(db, r.unitId)).length, 1);
      const receipt = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].snapshot;
      assert.equal(receipt.components.length, 2, "la configuración inicial conserva las dos");
      assert.equal(receipt.componentCodes.length, 2); assert.equal(receipt.removedAtReception, 1);
      const loose = (await db.query("select * from product_units where unit_code=$1", [receipt.componentCodes[1]])).rows[0];
      assert.deepEqual([loose.installed_in_unit_id, loose.location_id, loose.component_condition, loose.status], [null, drawer, "untested", "received"]);
      assert.equal(loose.component_attributes.action, undefined, "la acción no se guarda como atributo de la pieza");
      const ev = (await db.query("select after_data from workshop_events where unit_id=$1 and event_type='reception_removal'", [loose.id])).rows[0];
      assert.equal(ev.after_data.fromComputerId, r.unitId, "origen conservado");
      // Pendiente de prueba: no se puede instalar en otro equipo.
      const other = await receive(labels[1], { components: [] });
      await assert.rejects(command(b, "component_move", { unitId: other.unitId, version: Number((await unit(db, other.unitId)).row_version), componentId: loose.id, componentVersion: Number(loose.row_version), direction: "install", reason: "Probar instalar" }), /workshop_component_unavailable/);
    });

    await t.test("RAM soldada + extraíble: la soldada no se retira y un error revierte toda la recepción", async () => {
      await assert.rejects(receive(labels[2], { components: [ram(4, { installation: "soldered", action: "remove" }), ram(8)] }), /workshop_part_fixed_cannot_remove/);
      assert.equal((await db.query("select state from workshop_qr_labels where code=$1", [labels[2]])).rows[0].state, "free", "la etiqueta queda libre");
      assert.equal((await db.query("select count(*)::int n from product_units where unit_code=$1", [labels[2]])).rows[0].n, 0);
      const r = await receive(labels[2], { components: [ram(4, { installation: "soldered" }), ram(8, { action: "remove", condition: "defective" })] });
      assert.equal((await unit(db, r.unitId)).spec_overrides.ramGb, 4);
      const removed = (await db.query("select component_condition,location_id from product_units where unit_code=(select snapshot->'componentCodes'->>1 from workshop_receipts where unit_id=$1)", [r.unitId])).rows[0];
      assert.deepEqual(removed, { component_condition: "defective", location_id: null }, "defectuosa y con ubicación pendiente, sin inventar una");
    });

    await t.test("todas conservadas, varios discos, sin batería y trabajos pendientes", async () => {
      const r = await receive(labels[3], { hasBattery: "no", needsSkin: "yes", screenStatus: "fault", faults: "Bisagra floja", pendingWork: ["Instalar batería", "Cambiar bisagra"],
        components: [ram(8), { kind: "storage", capacityGb: 256, technology: "SSD", interface: "NVMe", formFactor: "M.2", installation: "removable" }, { kind: "storage", capacityGb: 1000, technology: "HDD", interface: "SATA", formFactor: "2.5\"", installation: "removable" }] });
      const installed = await parts(db, r.unitId);
      assert.equal(installed.length, 3);
      assert.ok(installed.every(p => p.location_id === loc), "las piezas instaladas toman la ubicación del equipo");
      const s = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].snapshot;
      assert.deepEqual([s.hasBattery, s.needsSkin, s.pendingWork.length], ["no", "yes", 2]);
    });

    await t.test("sin RAM es 0 GB; RAM sin identificar es desconocida", async () => {
      const none = await receive(labels[4], { noRam: true });
      assert.equal((await unit(db, none.unitId)).spec_overrides.ramGb, 0);
      const unknown = await receive(labels[5], { components: [{ kind: "ram", installation: "unknown" }] });
      assert.equal((await unit(db, unknown.unitId)).spec_overrides.ramGb, null);
    });

    await t.test("pieza retirada con etiqueta impresa: usa ese código; una etiqueta de otro tipo se rechaza", async () => {
      const disk = (await command(a, "qr_batch", { count: 1, kind: "storage" })).labels[0].code;
      const ramLabel = (await command(a, "qr_batch", { count: 1, kind: "ram" })).labels[0].code;
      await assert.rejects(receive(labels[6], { components: [{ kind: "storage", installation: "removable", action: "remove", qrCode: ramLabel }] }), /workshop_qr_kind_mismatch/);
      const r = await receive(labels[6], { components: [{ kind: "storage", installation: "removable", action: "remove", qrCode: disk, locationId: drawer }] });
      const s = (await db.query("select snapshot from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].snapshot;
      assert.equal(s.componentCodes[0], disk);
      assert.equal((await db.query("select state from workshop_qr_labels where code=$1", [disk])).rows[0].state, "assigned");
      await assert.rejects(receive(labels[7], { components: [{ kind: "storage", installation: "removable", action: "remove", qrCode: disk }] }), /workshop_qr_not_free/);
    });

    await t.test("procesador: identificado desde el catálogo, parcial válido, generación inválida rechazada", async () => {
      await assert.rejects(b.query("select erp_workshop_cpu_save($1::jsonb)", [JSON.stringify({ manufacturer: "Intel", family: "Core i5", model: `i5-T${suffix}`, generation: 8 })]), /permission|permiso/i);
      await assert.rejects(a.query("select erp_workshop_cpu_save($1::jsonb)", [JSON.stringify({ manufacturer: "Intel", family: "Core i5", model: `i5-X${suffix}`, generation: 40 })]), /workshop_cpu_generation_invalid/);
      const model = (await a.query("select erp_workshop_cpu_save($1::jsonb) r", [JSON.stringify({ manufacturer: "Intel", family: "Core i5", model: `i5-8350U-${suffix}`, generation: 8 })])).rows[0].r.id;
      await assert.rejects(a.query("select erp_workshop_cpu_save($1::jsonb)", [JSON.stringify({ manufacturer: "intel", family: "core i5", model: `I5-8350U-${suffix}`, generation: 8 })]), /workshop_cpu_duplicate/);
      const free = (await command(a, "qr_batch", { count: 4 })).labels.map(l => l.code);
      const r = await receive(free[0], { cpu: { status: "identified", catalogId: model, manufacturer: "AMD", family: "falso" } });
      const cpu = (await db.query("select snapshot->'cpu' c from workshop_receipts where unit_id=$1", [r.unitId])).rows[0].c;
      assert.deepEqual([cpu.manufacturer, cpu.family, cpu.generation], ["Intel", "Core i5", 8], "se guardan los datos del catálogo, no los enviados");
      await receive(free[1], { cpu: { status: "partial", manufacturer: "AMD", family: "Ryzen 5" } });
      await assert.rejects(receive(free[2], { cpu: { status: "partial", manufacturer: "Intel", family: "Celeron", generation: 8 } }), /workshop_cpu_invalid/, "Celeron no tiene generación");
      await assert.rejects(receive(free[2], { cpu: { status: "partial", manufacturer: "Inventado", family: "X" } }), /workshop_cpu_invalid/);
      await receive(free[3], { cpu: { status: "pending" } });
    });

    await t.test("serial repetido: se encuentra el equipo existente antes de recibir", async () => {
      const serial = `SN-${suffix}`;
      const free = (await command(a, "qr_batch", { count: 2 })).labels.map(l => l.code);
      const first = await receive(free[0], { serial });
      const matches = (await b.query("select * from erp_workshop_serial_matches($1)", [` ${serial.toLowerCase()} `])).rows;
      assert.equal(matches[0].id, first.unitId);
      assert.equal((await b.query("select count(*)::int n from erp_workshop_serial_matches('ab')")).rows[0].n, 0, "seriales muy cortos no buscan");
    });
  } finally { await Promise.all([a.end(), b.end(), db.end()]); }
});
