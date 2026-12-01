// Verificación de las migraciones FASE 1 sobre una base que representa el ERP ANTERIOR. Solo PostgreSQL local desechable
// (contenedor sistetecni-operational-test); nunca lee .env ni toca producción.
//  1. Crea la base sintética erp_fase1_verify (solo este script la usa) y aplica baseline + migraciones previas a FASE 1.
//  2. Carga datos representativos con los flujos de entonces (taller, remate, compra por la puerta vieja, QR libres y anulados).
//  3. Toma huellas: filas por tabla, hash de las columnas existentes, permisos de tablas/funciones, políticas RLS.
//  4. Aplica las migraciones FASE 1 en orden, dos veces (idempotencia), y compara: nada se borra ni cambia, nada pierde
//     seguridad, ningún permiso nuevo para anon, tablas nuevas con RLS, existencias web iguales, QR antiguos intactos.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import pg from "pg";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const container = "sistetecni-operational-test", DB = "erp_fase1_verify";
const FASE1 = readdirSync(resolve(root, "supabase/migrations")).filter(f => f.endsWith(".sql") && f >= "20261201000000").sort();
const BEFORE = readdirSync(resolve(root, "supabase/migrations")).filter(f => f.endsWith(".sql") && f >= "20260812220000" && f < "20261201000000").sort();
function psql(db, sql, stop = true) { const r = spawnSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", db, "-v", `ON_ERROR_STOP=${stop ? 1 : 0}`, "-q"], { input: sql, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr || r.stdout); return r.stdout; }
const report = { before: BEFORE.length, fase1: FASE1, checks: [] };
const check = (name, ok, detail = "") => { report.checks.push({ name, ok, detail }); console.log(`${ok ? "OK  " : "FALLA"} ${name}${detail ? ` · ${detail}` : ""}`); };

psql("postgres", `drop database if exists ${DB};`); psql("postgres", `create database ${DB};`);
// Los roles (anon, authenticated…) son del clúster y ya existen: esos errores se toleran; lo demás del bootstrap es por base.
psql(DB, readFileSync(resolve(root, "scripts/operational/bootstrap.sql"), "utf8"), false);
for (const f of BEFORE) psql(DB, readFileSync(resolve(root, "supabase/migrations", f), "utf8"));
console.log(`Base anterior lista: ${BEFORE.length} migraciones hasta ${BEFORE.at(-1)}.`);

const url = `postgresql://postgres@127.0.0.1:55432/${DB}`;
async function as(actor, fn) { const c = new pg.Client({ connectionString: url }); await c.connect(); try { await c.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]); await c.query("set role authenticated"); return await fn(c); } finally { await c.end(); } }
const cmd = (c, action, payload) => c.query("select public.erp_workshop_command($1,$2::jsonb,$3::uuid) r", [action, JSON.stringify(payload), randomUUID()]).then(r => r.rows[0].r);
const db = new pg.Client({ connectionString: url }); await db.connect();
const admin = randomUUID();
await db.query("insert into profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Verificador')", [admin]);
const product = (await db.query("insert into products(title,price,stock,visible_web) values('Producto previo',800000,0,true) returning id")).rows[0].id;
await as(admin, async c => {
  await cmd(c, "configure", { enabled: true });
  const loc = (await cmd(c, "location", { code: "PREV-BODEGA", name: "Bodega previa" })).id;
  const labels = (await cmd(c, "qr_batch", { count: 5 })).labels.map(l => l.code);
  const snap = comps => ({ brand: "Previo", physical: "good", powersOn: "yes", video: "yes", screenType: "unknown", chargerReceived: "yes", components: comps, notes: "" });
  await cmd(c, "receive", { qrCode: labels[0], locationId: loc, condition: "good", costCop: "300000", snapshot: snap([{ kind: "ram", capacityGb: 8, generation: "DDR4" }, { kind: "storage", capacityGb: 256, technology: "SSD" }]) });
  await cmd(c, "receive", { qrCode: labels[1], locationId: loc, condition: "bad", costCop: "50000", snapshot: snap([]) });
  await cmd(c, "component_receive", { kind: "ram", locationId: loc, costCop: "40000", componentCondition: "functional", snapshot: { kind: "ram", capacityGb: 4 } });
  await cmd(c, "qr_void", { code: labels[4], reason: "Etiqueta dañada (previa)" });
  await c.query("select erp_auction_lot_create($1::jsonb,$2::uuid)", [JSON.stringify({ supplier: "Remate previo", purchasedOn: "2026-11-01", machines: 2, memories: 1, totalPriceCop: "700000" }), randomUUID()]);
  // Puerta vieja: unidad recibida por Compras/Inventario, fuera del taller.
  await c.query("select erp_receive_product_unit($1,null,200000,null,null,'{}'::jsonb,'Unidad previa')", [product]).catch(e => console.log("Puerta vieja no disponible en este esquema:", e.message));
});
console.log("Datos representativos cargados.");

