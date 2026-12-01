// Hoja adhesiva: el papel manda. El operador describe su hoja (papel, filas, columnas, medida de cada etiqueta, márgenes y
// separación) y cada código se dibuja dentro de su celda. Todas las líneas de un trabajo fluyen seguidas en la misma cuadrícula,
// sin empezar hoja nueva por tipo, y las celdas ya usadas de la primera hoja se saltan. Solo geometría: sirve en navegador y servidor.

export type PaperId = "letter" | "a4" | "custom";
export interface SheetTemplate {
  paper: PaperId; paperWcm: number; paperHcm: number;
  rows: number; cols: number; labelWcm: number; labelHcm: number;
  marginTopCm: number; marginLeftCm: number; gapXcm: number; gapYcm: number;
}
export const PAPERS: Record<Exclude<PaperId, "custom">, { w: number; h: number; name: string }> = {
  letter: { w: 21.59, h: 27.94, name: "Carta" },
  a4: { w: 21, h: 29.7, name: "A4" },
};
// Hojas comerciales frecuentes; cualquier otra se describe a mano.
export const SHEET_PRESETS: { id: string; name: string; template: SheetTemplate }[] = [
  { id: "letter-30", name: "Carta · 30 etiquetas 6,67 × 2,54 cm (3 × 10)", template: { paper: "letter", paperWcm: 21.59, paperHcm: 27.94, rows: 10, cols: 3, labelWcm: 6.67, labelHcm: 2.54, marginTopCm: 1.27, marginLeftCm: 0.48, gapXcm: 0.32, gapYcm: 0 } },
  { id: "letter-80", name: "Carta · 80 etiquetas 4,45 × 1,27 cm (4 × 20)", template: { paper: "letter", paperWcm: 21.59, paperHcm: 27.94, rows: 20, cols: 4, labelWcm: 4.45, labelHcm: 1.27, marginTopCm: 1.27, marginLeftCm: 0.76, gapXcm: 0.76, gapYcm: 0 } },
  { id: "a4-65", name: "A4 · 65 etiquetas 3,8 × 2,12 cm (5 × 13)", template: { paper: "a4", paperWcm: 21, paperHcm: 29.7, rows: 13, cols: 5, labelWcm: 3.8, labelHcm: 2.12, marginTopCm: 1.07, marginLeftCm: 0.47, gapXcm: 0.25, gapYcm: 0 } },
  { id: "a4-24", name: "A4 · 24 etiquetas 6,4 × 3,39 cm (3 × 8)", template: { paper: "a4", paperWcm: 21, paperHcm: 29.7, rows: 8, cols: 3, labelWcm: 6.4, labelHcm: 3.39, marginTopCm: 1.29, marginLeftCm: 0.72, gapXcm: 0.25, gapYcm: 0 } },
];
export const DEFAULT_SHEET = SHEET_PRESETS[0].template;
export const MAX_CELLS = 300;

export interface Cell { index: number; row: number; col: number; xCm: number; yCm: number; wCm: number; hCm: number }
export type GeometryResult = { ok: true; perSheet: number; cells: Cell[] } | { ok: false; error: string; message: string };

const fin = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const EPS = 0.02; // 0,2 mm de tolerancia por redondeos de la hoja comercial.

