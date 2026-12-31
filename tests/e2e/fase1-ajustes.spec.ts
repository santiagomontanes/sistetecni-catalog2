import { test, expect, type Page } from "@playwright/test";
import { completeReception, setBrand, setModel } from "./helpers";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
// Fixture ESM exclusivamente local, sin credenciales ni entornos remotos.
import { appUrl, baseUrl, anonKey, serviceKey, testPassword } from "../../scripts/operational/browser-env.mjs";

// Ajustes finales de la FASE 1 en navegador real: soportes del lote, compresión de fotos, estación en el historial,
// restricciones de ubicación y costos de despiece.
const email = `ajustes-${randomUUID()}@local.invalid`;
let token: string;
const run = randomUUID().slice(0, 6).toUpperCase();
async function json(path: string, method: string, body?: unknown, access = serviceKey) {
  const r = await fetch(`${baseUrl}${path}`, { method, headers: { apikey: anonKey, Authorization: `Bearer ${access}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json(); if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(data)}`); return data;
}
const rpc = (fn: string, args: unknown) => json(`/rest/v1/rpc/${fn}`, "POST", args, token);
const command = (action: string, payload: unknown) => rpc("erp_workshop_command", { p_action: action, p_payload: payload, p_key: randomUUID() });
const rest = (q: string) => json(`/rest/v1/${q}`, "GET");
const snap = (components: unknown[] = []) => ({ brand: "Ajustes", physical: "unknown", powersOn: "unchecked", video: "unchecked", screenType: "unknown", chargerReceived: "unchecked", components });
async function login(page: Page) {
  await page.goto(`${appUrl}/admin/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(testPassword);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30000 });
}

test.beforeAll(async () => {
  if (!/^http:\/\/127\.0\.0\.1:/.test(baseUrl) || !/^http:\/\/127\.0\.0\.1:/.test(appUrl)) throw new Error("Solo servicios loopback sintéticos");
  const user = await json("/auth/v1/admin/users", "POST", { email, password: testPassword, email_confirm: true });
  await json("/rest/v1/profiles", "POST", { id: user.id, email, is_admin: true, erp_role: "admin", active: true, display_name: "Ajustes E2E" });
  token = (await json("/auth/v1/token?grant_type=password", "POST", { email, password: testPassword }, anonKey)).access_token;
  await command("configure", { enabled: true });
});

test("soportes del lote: adjuntar PDF opcional, abrirlo y quitarlo con motivo", async ({ page }) => {
  const lot = await rpc("erp_auction_lot_create", { p_payload: { supplier: `Soportes ${run}`, purchasedOn: "2026-11-30", machines: 1, totalPriceCop: "100000" }, p_key: randomUUID() });
  await login(page); await page.goto(`${appUrl}/admin/remates`);
  const card = page.locator("div.rounded-2xl").filter({ hasText: lot.lotNumber });
  await card.getByText("Soportes de compra (opcional)").click();
  await expect(card.getByText("Sin soportes. Son opcionales.")).toBeVisible({ timeout: 15000 });
  const doc = await PDFDocument.create(); doc.addPage().drawText(`Factura ${run}`);
  await card.getByLabel("Adjuntar soporte del lote").setInputFiles({ name: `factura-${run}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) });
  await expect(card.getByText("Soporte guardado.")).toBeVisible({ timeout: 20000 });
  const link = card.getByRole("link", { name: `factura-${run}.pdf` });
  const response = await fetch((await link.getAttribute("href"))!);
  expect(response.status).toBe(200); expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
  await card.getByLabel("Adjuntar soporte del lote").setInputFiles({ name: "nota.txt", mimeType: "text/plain", buffer: Buffer.from("no soy un pdf ni una imagen") });
  await expect(card.getByText(/Formato no permitido/)).toBeVisible({ timeout: 15000 });
  page.once("dialog", d => void d.accept("Era de otro lote"));
  await card.getByRole("button", { name: "Quitar" }).click();
  await expect(card.getByText("Sin soportes. Son opcionales.")).toBeVisible({ timeout: 15000 });
  const removed = await rest(`auction_lot_documents?lot_id=eq.${lot.id}&select=removed_reason`);
  expect(removed[0].removed_reason).toBe("Era de otro lote");
});

