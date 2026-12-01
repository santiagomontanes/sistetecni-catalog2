import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import jsQR from "jsqr";
import { buildLabelsPdf, buildSheetLabelsPdf } from "./labelsPdf";
import { SHEET_PRESETS, sheetGeometry, placeLabels, type Cell } from "./sheetTemplate";

// Los QR impresos deben leerse: se rasteriza el PDF a 300 dpi (como una impresora) y se decodifica cada celda con jsQR.
// Requiere pdftoppm (poppler-utils); sin él la prueba se omite y lo dice.
const hasPdftoppm = spawnSync("pdftoppm", ["-v"]).status === 0;
async function rasterize(pdf: Uint8Array): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "qr-scan-"));
  writeFileSync(join(dir, "h.pdf"), pdf);
  const r = spawnSync("pdftoppm", ["-r", "300", "-png", "-singlefile", "-f", "1", "-l", "1", join(dir, "h.pdf"), join(dir, "h")]);
  assert.equal(r.status, 0, String(r.stderr));
  return dir;
}
async function decode(png: string, x: number, y: number, w: number, h: number): Promise<string | null> {
  const { data, info } = await sharp(png).extract({ left: Math.round(x), top: Math.round(y), width: Math.round(w), height: Math.round(h) }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data ?? null;
}

test("QR de la hoja adhesiva mixta (5 tipos, celdas ya usadas) se leen en cada hoja comercial", { skip: hasPdftoppm ? false : "pdftoppm no instalado" }, async () => {
  // Prefijos actuales y el formato STU anterior de equipos conviven en la misma hoja.
  const codes = ["STU-000123", "STUM-0042", "STUD-0007", "STUB-0003", "STUBT-0001", "STUC-0999", "STU-1000001"];
  for (const preset of SHEET_PRESETS) {
    const used = [0, 2];
    const dir = await rasterize(await buildSheetLabelsPdf(codes.map(code => ({ code, caption: "Tipo" })), preset.template, used, preset.name));
    try {
      const png = join(dir, "h.png"); const meta = await sharp(png).metadata(); const px = meta.width! / preset.template.paperWcm;
      const geo = sheetGeometry(preset.template);
      if (!geo.ok) { assert.fail(geo.message); }
      const firstPage = placeLabels(codes.length, geo.perSheet, used).filter(p => p.sheet === 0);
      for (const [i, p] of firstPage.entries()) {
        const c: Cell = geo.cells[p.cell];
        assert.equal(await decode(png, c.xCm * px, c.yCm * px, c.wCm * px, c.hCm * px), codes[i], `${preset.name}, celda ${p.cell}`);
      }
      for (const u of used) { const c: Cell = geo.cells[u]; assert.equal(await decode(png, c.xCm * px, c.yCm * px, c.wCm * px, c.hCm * px), null, "la celda usada queda vacía"); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("QR de reimpresión por tamaño (RAM 0,8 cm) siguen siendo legibles", { skip: hasPdftoppm ? false : "pdftoppm no instalado" }, async () => {
  const dir = await rasterize(await buildLabelsPdf(["STUM-0001", "STU-000777"], "ram", "Reimpresión"));
  try {
    const png = join(dir, "h.png"); const { width } = await sharp(png).metadata(); const cm = width! / 21.59; const win = Math.round(1.3 * cm), step = Math.round(0.1 * cm);
    // Ventanas del tamaño del QR (con borde blanco agregado), recorriendo la primera franja de la hoja.
    const found = new Set<string>();
    for (let y = 0; y < 4 * cm && found.size < 2; y += step) for (let x = 0; x < width! - win && found.size < 2; x += step) {
      const { data, info } = await sharp(png).extract({ left: x, top: y, width: win, height: win }).extend({ top: 10, bottom: 10, left: 10, right: 10, background: "#fff" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const v = jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data; if (v) found.add(v);
    }
    assert.deepEqual([...found].sort(), ["STU-000777", "STUM-0001"]);
    assert.ok(readFileSync(join(dir, "h.png")).length > 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
