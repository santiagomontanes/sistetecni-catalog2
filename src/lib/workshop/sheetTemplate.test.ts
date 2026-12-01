import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { DEFAULT_SHEET, SHEET_PRESETS, normalizeUsed, placeLabels, planSheets, sheetCellFit, sheetGeometry, type SheetTemplate } from "./sheetTemplate";
import { buildSheetLabelsPdf } from "./labelsPdf";
import { labelKindFromCode } from "./partKinds";

const CM = 28.3465;
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) < tol;

test("hoja adhesiva: todas las plantillas comerciales caben en su papel y admiten un QR legible", () => {
  for (const p of SHEET_PRESETS) {
    const g = sheetGeometry(p.template);
    assert.ok(g.ok, p.name);
    if (g.ok) assert.equal(g.perSheet, p.template.rows * p.template.cols);
    assert.ok(sheetCellFit(p.template).ok, p.name);
  }
});

test("hoja adhesiva: rechaza medidas que no caben, negativas o etiquetas sin espacio para el QR", () => {
  const t: SheetTemplate = { ...DEFAULT_SHEET };
  assert.equal(sheetGeometry({ ...t, cols: 4 }).ok, false, "4 columnas de 6,67 cm no caben en carta");
  assert.equal(sheetGeometry({ ...t, rows: 11 }).ok, false);
  assert.equal(sheetGeometry({ ...t, gapXcm: -1 }).ok, false);
  assert.equal(sheetGeometry({ ...t, rows: 1.5 }).ok, false);
  assert.equal(sheetGeometry({ ...t, rows: 30, cols: 11, labelWcm: 0.5, labelHcm: 0.5, marginTopCm: 0, marginLeftCm: 0, gapXcm: 0 }).ok, false, "más de 300 celdas");
  assert.equal(sheetCellFit({ labelWcm: 0.7, labelHcm: 0.6 }).ok, false);
});

test("celdas: orden de lectura y coordenadas desde la esquina superior izquierda", () => {
  const g = sheetGeometry(DEFAULT_SHEET);
  assert.ok(g.ok);
  if (!g.ok) return;
  assert.deepEqual([g.cells[0].row, g.cells[0].col], [0, 0]);
  assert.deepEqual([g.cells[4].row, g.cells[4].col], [1, 1]);
  assert.ok(near(g.cells[1].xCm, 0.48 + 6.67 + 0.32, 1e-9));
  assert.ok(near(g.cells[3].yCm, 1.27 + 2.54, 1e-9));
});

test("reutilizar hoja: salta celdas usadas solo en la primera hoja y reparte el resto en hojas nuevas", () => {
  const p = placeLabels(5, 6, [0, 2, 3]);
  assert.deepEqual(p, [{ sheet: 0, cell: 1 }, { sheet: 0, cell: 4 }, { sheet: 0, cell: 5 }, { sheet: 1, cell: 0 }, { sheet: 1, cell: 1 }]);
  assert.deepEqual(planSheets(5, 6, [0, 2, 3]), { sheets: 2, labels: 5, freeOnFirst: 3, leftoverOnLast: 4 });
  assert.deepEqual(planSheets(3, 6, [0, 2, 3]), { sheets: 1, labels: 3, freeOnFirst: 3, leftoverOnLast: 0 });
  assert.deepEqual(planSheets(40, 30, []), { sheets: 2, labels: 40, freeOnFirst: 30, leftoverOnLast: 20 });
  assert.deepEqual(normalizeUsed([9, 1, 1, -1, 2.5, 99], 10), [1, 9], "descarta repetidas y fuera de rango");
  assert.deepEqual(normalizeUsed([0, 1, 2], 3), [], "hoja marcada completa: se empieza en hoja nueva");
  assert.deepEqual(placeLabels(2, 3, [0, 1, 2]), [{ sheet: 0, cell: 0 }, { sheet: 0, cell: 1 }]);
});

test("PDF de hoja adhesiva: cinco tipos mezclados fluyen seguidos y el papel mide lo físico", async () => {
  const codes = [
    ...Array.from({ length: 10 }, (_, i) => `STU-${String(1 + i).padStart(6, "0")}`),
    ...Array.from({ length: 12 }, (_, i) => `STUM-${String(1 + i).padStart(4, "0")}`),
    ...Array.from({ length: 8 }, (_, i) => `STUD-${String(1 + i).padStart(4, "0")}`),
    ...Array.from({ length: 6 }, (_, i) => `STUB-${String(1 + i).padStart(4, "0")}`),
    ...Array.from({ length: 4 }, (_, i) => `STUC-${String(1 + i).padStart(4, "0")}`),
  ];
  assert.equal(codes.length, 40);
  const doc = await PDFDocument.load(await buildSheetLabelsPdf(codes.map(code => ({ code, caption: "Tipo" })), DEFAULT_SHEET, [], "Mixta"));
  assert.equal(doc.getPageCount(), 2, "40 etiquetas en hojas de 30: 2 hojas, sin hoja nueva por tipo");
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(near(width, 21.59 * CM) && near(height, 27.94 * CM), "carta exacta");
  const reused = await PDFDocument.load(await buildSheetLabelsPdf(codes.slice(0, 20).map(code => ({ code })), DEFAULT_SHEET, Array.from({ length: 15 }, (_, i) => i), "Reuso"));
  assert.equal(reused.getPageCount(), 2, "15 celdas libres en la primera hoja + 5 en la segunda");
  for (const p of SHEET_PRESETS) {
    const d = await PDFDocument.load(await buildSheetLabelsPdf([{ code: "STUBT-0001", caption: "Bluetooth" }], p.template, [], p.name, true));
    assert.ok(near(d.getPage(0).getSize().width, p.template.paperWcm * CM));
  }
  await assert.rejects(buildSheetLabelsPdf([], DEFAULT_SHEET, [], "x"), /labels_empty/);
  await assert.rejects(buildSheetLabelsPdf([{ code: "STU-000001" }], { ...DEFAULT_SHEET, cols: 9 }, [], "x"), /labels_bad_sheet/);
});

test("tipo por código: el prefijo identifica el tipo sin confundir STUB con STUBT", () => {
  assert.equal(labelKindFromCode("STU-000123"), "computer");
  assert.equal(labelKindFromCode("STUB-0001"), "battery");
  assert.equal(labelKindFromCode("STUBT-0001"), "bluetooth");
  assert.equal(labelKindFromCode("STUM-0007"), "ram");
  assert.equal(labelKindFromCode("XYZ-1"), null);
});

import { parseLocationQr, parseQr } from "./validation";
import { buildLabelsPdfGroups } from "./labelsPdf";
test("QR de ubicación: UBI:CÓDIGO se distingue de equipos y piezas; cada etiqueta lleva su nombre", async () => {
  assert.equal(parseLocationQr("ubi:mueble-a"), "MUEBLE-A");
  assert.equal(parseLocationQr(" UBI:EST_01 "), "EST_01");
  assert.equal(parseLocationQr("STU-000123"), null);
  assert.equal(parseLocationQr("UBI:con espacio"), null);
  assert.equal(parseQr("UBI:MUEBLE-A"), null, "un QR de ubicación nunca abre una recepción");
  const doc = await PDFDocument.load(await buildLabelsPdfGroups([{ codes: ["UBI:A", "UBI:B-1"], size: "medium", captions: ["Mueble A", "Mueble A > Estante 1"] }], "Ubicaciones"));
  assert.equal(doc.getPageCount(), 1);
});
