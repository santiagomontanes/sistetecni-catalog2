import { readFileSync } from "node:fs";
import { completeReception } from "./helpers";
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
// Fixture ESM exclusivamente local, sin credenciales ni entornos remotos.
import { appUrl, baseUrl, anonKey, serviceKey, testPassword } from "../../scripts/operational/browser-env.mjs";

const email = `workshop-${randomUUID()}@local.invalid`;
let token: string;
async function json(path: string, method: string, body: unknown, access = serviceKey) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { apikey: anonKey, Authorization: `Bearer ${access}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${JSON.stringify(data)}`);
  return data;
}
async function command(action: string, payload: unknown) { return json("/rest/v1/rpc/erp_workshop_command", "POST", { p_action: action, p_payload: payload, p_key: randomUUID() }, token); }
async function login(page: Page) {
  await page.goto(`${appUrl}/admin/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(testPassword);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30000 });
  await page.goto(`${appUrl}/admin/taller`);
  await expect(page.getByRole("heading", { name: "Taller operativo", exact: true })).toBeVisible();
}
test.beforeAll(async () => {
  if (!/^http:\/\/127\.0\.0\.1:/.test(baseUrl) || !/^http:\/\/127\.0\.0\.1:/.test(appUrl)) throw new Error("E2E taller admite únicamente servicios loopback sintéticos");
  const user = await json("/auth/v1/admin/users", "POST", { email, password: testPassword, email_confirm: true });
  await json("/rest/v1/profiles", "POST", { id: user.id, email, is_admin: true, erp_role: "admin", active: true });
  const session = await json("/auth/v1/token?grant_type=password", "POST", { email, password: testPassword }, anonKey);
  token = session.access_token;
  await command("configure", { enabled: true });
});

test("QR impreso, recepción 2GB, vínculo de dos pestañas, traslado y evidencia original", async ({ page, browser }) => {
  test.setTimeout(120000);
  const destination=await command("location",{code:`DEST-${randomUUID().slice(0,6).toUpperCase()}`,name:"Destino sintético móvil"});
  await login(page);
  await page.getByText("Preparar taller: etiquetas QR y ubicaciones", { exact: true }).click();
  // Ubicación y sub-posición libres: «Mueble X» con «Estante 1» dentro, sin códigos a la vista.
  const furniture = `Mueble ${randomUUID().slice(0, 4).toUpperCase()}`;
  const placeLabel = `${furniture} › Estante 1`;
  await page.getByLabel("Ubicación", { exact: true }).fill(furniture);
  await page.getByLabel(/Sub-posición/).fill("Estante 1");
  await expect(page.getByText(`Se creará «${furniture}» y dentro «Estante 1».`)).toBeVisible();
  await page.getByRole("button", { name: "Guardar ubicación", exact: true }).click();
  await expect(page.locator("option").filter({ hasText: placeLabel }).first()).toBeAttached();
  await expect(page.locator("option").filter({ hasText: /^Mueble [A-F0-9]{4}$/ }).first()).toBeAttached();
  // Segunda sub-posición en la misma ubicación existente: no la duplica.
  await page.getByLabel("Ubicación", { exact: true }).fill(furniture);
  await page.getByLabel(/Sub-posición/).fill("Estante 2");
  await expect(page.getByText(`Se agregará «Estante 2» dentro de «${furniture}».`)).toBeVisible();
  await page.getByRole("button", { name: "Guardar ubicación", exact: true }).click();
  await expect(page.locator("option").filter({ hasText: `${furniture} › Estante 2` }).first()).toBeAttached();
  await page.getByLabel("Ubicación", { exact: true }).fill(furniture);
  await page.getByLabel(/Sub-posición/).fill("estante 1");
  await expect(page.getByText("Esa sub-posición ya existe.")).toBeVisible();
  await page.getByLabel("¿Cuántos equipos llegaron?").fill("1");
  await page.getByRole("button", { name: /Generar 1 QR y ver PDF/ }).click();
  const summary = page.locator("p").filter({ hasText: /STU-\d{6,} a STU-\d{6,}/ }).first();
  await expect(summary).toBeVisible();
  const qr = (await summary.innerText()).match(/STU-\d{6,}/)![0];
  expect(qr).toMatch(/^STU-\d{6,}$/);
  await expect(page.getByTitle("Vista previa de etiquetas")).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Descargar PDF" }).click()]);
  const pdfBytes = readFileSync((await download.path())!);
  expect(pdfBytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdfBytes.length).toBeGreaterThan(1500);
  await page.locator("summary").filter({ hasText: /Lotes anteriores \(/ }).click();
  await expect(page.getByRole("button", { name: "Reimprimir libres" }).first()).toBeEnabled();
  await page.getByText(/Celular y estación ·/).click();
  await page.getByRole("button", { name: "Generar código en computador" }).click();
  const pair = page.locator("details").filter({ hasText: "Inicia sesión con tu cuenta en ambos dispositivos" });
  await expect(pair.locator("strong")).toBeVisible();
  const pairingCode = await pair.locator("strong").innerText();
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await mobileContext.newPage();
  try {
    await login(mobile);
    await mobile.getByText(/Celular y estación ·/).click();
    await mobile.getByLabel("Código temporal").fill(pairingCode);
    await mobile.getByRole("button", { name: "Vincular este celular" }).click();
    await expect(mobile.getByText("Conectado · sincronizado", { exact: true })).toBeVisible({ timeout: 15000 });
    // El celular actúa como lector del computador: lo que lee/escribe el celular aparece en la pantalla del computador.
    await mobile.getByLabel("Código QR", { exact: true }).fill(qr);
    await mobile.getByRole("button", { name: "Abrir QR", exact: true }).click();
    await expect(page.getByRole("heading", { name: `Recepción · ${qr}` })).toBeVisible({ timeout: 20000 });
    await page.getByLabel("Código QR", { exact: true }).fill(qr);
    await page.getByRole("button", { name: "Abrir QR", exact: true }).click();
    const receipt = page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${qr}` }) });
    await expect(receipt).toBeVisible();
    await receipt.getByLabel("Marca", { exact: true }).fill("Marca sintética");
    await receipt.getByLabel("Modelo", { exact: true }).fill("Recepción E2E");
    await receipt.getByLabel(/^Ubicación física/).selectOption({ label: placeLabel });
    await receipt.getByRole("button", { name: "Agregar RAM", exact: true }).click();
    await receipt.getByLabel("Capacidad GB", { exact: true }).selectOption("2");
    await receipt.getByLabel("Generación RAM", { exact: true }).selectOption("DDR3");
    await completeReception(receipt);
    await receipt.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
    await expect(receipt.getByRole("alert")).toContainText("costo de adquisición");
    await expect(page).not.toHaveURL(/unit=/);
    await receipt.getByLabel(/^Costo de adquisición/).fill("150000");
    await completeReception(receipt);
    await receipt.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/taller\?unit=[a-f0-9-]+$/, { timeout: 30000 });
    const unitId = new URL(page.url()).searchParams.get("unit");
    await expect(mobile).toHaveURL(new RegExp(`unit=${unitId}`), { timeout: 20000 });
    await expect(page.getByText("RAM actual: 2 GB", { exact: true })).toBeVisible();
    await expect(mobile.getByText("RAM actual: 2 GB", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: /Recepción/ }).click();
    await mobile.getByRole("tab", { name: /Recepción/ }).click();
    const png=await mobile.screenshot();
    await mobile.getByLabel(/Tomar foto o seleccionar archivo/).setInputFiles({name:"evidencia-sintetica.png",mimeType:"image/png",buffer:png});
    await expect(mobile.getByText("Foto guardada en almacenamiento privado.",{exact:true})).toBeVisible();
    await expect(page.getByAltText("Evidencia interna de la unidad")).toBeVisible({timeout:25000});
    await page.getByLabel(/^Trasladar a/).selectOption(destination.id);
    await page.getByPlaceholder("Motivo del traslado").fill("Traslado sintético E2E");
    await page.getByRole("button",{name:"Guardar movimiento",exact:true}).click();
    await expect(page.locator('p[role="alert"]')).toHaveCount(0);
    await expect(async () => {
      if (!(await page.getByText("Instantánea original", { exact: false }).first().isVisible())) await page.getByText("Evidencia original y correcciones de recepción", { exact: true }).click();
      await expect(page.getByText("Instantánea original", { exact: false }).first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    const server = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: unitId }, token);
    expect(server.receipts[0].snapshot.components[0].capacityGb).toBe(2);
    expect(server.components.find((c: { installed_in_unit_id: string }) => c.installed_in_unit_id === unitId)).toBeTruthy();
    expect(server.unit.location_id).toBe(destination.id);
    expect(server.events.some((e:{event_type:string})=>e.event_type==="move")).toBe(true);
    // Una edición local no se reemplaza por la actualización del celular.
    const sourceId=server.locations.find((l:{name:string;parent_id:string|null})=>l.name==="Estante 1"&&server.locations.some((p:{id:string;name:string})=>p.id===l.parent_id&&p.name===furniture)).id;
    await page.getByLabel(/^Trasladar a/).selectOption(sourceId);
    await page.getByPlaceholder("Motivo del traslado").fill("Borrador local que debe conservarse");
    await mobile.waitForTimeout(6000);
    await mobile.getByLabel(/^Trasladar a/).selectOption(sourceId);
    await mobile.getByPlaceholder("Motivo del traslado").fill("Movimiento simultáneo desde celular");
    await mobile.getByRole("button",{name:"Guardar movimiento",exact:true}).click();
    await expect(page.getByText("Hay cambios de otra sesión. Guarde para detectar conflictos o recargue.",{exact:true})).toBeVisible({timeout:15000});
    await expect(page.getByPlaceholder("Motivo del traslado")).toHaveValue("Borrador local que debe conservarse");
    await page.getByRole("button",{name:"Guardar movimiento",exact:true}).click();
    await expect(page.locator('p[role="alert"]')).toContainText("Otra sesión modificó");
    page.once("dialog",dialog=>dialog.accept());await page.getByRole("button",{name:"Recargar ficha",exact:true}).click();
    await expect(page.getByPlaceholder("Motivo del traslado")).toHaveValue("");
    await page.getByRole("button", { name: "Revocar vínculo", exact: true }).click();
    await expect(pair.getByText("Vínculo revocado", { exact: true })).toBeVisible();
  } finally { await mobileContext.close(); }
});

