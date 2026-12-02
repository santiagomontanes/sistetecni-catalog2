import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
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
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByText("0 pieza(s) · sin herramientas de prueba")).toBeVisible();
  await page.getByRole("button", { name: "Computadores" }).click();
  await page.getByLabel("Código STU, serial o modelo").fill(pcCode);
  await page.getByRole("button", { name: "Buscar" }).click();
  const row = page.getByRole("row").filter({ hasText: pcCode });
  await expect(row).toContainText("RAM 4 GB DDR4"); await expect(row).toContainText("Diagnóstico en proceso");
});

test("plan por lote: objetivo, equipos, faltantes por RAM soldada y solicitud de compra", async ({ page }) => {
  await login(page);
  await page.goto(`${appUrl}/admin/fase2`);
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
  await page.getByRole("button", { name: "Aprobar", exact: true }).click();
  await expect(page.getByText(/Aprobar no crea inventario/)).toBeVisible();
  await page.screenshot({ path: "test-results/fase2-plan.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
