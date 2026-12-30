// Recepción (2026-12-30): lista de marcas y modelos que se va alimentando; solo el administrador agrega, corrige o quita.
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
const cat = async (c, action, payload, key = randomUUID()) => (await c.query("select public.erp_equipment_catalog_command($1,$2::jsonb,$3::uuid) r", [action, JSON.stringify(payload), key])).rows[0].r;
const read = async c => (await c.query("select public.erp_equipment_catalog() r")).rows[0].r;
const ws = async (c, action, payload) => (await c.query("select public.erp_workshop_command($1,$2::jsonb,gen_random_uuid()) r", [action, JSON.stringify(payload)])).rows[0].r;

test("Catálogo de marcas y modelos", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin cat'),($2,false,'tecnico',true,'Tec cat')", [admin, tech]);
  const a = await client(admin), T = await client(tech);
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await t.test("trae la lista genérica de marcas comerciales", async () => {
      const names = (await read(T)).brands.map(b => b.name);
      for (const b of ["Lenovo", "HP", "Dell", "Asus", "Acer", "Apple"]) assert.ok(names.includes(b), b);
    });

    let brandId, modelId;
    await t.test("solo el administrador agrega; no se repiten aunque cambien mayúsculas o espacios", async () => {
      await assert.rejects(cat(T, "brand_add", { name: `Marca ${s}` }), /permission/);
      brandId = (await cat(a, "brand_add", { name: `Marca ${s}` })).id;
      await assert.rejects(cat(a, "brand_add", { name: `  marca   ${s.toLowerCase()} ` }), /catalog_brand_exists/);
      modelId = (await cat(a, "model_add", { brandId, name: `Pro ${s}`, deviceType: "laptop", screenInches: 14, screenType: "slim" })).id;
      await assert.rejects(cat(a, "model_add", { brandId, name: `pro ${s.toLowerCase()}` }), /catalog_model_exists/);
      const b = (await read(T)).brands.find(x => x.id === brandId);
      assert.deepEqual(b.models.map(m => [m.name, m.deviceType, Number(m.screenInches), m.screenType]), [[`Pro ${s}`, "laptop", 14, "slim"]]);
    });

    await t.test("corregir y quitar del menú: el técnico deja de verlo, queda el historial", async () => {
      await cat(a, "model_update", { id: modelId, name: `Pro X ${s}`, reason: "Estaba mal escrito" });
      await cat(a, "model_update", { id: modelId, active: false });
      assert.equal((await read(T)).brands.find(x => x.id === brandId).models.length, 0);
      assert.equal((await read(a)).brands.find(x => x.id === brandId).models[0].active, false, "el administrador lo sigue viendo");
      await cat(a, "brand_update", { id: brandId, active: false });
      assert.ok(!(await read(T)).brands.some(x => x.id === brandId));
      assert.equal(Number((await db.query("select count(*) n from equipment_catalog_events where ref_id in ($1,$2)", [brandId, modelId])).rows[0].n), 5);
      await assert.rejects(db.query("delete from equipment_catalog_events where ref_id=$1", [brandId]));
      // Volver a agregarla la reactiva.
      await cat(a, "brand_add", { name: `Marca ${s}` });
      assert.ok((await read(T)).brands.some(x => x.id === brandId));
    });

    await t.test("lo escrito fuera de la lista aparece para el administrador, y los modelos se sugieren en repuestos", async () => {
      await ws(a, "configure", { enabled: true });
      const shelf = (await ws(a, "location", { code: `CAT-${s}`, name: `Catálogo ${s}` })).id;
      const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code);
      await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "100000", snapshot: { brand: `Rara ${s}`, model: `Z ${s}`, physical: "good", deviceType: "laptop", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components: [] } });
      assert.equal((await read(T)).unlisted, null, "el técnico no ve esa lista");
      assert.ok((await read(a)).unlisted.some(u => u.brand === `Rara ${s}` && u.model === `Z ${s}` && Number(u.units) === 1));
      const r = (await cat(a, "brand_add", { name: `Rara ${s}` })).id;
      await cat(a, "model_add", { brandId: r, name: `Z ${s}` });
      assert.ok(!(await read(a)).unlisted.some(u => u.brand === `Rara ${s}`));
      await cat(a, "model_add", { brandId, name: `Solo lista ${s}` });
      assert.ok((await (await T.query("select erp_known_models() r")).rows[0].r).includes(`Marca ${s} Solo lista ${s}`));
    });

    await t.test("permisos: sin sesión no se lee ni se cambia", async () => {
      const anon = new pg.Client({ connectionString }); await anon.connect(); await anon.query("set role anon");
      try {
        await assert.rejects(anon.query("select erp_equipment_catalog()"));
        await assert.rejects(anon.query("select erp_equipment_catalog_command('brand_add','{}'::jsonb,gen_random_uuid())"));
      } finally { await anon.end(); }
      await assert.rejects(T.query("select * from equipment_brands"));
    });
  } finally { await a.end(); await T.end(); await db.end(); }
});