test("reutiliza STU recibido y registra atributos completos de cargador suelto",async({page})=>{
 const location=await command("location",{code:`ATTR-${randomUUID().slice(0,7).toUpperCase()}`,name:"Atributos sintéticos"});
 const product=await json("/rest/v1/products","POST",{title:"TEST recepción compra existente",price:700000});
 const existing=await json("/rest/v1/rpc/erp_receive_product_unit","POST",{p_product_id:product[0].id,p_serial_number:null,p_acquisition_cost_cop:200000,p_battery_health_percent:null,p_storage_health_percent:null,p_spec_overrides:{},p_notes:"Unidad sintética existente"},token);
 const labels=await command("qr_batch",{count:1});await login(page);
 await page.getByLabel("Código QR",{exact:true}).fill(labels.labels[0].code);await page.getByRole("button",{name:"Abrir QR",exact:true}).click();
 await page.getByLabel("STU de unidad ya recibida en Compras (opcional)",{exact:true}).fill(existing[0].unit_code);
 await page.getByLabel(/^Ubicación física/).selectOption(location.id);
 await completeReception(page.locator("form").filter({ has: page.getByRole("button", { name: "Registrar y asignar QR", exact: true }) }));
 await page.getByRole("button",{name:"Registrar y asignar QR",exact:true}).click();
 await expect(page).toHaveURL(new RegExp(`unit=${existing[0].unit_id}`));
 await page.getByRole("tab",{name: /Diagnóstico/}).click();
 await page.getByRole("tab",{name: /Recepción/}).click();
 await page.getByText("Registrar repuesto suelto",{exact:true}).click();
 await page.getByLabel("Tipo repuesto").selectOption("charger");
 const connector="TEST-"+randomUUID().slice(0,8);await page.getByPlaceholder("Conector",{exact:true}).fill(connector);
 await page.getByLabel("Voltaje V del cargador").selectOption("19.5");
 await page.getByLabel("Corriente A del cargador").selectOption("3.42");
 await page.getByLabel("Potencia W del cargador").selectOption("65");
 await page.getByLabel("Ubicación repuesto").selectOption(location.id);
 await page.getByRole("button",{name:"Registrar repuesto",exact:true}).click();
 await expect.poll(async()=>{const result=await json("/rest/v1/rpc/erp_workshop_components","POST",{p_query:connector,p_offset:0},token);return result.items.some((c:{component_attributes:{voltage:number;current:number;watts:number}})=>c.component_attributes.voltage===19.5&&c.component_attributes.current===3.42&&c.component_attributes.watts===65);}).toBe(true);
 const server=await json("/rest/v1/rpc/erp_workshop_read","POST",{p_unit_id:existing[0].unit_id},token);
 expect(server.unit.acquisition_cost_cop).toBe(200000);expect(server.receipts[0].snapshot.unitCode).toBe(existing[0].unit_code);
 
});

