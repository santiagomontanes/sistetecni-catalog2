// FASE 1 · Buscar por número: un «98» lista todas las etiquetas vigentes con ese número (equipo y piezas). Solo PostgreSQL local desechable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomInt } from "node:crypto";
import pg from "pg";

const connectionString = "postgresql://postgres@127.0.0.1:55432/erp_test";
async function client(actor) {
  const c = new pg.Client({ connectionString }); await c.connect();
  if (actor) { await c.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]); await c.query("set role authenticated"); }
  return c;
}
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;

test("buscar por número: lista las etiquetas vigentes con ese número y excluye las anuladas", async () => {
  const db = await client(); const admin = randomUUID(); const n = String(randomInt(100000, 999999));
  const batch = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Adm')", [admin]);
  await db.query("insert into public.workshop_qr_labels(batch_id,code,kind,state,created_by) values($1,$2,'computer','free',$3),($1,$4,'ram','free',$3),($1,$5,'storage','free',$3),($1,$6,'ram','free',$3)",
    [batch, `STU-0000${n}`, admin, `STUM-${n}`, `STUD-${n}`, `STUM-${n}9`]);
  await db.query("insert into public.workshop_qr_labels(batch_id,code,kind,state,created_by,void_reason) values($1,$2,'ram','void',$3,'prueba')", [batch, `STUC-${n}`, admin]);
  const a = await client(admin);
  try {
    const rows = await one(a, "select erp_label_candidates($1) r", [n]);
    assert.deepEqual(rows.map(r => r.code).sort(), [`STU-0000${n}`, `STUD-${n}`, `STUM-${n}`].sort(), "solo equipo y piezas con ese número, sin anuladas ni otros números");
    assert.ok(rows.every(r => r.state === "free"));
    const withZeros = await one(a, "select erp_label_candidates($1) r", ["0" + n]);
    assert.equal(withZeros.length, 3, "un número con ceros a la izquierda da lo mismo");
    await assert.rejects(one(a, "select erp_label_candidates('12a') r"), /label_number_invalid/);
  } finally { await a.end(); await db.end(); }
});
