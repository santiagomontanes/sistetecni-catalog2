import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
// Fixture ESM exclusivamente local, sin credenciales ni entornos remotos.
import { appUrl, baseUrl, anonKey, serviceKey, testPassword } from "../../scripts/operational/browser-env.mjs";

// FASE 2 en navegador real: diagnóstico en la ficha del Taller con herramienta de prueba, avería con alerta,
// correctivo verificado, panel, localizador y plan por lote con faltantes y solicitud de compra.
const email = `fase2-${randomUUID()}@local.invalid`;
let token: string;
const run = randomUUID().slice(0, 6).toUpperCase();
async function json(path: string, method: string, body?: unknown, access = serviceKey) {
  const r = await fetch(`${baseUrl}${path}`, { method, headers: { apikey: anonKey, Authorization: `Bearer ${access}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json(); if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(data)}`); return data;
}
const rpc = (fn: string, args: unknown) => json(`/rest/v1/rpc/${fn}`, "POST", args, token);
const command = (action: string, payload: unknown) => rpc("erp_workshop_command", { p_action: action, p_payload: payload, p_key: randomUUID() });
const f2 = (action: string, payload: unknown) => rpc("erp_fase2_command", { p_action: action, p_payload: payload, p_key: randomUUID() });
const snap = (components: unknown[]) => ({ brand: "Lenovo", model: `E2E-${run}`, physical: "good", powersOn: "yes", video: "yes", screenType: "standard", chargerReceived: "yes", components });
async function login(page: Page) {
  await page.goto(`${appUrl}/admin/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(testPassword);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30000 });
}

let shelf: string, pc: string, pcCode: string, toolCode: string, lot: { id: string; lotNumber: string };
test.beforeAll(async () => {
  if (!/^http:\/\/127\.0\.0\.1:/.test(baseUrl) || !/^http:\/\/127\.0\.0\.1:/.test(appUrl)) throw new Error("Solo servicios loopback sintéticos");
  const user = await json("/auth/v1/admin/users", "POST", { email, password: testPassword, email_confirm: true });
  await json("/rest/v1/profiles", "POST", { id: user.id, email, is_admin: true, erp_role: "admin", active: true, display_name: "Fase 2 E2E" });
  token = (await json("/auth/v1/token?grant_type=password", "POST", { email, password: testPassword }, anonKey)).access_token;
  await command("configure", { enabled: true });
  shelf = (await command("location", { code: `F2E-${run}`, name: `Piso F2 ${run}` })).id;
  lot = await rpc("erp_auction_lot_create", { p_payload: { supplier: `Lote F2 ${run}`, purchasedOn: "2026-12-01", machines: 2, totalPriceCop: "400000" }, p_key: randomUUID() });
  const labels = (await command("qr_batch", { count: 2 })).labels.map((l: { code: string }) => l.code);
  const ram = { kind: "ram", capacityGb: 4, generation: "DDR4", formFactor: "SO-DIMM", installation: "soldered" };
  const disk = { kind: "storage", capacityGb: 256, technology: "SSD", interface: "SATA", installation: "removable" };
  pc = (await command("receive", { qrCode: labels[0], locationId: shelf, condition: "good", costCop: "200000", lotId: lot.id, snapshot: snap([ram, disk]) })).unitId; pcCode = labels[0];
  await command("receive", { qrCode: labels[1], locationId: shelf, condition: "good", costCop: "200000", lotId: lot.id, snapshot: snap([ram, disk]) });
  const tool = await command("component_receive", { kind: "ram", locationId: shelf, costCop: "40000", componentCondition: "functional", snapshot: { kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM" } });
  toolCode = tool.unitCode; await f2("tool_mark", { componentId: tool.unitId, reason: "Herramienta E2E" });
});

test("diagnóstico en el Taller: herramienta de prueba, avería con alerta y correctivo verificado", async ({ page }) => {
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${pc}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByRole("button", { name: "Iniciar diagnóstico", exact: true }).click();
  await expect(page.getByText(/Responsable: Fase 2 E2E/)).toBeVisible();
  await page.getByRole("group", { name: "Encendido" }).getByRole("button", { name: "Sí enciende" }).click();
  await expect(page.getByRole("group", { name: "Encendido" }).getByRole("button", { name: "Sí enciende" })).toHaveAttribute("aria-pressed", "true");
  await page.getByText(/Herramientas de prueba y piezas propias/).click();
  await page.getByLabel("Herramienta de prueba").selectOption({ label: `${toolCode} · RAM DDR4 8 GB` });
  await page.getByRole("button", { name: "Instalar herramienta" }).click();
  await expect(page.getByText(/herramienta\(s\) de prueba instalada\(s\) en este equipo/)).toBeVisible();
  // Prueba con falla → formulario de avería precargado.
  await page.getByRole("group", { name: "Resultado de Teclado", exact: true }).getByRole("button", { name: "Falla" }).click();
  await expect(page.getByLabel("Descripción de la avería")).toHaveValue(/Teclado/);
  await page.getByLabel("Descripción de la avería").fill("Teclado: no responde la tecla Enter");
  await page.getByRole("button", { name: "Reportar avería" }).click();
  await expect(page.getByLabel("Alertas del equipo").or(page.getByRole("alert").filter({ hasText: "avería(s) activa(s)" })).first()).toBeVisible();
  // No se aprueba con herramientas puestas.
  await page.getByRole("button", { name: "Aprobar diagnóstico" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /herramientas de prueba o piezas propias/ })).toBeVisible();
  await page.getByRole("button", { name: "Devolver", exact: true }).click();
  await expect(page.getByText(/Herramienta devuelta/)).toBeVisible();
  // Correctivo y verificación.
  await page.getByText("Sé solucionarla: registrar correctivo").click();
  await page.getByPlaceholder("Causa identificada").fill("Suciedad bajo la tecla");
  await page.getByPlaceholder("Procedimiento realizado").fill("Limpieza de contactos");
  await page.getByRole("button", { name: "Registrar correctivo" }).click();
  await expect(page.getByText("Pendiente de verificación").first()).toBeVisible();
  await page.getByPlaceholder("Resultado de la nueva prueba").fill("Teclado probado completo");
  await page.getByRole("button", { name: "Verificada: funciona" }).click();
  await expect(page.getByText("Avería solucionada y verificada.")).toBeVisible();
  await page.screenshot({ path: "test-results/fase2-taller.png", fullPage: true });
  // La verificación final y el cierre viven en el paso 4; con el diagnóstico inicial abierto, el paso 4 lo indica.
  await expect(page.getByRole("button", { name: "Iniciar verificación final" })).toHaveCount(0);
  await page.getByRole("tab", { name: /Configuración final/ }).click();
  await expect(page.getByText(/Hay un diagnóstico inicial abierto/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Terminar configuración final" })).toBeVisible();
  await expect(page.getByText("Componentes instalados y repuestos")).toBeVisible();
  await page.getByRole("button", { name: "Ir al paso 2" }).click();
  await expect(page.getByRole("tab", { name: /Diagnóstico/ })).toHaveAttribute("aria-selected", "true");
  // En pantalla de celular la pestaña no se desborda.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: "test-results/fase2-taller-celular.png", fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  // La herramienta quedó libre y no aparece como pieza disponible.
  await page.goto(`${appUrl}/admin/fase2`);
  await page.getByRole("tab", { name: "Herramientas de prueba" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: toolCode }).getByText(/Disponible/)).toBeVisible();
  await page.getByRole("tab", { name: "Buscar equipos y piezas" }).click();
  await page.getByRole("button", { name: "Piezas del inventario" }).click();
  await page.getByLabel("Código o característica").fill(toolCode);
  await page.locator("form").filter({ has: page.getByLabel("Código o característica") }).getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText("0 pieza(s) · sin herramientas de prueba")).toBeVisible();
  await page.getByRole("button", { name: "Computadores" }).click();
  await page.getByLabel("Código STU, serial o modelo").fill(pcCode);
  await page.locator("form").filter({ has: page.getByLabel("Código STU, serial o modelo") }).getByRole("button", { name: "Buscar" }).click();
  const row = page.getByRole("row").filter({ hasText: pcCode });
  await expect(row).toContainText("RAM 4 GB DDR4"); await expect(row).toContainText("Diagnóstico en proceso");
});

test("plan por lote: objetivo, equipos, faltantes por RAM soldada y solicitud de compra", async ({ page }) => {
  await login(page);
  // Un solo sistema: la dirección antigua lleva al Taller, paso 2, y el menú ya no tiene «Fase 2» aparte.
  await page.goto(`${appUrl}/admin/fase2`);
  await expect(page).toHaveURL(/\/admin\/taller\?paso=2/);
  await expect(page.getByRole("tab", { name: /Diagnóstico/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: /Fase 2/ })).toHaveCount(0);
  // Panel: cada equipo pendiente muestra su resumen (marca, CPU, RAM y disco) junto al código.
  const pending = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Equipos en FASE 2/ }) });
  await expect(pending.getByRole("listitem").first()).toContainText(/RAM \d+ GB|Sin RAM/);
  await page.screenshot({ path: "test-results/taller-panel-resumen.png", fullPage: true });
  await page.getByRole("tab", { name: "Planificación y compras" }).click();
  await page.getByPlaceholder("Nombre (ej.: Lote 12 · diciembre)").fill(`Plan ${run}`);
  const lotOption = await page.getByLabel("Lote del plan").locator("option", { hasText: lot.lotNumber }).getAttribute("value");
  await page.getByLabel("Lote del plan").selectOption(lotOption!);
  await page.getByRole("button", { name: "Crear plan" }).click();
  await expect(page.getByRole("heading", { name: `Plan ${run}` })).toBeVisible({ timeout: 30000 });
  await page.getByPlaceholder("Nombre (ej.: 8 GB + SSD 256)").fill("8 GB + SSD 256");
  await page.getByPlaceholder("RAM total GB").fill("8"); await page.getByPlaceholder("Disco GB").fill("256");
  await page.getByRole("button", { name: "Agregar", exact: true }).click();
  await expect(page.getByText("Configuración agregada.")).toBeVisible();
  const section = page.locator("section").filter({ hasText: "Equipos del lote sin configuración" });
  for (const box of await section.getByRole("checkbox").all()) await box.check();
  await page.getByRole("button", { name: "Asignar seleccionados" }).click();
  await expect(page.getByText(/equipo\(s\) asignado\(s\)/)).toBeVisible();
  const needRow = page.getByRole("row").filter({ hasText: "RAM DDR4 SODIMM 4 GB" });
  await expect(needRow.first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "RAM DDR4 SODIMM 8 GB" })).toHaveCount(0);
  await page.getByRole("button", { name: "Crear solicitud de compra con los faltantes" }).click();
  await expect(page.getByText(/SOL-\d{6}/)).toBeVisible();
  await page.getByRole("button", { name: "Enviar a aprobación" }).click();
  await expect(page.getByText("Pendiente de aprobación")).toBeVisible();
  // Sin ficha técnica la compatibilidad no está verificada: aprobar exige aceptarlo explícitamente con motivo.
  await expect(page.getByText(/compatibilidad sin verificar/).first()).toBeVisible();
  await page.getByRole("button", { name: "Aprobar", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: /compatibilidad sin verificar/ }).last()).toBeVisible();
  page.once("dialog", d => void d.accept("Modelos conocidos, se verifica al recibir"));
  await page.getByRole("button", { name: "Aprobar sin verificar (con motivo)" }).click();
  await expect(page.getByText(/Aprobada con compatibilidad sin verificar/)).toBeVisible();
  await page.screenshot({ path: "test-results/fase2-plan.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("ficha técnica con ranuras y foto opcional de una avería", async ({ page }) => {
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${pc}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByText(/Ficha técnica: ranuras de RAM/).click();
  await page.getByLabel("Tecnología de RAM compatible").selectOption("DDR4");
  await page.getByLabel("Ranuras extraíbles").fill("1");
  await page.getByLabel("Verificación de RAM").selectOption("verified");
  await page.getByRole("button", { name: "Agregar conexión" }).click();
  await page.getByLabel("Conexión 1", { exact: true }).selectOption("sata25");
  await page.getByLabel("Variante del modelo").fill(`i5 ${run}`);
  await page.getByRole("button", { name: "Guardar y compartir como referencia del modelo" }).click();
  await expect(page.getByText("Ficha guardada y compartida como referencia del modelo.")).toBeVisible();
  await expect(page.getByText(/disponibles 1/)).toBeVisible();
  // Foto opcional en la avería ya solucionada: se guarda comprimida en el almacenamiento privado.
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } } }).png().toBuffer();
  await page.getByLabel("Foto de la avería (opcional)").first().setInputFiles({ name: "averia.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Foto guardada.").first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByAltText("Evidencia").first()).toBeVisible();
  // La variante se conserva al recargar (antes el campo volvía vacío).
  await page.reload();
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByText(/Ficha técnica: ranuras de RAM/).click();
  await expect(page.getByLabel("Variante del modelo")).toHaveValue(`i5 ${run}`);
  // El administrador retira la referencia desde Ajustes, con motivo.
  await page.goto(`${appUrl}/admin/taller?paso=2&vista=ajustes`);
  const refs = page.getByRole("region", { name: "Referencias de ficha técnica por modelo" });
  const row = refs.getByRole("listitem").filter({ hasText: `i5 ${run}`.toLowerCase() });
  await expect(row).toBeVisible();
  page.once("dialog", d => void d.accept("Variante equivocada"));
  await row.getByRole("button", { name: "Retirar referencia" }).click();
  await expect(page.getByText(/retirada\./)).toBeVisible();
  await expect(row).toHaveCount(0);
  await refs.getByLabel("Mostrar también las retiradas").check();
  await expect(row.getByText(/Variante equivocada/)).toBeVisible();
  await page.screenshot({ path: "test-results/fase2-referencias.png", fullPage: true });
});

test("necesidades automáticas en Planificación y compras", async ({ page }) => {
  await login(page);
  await page.goto(`${appUrl}/admin/taller?paso=2&vista=planes`);
  const auto = page.getByRole("region", { name: "Necesidades automáticas" });
  await expect(auto.getByText("Piezas que faltan según la configuración final de cada equipo")).toBeVisible();
  await expect(auto.getByText(/Calculando/)).toHaveCount(0, { timeout: 20000 });
  await expect(page.getByText("Nuevo plan de configuración")).toBeVisible();
  // Un equipo con pantalla por cambiar y sin pantallas en bodega → se crea la solicitud de compra desde aquí.
  const [label] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  const unit = (await command("receive", { qrCode: label, locationId: shelf, condition: "good", costCop: "100000", snapshot: { ...snap([]), model: `NEED-${run}` } })).unitId;
  await rpc("erp_swap_command", { p_action: "swap_add", p_payload: { unitId: unit, kind: "screen" }, p_key: randomUUID() });
  await page.reload();
  await expect(auto.getByText(/Calculando/)).toHaveCount(0, { timeout: 20000 });
  await expect(auto.getByRole("row").filter({ hasText: `Pantalla Lenovo NEED-${run}` })).toBeVisible();
  await auto.getByRole("button", { name: "Crear solicitud de compra con lo que falta comprar" }).click();
  await expect(page.getByText(/Solicitud de compra creada en borrador/)).toBeVisible();
  await expect(auto.getByRole("listitem").filter({ hasText: `Pantalla Lenovo NEED-${run}` }).first()).toBeVisible();
});

test("Productos: la configuración final del producto se edita también desde Productos", async ({ page }) => {
  const [product] = await json("/rest/v1/products", "POST", { title: `Producto cfg ${run}`, price: 1000000, erp_stock_enabled: true });
  await login(page);
  await page.goto(`${appUrl}/admin/productos`);
  await page.getByRole("row").filter({ hasText: `Producto cfg ${run}` }).getByRole("button", { name: "Editar" }).click();
  const editor = page.getByRole("group", { name: "Configuración final del producto" });
  await expect(editor).toBeVisible();
  await editor.getByLabel("Producto: RAM física GB").fill("16");
  await editor.getByRole("button", { name: "Guardar configuración final del producto" }).click();
  await expect(editor.getByText(/Configuración final del producto guardada/)).toBeVisible();
  const cfg = await rpc("erp_product_target", { p_product: product.id });
  expect(cfg.config.ramPhysicalGb).toBe(16);
});

test("rentabilidad: costo actualizado congelado al vender y utilidad después de costos directos", async ({ page }) => {
  const product = (await json("/rest/v1/products", "POST", { title: `Equipo F2 rentabilidad ${run}`, price: 500000, erp_stock_enabled: true }, token))[0];
  const unit = (await json("/rest/v1/product_units", "POST", { product_id: product.id, unit_code: `RENT-${run}`, status: "available", acquisition_cost_cop: 200000 }, token))[0];
  const sale = await rpc("erp_create_sale_with_units", { p_customer_id: null, p_customer_name: "Cliente FICTICIO", p_customer_document: "00001", p_customer_phone: "3000000000", p_customer_email: null,
    p_items: [{ itemType: "catalog", productId: product.id, productUnitId: unit.id, unitPriceCop: 500000, quantity: 1 }], p_discount_cop: 0, p_payment_method: "transferencia", p_payment_status: "pagado",
    p_warranty_months: 6, p_notes: "Prueba F2", p_idempotency_key: randomUUID() });
  await login(page);
  await page.goto(`${appUrl}/admin/rentabilidad`);
  const card = page.locator("article").filter({ hasText: "Cliente FICTICIO" }).filter({ hasText: "costo actualizado congelado al vender" }).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card).toContainText("entrega personal");
  await expect(card.getByText("Utilidad después de costos directos", { exact: true })).toBeVisible();
  await expect(card).toContainText("Definitiva");
  await expect(card).toContainText("300.000");
  await expect(page.getByText(/Utilidad neta/)).toHaveCount(0);
  void sale;
});

test("pieza de cambio: pantalla mala no impide aprobar y se instala al llegar en el paso 5", async ({ page }) => {
  const [label] = (await command("qr_batch", { count: 1 })).labels.map((l: { code: string }) => l.code);
  const unit = (await command("receive", { qrCode: label, locationId: shelf, condition: "good", costCop: "200000", snapshot: snap([{ kind: "ram", capacityGb: 8, generation: "DDR4", formFactor: "SO-DIMM", installation: "soldered" }]) })).unitId;
  const req: { code: string }[] = await json("/rest/v1/workshop_test_definitions?select=code&active=eq.true&required=eq.true&applies_to=cs.%7Blaptop%7D", "GET");
  const d = (await f2("diagnosis_start", { unitId: unit })).id;
  await f2("power", { diagnosisId: d, result: "yes" });
  await f2("results", { diagnosisId: d, results: req.map(r => ({ test: r.code, result: r.code === "screen" ? "failed" : "passed" })) });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${unit}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByRole("button", { name: /Es solo cambiar la pantalla: marcarla/ }).click();
  await expect(page.getByText("Pantalla marcada para cambiar")).toBeVisible();
  await expect(page.getByLabel("Piezas de cambio pendientes")).toContainText(`Pantalla para Lenovo E2E-${run}`);
  await page.getByRole("button", { name: "Aprobar diagnóstico" }).click();
  await expect(page.getByText("Diagnóstico aprobado.", { exact: true })).toBeVisible();
  await expect(page.getByText(/1 pieza\(s\) de cambio pendiente\(s\): no impiden el paso 4/)).toBeVisible();
  // Llega la pantalla: se registra como repuesto para ese modelo y se instala desde el paso 5, sin volver a técnico.
  const screen = await command("component_receive", { kind: "screen", locationId: shelf, costCop: "180000", componentCondition: "functional", snapshot: { kind: "screen", notes: "14 HD", forModel: `Lenovo E2E-${run}` } });
  await page.getByRole("tab", { name: /Diseño y acabado/ }).click();
  const panel = page.getByRole("region", { name: "Piezas de cambio" });
  await panel.getByLabel("Código de la pantalla que llegó").fill(screen.unitCode);
  await panel.getByRole("button", { name: "Instalar pieza" }).click();
  await expect(panel.getByText("Pantalla instalada en el equipo.")).toBeVisible();
  await expect(panel.getByText(/0 pendientes/)).toBeVisible();
  await panel.getByText(/Historial \(1\)/).click();
  await expect(panel.getByText(new RegExp(`instalada ${screen.unitCode} · \\$180\\.000`))).toBeVisible();
  const [comp] = await json(`/rest/v1/product_units?select=installed_in_unit_id&unit_code=eq.${screen.unitCode}`, "GET");
  expect(comp.installed_in_unit_id).toBe(unit);
});