test("recepción persistida: controles incompletos impiden disponibilidad y retiro es idempotente", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco técnico E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [{ kind: "ram", capacityGb: 1 }] } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  await expect(page.getByText("RAM actual: 1 GB", { exact: true })).toBeVisible();
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByLabel("Fase de trabajo").selectOption("ready");
  await page.getByRole("button", { name: "Cambiar fase", exact: true }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Asocie primero el producto");
  // Las piezas definitivas se instalan y retiran en el paso 4 · Configuración final.
  await page.getByRole("tab", { name: /Configuración final/ }).click();
  const remove = page.locator("form").filter({ has: page.getByRole("button", { name: "Retirar", exact: true }) });
  await remove.getByLabel("Destino componente").selectOption(location.id);
  await remove.getByLabel("Estado componente retirado").selectOption("functional");
  await remove.getByPlaceholder("Motivo de retiro").fill("Sustitución de prueba E2E");
  await remove.getByRole("button", { name: "Retirar", exact: true }).click();
  await expect(page.getByText("RAM actual: 0 GB", { exact: true })).toBeVisible();
  const server = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token);
  expect(server.receipts[0].snapshot.components[0].capacityGb).toBe(1);
  expect(server.events.filter((e: { event_type: string }) => e.event_type === "component_move")).toHaveLength(1);
});

test("el administrador corrige una recepción mal hecha con motivo y queda el historial", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco corrección E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", costCop: "100000", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", brand: "MarcaMala", components: [{ kind: "ram", capacityGb: 1 }] } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  page.on("dialog", dialog => dialog.accept());
  await page.getByText("Evidencia original y correcciones de recepción").click();
  await page.getByText("Corregir datos de la recepción (solo administrador)").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Guardar corrección", exact: true }) });
  await form.getByLabel("Costo de adquisición COP").fill("250000");
  await form.getByLabel("Marca", { exact: true }).fill("MarcaBuena");
  await form.getByLabel(/^Motivo de la corrección/).fill("Se digitó mal al recibir");
  await form.getByRole("button", { name: "Guardar corrección", exact: true }).click();
  await expect.poll(async () => (await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token)).unit.acquisition_cost_cop).toBe(250000);
  const server = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token);
  expect(server.receipts.at(-1).snapshot.brand).toBe("MarcaBuena");
  const event = server.events.find((e: { event_type: string }) => e.event_type === "correct_unit");
  expect(event.reason).toBe("Se digitó mal al recibir");
  expect(event.before_data.acquisition_cost_cop).toBe(100000);
});

