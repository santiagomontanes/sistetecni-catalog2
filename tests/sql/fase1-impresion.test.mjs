// FASE 1 · trabajos de impresión: composición, responsable y estado manual. Solo PostgreSQL local desechable.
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
const one = async (c, sql, args = []) => (await c.query(sql, args)).rows[0]?.r;

test("trabajos de impresión: quién y qué se imprimió, y su estado confirmado a mano", async () => {
  const db = await client(); const admin = randomUUID(), ana = randomUUID(), beto = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Adm'),($2,false,'tecnico',true,'Ana'),($3,false,'tecnico',true,'Beto')", [admin, ana, beto]);
  const a = await client(admin), A = await client(ana), B = await client(beto);
  try {
    const lines = [{ label: "Nuevas · STU-000001 a STU-000002", count: 2 }, { label: "Reimpresión", count: 1 }];
    const id = await one(A, "select erp_label_print_job_record($1::jsonb,$2::text[],$3::jsonb,2) r", [JSON.stringify(lines), ["STU-000001", "STUM-0001", "UBI:EST-1"], JSON.stringify({ paper: "letter" })]);
    await assert.rejects(one(A, "select erp_label_print_job_record('[]'::jsonb,$1::text[],null,0) r", [["hola"]]), /print_job_invalid/);
    const list = await one(A, "select erp_label_print_jobs() r");
    assert.deepEqual([list[0].id, list[0].status, list[0].labelCount, list[0].by], [id, "generated", 3, "Ana"]);
    assert.equal((await one(B, "select erp_label_print_jobs() r")).some(j => j.id === id), false, "cada técnico ve los suyos");
    assert.ok((await one(a, "select erp_label_print_jobs() r")).some(j => j.id === id), "el administrador ve todos");
    await assert.rejects(one(B, "select erp_label_print_job_mark($1,'confirmed',null) r", [id]), /permission|permiso/i);
    await one(A, "select erp_label_print_job_mark($1,'requested',null) r", [id]);
    await assert.rejects(one(A, "select erp_label_print_job_mark($1,'failed','') r", [id]), /workshop_reason_required/);
    await one(A, "select erp_label_print_job_mark($1,'failed','Se corrió la hoja') r", [id]);
    assert.equal((await one(A, "select erp_label_print_job_mark($1,'confirmed','Reimpresa bien') r", [id])).status, "confirmed");
    await assert.rejects(one(A, "select erp_label_print_job_mark($1,'requested',null) r", [id]), /print_job_invalid_step/);
    const row = (await db.query("select requested_at,failed_at,confirmed_at,note from label_print_jobs where id=$1", [id])).rows[0];
    assert.ok(row.requested_at && row.failed_at && row.confirmed_at); assert.equal(row.note, "Reimpresa bien");
    await assert.rejects(A.query("select * from label_print_jobs"), /permission/i);
  } finally { await Promise.all([a.end(), A.end(), B.end(), db.end()]); }
});
