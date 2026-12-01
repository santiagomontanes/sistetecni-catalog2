// Prueba del acceso desde un «celular» por la red local con HTTPS: login, contexto seguro, permiso y apertura de la cámara
// (cámara simulada de Chromium) en el Taller. Solo piloto local sintético; no toca STAGING ni PRODUCCIÓN.
// Uso: ERP_PILOT_ORIGIN=https://192.168.x.x:3443 node scripts/operational/prove-lan-camera.mjs
// Nota: aquí se acepta el certificado de prueba con ignoreHTTPSErrors; en el celular real la CA debe estar instalada como confiable.
import { readFileSync } from "node:fs";
import { chromium, devices } from "@playwright/test";

const origin = process.env.ERP_PILOT_ORIGIN;
if (!origin || !/^https:\/\/(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(origin)) throw new Error("Defina ERP_PILOT_ORIGIN=https://IP-privada:3443");
const account = JSON.parse(readFileSync(".operational-pilot/credentials.json", "utf8")).accounts.find(a => /admin/i.test(a.role)) ?? JSON.parse(readFileSync(".operational-pilot/credentials.json", "utf8")).accounts[0];
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "OK  " : "FALLA"} ${name}${detail ? ` · ${detail}` : ""}`); };
try {
  const ctx = await browser.newContext({ ...devices["Pixel 7"], ignoreHTTPSErrors: true, permissions: ["camera"], origin });
  const page = await ctx.newPage();
  await page.goto(`${origin}/admin/login`);
  check("página por HTTPS en la IP de la red", page.url().startsWith(origin));
  check("contexto seguro (requisito de la cámara)", await page.evaluate(() => window.isSecureContext));
  check("API de cámara disponible", await page.evaluate(() => typeof navigator.mediaDevices?.getUserMedia === "function"));
  await page.locator('input[type="email"]').fill(account.email);
  await page.locator('input[type="password"]').fill(account.password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await page.waitForURL(/\/admin\/?$/, { timeout: 30000 });
  check("inicio de sesión a través del proxy HTTPS", true, account.role);
  await page.goto(`${origin}/admin/taller`);
  await page.getByRole("heading", { name: "Taller operativo", exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: /Escanear con cámara/ }).click();
  const live = await page.waitForFunction(() => { const v = document.querySelector("video"); return !!v && v.readyState >= 2 && v.videoWidth > 0; }, null, { timeout: 15000 }).then(() => true).catch(() => false);
  check("la cámara se abre y entrega video en el Taller", live);
  const horizontal = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check("sin desplazamiento horizontal en pantalla de celular", horizontal);
  await page.screenshot({ path: "test-results/celular-red-https.png" });
} finally { await browser.close(); }
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `${failed} comprobaciones fallaron` : `Todas las comprobaciones pasaron (${results.length})`);
process.exitCode = failed ? 1 : 0;