test("costo pendiente: escribir el costo quita la marca sola, acepta puntos y avisa el resultado", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco costo pendiente E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", costPending: true, snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", brand: "MarcaPendiente", components: [{ kind: "ram", capacityGb: 4 }] } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  page.on("dialog", dialog => dialog.accept());
  await page.getByText("Evidencia original y correcciones de recepción").click();
  await page.getByText("Corregir datos de la recepción (solo administrador)").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Guardar corrección", exact: true }) });
  const pending = form.getByLabel("Costo pendiente (aún no se conoce)");
  await expect(pending).toBeChecked();
  // Sin cambios: lo dice en vez de no hacer nada.
  await form.getByLabel(/^Motivo de la corrección/).fill("Costo conocido al cerrar el lote");
  await form.getByRole("button", { name: "Guardar corrección", exact: true }).click();
  await expect(form.getByText(/No hay cambios para guardar/)).toBeVisible();
  await form.getByLabel("Costo de adquisición COP").fill("180.000");
  await expect(pending).not.toBeChecked();
  await form.getByRole("button", { name: "Guardar corrección", exact: true }).click();
  await expect(page.getByText("Corrección guardada.")).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => (await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token)).unit.acquisition_cost_cop).toBe(180000);
});

test("arreglo adicional en la revisión: se agrega con nombre y valor, suma al costo y el administrador lo anula", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco arreglo E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", costCop: "100000", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  page.on("dialog", dialog => dialog.type() === "prompt" ? dialog.accept("Se cargó por error") : dialog.accept());
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  const extra = page.locator("details").filter({ hasText: "Arreglo adicional" }).first();
  await extra.getByLabel("Nombre del arreglo").fill("Soldadura de bisagra");
  await extra.getByLabel("Valor COP").fill("35000");
  await extra.getByRole("button", { name: "Agregar", exact: true }).click();
  await expect(extra.getByText("Soldadura de bisagra")).toBeVisible();
  await expect(extra.getByText(/Total sumado al costo/)).toContainText("35.000");
  await extra.getByRole("button", { name: "Anular", exact: true }).click();
  await expect(extra.getByText("anulado")).toBeVisible();
  const rows = await json(`/rest/v1/cost_entries?product_unit_id=eq.${received.unitId}&select=entry_kind,amount_cop&order=created_at`, "GET", undefined, token);
  expect(rows.map((r: { amount_cop: number }) => r.amount_cop)).toEqual([35000, -35000]);
});

test("reparación: se envía con motivo, el equipo queda en reparación y vuelve a preparación técnica", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco reparación E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", costCop: "100000", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  await page.getByRole("tab", { name: /Reparación/ }).click();
  await page.getByLabel(/¿Qué hay que arreglar\?/).fill("Pantalla rota");
  await page.getByRole("button", { name: "Enviar a reparación", exact: true }).click();
  await expect(page.getByText("Este equipo está en reparación.")).toBeVisible();
  await page.getByLabel(/¿Qué se hizo\?/).fill("Se cambió la pantalla");
  await page.getByRole("button", { name: "Volver de reparación", exact: true }).click();
  await expect(page.getByRole("button", { name: "Enviar a reparación", exact: true })).toBeVisible();
  const server = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token);
  expect(server.unit.workshop_phase).toBe("technical");
  expect(server.events.filter((e: { event_type: string }) => e.event_type.startsWith("repair_"))).toHaveLength(2);
});

test("regresión ERP: inventario y rentabilidad admiten unidad sin producto comercial", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `REG-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Recepción desconocida E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "fair", costCop: "250000", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } });
  await login(page);
  await page.goto(`${appUrl}/admin/inventario`);
  await expect(page.getByText("Sin producto comercial asociado", { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(received.unitCode, { exact: true }).first()).toBeVisible();
  await page.goto(`${appUrl}/admin/rentabilidad/unidad/${received.unitId}`);
  await expect(page.getByRole("heading", { name: received.unitCode, exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByText("Unidad no encontrada.", { exact: true })).toHaveCount(0);
});

test("Fase 3: sin unidad pide el STU y un producto nuevo se crea sin imágenes y queda seleccionado", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `F3-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Fase 3 E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [{ kind: "ram", capacityGb: 1 }] } });
  await login(page);
  await page.getByRole("tab", { name: /Diseño y acabado/ }).click();
  await page.getByLabel("STU de la unidad", { exact: true }).fill(received.unitCode);
  await page.getByRole("button", { name: "Abrir unidad", exact: true }).click();
  await expect(page.getByText("Unidad:", { exact: false }).first()).toBeVisible({ timeout: 20000 });
  const model = `Modelo ${randomUUID().slice(0, 6)}`;
  await page.getByText(/¿No está registrado\? Crear producto/).click();
  await page.getByLabel("Marca del producto nuevo", { exact: true }).fill("MarcaE2E");
  await page.getByLabel("Modelo del producto nuevo", { exact: true }).fill(model);
  await page.getByRole("button", { name: "Crear producto y seleccionarlo", exact: true }).click();
  await expect(page.getByText(/Las imágenes quedan pendientes/).first()).toBeVisible({ timeout: 20000 });
  const row = await json(`/rest/v1/products?title=eq.${encodeURIComponent(`MarcaE2E ${model}`)}&select=id,visible_web,images`, "GET", undefined, token);
  expect(row).toHaveLength(1);
  expect(row[0].visible_web).toBe(false);
  expect(row[0].images).toEqual([]);
});

