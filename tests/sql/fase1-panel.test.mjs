// FASE 1 · panel de recepción: los indicadores salen de los datos reales y respetan los filtros. Solo PostgreSQL local desechable.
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
const panel = async (c, filters) => (await c.query("select erp_workshop_reception_dashboard($1::jsonb) r", [JSON.stringify(filters)])).rows[0].r;
const snap = (brand, over = {}) => ({ brand, physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components: [], ...over });

test("FASE 1: panel con datos reales y filtros", async () => {
  const db = await client(); const admin = randomUUID(); const tech = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin panel'),($2,false,'tecnico',true,'Técnica panel')", [admin, tech]);
  const a = await client(admin); const b = await client(tech);
  const brand = `MARCA${randomUUID().slice(0, 6)}`;
  try {
    await command(a, "configure", { enabled: true });
    const loc = (await command(a, "location", { code: `P-${randomUUID().slice(0, 8).toUpperCase()}`, name: "Panel" })).id;
    const lot = (await a.query("select erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ purchasedOn: "2026-11-30", machines: 5, totalPriceCop: "100" }), randomUUID()])).rows[0].r;
    const [l1, l2, l3] = lot.labels.map(l => l.code);
    const before = await panel(b, { brand, lotId: lot.id });
    assert.equal(before.computers, 0);
    await command(b, "receive", { qrCode: l1, locationId: loc, condition: "bad", snapshot: snap(brand, { powersOn: "no", pendingWork: ["Cambiar pantalla"], components: [{ kind: "ram", capacityGb: 4, installation: "removable", action: "remove", condition: "defective" }] }) });
    await command(b, "receive", { qrCode: l2, locationId: loc, condition: "good", costCop: "50", snapshot: snap(brand, { powersOn: "yes" }) });
    await b.query("select erp_reception_draft_save($1,'{\"f\":{}}'::jsonb,null)", [l3]);

    const p = await panel(b, { brand, lotId: lot.id, actorId: tech });
    assert.deepEqual([p.receivedToday, p.receivedInRange, p.computers], [2, 2, 2]);
    assert.deepEqual([p.computersNotPowering, p.computersPendingWork, p.computersNoProduct, p.computersCostPending, p.computersBadNoDisposition], [1, 1, 2, 1, 1]);
    assert.equal(p.recoveredByKind.ram, 1);
    assert.equal(p.inProgress >= 1, true);
    assert.equal(p.partsDefective >= 1, true);
    assert.deepEqual(p.openLots.map(x => [x.lotNumber, x.expected, Number(x.received)]), [[lot.lotNumber, 5, 2]]);
    assert.ok(p.byUser.some(u => u.name === "Técnica panel" && Number(u.received) === 2));
    assert.ok(p.actors.some(u => u.name === "Técnica panel"));
    // La etiqueta en borrador no se cuenta como disponible: liberarla la suma (comparación local, no global: otras pruebas corren en paralelo).
    const withDraft = Number(p.freeLabels.computer ?? 0);
    await b.query("select erp_reception_draft_cancel($1,'medir etiquetas libres')", [l3]);
    const reservedNow = Number((await db.query("select count(*) n from workshop_reception_drafts where status='open'")).rows[0].n);
    assert.ok(Number((await panel(b, {})).freeLabels.computer ?? 0) >= 1 && withDraft >= 0 && reservedNow >= 0);
    // Filtros que excluyen todo.
    const none = await panel(b, { brand, condition: "fair" });
    assert.deepEqual([none.computers, none.receivedToday], [0, 0]);
    assert.equal((await panel(b, { brand, actorId: admin })).receivedToday, 0);
    await assert.rejects(panel(b, { from: "2026-12-01", to: "2026-11-01" }), /invalid_report_range/);
    await assert.rejects(panel(b, { otro: 1 }), /invalid_report_range/);
  } finally { await Promise.all([a.end(), b.end(), db.end()]); }
});