// Celdas de una hoja, en orden de lectura (izquierda→derecha, arriba→abajo). Coordenadas en cm desde la esquina superior izquierda.
export function sheetGeometry(t: SheetTemplate): GeometryResult {
  const bad = (message: string): GeometryResult => ({ ok: false, error: "sheet_invalid", message });
  if (!fin(t.paperWcm, 5, 60) || !fin(t.paperHcm, 5, 100)) return bad("El papel debe medir entre 5 y 60 cm de ancho y entre 5 y 100 cm de alto.");
  if (!Number.isInteger(t.rows) || !Number.isInteger(t.cols) || t.rows < 1 || t.cols < 1 || t.rows * t.cols > MAX_CELLS) return bad(`Filas y columnas deben ser enteros y sumar como máximo ${MAX_CELLS} etiquetas por hoja.`);
  if (!fin(t.labelWcm, 0.5, 60) || !fin(t.labelHcm, 0.5, 100)) return bad("Cada etiqueta debe medir al menos 0,5 cm por lado.");
  if (![t.marginTopCm, t.marginLeftCm, t.gapXcm, t.gapYcm].every(v => fin(v, 0, 50))) return bad("Márgenes y separaciones no pueden ser negativos.");
  const usedW = t.marginLeftCm + t.cols * t.labelWcm + (t.cols - 1) * t.gapXcm;
  const usedH = t.marginTopCm + t.rows * t.labelHcm + (t.rows - 1) * t.gapYcm;
  if (usedW > t.paperWcm + EPS) return bad(`Las columnas no caben a lo ancho: ocupan ${usedW.toFixed(2)} cm y el papel mide ${t.paperWcm} cm.`);
  if (usedH > t.paperHcm + EPS) return bad(`Las filas no caben a lo alto: ocupan ${usedH.toFixed(2)} cm y el papel mide ${t.paperHcm} cm.`);
  const cells: Cell[] = [];
  for (let row = 0; row < t.rows; row++) for (let col = 0; col < t.cols; col++)
    cells.push({ index: row * t.cols + col, row, col, xCm: t.marginLeftCm + col * (t.labelWcm + t.gapXcm), yCm: t.marginTopCm + row * (t.labelHcm + t.gapYcm), wCm: t.labelWcm, hCm: t.labelHcm });
  return { ok: true, perSheet: cells.length, cells };
}

// Celdas libres de la primera hoja (ya usadas se excluyen) y luego hojas completas.
// Una hoja marcada completa no sirve: se ignora y se empieza en hoja nueva.
export function normalizeUsed(used: readonly number[], perSheet: number): number[] {
  const list = [...new Set(used.filter(i => Number.isInteger(i) && i >= 0 && i < perSheet))].sort((a, b) => a - b);
  return list.length >= perSheet ? [] : list;
}
export interface Placement { sheet: number; cell: number }
export function placeLabels(count: number, perSheet: number, usedFirst: readonly number[]): Placement[] {
  const used = new Set(normalizeUsed(usedFirst, perSheet));
  const out: Placement[] = [];
  let sheet = 0, cell = 0;
  while (out.length < count) {
    if (cell >= perSheet) { sheet++; cell = 0; }
    if (!(sheet === 0 && used.has(cell))) out.push({ sheet, cell });
    cell++;
  }
  return out;
}
export interface SheetPlan { sheets: number; labels: number; freeOnFirst: number; leftoverOnLast: number }
export function planSheets(count: number, perSheet: number, usedFirst: readonly number[]): SheetPlan {
  const freeOnFirst = perSheet - normalizeUsed(usedFirst, perSheet).length;
  if (count <= 0) return { sheets: 0, labels: 0, freeOnFirst, leftoverOnLast: 0 };
  if (count <= freeOnFirst) return { sheets: 1, labels: count, freeOnFirst, leftoverOnLast: freeOnFirst - count };
  const rest = count - freeOnFirst, more = Math.ceil(rest / perSheet);
  return { sheets: 1 + more, labels: count, freeOnFirst, leftoverOnLast: more * perSheet - rest };
}

export const QR_MIN_CM = 0.6;
// Cómo cabe el contenido en la celda: tira (QR a la izquierda) si es ancha, cuadrada (QR arriba) si no.
// El QR nunca baja de 0,6 cm: por debajo no se lee de forma confiable.
export type CellFit = { ok: true; layout: "square" | "strip"; qrCm: number; padCm: number; textCm: number } | { ok: false; message: string };
export function sheetCellFit(t: Pick<SheetTemplate, "labelWcm" | "labelHcm">): CellFit {
  const w = t.labelWcm, h = t.labelHcm, pad = Math.min(0.15, Math.min(w, h) * 0.08);
  let fit: CellFit;
  if (w >= h * 1.6) fit = { ok: true, layout: "strip", qrCm: Math.min(h - pad * 2, w * 0.45), padCm: pad, textCm: 0 };
  else { const text = Math.min(0.9, Math.max(0.35, h * 0.22)); fit = { ok: true, layout: "square", qrCm: Math.min(w - pad * 2, h - pad * 2 - text), padCm: pad, textCm: text }; }
  if (fit.qrCm < QR_MIN_CM) return { ok: false, message: `La etiqueta es muy pequeña: el QR quedaría de ${Math.max(0, fit.qrCm).toFixed(2)} cm y necesita al menos ${QR_MIN_CM} cm.` };
  return fit;
}