test("Fase 2: copiar CPU y pantalla de un equipo igual y aplicarla a otros STU", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `CP-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Copia configuración E2E" });
  const snapshot = { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [{ kind: "ram", capacityGb: 1 }] };
  const batch = await command("qr_batch", { count: 3 });
  const [a, b, c] = await Promise.all(batch.labels.map((l: { code: string }) => command("receive", { qrCode: l.code, locationId: location.id, condition: "good", snapshot })));
  const cpu = `CPU E2E ${randomUUID().slice(0, 5)}`;
  const base = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: a.unitId }, token);
  await command("configuration", { unitId: a.unitId, version: base.unit.row_version, configuration: { cpu, screen: '14" LED FHD táctil' }, reason: "Base para copiar E2E" });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${b.unitId}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  await page.getByText("Datos comerciales del equipo: CPU y pantalla", { exact: true }).click();
  await page.getByLabel("Copiar de otro equipo", { exact: true }).selectOption({ label: `${a.unitCode} · ${cpu}` });
  await expect(page.getByPlaceholder("CPU")).toHaveValue(cpu);
  await expect(page.getByLabel("Pantalla final", { exact: true })).toHaveValue('14" LED FHD');
  await expect(page.getByLabel("Pantalla táctil")).toBeChecked();
  // Cada tamaño ofrece también su variante FHD.
  for (const fhd of ['11.5" LED FHD', '14" LED Slim FHD', '15.6" Small FHD', '17" LED FHD']) await expect(page.getByLabel("Pantalla final", { exact: true }).getByRole("option", { name: fhd, exact: true })).toHaveCount(1);
  await page.getByPlaceholder("Motivo del cambio", { exact: true }).fill("Mismo modelo que el equipo base");
  await page.getByPlaceholder("STU-000127, STU-000128, STU-000129").fill(c.unitCode);
  page.once("dialog", d => d.accept());
  await page.getByRole("button", { name: "Aplicar a esos STU", exact: true }).click();
  await expect(page.getByText(/1 actualizado\(s\)/)).toBeVisible({ timeout: 20000 });
  await page.getByRole("button", { name: "Guardar datos comerciales", exact: true }).click();
  await expect(async () => {
    const sb = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: b.unitId }, token);
    const sc = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: c.unitId }, token);
    expect(sb.unit.spec_overrides.cpu).toBe(cpu);
    expect(sc.unit.spec_overrides.cpu).toBe(cpu);
    expect(sb.unit.spec_overrides.screen).toBe('14" LED FHD táctil');
    expect(sc.unit.spec_overrides.screen).toBe('14" LED FHD táctil');
  }).toPass({ timeout: 20000 });
});

test("Reimprimir etiquetas de unidades ya registradas: PDF con el mismo STU y rechazo de STU inexistentes", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `RP-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Reimpresión E2E" });
  const batch = await command("qr_batch", { count: 2 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } });
  await login(page);
  await page.getByText("Preparar taller: etiquetas QR y ubicaciones", { exact: true }).click();
  await page.locator("summary").filter({ hasText: "Reimprimir etiquetas (registradas o aún sin usar)" }).click();
  await page.getByLabel(/STU a reimprimir/).fill("STU-999999999");
  await page.getByRole("button", { name: "Ver PDF para reimprimir" }).click();
  await expect(page.getByText(/No existe ninguna etiqueta ni unidad vigente/)).toBeVisible();
  await page.getByLabel(/STU a reimprimir/).fill(received.unitCode.toLowerCase());
  await page.getByRole("button", { name: "Ver PDF para reimprimir" }).click();
  await expect(page.getByTitle("Vista previa de etiquetas")).toBeVisible();
  await expect(page.locator("p").filter({ hasText: new RegExp(`1 etiquetas · ${received.unitCode}`) }).first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Descargar PDF" }).click()]);
  expect(readFileSync((await download.path())!).subarray(0, 5).toString()).toBe("%PDF-");
  // Etiqueta generada pero nunca asignada: también se reimprime y sigue libre.
  const free = batch.labels[1].code;
  await page.getByLabel(/STU a reimprimir/).fill(free);
  await page.getByRole("button", { name: "Ver PDF para reimprimir" }).click();
  await expect(page.locator("p").filter({ hasText: new RegExp(`1 etiquetas · ${free}`) }).first()).toBeVisible();
});

