// Recepción (2026-12-30): tipo de equipo elegido (portátil/torre), estado físico Nuevo/Bueno/Regular/Malo, corrección de
// ambos y hoja de vida del computador. Solo PostgreSQL local desechable.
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
const ws = call("erp_workshop_command");
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;
const version = async (db, id) => Number(await one(db, "select row_version r from product_units where id=$1", [id]));

test("Recepción · tipo de equipo, estado físico y hoja de vida", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin hv'),($2,false,'tecnico',true,'Recibe HV')", [admin, tech]);
  const a = await client(admin), T = await client(tech);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    const shelf = (await ws(a, "location", { code: `HV-${s}`, name: `Hoja vida ${s}` })).id;
    const other = (await ws(a, "location", { code: `HV2-${s}`, name: `Otro ${s}` })).id;
    const receive = async extra => { const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code);
      return (await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "250000", snapshot: { brand: "HP", model: `ProDesk ${s}`, physical: "new", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "no", hasBattery: "no", components: [], station: "Estación HV", ...extra } })).unitId; };

    await t.test("el tipo elegido en la recepción manda; sin tipo se deduce como antes", async () => {
      const tower = await receive({ deviceType: "desktop", screenType: "external" });
      const old = await receive({ screenType: "external" });
      const laptop = await receive({ deviceType: "laptop" });
      assert.equal(await one(db, "select erp_fase2_device_type($1) r", [tower]), "desktop");
      assert.equal(await one(db, "select erp_fase2_device_type($1) r", [old]), "desktop");
      assert.equal(await one(db, "select erp_fase2_device_type($1) r", [laptop]), "laptop");
      // Torre: la RAM que se calcula para comprar es DIMM, no SODIMM.
      assert.equal((await one(db, "select erp_unit_profile($1) r", [tower])).deviceType, "desktop");
    });

    await t.test("corregir la recepción: tipo de equipo y estado físico, con motivo e historial", async () => {
      const pc = await receive({ deviceType: "laptop" });
      await assert.rejects(ws(a, "correct_unit", { unitId: pc, version: await version(db, pc), reason: "mal", physical: "perfect" }), /workshop_physical_invalid/);
      await ws(a, "correct_unit", { unitId: pc, version: await version(db, pc), reason: "Era una torre", deviceType: "desktop", physical: "fair" });
      const snap = await one(db, "select snapshot r from workshop_receipts where unit_id=$1 order by created_at desc limit 1", [pc]);
      assert.deepEqual([snap.deviceType, snap.physical, snap.screenType], ["desktop", "fair", "external"]);
      assert.equal(await one(db, "select erp_fase2_device_type($1) r", [pc]), "desktop");
      await assert.rejects(ws(T, "correct_unit", { unitId: pc, version: await version(db, pc), reason: "otra vez", physical: "bad" }), /permission/);
    });

    await t.test("RAM o disco soldado/integrado exige la capacidad; la corrección la completa y recalcula la RAM (caso STU-000103)", async () => {
      const ramS = extra => ({ kind: "ram", installation: "soldered", action: "keep", ...extra });
      await assert.rejects(receive({ deviceType: "laptop", components: [ramS({ notes: "4" })] }), /workshop_fixed_capacity_required/);
      await assert.rejects(receive({ deviceType: "laptop", components: [{ kind: "storage", installation: "integrated", technology: "SSD", action: "keep" }] }), /workshop_fixed_capacity_required/);
      const ok = await receive({ deviceType: "laptop", components: [ramS({ capacityGb: 4 }), { kind: "ram", installation: "removable", action: "keep" }] });
      assert.equal((await one(db, "select spec_overrides r from product_units where id=$1", [ok])).ramGb, null, "la RAM extraíble sin identificar se permite y deja la RAM por identificar");
      const removable = await one(db, "select id r from product_units where installed_in_unit_id=$1 and asset_kind='ram' and component_attributes->>'installation'='removable'", [ok]);
      await ws(a, "correct_unit", { unitId: ok, version: await version(db, ok), reason: "Se revisó el módulo", components: [{ id: removable, attributes: { capacityGb: 4 } }] });
      assert.equal(Number((await one(db, "select spec_overrides r from product_units where id=$1", [ok])).ramGb), 8);
    });

    await t.test("hoja de vida: quién recibió, desde qué estación y todo lo que le pasó, en orden", async () => {
      const pc = await receive({ deviceType: "desktop", screenType: "external" });
      await ws(a, "move", { unitId: pc, version: await version(db, pc), locationId: other, reason: "A la estación de pruebas" });
      await one(T, "select erp_swap_command('swap_add',$1::jsonb,gen_random_uuid()) r", [JSON.stringify({ unitId: pc, kind: "keyboard", note: "Teclas gastadas" })]);
      const h = await one(T, "select erp_unit_lifecycle($1) r", [pc]);
      assert.equal(h.deviceType, "desktop");
      assert.equal(h.reception.by, "Recibe HV"); assert.equal(h.reception.station, "Estación HV"); assert.equal(h.reception.physical, "new");
      const types = h.events.map(e => e.type);
      assert.deepEqual(types.slice(0, 1), ["receipt"]);
      assert.ok(types.includes("move") && types.includes("fase2.swap_add"));
      assert.equal(h.events.find(e => e.type === "move").detail.location, `Otro ${s}`);
      assert.ok(!types.some(t => t.startsWith("cost.")), "el técnico no ve costos");
      assert.ok((await one(a, "select erp_unit_lifecycle($1) r", [pc])).events[0].detail.cost, "250000", "el administrador ve el costo de adquisición");
      assert.equal(h.events[0].detail.cost, undefined, "el técnico no ve el costo de adquisición");
      const anon = new pg.Client({ connectionString }); await anon.connect(); await anon.query("set role anon");
      try { await assert.rejects(anon.query("select erp_unit_lifecycle($1)", [pc])); } finally { await anon.end(); }
    });
  } finally { await a.end(); await T.end(); await db.end(); }
});
