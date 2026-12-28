// FASE 2 · cierre funcional y financiero: costo actualizado en ventas (congelado al vender), entrega personal frente a
// Interrapidísimo, descuento pendiente, ajustes auditados, ranuras de RAM, conexiones de almacenamiento, precio de
// referencia y fotos opcionales. Solo PostgreSQL local desechable.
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
const snap = (components, brand = "Lenovo", model = "T480") => ({ brand, model, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", hasBattery: "yes", components });
// Lo que calcula el reporte (src/lib/profitabilityAdmin/updatedCost.ts), repetido aquí para verificar con datos reales.
const profit = (price, item, saleCosts) => price - (Number(item.updatedCost) + Number(item.adjustments)) - saleCosts;

test("FASE 2 · cierre funcional y financiero", async t => {
  const db = await client(); const admin = randomUUID(), tech = randomUUID(), sup = randomUUID();
  await db.query("insert into public.profiles(id,is_admin,erp_role,active,display_name) values($1,true,'admin',true,'Admin ci'),($2,false,'tecnico',true,'Tec ci'),($3,false,'supervisor',true,'Sup ci')", [admin, tech, sup]);
  const a = await client(admin, randomUUID()), T = await client(tech, randomUUID()), S = await client(sup, randomUUID());
  const s = randomUUID().slice(0, 6).toUpperCase();
  try {
    await ws(a, "configure", { enabled: true });
    await db.query("update product_units set status='retired' where asset_kind<>'computer' and installed_in_unit_id is null and status not in ('retired','sold') and operational_use='stock'");
    const shelf = (await ws(a, "location", { code: `CI-${s}`, name: `Cierre ${s}` })).id;
    const product = (await db.query("insert into products(title,price,erp_stock_enabled) values($1,500000,true) returning id", [`PRUEBA cierre ${s}`])).rows[0].id;
    const receive = async (comps, brand, model) => { const [l] = (await ws(a, "qr_batch", { count: 1 })).labels.map(x => x.code); return (await ws(T, "receive", { qrCode: l, locationId: shelf, condition: "good", costCop: "200000", snapshot: snap(comps, brand, model) })).unitId; };
    const loose = (sn, cost, cond = "functional") => ws(a, "component_receive", { kind: sn.kind, locationId: shelf, costCop: cost, componentCondition: cond, snapshot: sn }).then(r => r.unitId);
    const move = async (unit, comp, direction) => ws(T, "component_move", { unitId: unit, version: await ver(db, unit), componentId: comp, componentVersion: await ver(db, comp), direction, ...(direction === "remove" ? { locationId: shelf, condition: "functional" } : {}), reason: "Configuración definitiva" });

    // Equipo del ejemplo obligatorio: 200.000 − 75.000 + 110.000 + 20.000 (reparación) + 15.000 (skin) = 270.000.
    const buildExample = async () => {
      const pc = await receive([{ kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM", installation: "removable" }, { kind: "storage", capacityGb: 256, technology: "SSD", interface: "SATA", installation: "removable" }]);
      const [ram, ssd] = (await db.query("select id from product_units where installed_in_unit_id=$1 order by asset_kind", [pc])).rows.map(r => r.id);
      await move(pc, ram, "remove"); await move(pc, ssd, "remove");
      await one(a, "select erp_unit_cost_allocate($1::jsonb,$2) r", [JSON.stringify({ sourceId: pc, targetId: ram, amountCop: "35000", reason: "Valor RAM retirada" }), randomUUID()]);
      await one(a, "select erp_unit_cost_allocate($1::jsonb,$2) r", [JSON.stringify({ sourceId: pc, targetId: ssd, amountCop: "40000", reason: "Valor SSD retirado" }), randomUUID()]);
      for (const [sn, c] of [[{ kind: "ram", capacityGb: 16, generation: "DDR4", formFactor: "SO-DIMM" }, "50000"], [{ kind: "storage", capacityGb: 512, technology: "SSD", interface: "SATA" }, "60000"]]) await move(pc, await loose(sn, c), "install");
      const fault = await f2(T, "fault_create", { unitId: pc, category: "Teclado", description: "Teclado con teclas pegadas", severity: "low", blocking: false });
      await f2(T, "fault_corrective", { faultId: fault.id, version: 1, procedure: "Cambio de membrana", costCop: "20000" });
      await db.query("insert into cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,created_by) values('CST-'||lpad(nextval('cost_entry_number_seq')::text,6,'0'),'cost','other',$1,'Skin',15000,$2)", [pc, admin]);
      return pc;
    };
    const sell = async (unit, status = "pagado") => {
      await db.query("set session_replication_role=replica"); // solo el montaje de la prueba: dejar la unidad vendible sin recorrer la FASE 3
      await db.query("update product_units set product_id=$2,status='available',workshop_phase='ready' where id=$1", [unit, product]);
      await db.query("insert into workshop_checks(unit_id,code,result,actor_id) select $1,code,'passed',$2 from workshop_check_definitions where required and active", [unit, admin]);
      await db.query("set session_replication_role=origin");
      return one(a, "select erp_create_sale_with_units(null,'Cliente FICTICIO','00001','3000000000',null,$1::jsonb,0,'transferencia',$3,6,'Prueba cierre',$2) r",
        [JSON.stringify([{ itemType: "catalog", productId: product, productUnitId: unit, unitPriceCop: 500000, quantity: 1 }]), randomUUID(), status]);
    };
    const basis = async sale => (await one(S, "select erp_sale_cost_basis($1::uuid[]) r", [[sale]]))[0];
    const saleCosts = async sale => Number(await one(db, "select coalesce(sum(amount_cop),0) r from cost_entries where sale_id=$1", [sale]));

    let personal, pcPersonal;
    await t.test("ejemplo obligatorio · entrega personal: costo actualizado 270.000 y utilidad después de costos directos 230.000", async () => {
      pcPersonal = await buildExample();
      const cost = await one(S, "select erp_unit_cost_view($1) r", [pcPersonal]);
      assert.deepEqual([cost.historic, cost.transferredOut, cost.installedParts, cost.directCosts, cost.updated].map(Number), [200000, 75000, 110000, 35000, 270000]);
      personal = await sell(pcPersonal);
      const b = await basis(personal);
      assert.equal(b.shipping, null, "entrega personal: sin envío ni descuento de transportadora");
      assert.equal(b.items[0].method, "updated_cost"); assert.equal(Number(b.items[0].updatedCost), 270000); assert.equal(b.items[0].provisional, false);
      assert.equal(profit(500000, b.items[0], await saleCosts(personal)), 230000);
      assert.equal(Number(await one(db, "select acquisition_cost_cop r from product_units where id=$1", [pcPersonal])), 200000, "el costo histórico se conserva");
    });

    await t.test("ejemplo obligatorio · Interrapidísimo: descuento pendiente = provisional; con 35.000 reales la utilidad es 195.000", async () => {
      const pc = await buildExample(); const sale = await sell(pc, "pendiente"); // contraentrega: se cobra al entregar
      const sh = async (action, args) => one(a, "select erp_shipping_command($1,$2::jsonb,$3) r", [action, JSON.stringify(args), randomUUID()]);
      let ship = await sh("create", { saleId: sale, name: "Cliente FICTICIO", document: "00001", phone: "3000000000", city: "Ciudad", department: "Depto", officePickup: true, address: "Oficina", carrier: "Interrapidísimo", paymentMode: "cod", collectCop: "500000" });
      let b = await basis(sale);
      assert.equal(b.shipping.classified, false, "aún no se conoce el descuento: no es cero, es pendiente");
      ship = await sh("guide", { id: ship.id, version: ship.version, guide: `G${s}`, freightCop: "35000", deductionsCop: "0",
        transport: [{ code: "freight", kind: "freight", description: "Envío y contraentrega Interrapidísimo", amountCop: "35000", costBearer: "sistetecni", settlement: "withheld", provisional: false, customerChargeCop: "0", customerChargeMode: "none" }] });
      ship = await sh("dispatch", { id: ship.id, version: ship.version });
      ship = await sh("deliver", { id: ship.id, version: ship.version, deliveredAt: new Date().toISOString(), expectedNetCop: "465000", evidence: "Entrega sintética" });
      b = await basis(sale);
      assert.equal(b.shipping.classified, true); assert.equal(Number(b.shipping.carrierWithheld), 35000); assert.equal(Number(b.shipping.expectedNet), 465000);
      assert.equal(await saleCosts(sale), 35000, "el descuento pertenece a la venta, una sola vez");
      assert.equal(profit(500000, b.items[0], await saleCosts(sale)), 195000);
      assert.equal(Number((await one(S, "select erp_unit_cost_view($1) r", [pc])).updated), 270000, "el envío no entra al costo físico del equipo");
    });

    await t.test("el costo de la venta queda congelado; un ajuste posterior es explícito, auditado e idempotente", async () => {
      await db.query("insert into cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,created_by) values('CST-'||lpad(nextval('cost_entry_number_seq')::text,6,'0'),'cost','spare_part',$1,'Movimiento posterior',99000,$2)", [pcPersonal, admin]);
      let b = await basis(personal);
      assert.equal(Number(b.items[0].updatedCost), 270000, "movimientos físicos posteriores no cambian la venta cerrada");
      await assert.rejects(one(S, "select erp_sale_cost_adjust($1::jsonb,$2) r", [JSON.stringify({ saleItemId: b.items[0].saleItemId, amount: "5000", reason: "x" }), randomUUID()]), /erp_forbidden|permission/);
      const key = randomUUID(), p = JSON.stringify({ saleItemId: b.items[0].saleItemId, amount: "5000", reason: "Costo de transporte del remate llegó después", resolvesPending: true });
      const r1 = await one(a, "select erp_sale_cost_adjust($1::jsonb,$2) r", [p, key]), r2 = await one(a, "select erp_sale_cost_adjust($1::jsonb,$2) r", [p, key]);
      assert.equal(r1.id, r2.id, "el reintento no duplica");
      b = await basis(personal);
      assert.equal(Number(b.items[0].adjustments), 5000); assert.equal(b.items[0].pendingResolved, true);
      assert.equal(profit(500000, b.items[0], await saleCosts(personal)), 225000);
      assert.equal(Number(await one(db, "select count(*) r from audit_events where operation='sale.cost_adjust' and entity_id=$1", [personal])), 1);
      await assert.rejects(db.query("update sale_unit_cost_snapshots set updated_cost_cop=1 where sale_id=$1", [personal]), /append_only/);
    });

    await t.test("ventas anteriores conservan su método (no se recalculan con información incompleta)", async () => {
      const pc = await receive([]);
      await db.query("set session_replication_role=replica");
      await db.query("update product_units set product_id=$2,status='available' where id=$1", [pc, product]);
      const old = (await db.query("insert into sales(sale_number,customer_name,customer_document,customer_phone,subtotal_cop,discount_cop,total_cop,payment_method,payment_status,warranty_months,created_by) values($1,'Antigua','00001','3000000000',300000,0,300000,'efectivo','pagado',6,$2) returning id", [`SV-2099-${String(Math.floor(Math.random() * 900000) + 100000)}`, admin])).rows[0].id;
      await db.query("insert into sale_items(sale_id,item_type,product_id,product_unit_id,quantity,unit_price_cop,subtotal_cop,sort_order,product_name) values($1,'catalog',$2,$3,1,300000,300000,0,'Antigua')", [old, product, pc]).catch(async e => { await db.query("set session_replication_role=origin"); throw e; });
      await db.query("set session_replication_role=origin");
      assert.equal((await basis(old)).items[0].method, "legacy");
    });

    await t.test("ranuras de RAM: soldada + una ranura; dos ranuras ocupadas; sin ranuras; máximo verificado", async () => {
      const save = (unitId, p, version) => one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId, version, ...p }), randomUUID()]);
      const soldered = await receive([{ kind: "ram", capacityGb: 4, generation: "DDR4", installation: "soldered" }, { kind: "storage", capacityGb: 256, technology: "SSD", interface: "SATA", installation: "removable" }], "HP", `Solder ${s}`);
      const twoSlots = await receive([{ kind: "ram", capacityGb: 4, generation: "DDR4", installation: "removable" }, { kind: "ram", capacityGb: 4, generation: "DDR4", installation: "removable" }], "Dell", `Dual ${s}`);
      const noSlots = await receive([{ kind: "ram", capacityGb: 8, generation: "DDR4", installation: "soldered" }], "Asus", `Ultra ${s}`);
      const capped = await receive([{ kind: "ram", capacityGb: 8, generation: "DDR4", installation: "removable" }], "Acer", `Cap ${s}`);
      await save(soldered, { ramTech: "DDR4", ramSolderedGb: 4, ramSlots: 1, ramVerification: "verified" });
      await save(twoSlots, { ramTech: "DDR4", ramSlots: 2, ramMaxPerSlotGb: 16, ramVerification: "verified" });
      await save(noSlots, { ramTech: "LPDDR4", ramSlots: 0, ramVerification: "verified" });
      await save(capped, { ramTech: "DDR4", ramSlots: 2, ramMaxTotalGb: 8, ramVerification: "verified" });
      const p = (await plan(S, "plan_create", { name: `Ranuras ${s}` })).id;
      const t8 = (await plan(S, "plan_target", { planId: p, name: "8 GB", ramGb: 8 })).targetId, t16 = (await plan(S, "plan_target", { planId: p, name: "16 GB", ramGb: 16 })).targetId;
      await plan(S, "plan_assign", { planId: p, targetId: t8, unitIds: [soldered] });
      await plan(S, "plan_assign", { planId: p, targetId: t16, unitIds: [twoSlots, noSlots, capped] });
      const sum = await one(S, "select erp_plan_summary($1) r", [p]); const u = id => sum.units.find(x => x.unitId === id);
      assert.deepEqual(u(soldered).needs.map(n => [n.groupKey, n.compatibilityPending]), [["ram|DDR4|SODIMM|4", false]], "4 GB soldada + una ranura → un módulo de 4 GB");
      assert.deepEqual(u(twoSlots).needs.map(n => n.groupKey), ["ram|DDR4|SODIMM|8", "ram|DDR4|SODIMM|8"], "dos ranuras ocupadas → reemplazar por 2 × 8 GB");
      assert.equal(u(twoSlots).remove.length, 2);
      assert.deepEqual([u(noSlots).needs.length, u(noSlots).blocked[0].code], [0, "ram_no_slots"], "sin ranuras: no se recomienda comprar");
      assert.equal(u(capped).blocked[0].code, "ram_exceeds_max");
      assert.ok(!sum.groups.some(g => g.groupKey.includes("LPDDR4")), "nada que comprar para el equipo sin ranuras");
      assert.equal(sum.infeasible.length, 2);
      await assert.rejects(plan(S, "plan_approve", { planId: p }), /fase2_plan_infeasible:(ram_exceeds_max,ram_no_slots|ram_no_slots,ram_exceeds_max)/);
      await plan(S, "plan_release_unit", { planId: p, unitId: noSlots }); await plan(S, "plan_release_unit", { planId: p, unitId: capped });
      await plan(S, "plan_approve", { planId: p });
      const hw = await one(T, "select erp_hardware_profile($1) r", [twoSlots]);
      assert.deepEqual([hw.derived.ramSlotsOccupied, hw.derived.ramSlotsAvailable], [2, 0]);
    });

    await t.test("conexiones de almacenamiento: M.2 no implica NVMe; integrado; SATA 2,5 frente a M.2 SATA", async () => {
      const save = (unitId, p) => one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId, ...p }), randomUUID()]);
      const m2sata = await receive([{ kind: "storage", capacityGb: 128, technology: "SSD", interface: "SATA", formFactor: "M.2 2280", installation: "removable" }], "Lenovo", `M2S ${s}`);
      const m2both = await receive([], "Lenovo", `M2N ${s}`);
      const sata = await receive([{ kind: "storage", capacityGb: 500, technology: "HDD", interface: "SATA", installation: "removable" }], "Lenovo", `S25 ${s}`);
      const emmc = await receive([{ kind: "storage", capacityGb: 64, technology: "SSD", interface: "unknown", installation: "integrated" }], "Lenovo", `EMMC ${s}`);
      await save(m2sata, { storagePorts: [{ type: "m2_sata", size: "2280" }], storageVerification: "verified" });
      await save(m2both, { storagePorts: [{ type: "m2_sata_nvme", size: "2280" }], storageVerification: "verified" });
      await save(sata, { storagePorts: [{ type: "sata25" }], storageVerification: "verified" });
      await save(emmc, { storageIntegrated: true, storageVerification: "verified" });
      const p = (await plan(S, "plan_create", { name: `Discos ${s}` })).id;
      const nv = (await plan(S, "plan_target", { planId: p, name: "NVMe 512", storageGb: 512, storageType: "SSD", storageInterface: "NVMe" })).targetId;
      const any = (await plan(S, "plan_target", { planId: p, name: "SSD 256", storageGb: 256, storageType: "SSD" })).targetId;
      await plan(S, "plan_assign", { planId: p, targetId: nv, unitIds: [m2sata, m2both] });
      await plan(S, "plan_assign", { planId: p, targetId: any, unitIds: [sata, emmc] });
      const sum = await one(S, "select erp_plan_summary($1) r", [p]); const u = id => sum.units.find(x => x.unitId === id);
      assert.equal(u(m2sata).blocked[0].code, "nvme_unsupported", "una ranura M.2 SATA no admite NVMe");
      assert.deepEqual(u(m2both).needs.map(n => n.groupKey), ["storage|SSD|NVMe|512"]);
      assert.deepEqual(u(sata).needs.map(n => n.groupKey), ["storage|SSD|SATA|256"]);
      assert.equal(u(emmc).blocked[0].code, "storage_integrated");
      const before = sum.groups.find(x => x.groupKey === "storage|SSD|SATA|256").available;
      const m2disk = await loose({ kind: "storage", capacityGb: 256, technology: "SSD", interface: "SATA", formFactor: "M.2 2280" }, "45000");
      const after = (await one(S, "select erp_plan_summary($1) r", [p])).groups.find(x => x.groupKey === "storage|SSD|SATA|256").available;
      assert.equal(after, before, "un M.2 SATA no cubre una bahía de 2,5 pulgadas");
      await assert.rejects(plan(S, "reserve", { planId: p, unitId: sata, componentId: m2disk, groupKey: "storage|SSD|SATA|256" }), /fase2_component_not_matching/);
    });

    await t.test("referencia por modelo: se sugiere y no sobrescribe la ficha de otra unidad", async () => {
      const src = await receive([], "Toshiba", `Ref ${s}`), other = await receive([], "Toshiba", `Ref ${s}`);
      await assert.rejects(one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId: src, ramSlots: 2, publishReference: true }), randomUUID()]), /fase2_reference_requires_verified/);
      await one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId: src, version: 1, ramTech: "DDR3L", ramSlots: 2, ramMaxTotalGb: 16, ramVerification: "verified", publishReference: true }), randomUUID()]);
      const hw = await one(T, "select erp_hardware_profile($1) r", [other]);
      assert.equal(hw.profile, null, "la otra unidad no recibe datos automáticamente");
      assert.deepEqual([hw.suggestion.data.ramSlots, hw.suggestion.data.ramMaxTotalGb, hw.suggestion.data.ramTech], [2, 16, "DDR3L"]);
    });

    await t.test("variante guardada y referencia equivocada retirada con motivo (solo administrador)", async () => {
      const save = (c, unitId, p) => one(c, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId, ...p }), randomUUID()]);
      const read = (c, unitId) => one(c, "select erp_hardware_profile($1) r", [unitId]);
      const unit = await receive([], "Asus", `Var ${s}`), twin = await receive([], "Asus", `Var ${s}`);
      // Se equivoca de variante y la comparte.
      await save(T, unit, { variant: "i3  4 GB", ramSlots: 0, ramSolderedGb: 4, ramVerification: "verified", publishReference: true });
      let hw = await read(T, unit);
      assert.equal(hw.profile.variant, "i3 4 GB", "la variante vuelve al recargar");
      assert.equal(hw.modelKey, `asus|var ${s.toLowerCase()}|i3 4 gb`);
      // Guardar otra vez sin tocar la variante la conserva (antes se perdía).
      await save(T, unit, { version: hw.profile.row_version, variant: hw.profile.variant, ramSlots: 0, ramSolderedGb: 4, ramVerification: "verified", notes: "otra vez" });
      assert.equal((await read(T, unit)).modelKey, `asus|var ${s.toLowerCase()}|i3 4 gb`);
      // Corrige la variante y comparte la buena: la equivocada sigue existiendo hasta que se retire.
      hw = await read(T, unit);
      await save(T, unit, { version: hw.profile.row_version, variant: "i5", ramSlots: 1, ramSolderedGb: 4, ramVerification: "verified", publishReference: true });
      const wrongKey = `asus|var ${s.toLowerCase()}|i3 4 gb`;
      await save(T, twin, { variant: "i3 4 GB" });
      assert.equal((await read(T, twin)).suggestion.modelKey, wrongKey);
      await assert.rejects(one(T, "select erp_hardware_reference_retire($1::jsonb,$2) r", [JSON.stringify({ modelKey: wrongKey, reason: "Variante equivocada" }), randomUUID()]), /erp_forbidden|permission|permiso/i);
      await assert.rejects(one(a, "select erp_hardware_reference_retire($1::jsonb,$2) r", [JSON.stringify({ modelKey: wrongKey, reason: "x" }), randomUUID()]), /workshop_reason_required/);
      await one(a, "select erp_hardware_reference_retire($1::jsonb,$2) r", [JSON.stringify({ modelKey: wrongKey, reason: "Variante equivocada" }), randomUUID()]);
      await assert.rejects(one(a, "select erp_hardware_reference_retire($1::jsonb,$2) r", [JSON.stringify({ modelKey: wrongKey, reason: "Otra vez" }), randomUUID()]), /fase2_reference_retired/);
      assert.equal((await read(T, twin)).suggestion, null, "una referencia retirada ya no se sugiere");
      assert.equal((await read(T, twin)).profile.variant, "i3 4 GB", "retirar no cambia la ficha de ningún equipo");
      const refs = await one(a, "select erp_hardware_references() r");
      const wrong = refs.find(r => r.modelKey === wrongKey), good = refs.find(r => r.modelKey === `asus|var ${s.toLowerCase()}|i5`);
      assert.equal(wrong.retireReason, "Variante equivocada"); assert.ok(wrong.retiredAt); assert.equal(good.retiredAt, null);
      assert.equal(Number(await one(db, "select count(*) r from hardware_model_reference_events where model_key=$1", [wrongKey])), 1);
      await assert.rejects(db.query("delete from hardware_model_reference_events where model_key=$1", [wrongKey]));
      // Volver a compartir desde un equipo la reactiva.
      const tw = await read(T, twin);
      await save(T, twin, { version: tw.profile.row_version, variant: "i3 4 GB", ramSlots: 0, ramSolderedGb: 4, ramVerification: "verified", publishReference: true });
      assert.equal((await read(T, unit)).suggestion.modelKey, `asus|var ${s.toLowerCase()}|i5`);
      assert.equal((await one(a, "select erp_hardware_references() r")).find(r => r.modelKey === wrongKey).retiredAt, null);
      await assert.rejects(one(T, "select erp_hardware_profile_save($1::jsonb,$2) r", [JSON.stringify({ unitId: unit, version: (await read(T, unit)).profile.row_version, variant: "a|b" }), randomUUID()]), /fase2_variant_invalid/);
    });

    await t.test("precio de referencia: último costo, promedio de compras comparables y proveedores anteriores", async () => {
      const lot = (await a.query("select public.erp_auction_lot_create($1::jsonb,$2::uuid) r", [JSON.stringify({ supplier: `Proveedor RAM ${s}`, purchasedOn: "2026-12-01", machines: 0, memories: 2, totalPriceCop: "90000" }), randomUUID()])).rows[0].r;
      const cap = 100 + Math.floor(Math.random() * 400); // capacidad única por corrida: la base es compartida
      for (const c of ["40000", "50000"]) await ws(a, "component_receive", { kind: "ram", lotId: lot.id, locationId: shelf, costCop: c, componentCondition: "functional", snapshot: { kind: "ram", capacityGb: cap, generation: "DDR5", formFactor: "SO-DIMM" } });
      const cost = await one(db, "select erp_group_cost(null,$1) r", [`ram|DDR5|SODIMM|${cap}`]);
      assert.equal(cost.source, "last_purchase"); assert.equal(Number(cost.last.cost), 50000);
      assert.deepEqual([Number(cost.average.cost), cost.average.count], [45000, 2]);
      assert.ok(cost.suppliers.includes(`Proveedor RAM ${s}`));
      const none = await one(db, "select erp_group_cost(null,'ram|DDR2|DIMM|64') r");
      assert.deepEqual([none.source, none.unitCost, none.average], ["pending_quote", null, null], "sin información sigue pendiente de cotizar");
    });

    await t.test("fotos opcionales por prueba y avería; nada exige fotos", async () => {
      const pc = await receive([]);
      const f = await f2(T, "fault_create", { unitId: pc, category: "Pantalla", description: "Mancha en pantalla" });
      const path = `units/${pc}/${randomUUID()}.jpg`;
      await db.query("insert into storage.objects(bucket_id,name) values('workshop-private',$1)", [path]);
      const id = await one(T, "select erp_unit_photo_add_context($1,$2,'image/jpeg',1000,'fault',$3) r", [pc, path, f.id]);
      assert.deepEqual((await db.query("select context,context_ref from erp_unit_photos where id=$1", [id])).rows[0], { context: "fault", context_ref: f.id });
      await assert.rejects(one(T, "select erp_unit_photo_add_context($1,$2,'image/jpeg',1000,'diagnosis_test','no_existe') r", [pc, path]), /fase2_test_unknown/);
      const c = await f2(T, "fault_corrective", { faultId: f.id, version: 1, procedure: "Limpieza" });
      assert.equal((await f2(T, "fault_verify", { faultId: f.id, version: c.version, passed: true, note: "Sin mancha" })).status, "solved", "verificar sin fotos");
    });
  } finally { await a.end(); await T.end(); await S.end(); await db.end(); }
});