async function fingerprint() {
  const tables = (await db.query("select c.relname t, c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1")).rows;
  const out = {};
  for (const { t, rls } of tables) {
    const cols = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position", [t])).rows.map(r => r.column_name);
    out[t] = { rls, cols, rows: Number((await db.query(`select count(*) n from public."${t}"`)).rows[0].n) };
  }
  const grants = (await db.query("select grantee||':'||table_name||':'||privilege_type g from information_schema.role_table_grants where table_schema='public' and grantee in('anon','authenticated') order by 1")).rows.map(r => r.g);
  const funcs = (await db.query("select p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||coalesce(array_to_string(p.proacl,','),'') f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1")).rows.map(r => r.f);
  const policies = (await db.query("select tablename||':'||policyname||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,'') p from pg_policies where schemaname in('public','storage') order by 1")).rows.map(r => r.p);
  return { tables: out, grants, funcs, policies };
}
async function hashes(fp) {
  const out = {};
  // Hash de cada tabla previa usando solo sus columnas previas (las nuevas columnas nulas no cuentan).
  for (const [t, { cols }] of Object.entries(fp.tables)) out[t] = (await db.query(`select md5(coalesce(string_agg(x,'|' order by x),'')) h from (select (${cols.map(c => `coalesce("${c}"::text,'∅')`).join("||'¦'||")}) x from public."${t}") s`)).rows[0].h;
  return out;
}
const before = await fingerprint(); const beforeHash = await hashes(before);

// En orden; cada una dos veces seguidas (un reintento del despliegue no debe fallar ni duplicar nada).
const anonBefore = (await db.query("select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prorettype<>'trigger'::regtype and has_function_privilege('anon',p.oid,'execute')")).rows.map(r => r.f);
for (const f of FASE1) for (const pass of [1, 2]) {
  try { psql(DB, readFileSync(resolve(root, "supabase/migrations", f), "utf8")); check(`aplica ${f}${pass === 2 ? " (reintento)" : ""}`, true); }
  catch (e) { check(`aplica ${f}${pass === 2 ? " (reintento)" : ""}`, false, String(e.message).split("\n").filter(l => !l.startsWith("NOTICE")).join(" ").slice(0, 300)); }
}
const after = await fingerprint(); const afterHash = await hashes(before);

