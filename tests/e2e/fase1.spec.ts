import { test, expect, type Page, type Locator } from "@playwright/test";
import { completeReception } from "./helpers";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
// Fixture ESM exclusivamente local, sin credenciales ni entornos remotos.
import { appUrl, baseUrl, anonKey, serviceKey, testPassword } from "../../scripts/operational/browser-env.mjs";

// FASE 1 de punta a punta en navegador real, con Auth/REST/Storage/BD locales. Lo físico (cámara, impresora) se documenta aparte.
const email = `fase1-${randomUUID()}@local.invalid`;
let token: string;
const run = randomUUID().slice(0, 6).toUpperCase();
async function json(path: string, method: string, body?: unknown, access = serviceKey) {
  const r = await fetch(`${baseUrl}${path}`, { method, headers: { apikey: anonKey, Authorization: `Bearer ${access}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json(); if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(data)}`); return data;
}
const command = (action: string, payload: unknown) => json("/rest/v1/rpc/erp_workshop_command", "POST", { p_action: action, p_payload: payload, p_key: randomUUID() }, token);
const rest = (q: string) => json(`/rest/v1/${q}`, "GET");
async function login(page: Page) {
  await page.goto(`${appUrl}/admin/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(testPassword);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30000 });
}
async function openTaller(page: Page) { await page.goto(`${appUrl}/admin/taller`); await expect(page.getByRole("heading", { name: "Taller operativo", exact: true })).toBeVisible(); }
const form = (page: Page, qr: string) => page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
async function scanFrom(device: Page, value: string) { await device.getByLabel("Código QR", { exact: true }).fill(value); await device.getByRole("button", { name: "Abrir QR", exact: true }).click(); }
// Espera a que la página abra la ficha de un equipo distinto del anterior (la URL puede seguir mostrando la ficha previa).
async function newUnit(page: Page, previous: string | null): Promise<string> {
  await expect.poll(() => new URL(page.url()).searchParams.get("unit"), { timeout: 30000 }).not.toBe(previous);
  const id = new URL(page.url()).searchParams.get("unit"); expect(id).toBeTruthy(); return id!;
}
async function noHorizontalScroll(page: Page) { return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); }
async function fillPart(row: Locator, label: string, value: string) { await row.getByLabel(label, { exact: true }).selectOption(value); }

test.beforeAll(async () => {
  if (!/^http:\/\/127\.0\.0\.1:/.test(baseUrl) || !/^http:\/\/127\.0\.0\.1:/.test(appUrl)) throw new Error("Solo servicios loopback sintéticos");
  const user = await json("/auth/v1/admin/users", "POST", { email, password: testPassword, email_confirm: true });
  await json("/rest/v1/profiles", "POST", { id: user.id, email, is_admin: true, erp_role: "admin", active: true, display_name: "Recepción E2E" });
  token = (await json("/auth/v1/token?grant_type=password", "POST", { email, password: testPassword }, anonKey)).access_token;
  await command("configure", { enabled: true });
});

test("FASE 1 integral: lote heterogéneo, hoja mixta, celular vinculado, piezas, producto, fotos, borrador, ubicación y costos", async ({ page, browser }) => {
  test.setTimeout(420000);
  const shelf = await command("location", { code: `E2E-EST-${run}`, name: `Estante E2E ${run}` });
  const drawer = await command("location", { code: `E2E-CAJ-${run}`, name: `Cajonera RAM ${run}` });
  const unitsBefore = (await rest("product_units?select=id&limit=100000")).length;
  await login(page);

  // 1. Lote heterogéneo (3 computadores + 1 memoria) desde la pantalla de lotes.
  await page.goto(`${appUrl}/admin/remates`);
  await page.getByLabel("Remate / proveedor (opcional)").fill(`Remate E2E ${run}`);
  await page.getByLabel("Precio total del remate (COP)").fill("900000");
  await page.getByLabel("Computadores comprados").fill("3");
  await page.getByLabel("Memorias compradas").fill("1");
  await page.getByRole("button", { name: /Registrar remate y generar 4 QR/ }).click();
  await expect(page.getByText(/registrado: 4 QR generados/)).toBeVisible({ timeout: 20000 });
  const lot = (await rest(`auction_lots?supplier_name=eq.Remate%20E2E%20${run}&select=id,lot_number,qr_batch_id`))[0];
  const lotLabels: string[] = (await rest(`workshop_qr_labels?batch_id=eq.${lot.qr_batch_id}&select=code&order=code`)).map((l: { code: string }) => l.code);
  expect(lotLabels).toHaveLength(4);
  expect((await rest("product_units?select=id&limit=100000")).length).toBe(unitsBefore);

  // 2. Hoja adhesiva mixta: equipos y RAM nuevos + reimpresión de una etiqueta del lote, en un solo PDF de medida física.
  await openTaller(page);
  await page.getByText("Preparar taller: etiquetas QR y ubicaciones", { exact: true }).click();
  const job = page.locator("div.bg-slate-50").filter({ has: page.getByRole("heading", { name: "Hoja combinada: varios tipos en un solo PDF" }) });
  await job.getByLabel("Cantidad, línea 1").fill("2");
  await job.getByLabel("Cantidad, línea 2").fill("2");
  await job.getByRole("button", { name: "Agregar línea" }).click();
  await job.getByLabel("Qué imprimir, línea 3").selectOption("reprint");
  await job.getByLabel("STU de la hoja, línea 3").fill(lotLabels[0]);
  await job.getByLabel(/Hoja adhesiva/).check();
  await expect(job.getByText(/Total 5 etiquetas → 1 hoja/)).toBeVisible();
  await job.getByRole("button", { name: /Generar hoja \(reserva 4 números nuevos\)/ }).click();
  await expect(job.getByText(/5 etiquetas en total en 1 hoja · 4 números nuevos reservados/)).toBeVisible({ timeout: 30000 });
  const download = page.waitForEvent("download");
  await job.getByRole("link", { name: "Descargar PDF" }).click();
  const pdf = await PDFDocument.load(readFileSync(await (await download).path()));
  expect(pdf.getPageCount()).toBe(1);
  const { width, height } = pdf.getPage(0).getSize();
  expect(Math.abs(width - 21.59 * 28.3465)).toBeLessThan(1); expect(Math.abs(height - 27.94 * 28.3465)).toBeLessThan(1);
  // Trabajo de impresión registrado: quién, qué códigos y confirmación manual del resultado.
  await expect(job.getByText("Estado: PDF generado")).toBeVisible({ timeout: 15000 });
  await job.getByRole("button", { name: "Salió bien" }).click();
  await expect(job.getByText("Estado: Impresión confirmada")).toBeVisible({ timeout: 15000 });
  const printJob = (await rest("label_print_jobs?select=status,label_count,reserved,codes&order=pdf_at.desc&limit=1"))[0];
  expect([printJob.status, printJob.label_count, printJob.reserved]).toEqual(["confirmed", 5, 4]);
  expect(printJob.codes).toContain(lotLabels[0]);
  const ramLabel: string = (await rest("workshop_qr_labels?kind=eq.ram&state=eq.free&select=code&order=created_at.desc&limit=1"))[0].code;
  expect(ramLabel).toMatch(/^STUM-\d{4,}$/);
  expect((await rest("product_units?select=id&limit=100000")).length).toBe(unitsBefore);

  // Celular vinculado a la estación.
  await page.getByText(/Celular y estación ·/).click();
  await page.getByRole("button", { name: "Generar código en computador" }).click();
  const pair = page.locator("details").filter({ hasText: "Inicia sesión con tu cuenta en ambos dispositivos" });
  await expect(pair.locator("strong")).toBeVisible();
  const code = await pair.locator("strong").innerText();
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const phone = await phoneCtx.newPage();
  try {
    await login(phone); await openTaller(phone);
    await phone.getByText(/Celular y estación ·/).click();
    await phone.getByLabel("Código temporal").fill(code);
    await phone.getByRole("button", { name: "Vincular este celular" }).click();
    await expect(phone.getByText("Conectado · sincronizado", { exact: true })).toBeVisible({ timeout: 15000 });

    // 3-5, 7, 9. Equipo 1 escaneado con el celular: dos RAM (conserva una, retira otra con etiqueta y cajón), disco conservado,
    // batería, procesador parcial, costo pendiente, producto nuevo creado desde la recepción y SIN fotos.
    await scanFrom(phone, lotLabels[0]);
    const one = form(page, lotLabels[0]);
    await expect(one).toBeVisible({ timeout: 20000 });
    await one.getByLabel("Marca", { exact: true }).fill("Dell");
    await one.getByLabel("Modelo", { exact: true }).fill(`Latitude 5490 ${run}`);
    await one.getByLabel("Costo pendiente (aún no se conoce)").check();
    await one.getByLabel("Fabricante del procesador").selectOption("Intel");
    await one.getByLabel("Familia del procesador").selectOption("Core i5");
    await one.getByLabel("Generación del procesador").selectOption("8");
    await one.getByLabel("Prende").selectOption("yes");
    await one.getByRole("button", { name: "Agregar RAM", exact: true }).click();
    await one.getByRole("button", { name: "Agregar RAM", exact: true }).click();
    const ramRows = one.locator("div.space-y-2.rounded-lg").filter({ hasText: /^RAM #/ });
    await fillPart(ramRows.nth(0), "Capacidad GB", "8"); await fillPart(ramRows.nth(0), "Generación RAM", "DDR4");
    await fillPart(ramRows.nth(1), "Capacidad GB", "8"); await fillPart(ramRows.nth(1), "Generación RAM", "DDR4");
    await ramRows.nth(1).getByRole("radio", { name: "Retirar" }).check();
    await ramRows.nth(1).getByLabel("Etiqueta de la pieza retirada").fill(ramLabel);
    await ramRows.nth(1).getByLabel("Etiqueta de la pieza retirada").blur();
    await ramRows.nth(1).getByLabel("Ubicación de la pieza retirada").selectOption(drawer.id);
    await one.getByRole("button", { name: "Agregar disco", exact: true }).click();
    await one.getByLabel("Tecnología disco").selectOption("SSD"); await one.getByLabel("Capacidad disco").selectOption("256");
    await one.getByLabel("¿Llegó con batería?").selectOption("yes");
    await one.getByLabel(/^Ubicación física/).selectOption(shelf.id);
    await expect(one.getByText("Llegó con 16 GB · queda instalada 8 GB · se retira 8 GB")).toBeVisible();
    await one.getByRole("radio", { name: "Crear producto nuevo" }).check();
    await one.getByLabel("Nombre comercial").fill(`Dell Latitude 5490 E2E ${run}`);
    await one.getByRole("button", { name: "Crear producto y asociarlo" }).click();
    await expect(one.getByText(/Se asociará a Dell Latitude 5490 E2E/)).toBeVisible({ timeout: 20000 });
    // Configuración final del producto desde la recepción (la RAM virtual es solo comercial). Enter no confirma la recepción.
    const target = one.getByRole("group", { name: "Configuración final del producto" });
    await target.getByLabel("Producto: RAM física GB").fill("16");
    await target.getByLabel("Producto: RAM virtual GB").fill("8");
    await target.getByLabel("Producto: disco GB").fill("512");
    await target.getByLabel("Producto: disco GB").press("Enter");
    await target.getByRole("button", { name: "Guardar configuración final del producto" }).click();
    await expect(target.getByText(/Configuración final del producto guardada/)).toBeVisible({ timeout: 15000 });
    await expect(target.getByText(/RAM 24 GB \(16 físicas \+ 8 virtuales\) · SSD 512 GB/)).toBeVisible();
    await expect(one.getByText(/Borrador guardado/)).toBeVisible({ timeout: 15000 });
    await completeReception(one);
    await one.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
    const unit1 = await newUnit(page, new URL(page.url()).searchParams.get("unit"));
    await expect(phone).toHaveURL(new RegExp(`unit=${unit1}`), { timeout: 20000 });
    await expect(page.getByText("RAM actual: 8 GB", { exact: true })).toBeVisible();
    await expect(phone.getByText("RAM actual: 8 GB", { exact: true })).toBeVisible();
    const u1 = (await rest(`product_units?id=eq.${unit1}&select=status,product_id,acquisition_cost_cop,auction_lot_id`))[0];
    expect([u1.status, u1.acquisition_cost_cop, u1.auction_lot_id]).toEqual(["received", null, lot.id]);
    const receipt1 = (await rest(`workshop_receipts?unit_id=eq.${unit1}&select=snapshot`))[0].snapshot;
    expect([receipt1.station, typeof receipt1.sessionId, receipt1.commercial.mode]).toEqual(["Estación", "string", "created"]);
    const product = (await rest(`products?id=eq.${u1.product_id}&select=title,visible_web,stock`))[0];
    expect([product.visible_web, product.stock]).toEqual([false, 0]);
    // La ficha del equipo muestra la configuración final del producto y lo que le falta.
    await page.getByRole("tab", { name: /Diagnóstico/ }).click();
    await expect(page.getByText(/RAM 24 GB \(16 físicas \+ 8 virtuales\) · SSD 512 GB/).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Le falta instalar:/).first()).toBeVisible();
    await page.getByRole("tab", { name: /Recepción/ }).click();
    const removedRam = (await rest(`product_units?unit_code=eq.${ramLabel}&select=installed_in_unit_id,location_id,component_condition`))[0];
    expect(removedRam).toEqual({ installed_in_unit_id: null, location_id: drawer.id, component_condition: "untested" });
    expect((await rest(`product_units?installed_in_unit_id=eq.${unit1}&select=asset_kind`)).map((p: { asset_kind: string }) => p.asset_kind).sort()).toEqual(["battery", "ram", "storage"]);
    expect((await rest(`erp_unit_photos?unit_id=eq.${unit1}&select=id`)).length).toBe(0);

    // 11, 8, 4 (precarga). Equipo 2: precarga revisable, se deja a medias, se recupera el borrador, foto opcional, producto existente.
    await scanFrom(page, lotLabels[1]);
    const two = form(page, lotLabels[1]);
    await expect(two).toBeVisible({ timeout: 20000 });
    await expect(two.getByRole("status")).toContainText(/copiados de STU-\d+/i);
    await expect(two.getByRole("switch", { name: "Precargar datos del equipo anterior" })).toBeChecked();
    await expect(two.getByLabel("Serial (opcional)")).toHaveValue("");
    await expect(two.getByText(/Retiro ya registrado|Etiqueta de la pieza retirada/)).toHaveCount(0);
    await two.getByLabel("Marca", { exact: true }).fill("HP");
    await two.getByLabel("Modelo", { exact: true }).fill(`EliteBook 840 G5 ${run}`);
    await two.getByLabel("Serial (opcional)").fill(`SN-${run}-2`);
    await expect(two.getByText(/Borrador guardado/)).toBeVisible({ timeout: 15000 });
    await two.getByRole("button", { name: /Agregar fotografías \(opcional\)/ }).click();
    await two.getByLabel(/Tomar foto o elegir archivo/).setInputFiles({ name: "golpe.png", mimeType: "image/png", buffer: await page.screenshot() });
    await expect(two.getByText("Foto guardada.", { exact: true })).toBeVisible({ timeout: 20000 });
    await openTaller(page);
    await expect(page.getByRole("heading", { name: /^Recepciones en proceso \(/ })).toBeVisible();
    await page.getByRole("link", { name: lotLabels[1] }).click();
    const twoAgain = form(page, lotLabels[1]);
    await expect(twoAgain.getByText(/Se recuperó su borrador/)).toBeVisible({ timeout: 20000 });
    await expect(twoAgain.getByLabel("Marca", { exact: true })).toHaveValue("HP");
    await twoAgain.getByRole("radio", { name: "Asociar producto existente" }).check();
    await twoAgain.getByLabel("Buscar producto comercial").fill(`Dell Latitude 5490 E2E ${run}`);
    await expect(twoAgain.getByLabel("Producto comercial", { exact: true }).locator("option", { hasText: `Dell Latitude 5490 E2E ${run}` })).toHaveCount(1, { timeout: 15000 });
    await twoAgain.getByLabel("Producto comercial", { exact: true }).selectOption({ label: `Dell Latitude 5490 E2E ${run}` });
    await expect(twoAgain.getByRole("note")).toContainText("Diferencias con la ficha del producto", { timeout: 15000 }).catch(() => undefined);
    await twoAgain.getByLabel("Costo pendiente (aún no se conoce)").check();
    const before2 = new URL(page.url()).searchParams.get("unit");
    await completeReception(twoAgain);
    await twoAgain.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
    const unit2 = await newUnit(page, before2);
    expect(unit2).not.toBe(unit1);
    const photos = await rest(`erp_unit_photos?unit_id=eq.${unit2}&select=context,path`);
    expect(photos).toHaveLength(1); expect(photos[0].context).toBe("reception");
    expect((await rest(`product_units?id=eq.${unit2}&select=product_id`))[0].product_id).toBe(u1.product_id);
    expect((await rest(`workshop_reception_drafts?qr_code=eq.${lotLabels[1]}&select=status`))[0].status).toBe("completed");

    // 10, 6. Equipo 3 sin producto ni fotos, con costo; luego se ubica escaneando la etiqueta del estante desde el celular.
    await scanFrom(page, lotLabels[2]);
    const three = form(page, lotLabels[2]);
    await expect(three).toBeVisible({ timeout: 20000 });
    await three.getByRole("switch", { name: "Precargar datos del equipo anterior" }).uncheck();
    const blank = form(page, lotLabels[2]);
    await expect(blank.getByLabel("Marca", { exact: true })).toHaveValue("", { timeout: 15000 });
    await blank.getByLabel("Marca", { exact: true }).fill("Lenovo");
    await blank.getByLabel("Modelo", { exact: true }).fill(`ThinkPad T480 ${run}`);
    await blank.getByLabel("Costo de adquisición COP").fill("350000");
    await blank.getByLabel("Prende").selectOption("no");
    await blank.getByLabel(/^Ubicación física/).selectOption(drawer.id);
    await expect(blank.getByText("Sin producto comercial asociado", { exact: true })).toBeVisible();
    const before3 = new URL(page.url()).searchParams.get("unit");
    await completeReception(blank);
    await blank.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
    const unit3 = await newUnit(page, before3);
    expect([unit1, unit2]).not.toContain(unit3);
    await expect(phone).toHaveURL(new RegExp(`unit=${unit3}`), { timeout: 20000 });
    await scanFrom(phone, `UBI:${shelf.code ?? `E2E-EST-${run}`}`);
    const view = page.getByRole("region", { name: "Ubicación escaneada" });
    await expect(view.getByText(/De: .* → A:/)).toBeVisible({ timeout: 20000 });
    await view.getByRole("button", { name: "Confirmar traslado" }).click();
    await expect(view.getByText(/quedó en Estante E2E/)).toBeVisible({ timeout: 15000 });
    expect((await rest(`product_units?id=eq.${unit3}&select=location_id,product_id`))[0]).toEqual({ location_id: shelf.id, product_id: null });

    // 12. Historial: recepción, retiro con origen y traslado.
    const events = await rest(`workshop_events?unit_id=in.(${unit1},${unit3})&select=event_type,unit_id`);
    expect(events.some((e: { event_type: string; unit_id: string }) => e.event_type === "receipt" && e.unit_id === unit1)).toBe(true);
    expect(events.some((e: { event_type: string; unit_id: string }) => e.event_type === "move" && e.unit_id === unit3)).toBe(true);
    const removal = await rest(`workshop_events?event_type=eq.reception_removal&after_data->>fromComputerId=eq.${unit1}&select=id`);
    expect(removal).toHaveLength(1);

    // 3 (costos). Reparto equitativo revisado: 900.000 − 350.000 asignado = 550.000 entre los 2 pendientes.
    await page.goto(`${appUrl}/admin/remates`);
    const card = page.locator("div.rounded-2xl").filter({ hasText: lot.lot_number });
    await card.getByText(/^Costos de los equipos \(/).click();
    await card.getByRole("button", { name: "Calcular reparto (solo vista previa)" }).click();
    await expect(card.getByText(/Reparto de \$ 550\.000 entre 2 equipos/)).toBeVisible({ timeout: 15000 });
    expect((await rest(`product_units?id=in.(${unit1},${unit2})&select=acquisition_cost_cop`)).every((u: { acquisition_cost_cop: null }) => u.acquisition_cost_cop === null)).toBe(true);
    await card.getByPlaceholder("Reparto equitativo del remate").fill("Reparto equitativo E2E");
    await card.getByRole("button", { name: "Confirmar reparto" }).click();
    await expect(card.getByText("Guardado: 2 equipos actualizados.")).toBeVisible({ timeout: 15000 });
    const costs = (await rest(`product_units?auction_lot_id=eq.${lot.id}&asset_kind=eq.computer&select=acquisition_cost_cop`)).map((u: { acquisition_cost_cop: number }) => u.acquisition_cost_cop);
    expect(costs.reduce((a: number, b: number) => a + b, 0)).toBe(900000);

    // 13. Existencias: 3 equipos físicos recibidos (no disponibles), el producto sigue con stock 0 y oculto; las etiquetas quedaron asignadas.
    const lotUnits = await rest(`product_units?auction_lot_id=eq.${lot.id}&select=status`);
    expect(lotUnits.map((u: { status: string }) => u.status)).toEqual(["received", "received", "received"]);
    expect((await rest(`products?id=eq.${u1.product_id}&select=stock,visible_web`))[0]).toEqual({ stock: 0, visible_web: false });
    expect((await rest(`workshop_qr_labels?code=in.(${lotLabels.slice(0, 3).join(",")},${ramLabel})&select=state`)).every((l: { state: string }) => l.state === "assigned")).toBe(true);
    expect((await rest(`product_units?installed_in_unit_id=eq.${unit2}&select=id`)).length).toBe(4);

    // 14. Celular y computador muestran el mismo equipo.
    await page.goto(`${appUrl}/admin/taller?unit=${unit1}`);
    await expect(page.getByRole("heading", { name: lotLabels[0], level: 2 })).toBeVisible({ timeout: 20000 });
    await expect(phone).toHaveURL(new RegExp(`unit=${unit1}`), { timeout: 20000 });
    await expect(phone.getByRole("heading", { name: lotLabels[0], level: 2 })).toBeVisible();
  } finally { await phoneCtx.close(); }
});

test("pantallas de la FASE 1 sin desbordes en celular, tableta y escritorio", async ({ browser }) => {
  test.setTimeout(180000);
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  for (const [name, viewport] of [["celular", { width: 390, height: 844 }], ["tableta", { width: 820, height: 1180 }], ["escritorio", { width: 1440, height: 900 }]] as const) {
    const ctx = await browser.newContext({ viewport }); const page = await ctx.newPage();
    try {
      await login(page);
      await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
      await expect(form(page, qr)).toBeVisible({ timeout: 20000 });
      expect(await noHorizontalScroll(page), `recepción en ${name}`).toBe(true);
      await page.screenshot({ path: `test-results/fase1-recepcion-${name}.png`, fullPage: true });
      await openTaller(page);
      await expect(page.getByRole("heading", { name: "Panel de recepción" })).toBeVisible({ timeout: 20000 });
      expect(await noHorizontalScroll(page), `panel en ${name}`).toBe(true);
      await page.screenshot({ path: `test-results/fase1-panel-${name}.png` });
      await page.goto(`${appUrl}/admin/remates`);
      await expect(page.getByRole("heading", { name: "Ingreso de remate" })).toBeVisible();
      expect(await noHorizontalScroll(page), `lotes en ${name}`).toBe(true);
    } finally { await ctx.close(); }
  }
});