test("foto grande se comprime antes de subir y la recepción la conserva en la ficha", async ({ page }) => {
  const location = await command("location", { code: `AJ-F-${run}`, name: `Fotos ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  // 4000 × 3000 con degradado y cuadrícula: simula una foto de celular grande.
  const w = 4000, h = 3000, raw = Buffer.alloc(w * h * 3);
  // Con ruido de sensor, como una foto real: el PNG pesa varios MB y sí vale la pena comprimir.
  let seed = 7; const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 16) % 41 - 20; };
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; raw[i] = clamp(((x * 255 / w) | 0) + noise()); raw[i + 1] = clamp(((y * 255 / h) | 0) + noise()); raw[i + 2] = clamp((((x >> 5) + (y >> 5)) % 2 ? 200 : 60) + noise()); }
  const big = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  expect(big.length).toBeGreaterThan(5_242_880); // más que el límite del servidor: sin compresión no se podría subir
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await setBrand(form, "Foto grande");
  await expect(form.getByText(/Borrador guardado/)).toBeVisible({ timeout: 15000 });
  await form.getByRole("button", { name: /Agregar fotografías \(opcional\)/ }).click();
  await form.getByLabel(/Tomar foto o elegir archivo/).setInputFiles({ name: "grande.png", mimeType: "image/png", buffer: big });
  await expect(form.getByText("Foto guardada.", { exact: true })).toBeVisible({ timeout: 30000 });
  const stored = (await rest(`workshop_draft_photos?select=mime,bytes,path,draft_id&order=created_at.desc&limit=1`))[0];
  expect(stored.mime).toBe("image/jpeg"); expect(stored.bytes).toBeLessThan(big.length);
  const list = await (await fetch(`${appUrl}/api/admin/workshop/draft-photos?qr=${qr}`, { headers: { Authorization: `Bearer ${token}` } })).json().catch(() => null);
  if (list?.photos?.[0]?.url) { const meta = await sharp(Buffer.from(await (await fetch(list.photos[0].url)).arrayBuffer())).metadata(); expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(2560); }
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await completeReception(form);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  expect((await rest(`erp_unit_photos?unit_id=eq.${unit}&select=mime`))[0].mime).toBe("image/jpeg");
});

test("estación en el historial, restricción de ubicación y despiece 200.000 = 35.000 + 40.000 + 25.000 + 100.000", async ({ page }) => {
  test.setTimeout(180000);
  const shelf = await command("location", { code: `AJ-E-${run}`, name: `Estante equipos ${run}` });
  const drawer = await command("location", { code: `AJ-C-${run}`, name: `Cajonera RAM ${run}` });
  const [qr, free] = (await command("qr_batch", { count: 2 })).labels.map((l: { code: string }) => l.code);
  const pc = (await command("receive", { qrCode: qr, locationId: shelf.id, condition: "bad", costCop: "200000", snapshot: snap([
    { kind: "ram", capacityGb: 8, installation: "removable" }, { kind: "storage", capacityGb: 256, installation: "removable" }, { kind: "battery", installation: "removable" }]) })).unitId;
  await login(page);

  // Restricción: «Cajonera RAM» solo memorias → no aparece como destino de un computador.
  await page.goto(`${appUrl}/admin/taller`);
  await page.getByText("Preparar taller: etiquetas QR y ubicaciones", { exact: true }).click();
  const row = page.locator("li").filter({ hasText: `Cajonera RAM ${run}` });
  await row.getByRole("button", { name: "Acepta todo" }).click();
  await row.getByLabel("RAM", { exact: true }).check();
  await row.getByLabel("Motivo de la restricción").fill("Solo memorias");
  await row.getByRole("button", { name: "Guardar" }).click();
  await expect(row.getByRole("button", { name: "Solo: RAM" })).toBeVisible({ timeout: 15000 });
  await page.goto(`${appUrl}/admin/taller?qr=${free}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${free}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await expect(form.getByLabel(/^Ubicación física/).locator("option", { hasText: `Cajonera RAM ${run}` })).toHaveCount(0);
  await expect(form.getByLabel(/^Ubicación física/).locator("option", { hasText: `Estante equipos ${run}` })).toHaveCount(1);
  expect((await rest(`workshop_locations?id=eq.${drawer.id}&select=allowed_kinds`))[0].allowed_kinds).toEqual(["ram"]);

  // Estación: con el vínculo del computador activo, un traslado queda con estación y sesión en el historial.
  await page.goto(`${appUrl}/admin/taller?unit=${pc}`);
  await expect(page.getByRole("heading", { name: qr, level: 2 })).toBeVisible({ timeout: 20000 });
  await page.getByText(/Celular y estación ·/).click();
  await page.getByLabel("Nombre de estación").fill(`Mesa ${run}`);
  await page.getByRole("button", { name: "Generar código en computador" }).click();
  await expect(page.locator("details").filter({ hasText: "Inicia sesión con tu cuenta en ambos dispositivos" }).locator("strong")).toBeVisible();
  await page.getByLabel(/^Trasladar a/).selectOption(shelf.id);
  await page.getByPlaceholder("Motivo del traslado").fill("Traslado con estación");
  await page.getByRole("button", { name: "Guardar movimiento", exact: true }).click();
  await expect.poll(async () => (await rest(`workshop_events?unit_id=eq.${pc}&event_type=eq.move&select=station,session_id`))[0]?.station, { timeout: 15000 }).toBe(`Mesa ${run}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByText("Historial de movimientos y cambios", { exact: true }).click();
  await expect(page.getByText(new RegExp(`Traslado con estación · estación Mesa ${run}`))).toBeVisible({ timeout: 15000 });

  // Despiece desde la ficha.
  await page.getByText("Costos (histórico, residual y despiece)").click();
  const costs = page.locator("section").filter({ has: page.getByRole("heading", { name: "Costos de despiece" }) });
  await expect(costs.getByText("$ 200.000").first()).toBeVisible({ timeout: 15000 });
  const parts = (await rest(`product_units?installed_in_unit_id=eq.${pc}&select=unit_code,asset_kind`)) as { unit_code: string; asset_kind: string }[];
  const code = (k: string) => parts.find(p => p.asset_kind === k)!.unit_code;
  await costs.getByLabel(`Costo a transferir a ${code("ram")}`).fill("35000");
  await costs.getByLabel(`Costo a transferir a ${code("storage")}`).fill("40000");
  await costs.getByLabel(`Costo a transferir a ${code("battery")}`).fill("25000");
  await costs.getByPlaceholder("Valor de mercado de las piezas").fill("Valor de mercado");
  await costs.getByRole("button", { name: "Transferir costo" }).click();
  await expect(costs.getByText("Transferencias guardadas.")).toBeVisible({ timeout: 20000 });
  await expect(costs.locator("p").filter({ hasText: "Costo residual del equipo" })).toContainText("$ 100.000");
  const after = await rpc("erp_unit_costs", { p_unit: pc });
  expect([after.historicCop, after.transferredOutCop, after.residualCop]).toEqual(["200000", "100000", "100000"]);
  expect((await rest(`product_units?id=eq.${pc}&select=acquisition_cost_cop`))[0].acquisition_cost_cop).toBe(200000);
});

test("RAM soldada: solo capacidad y observación opcional; queda instalada sin datos de despiece", async ({ page }) => {
  const location = await command("location", { code: `AJ-S-${run}`, name: `Soldada ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await form.getByRole("button", { name: "Agregar RAM", exact: true }).click();
  const row = form.locator("div.space-y-2.rounded-lg").filter({ hasText: /^RAM #/ });
  await row.getByLabel("Instalación").selectOption("soldered");
  for (const hidden of ["Generación RAM", "Velocidad RAM", "Formato", "Estado de la pieza"]) await expect(row.getByLabel(hidden, { exact: true })).toHaveCount(0);
  for (const field of ["Marca", "Referencia", "Serial"]) await expect(row.getByRole("checkbox", { name: `Anotar ${field.toLowerCase()}`, exact: true })).toHaveCount(0);
  await expect(row.getByRole("radio", { name: "Retirar" })).toHaveCount(0);
  // Caso STU-000103: la capacidad escrita en la observación no cuenta; sin «Capacidad GB» no se registra.
  await row.getByLabel("Observación de la RAM soldada").fill("Soldada a la placa");
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await completeReception(form);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("Falta la capacidad de la RAM soldada");
  await expect(page).not.toHaveURL(/unit=/);
  await row.getByLabel("Capacidad GB", { exact: true }).selectOption("8");
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  const ram = (await rest(`product_units?installed_in_unit_id=eq.${unit}&select=component_attributes,component_condition`))[0];
  expect(ram.component_attributes).toMatchObject({ capacityGb: 8, installation: "soldered", notes: "Soldada a la placa" });
  expect(ram.component_attributes.brand).toBeUndefined(); expect(ram.component_attributes.generation).toBeUndefined();
  await expect(page.getByText("RAM actual: 8 GB", { exact: true })).toBeVisible();
});

test("marca, referencia y serial se marcan por separado: solo se guarda el dato elegido", async ({ page }) => {
  const location = await command("location", { code: `AJ-O-${run}`, name: `Opcionales ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await form.getByRole("button", { name: "Agregar RAM", exact: true }).click();
  const row = form.locator("div.space-y-2.rounded-lg").filter({ hasText: /^RAM #/ });
  for (const f of ["Marca", "Referencia", "Serial"]) await expect(row.getByLabel(`${f} de la pieza`)).toHaveCount(0);
  await row.getByRole("checkbox", { name: "Anotar serial", exact: true }).check();
  await expect(row.getByLabel("Serial de la pieza")).toBeVisible();
  await expect(row.getByLabel("Marca de la pieza")).toHaveCount(0);
  await row.getByLabel("Serial de la pieza").fill(`SN-RAM-${run}`);
  await row.getByRole("checkbox", { name: "Anotar marca", exact: true }).check();
  await row.getByLabel("Marca de la pieza").fill("Kingston");
  await row.getByRole("checkbox", { name: "Anotar marca", exact: true }).uncheck();
  await expect(row.getByLabel("Marca de la pieza")).toHaveCount(0);
  await row.getByLabel("Capacidad GB", { exact: true }).selectOption("4");
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await completeReception(form);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  const attrs = (await rest(`product_units?installed_in_unit_id=eq.${unit}&select=component_attributes`))[0].component_attributes;
  expect(attrs.serial).toBe(`SN-RAM-${run}`); expect(attrs.brand).toBeUndefined(); expect(attrs.reference).toBeUndefined();
});

test("batería: se elige interna o extraíble (no soldada/integrada) y se puede retirar", async ({ page }) => {
  const location = await command("location", { code: `AJ-B-${run}`, name: `Baterías ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await form.getByLabel("¿Llegó con batería?").selectOption("yes");
  const row = form.locator("div.space-y-2.rounded-lg").filter({ hasText: /^Batería #/ });
  await expect(row.getByLabel("Instalación", { exact: true })).toHaveCount(0);
  await expect(row.getByLabel("Tipo de batería").locator("option")).toHaveText(["Tipo sin identificar", "Extraíble", "Interna"]);
  await row.getByLabel("Tipo de batería").selectOption("internal");
  await expect(row.getByRole("radio", { name: "Retirar" })).toBeEnabled();
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await completeReception(form);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  const bat = (await rest(`product_units?installed_in_unit_id=eq.${unit}&asset_kind=eq.battery&select=component_attributes`))[0].component_attributes;
  expect(bat).toMatchObject({ batteryMount: "internal", installation: "removable" });
});

test("cargador coherente con el diagnóstico, pantalla externa para torres y paso 7 de accesorios", async ({ page }) => {
  const location = await command("location", { code: `AJ-T-${run}`, name: `Torres ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await expect(form.getByRole("heading", { name: "Accesorios aparte o ajenos al portátil" })).toBeVisible();
  // Agregar un cargador marca «Sí»; luego «No» quita la fila y el botón.
  await form.getByRole("button", { name: "Agregar cargador", exact: true }).click();
  await expect(form.getByLabel("Cargador recibido")).toHaveValue("yes");
  await form.getByLabel("Cargador recibido").selectOption("no");
  await expect(form.locator("div.space-y-2.rounded-lg").filter({ hasText: /^Cargador #/ })).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Agregar cargador", exact: true })).toHaveCount(0);
  await expect(form.getByText(/No se ofrece cargador/)).toBeVisible();
  // Torre: se elige el tipo de equipo; no pide pantalla, pulgadas ni batería.
  await form.getByLabel("Tipo de equipo", { exact: true }).selectOption("desktop");
  await expect(form.getByLabel("Pantalla (pulgadas)", { exact: true })).toHaveCount(0);
  await expect(form.getByLabel("Tipo de pantalla")).toHaveCount(0);
  await expect(form.getByText("No aplica: es una torre o equipo de escritorio.")).toBeVisible();
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await completeReception(form);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  const s = (await rest(`workshop_receipts?unit_id=eq.${unit}&select=snapshot`))[0].snapshot;
  expect([s.deviceType, s.screenType, s.screenInches, s.chargerReceived, s.hasBattery, s.components.length]).toEqual(["desktop", "external", null, "no", "no", 0]);
});

test("recepción 2026-12-30: estado Nuevo, disco soldado/integrado solo con capacidad, producto con su configuración de venta y hoja de vida en Inventario", async ({ page }) => {
  const location = await command("location", { code: `AJ-N-${run}`, name: `Nuevos ${run}` });
  const [qr] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr}`);
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
  await expect(form).toBeVisible({ timeout: 20000 });
  await expect(form.locator('select[name="physical"] option')).toHaveText(["Elija…", "Nuevo", "Bueno", "Regular", "Malo"]);
  await expect(form.getByLabel("Tipo de equipo", { exact: true }).locator("option")).toHaveText(["Elija…", "Portátil", "Torre / escritorio"]);
  await expect(form.getByLabel("¿Llegó con batería?").locator("option")).toHaveText(["Elija…", "Sí", "No"]);
  await form.getByLabel("Tipo de equipo", { exact: true }).selectOption("laptop");
  await form.locator('select[name="physical"]').selectOption("new");
  await form.getByLabel("¿Llegó con batería?").selectOption("yes");
  await setBrand(form, "Asus"); await setModel(form, `Vivobook ${run}`);
  // Disco soldado / integrado: una sola opción, queda SSD y solo pide la capacidad (con 32 y 64 GB en la lista).
  await form.getByRole("button", { name: "Agregar disco", exact: true }).click();
  const disk = form.locator("div.space-y-2.rounded-lg").filter({ hasText: /^Disco #1/ });
  await expect(disk.getByLabel("Instalación").locator("option")).toHaveText(["Extraíble", "Soldado / integrado", "Sin identificar"]);
  await disk.getByLabel("Instalación").selectOption("integrated");
  await expect(disk.getByLabel("Tecnología disco")).toHaveCount(0);
  await expect(disk.getByLabel("Interfaz disco")).toHaveCount(0);
  await disk.getByLabel("Capacidad disco").selectOption("64");
  // Producto nuevo: pide la RAM con la que se ofrece (física + virtual) y el disco con el que se vende.
  await form.getByLabel("Crear producto nuevo").check();
  const sale = form.getByRole("group", { name: "Con lo que se va a vender" });
  await sale.getByLabel("Venta: RAM física GB").fill("8");
  await sale.getByLabel("Venta: RAM virtual GB").fill("8");
  await sale.getByLabel("Venta: disco GB").fill("512");
  await form.getByRole("button", { name: "Crear producto y asociarlo" }).click();
  await expect(form.getByText(/con su configuración de venta/)).toBeVisible({ timeout: 20000 });
  await form.getByLabel("Costo pendiente (aún no se conoce)").check();
  await form.getByLabel(/^Ubicación física/).selectOption(location.id);
  await form.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  const unit = new URL(page.url()).searchParams.get("unit");
  const s = (await rest(`workshop_receipts?unit_id=eq.${unit}&select=snapshot`))[0].snapshot;
  expect([s.deviceType, s.physical, s.hasBattery]).toEqual(["laptop", "new", "yes"]);
  const d = s.components.find((c: { kind: string }) => c.kind === "storage");
  expect([d.installation, d.technology, d.capacityGb]).toEqual(["integrated", "SSD", 64]);
  const [u] = await rest(`product_units?id=eq.${unit}&select=product_id,unit_code`);
  const [cfg] = await rest(`product_target_configs?product_id=eq.${u.product_id}&select=ram_physical_gb,ram_virtual_gb,storage_gb,battery_required`);
  expect(cfg).toEqual({ ram_physical_gb: 8, ram_virtual_gb: 8, storage_gb: 512, battery_required: true });
  // La ficha muestra el tipo y la hoja de vida; Inventario también la abre.
  await expect(page.getByText("Portátil", { exact: true }).first()).toBeVisible();
  await page.getByText("Hoja de vida: quién lo recibió y todo lo que le ha pasado").click();
  await expect(page.getByLabel("Hoja de vida").getByText(/Ajustes E2E · .*estado nuevo/)).toBeVisible();
  await page.goto(`${appUrl}/admin/inventario`);
  await page.locator("article").filter({ hasText: u.unit_code }).getByRole("button", { name: "Ver hoja de vida" }).click();
  const dialog = page.getByRole("dialog", { name: `Hoja de vida de ${u.unit_code}` });
  await expect(dialog.getByText("Recibido por")).toBeVisible();
  await expect(dialog.getByText(/^Recepción/).first()).toBeVisible();
});

test("marcas y modelos: el administrador agrega a la lista desde la recepción y el siguiente equipo de ese modelo se autorrellena", async ({ page }) => {
  const location = await command("location", { code: `AJ-K-${run}`, name: `Catálogo ${run}` });
  const [qr1, qr2] = (await command("qr_batch", { count: 2 })).labels.map((l: { code: string }) => l.code);
  await login(page); await page.goto(`${appUrl}/admin/taller?qr=${qr1}`);
  const one = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr1}` }) });
  await expect(one).toBeVisible({ timeout: 20000 });
  // Marca nueva → casilla «Añadir a la lista de marcas».
  await one.getByLabel("Marca", { exact: true }).selectOption("__otra__");
  await one.getByLabel("Marca nueva", { exact: true }).fill(`Marca ${run}`);
  await one.getByLabel("Añadir a la lista de marcas").click();
  await expect(one.getByText(`«Marca ${run}» se agregó a la lista de marcas.`)).toBeVisible();
  await expect(one.getByLabel("Marca", { exact: true })).toHaveValue(`Marca ${run}`);
  // Modelo nuevo con su tipo y pantalla → «Añadir a la lista de modelos».
  await one.getByLabel("Tipo de equipo", { exact: true }).selectOption("laptop");
  await one.getByLabel("Pantalla (pulgadas)", { exact: true }).selectOption("14");
  await one.getByLabel("Tipo de pantalla").selectOption("slim");
  await setModel(one, `Air ${run}`);
  await one.getByLabel(/Añadir a la lista de modelos/).click();
  await expect(one.getByText(`«Air ${run}» se agregó a la lista de modelos de Marca ${run}.`)).toBeVisible();
  await completeReception(one);
  await one.getByLabel("Costo pendiente (aún no se conoce)").check();
  await one.getByLabel(/^Ubicación física/).selectOption(location.id);
  await one.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/unit=/, { timeout: 30000 });
  // Siguiente equipo del mismo modelo: se ofrece rellenar tipo y pantalla (no procesador, RAM, disco ni estado).
  await page.goto(`${appUrl}/admin/taller?qr=${qr2}`);
  const two = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr2}` }) });
  await expect(two).toBeVisible({ timeout: 20000 });
  const prefill = page.getByRole("switch"); if (await prefill.count() && await prefill.isChecked()) { await prefill.uncheck(); }
  await expect(two.getByLabel("Tipo de equipo", { exact: true })).toHaveValue("", { timeout: 15000 });
  await two.getByLabel("Marca", { exact: true }).selectOption(`Marca ${run}`);
  await two.getByLabel("Modelo", { exact: true }).selectOption(`Air ${run}`);
  await expect(two.getByText(/Este modelo ya está registrado: Portátil · 14" · LED Slim/)).toBeVisible();
  await two.getByRole("button", { name: "Rellenar", exact: true }).click();
  await expect(two.getByLabel("Tipo de equipo", { exact: true })).toHaveValue("laptop");
  await expect(two.getByLabel("Pantalla (pulgadas)", { exact: true })).toHaveValue("14");
  await expect(two.getByLabel("Tipo de pantalla")).toHaveValue("slim");
  await expect(two.locator('select[name="physical"]')).toHaveValue("");
  // En Ajustes, el administrador ve la marca con su modelo.
  await page.goto(`${appUrl}/admin/taller?paso=2&vista=ajustes`);
  const adminList = page.getByRole("region", { name: "Marcas y modelos" });
  await expect(adminList).toBeVisible({ timeout: 20000 });
  await adminList.getByLabel("Buscar marca o modelo").fill(`Marca ${run}`);
  await adminList.getByRole("button", { name: `Marca ${run}`, exact: true }).click();
  await expect(adminList.getByLabel(`Nombre del modelo Air ${run}`)).toHaveValue(`Air ${run}`);
});