for (const [t, b] of Object.entries(before.tables)) {
  const a = after.tables[t];
  if (!a) { check(`tabla ${t} se conserva`, false, "eliminada"); continue; }
  if (a.rows !== b.rows) check(`filas de ${t}`, false, `${b.rows} → ${a.rows}`);
  if (afterHash[t] !== beforeHash[t]) check(`datos previos de ${t} sin cambios`, false, "hash distinto");
  if (b.rls && !a.rls) check(`RLS de ${t}`, false, "se desactivó");
  const lost = b.cols.filter(c => !a.cols.includes(c)); if (lost.length) check(`columnas de ${t}`, false, `faltan ${lost.join(",")}`);
}
check("ninguna tabla previa pierde filas, datos, columnas ni RLS", !report.checks.some(c => !c.ok && /^(filas|datos|RLS|columnas|tabla)/.test(c.name)), `${Object.keys(before.tables).length} tablas`);
const lostGrants = before.grants.filter(g => !after.grants.includes(g));
check("permisos previos de tablas se conservan", lostGrants.length === 0, lostGrants.join(" "));
const newAnon = after.grants.filter(g => g.startsWith("anon:") && !before.grants.includes(g));
check("ningún permiso nuevo para anon", newAnon.length === 0, newAnon.join(" "));
const lostPolicies = before.policies.filter(p => !after.policies.includes(p));
check("políticas RLS previas idénticas", lostPolicies.length === 0, lostPolicies.join(" | ").slice(0, 300));
const newTables = Object.keys(after.tables).filter(t => !before.tables[t]);
const newNoRls = newTables.filter(t => !after.tables[t].rls);
check("tablas nuevas con RLS activo", newNoRls.length === 0, `${newTables.join(", ")}${newNoRls.length ? ` · sin RLS: ${newNoRls}` : ""}`);
// Funciones invocables (no de trigger) que anon puede ejecutar y antes no podía: deben ser cero.
const anonAfter = (await db.query("select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prorettype<>'trigger'::regtype and has_function_privilege('anon',p.oid,'execute')")).rows.map(r => r.f);
const anonNew = anonAfter.filter(f => !anonBefore.includes(f));
check("ninguna función nueva o modificada queda ejecutable por anon", anonNew.length === 0, anonNew.join(", "));
// Auxiliares SECURITY DEFINER sin verificación de permiso propia: no deben poder llamarse directamente (solo desde otras funciones).
const helpers = (await db.query("select p.oid::regprocedure::text f, has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute') callable from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'erp_reception%' or p.proname like 'erp_draft%' or p.proname like 'erp_auction%' or p.proname like 'erp_workshop%') and p.prorettype<>'trigger'::regtype and p.prosecdef and not (p.prosrc ~ 'erp_assert_permission')")).rows;
const exposedNew = helpers.filter(h => h.callable && !anonBefore.includes(h.f) && !before.funcs.some(x => x.startsWith(h.f.replace(/^public\./, "").split("(")[0] + "(")));
check("auxiliares nuevos sin verificación de permiso no son invocables", exposedNew.length === 0, exposedNew.map(h => h.f).join(", "));
const exposedOld = helpers.filter(h => h.callable && !exposedNew.includes(h));
if (exposedOld.length) console.log(`AVISO auxiliar previo invocable (sin cambios en FASE 1): ${exposedOld.map(h => h.f).join(", ")}`);
const stock = (await db.query("select stock,visible_web from products where id=$1", [product])).rows[0];
check("existencias web y publicación sin cambios", stock.stock === 0 && stock.visible_web === true, JSON.stringify(stock));
const dupes = (await db.query("select count(*) n from (select unit_code from product_units group by 1 having count(*)>1) d")).rows[0].n;
check("sin unidades duplicadas", Number(dupes) === 0);
const labelsOk = (await db.query("select count(*) filter(where state='void') v, count(*) filter(where state='assigned') a, count(*) filter(where state='free') f from workshop_qr_labels")).rows[0];
check("QR previos conservan su estado (libres, asignados, anulados)", afterHash.workshop_qr_labels === beforeHash.workshop_qr_labels, JSON.stringify(labelsOk));
const legacy = await as(admin, c => c.query("select erp_workshop_read(null,(select code from workshop_qr_labels where state='assigned' and kind='computer' limit 1),0)->'qr'->>'state' s").then(r => r.rows[0].s));
check("un QR previo asignado sigue abriendo su ficha", legacy === "assigned");
await db.end();
writeFileSync(resolve(root, "test-results/fase1-migraciones.json"), JSON.stringify(report, null, 2));
const failed = report.checks.filter(c => !c.ok);
console.log(failed.length ? `\n${failed.length} comprobaciones fallaron.` : `\nTodas las comprobaciones pasaron (${report.checks.length}). Informe: test-results/fase1-migraciones.json`);
process.exitCode = failed.length ? 1 : 0;
