// FASE 1 · ubicaciones: contenido por escaneo, herencia de las piezas instaladas y pendientes de ubicación. Solo PostgreSQL local desechable.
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
const contents = async (c, code) => (await c.query("select erp_workshop_location_contents($1) r", [code])).rows[0].r;
const version = async (c, id) => Number((await c.query("select row_version from product_units where id=$1", [id])).rows[0].row_version);
const snap = components => ({ brand: "Prueba", physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components });

test("FASE 1: ubicaciones por escaneo, heredadas e independientes", async t => {
  const db = await client(); const admin = randomUUID(); const tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active) values($1,true,'admin',true),($2,false,'tecnico',true)", [admin, tech]);
  const a = await client(admin); const b = await client(tech);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await command(a, "configure", { enabled: true });
    const shelf = (await command(a, "location", { code: `EST-${s}`, name: "Estante 01" })).id;
    const level = (await command(a, "location", { code: `EST-${s}-N1`, name: "Nivel 01", parentId: shelf })).id;
    const drawer = (await command(a, "location", { code: `CAJ-${s}`, name: "Cajonera RAM" })).id;
    const [qr] = (await command(a, "qr_batch", { count: 1 })).labels.map(l => l.code);
    const pc = (await command(b, "receive", { qrCode: qr, locationId: level, condition: "good", costCop: "1", snapshot: snap([
      { kind: "ram", capacityGb: 4, installation: "removable" }, { kind: "ram", capacityGb: 4, installation: "removable", action: "remove" }, { kind: "storage", capacityGb: 256, installation: "removable" }]) })).unitId;

    await t.test("escanear la ubicación muestra el equipo una vez, con sus piezas instaladas dentro", async () => {
      const c = await contents(b, `ubi:est-${s.toLowerCase()}-n1`);
      assert.equal(c.location.path, "Estante 01 › Nivel 01");
      assert.equal(c.items.length, 1); assert.equal(c.items[0].id, pc); assert.equal(c.items[0].installedParts, 2);
      const parent = await contents(b, `EST-${s}`);
      assert.deepEqual(parent.children.map(x => [x.name, Number(x.items)]), [["Nivel 01", 1]]);
      await assert.rejects(contents(b, "UBI:NO-EXISTE-XYZ"), /workshop_location_missing/);
    });

    await t.test("mover el equipo mueve sus piezas instaladas sin movimientos propios y queda en el historial", async () => {
      await command(b, "move", { unitId: pc, version: await version(db, pc), locationId: shelf, reason: "Movido escaneando ubicación" });
      const parts = (await db.query("select location_id from product_units where installed_in_unit_id=$1", [pc])).rows;
      assert.ok(parts.length === 2 && parts.every(p => p.location_id === shelf));
      assert.equal((await db.query("select count(*)::int n from workshop_events where event_type='move' and unit_id in (select id from product_units where installed_in_unit_id=$1)", [pc])).rows[0].n, 0);
      const recent = (await contents(b, `EST-${s}`)).recent[0];
      assert.deepEqual([recent.direction, recent.from, recent.to, recent.unitCode], ["in", "Estante 01 › Nivel 01", "Estante 01", qr]);
      assert.equal((await contents(b, `EST-${s}-N1`)).recent[0].direction, "out");
      const installed = (await db.query("select id from product_units where installed_in_unit_id=$1 limit 1", [pc])).rows[0].id;
      await assert.rejects(command(b, "move", { unitId: installed, version: await version(db, installed), locationId: drawer, reason: "Pieza instalada" }), /workshop_move_parent_instead/);
    });

    await t.test("la pieza retirada sin ubicación aparece pendiente y luego tiene su propia ubicación", async () => {
      const code = (await db.query("select snapshot->'componentCodes'->>1 c from workshop_receipts where unit_id=$1", [pc])).rows[0].c;
      const part = (await db.query("select id from product_units where unit_code=$1", [code])).rows[0].id;
      assert.ok((await b.query("select erp_workshop_unlocated() r")).rows[0].r.some(x => x.id === part));
      await command(b, "move", { unitId: part, version: await version(db, part), locationId: drawer, reason: "Guardada en la cajonera" });
      assert.ok(!(await b.query("select erp_workshop_unlocated() r")).rows[0].r.some(x => x.id === part));
      const d = await contents(b, `CAJ-${s}`);
      assert.deepEqual(d.items.map(i => [i.unit_code, i.component_condition]), [[code, "untested"]]);
      await command(b, "move", { unitId: pc, version: await version(db, pc), locationId: level, reason: "Vuelve al nivel" });
      assert.equal((await db.query("select location_id from product_units where id=$1", [part])).rows[0].location_id, drawer, "la retirada no sigue al equipo");
    });
  } finally { await Promise.all([a.end(), b.end(), db.end()]); }
});