test("Repuesto suelto: usa una etiqueta ya impresa, la deja asignada y enlaza a crear etiquetas RAM", async ({ page }) => {
  test.setTimeout(90000);
  const location = await command("location", { code: `RS-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Repuesto con etiqueta E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const label = batch.labels[0].code as string;
  await login(page);
  await page.getByText("Registrar repuesto suelto", { exact: true }).click();
  await page.getByRole("button", { name: "Crear etiquetas QR para memorias RAM" }).click();
  await expect(page.getByLabel("Tamaño de etiqueta")).toHaveValue("ram");
  await page.getByLabel("Etiqueta QR del repuesto").fill(label.replace("STU-", "").replace(/^0+/, ""));
  await page.getByLabel("Tipo repuesto").selectOption("ram");
  await page.getByLabel("Ubicación repuesto").selectOption(location.id);
  await page.getByRole("button", { name: "Registrar repuesto", exact: true }).click();
  await expect.poll(async () => {
    const r = await command("qr_void", { code: label, reason: "no debe poder anularse: ya está asignada" }).then(() => "voided", () => "assigned");
    return r;
  }, { timeout: 20000 }).toBe("assigned");
  await expect(page.getByText("Etiqueta no válida")).toHaveCount(0);
});

test("Repuesto suelto: 3 baterías iguales para un modelo en un solo registro", async ({ page }) => {
  test.setTimeout(90000);
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const location = await command("location", { code: `BT-${tag}`, name: "Baterías E2E" });
  const model = `Lenovo T440 ${tag}`;
  await login(page);
  await page.getByText("Registrar repuesto suelto", { exact: true }).click();
  // RAM y discos no van atados a un equipo: no piden «Para qué equipo».
  await page.getByLabel("Tipo repuesto").selectOption("ram");
  await expect(page.getByLabel("Para qué equipo (marca y modelo)")).toHaveCount(0);
  await page.getByLabel("Tipo repuesto").selectOption("storage");
  await expect(page.getByLabel("Para qué equipo (marca y modelo)")).toHaveCount(0);
  await page.getByLabel("Tipo repuesto").selectOption("battery");
  await page.getByLabel("Descripción de la pieza").fill("Batería original 6 celdas");
  await page.getByLabel("Para qué equipo (marca y modelo)").fill(model);
  await page.getByLabel("Cantidad de piezas iguales").fill("3");
  await page.getByLabel("Estado repuesto").selectOption("functional");
  await page.getByLabel("Ubicación repuesto").selectOption(location.id);
  await page.getByRole("button", { name: "Registrar repuesto", exact: true }).click();
  await expect(page.getByText(/Se registraron 3 piezas: STUB-\d+, STUB-\d+, STUB-\d+/)).toBeVisible({ timeout: 30000 });
  const res = await fetch(`${baseUrl}/rest/v1/product_units?select=unit_code,component_attributes&asset_kind=eq.battery&location_id=eq.${location.id}`, { headers: { apikey: anonKey, Authorization: `Bearer ${serviceKey}` } });
  const rows = await res.json() as { unit_code: string; component_attributes: { forModel?: string } }[];
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map(r => r.unit_code)).size).toBe(3);
  expect(rows.every(r => r.component_attributes.forModel === model)).toBe(true);
});

test("Hoja combinada: QR nuevos de equipos y de RAM más reimpresiones, todo en un solo PDF", async ({ page }) => {
  test.setTimeout(120000);
  const location = await command("location", { code: `HC-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Hoja combinada E2E" });
  const old = await command("qr_batch", { count: 3 });
  await command("receive", { qrCode: old.labels[0].code, locationId: location.id, condition: "good", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [] } });
  await login(page);
  await page.getByText("Preparar taller: etiquetas QR y ubicaciones", { exact: true }).click();
  await page.getByLabel("Cantidad, línea 1").fill("10");
  await page.getByLabel("Cantidad, línea 2").fill("10");
  await page.getByRole("button", { name: "Agregar línea" }).click();
  await page.getByLabel("Qué imprimir, línea 3").selectOption("reprint");
  await page.getByLabel("STU de la hoja, línea 3").fill(old.labels.map((l: { code: string }) => l.code).join(" "));
  await page.getByLabel("Tamaño, línea 3").selectOption("piece");
  await page.getByLabel("Texto, línea 3").fill("Disco");
  await page.getByRole("button", { name: /Generar hoja \(reserva 20 números nuevos\)/ }).click();
  await expect(page.getByText("23 etiquetas en total")).toBeVisible();
  await expect(page.getByText(/20 números nuevos reservados/)).toBeVisible();
  await expect(page.getByText(/Nuevas · STU-\d{6,} a STU-\d{6,}/)).toBeVisible();
  await expect(page.getByText(/Nuevas · STUM-\d{4} a STUM-\d{4}/)).toBeVisible();
  await expect(page.getByText(/Reimpresión · STU-\d{6,}/)).toBeVisible();
  await expect(page.getByTitle("Vista previa de la hoja combinada")).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Descargar PDF" }).last().click()]);
  const bytes = readFileSync((await download.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  // Una reimpresión con un STU inexistente se rechaza antes de reservar números nuevos.
  await page.getByLabel("STU de la hoja, línea 3").fill("STU-999999999");
  await page.getByRole("button", { name: /Generar hoja/ }).click();
  await expect(page.getByText(/No existe ninguna etiqueta ni unidad vigente/)).toBeVisible();
});

test("equipos iguales: el siguiente QR copia los datos del anterior y cada pieza recibe su código nuevo", async ({ page }) => {
  test.setTimeout(120000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco lote iguales" });
  const batch = await command("qr_batch", { count: 2 });
  const [first, second]: string[] = batch.labels.map((l: { code: string }) => l.code);
  const serials = [`S1-${randomUUID().slice(0, 8)}`, `S2-${randomUUID().slice(0, 8)}`];
  await login(page);
  await page.goto(`${appUrl}/admin/taller?qr=${first}`);
  const form = (code: string) => page.locator("form").filter({ has: page.getByRole("heading", { name: `Recepción · ${code}` }) });
  const one = form(first);
  await expect(one).toBeVisible({ timeout: 20000 });
  await expect(one.getByRole("status")).toHaveCount(0);
  await one.getByLabel("Marca", { exact: true }).fill("MarcaLote");
  await one.getByLabel("Modelo", { exact: true }).fill("ModeloLote");
  await one.getByLabel(/^Costo de adquisición/).fill("180000");
  await one.getByLabel(/^Ubicación física/).selectOption(location.id);
  await one.getByRole("button", { name: "Agregar RAM", exact: true }).click();
  await one.getByLabel("Capacidad GB", { exact: true }).selectOption("8");
  await one.getByLabel("Generación RAM", { exact: true }).selectOption("DDR4");
  await one.getByLabel("Serial (opcional)").fill(serials[0]);
  await completeReception(one);
  await one.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/taller\?unit=[a-f0-9-]+$/, { timeout: 30000 });
  await page.goto(`${appUrl}/admin/taller?qr=${second}`);
  const two = form(second);
  await expect(two).toBeVisible({ timeout: 20000 });
  await expect(two.getByRole("status")).toContainText(/copiados de STU-\d+/i);
  await expect(two.getByLabel("Marca", { exact: true })).toHaveValue("MarcaLote");
  await expect(two.getByLabel("Modelo", { exact: true })).toHaveValue("ModeloLote");
  await expect(two.getByLabel(/^Costo de adquisición/)).toHaveValue("180000");
  await expect(two.getByLabel("Serial (opcional)")).toHaveValue("");
  await expect(two.getByLabel("Capacidad GB", { exact: true })).toHaveValue("8");
  await expect(two.getByLabel("Generación RAM", { exact: true })).toHaveValue("DDR4");
  // Solo varía la capacidad: se ajusta en la unidad nueva sin tocar lo demás.
  await two.getByLabel("Capacidad GB", { exact: true }).selectOption("16");
  await two.getByLabel("Serial (opcional)").fill(serials[1]);
  await completeReception(two);
  await two.getByRole("button", { name: "Registrar y asignar QR", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/taller\?unit=[a-f0-9-]+$/, { timeout: 30000 });
  const unit = (code: string) => json(`/rest/v1/product_units?unit_code=eq.${code}&select=id,serial_number,acquisition_cost_cop`, "GET", undefined);
  const [a] = await unit(first); const [b] = await unit(second);
  expect([a.serial_number, b.serial_number]).toEqual(serials);
  expect(b.acquisition_cost_cop).toBe(180000);
  const parts = await json(`/rest/v1/product_units?installed_in_unit_id=in.(${a.id},${b.id})&select=unit_code,installed_in_unit_id&order=unit_code`, "GET", undefined);
  expect(parts).toHaveLength(2);
  expect(parts[0].unit_code).toMatch(/^STUM-\d{4}$/);
  expect(parts[1].unit_code).toMatch(/^STUM-\d{4}$/);
  expect(parts[0].unit_code).not.toBe(parts[1].unit_code);
  const partOf = (id: string) => parts.find((p: { installed_in_unit_id: string }) => p.installed_in_unit_id === id);
  const attrs = await json(`/rest/v1/product_units?unit_code=in.(${parts.map((p: { unit_code: string }) => p.unit_code).join(",")})&select=unit_code,component_attributes`, "GET", undefined);
  const capacity = (id: string) => attrs.find((x: { unit_code: string }) => x.unit_code === partOf(id).unit_code).component_attributes.capacityGb;
  expect([capacity(a.id), capacity(b.id)]).toEqual([8, 16]);
  expect(new Set(parts.map((p: { installed_in_unit_id: string }) => p.installed_in_unit_id)).size).toBe(2);
  // «Empezar en blanco» descarta la copia.
  const third = (await command("qr_batch", { count: 1 })).labels[0].code;
  await page.goto(`${appUrl}/admin/taller?qr=${third}`);
  const three = form(third);
  await expect(three.getByRole("status")).toBeVisible({ timeout: 20000 });
  await three.getByRole("button", { name: "Empezar en blanco" }).click();
  await expect(three.getByRole("status")).toHaveCount(0);
  await expect(three.getByLabel("Marca", { exact: true })).toHaveValue("");
});

test("Fase 2 anota los cambios y Reparación los resuelve: repuesto del inventario o por comprar con su código", async ({ page }) => {
  test.setTimeout(150000);
  const location = await command("location", { code: `E2E-${randomUUID().slice(0, 7).toUpperCase()}`, name: "Banco piezas E2E" });
  const batch = await command("qr_batch", { count: 1 });
  const received = await command("receive", { qrCode: batch.labels[0].code, locationId: location.id, condition: "good", costCop: "100000", snapshot: { physical: "unknown", screenType: "unknown", powersOn: "unchecked", video: "unchecked", chargerReceived: "unchecked", components: [{ kind: "ram", capacityGb: 2, generation: "DDR3" }, { kind: "battery", notes: "6 celdas vieja" }] } });
  const spare = await command("component_receive", { kind: "battery", locationId: location.id, costCop: "40000", componentCondition: "functional", snapshot: { kind: "battery", notes: "nueva 6 celdas" } });
  await login(page);
  await page.goto(`${appUrl}/admin/taller?unit=${received.unitId}`);
  await page.getByRole("tab", { name: /Diagnóstico/ }).click();
  const panel = page.locator("details").filter({ hasText: "Verificar las piezas de la recepción" }).first();
  await expect(panel).toBeVisible({ timeout: 20000 });
  const card = (name: string) => panel.locator("li").filter({ hasText: name }).first();
  // La memoria tiene otro dato real: se corrige.
  await expect(card("STUM-")).toContainText("Capacidad (GB): 2");
  await card("STUM-").getByRole("button", { name: "Corregir dato" }).click();
  await panel.getByLabel("Dato real: Capacidad GB").selectOption("4");
  await panel.getByLabel("Anotación de la corrección").fill("Al abrirlo es de 4 GB");
  await panel.getByRole("button", { name: "Guardar corrección" }).click();
  await expect(card("STUM-")).toContainText("Corregida", { timeout: 15000 });
  await expect(card("STUM-")).toContainText("Capacidad (GB): 4");
  // En la revisión solo se anota: la batería hay que cambiarla y falta el ratón. No se elige repuesto aquí.
  await card("Batería").getByRole("button", { name: "Hay que cambiarla" }).click();
  await expect(panel.getByRole("combobox", { name: /Repuesto/ })).toHaveCount(0);
  await panel.getByPlaceholder("Ej.: batería hinchada, no carga").fill("Batería hinchada");
  await panel.getByRole("button", { name: "Anotar y pasar a Reparación" }).click();
  await expect(card("Batería")).toContainText("Cambio pendiente", { timeout: 15000 });
  await panel.getByRole("button", { name: /Agregar pieza que le falta/ }).click();
  await panel.getByLabel("Tipo de pieza que falta").selectOption("mouse");
  await panel.getByPlaceholder("Ej.: batería hinchada, no carga").fill("No trae ratón");
  await panel.getByRole("button", { name: "Anotar y pasar a Reparación" }).click();
  await expect(panel.getByRole("status")).toContainText("2 piezas con cambio pendiente", { timeout: 15000 });
  // Reparación: el equipo se envía con el motivo ya escrito y ahí se asignan los repuestos.
  await page.getByRole("tab", { name: /Reparación/ }).click();
  await expect(page.getByLabel(/¿Qué hay que arreglar\?/)).toHaveValue(/Cambiar batería \(Batería hinchada\)/);
  await page.getByRole("button", { name: "Enviar a reparación", exact: true }).click();
  await expect(page.getByText("Este equipo está en reparación.")).toBeVisible({ timeout: 15000 });
  const repair = page.locator("section").filter({ hasText: "Cambios de pieza pendientes" }).last();
  const item = (name: string) => repair.locator("li").filter({ hasText: name }).first();
  // Batería: repuesto que ya está en el inventario.
  await item("Batería").getByLabel("Repuesto del inventario: Batería").selectOption(spare.unitId);
  await item("Batería").getByRole("button", { name: /^Instalar STUB-/ }).click();
  await expect(repair.getByText(/Cambios de pieza pendientes/)).toContainText("1", { timeout: 30000 });
  // Ratón: hay que comprarlo; se le reserva su código, se imprime la etiqueta, llega y se instala.
  await item("Ratón").getByRole("button", { name: /^Asignar código STUR/ }).click();
  await expect(item("Ratón")).toContainText(/Código reservado: STUR-\d{4}/, { timeout: 15000 });
  const [pdf] = await Promise.all([page.waitForEvent("popup"), item("Ratón").getByRole("button", { name: "Imprimir etiqueta" }).click()]);
  await pdf.close();
  await item("Ratón").getByLabel("Costo del repuesto").fill("12000");
  await item("Ratón").getByRole("button", { name: "Registrar llegada" }).click();
  await expect(item("Ratón")).toContainText("ya llegó", { timeout: 15000 });
  await item("Ratón").getByRole("button", { name: /^Instalar STUR-/ }).click();
  await expect(repair.getByText("No hay cambios de pieza pendientes.")).toBeVisible({ timeout: 30000 });
  // Cambiar piezas no saca al equipo de reparación: vuelve con lo hecho anotado.
  await expect(page.getByText("Este equipo está en reparación.")).toBeVisible();
  await page.getByLabel(/¿Qué se hizo\?/).fill("Se cambió la batería y se puso ratón");
  await page.getByRole("button", { name: "Volver de reparación", exact: true }).click();
  await expect(page.getByRole("button", { name: "Enviar a reparación", exact: true })).toBeVisible({ timeout: 15000 });
  const reviews = await json("/rest/v1/rpc/erp_workshop_part_reviews", "POST", { p_unit: received.unitId }, token);
  expect(reviews.map((r: { verdict: string }) => r.verdict).sort()).toEqual(["corrected", "replaced", "replaced"]);
  const server = await json("/rest/v1/rpc/erp_workshop_read", "POST", { p_unit_id: received.unitId }, token);
  expect(server.components.some((c: { id: string; installed_in_unit_id: string }) => c.id === spare.unitId && c.installed_in_unit_id === received.unitId)).toBe(true);
  expect(server.components.some((c: { unit_code: string; installed_in_unit_id: string; acquisition_cost_cop: number }) => /^STUR-\d{4}$/.test(c.unit_code) && c.installed_in_unit_id === received.unitId && c.acquisition_cost_cop === 12000)).toBe(true);
});
