import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";
import { sheetGeometry, sheetCellFit, placeLabels, type SheetTemplate } from "./sheetTemplate";

// Tamaños predefinidos. «ram»: etiqueta horizontal de 0,8 cm (QR + STU al lado) en hoja carta, para memorias RAM.
// «piece»: horizontal de 1,2 cm para piezas pequeñas (disco, cargador, batería…). Cualquier otra medida va como LabelSpec.
export type LabelLayout = "square" | "strip";
export interface LabelSpec { layout: LabelLayout; qrCm: number; caption?: string; sheet?: "a4" | "letter" }
export const LABEL_PRESETS = {
  small: { layout: "square", qrCm: 3 },
  medium: { layout: "square", qrCm: 4 },
  large: { layout: "square", qrCm: 5 },
  ram: { layout: "strip", qrCm: 0.8, sheet: "letter" },
  piece: { layout: "strip", qrCm: 1.2, sheet: "letter" },
} as const satisfies Record<string, LabelSpec>;
export type LabelSize = keyof typeof LABEL_PRESETS;
export const QR_CM_MIN = 0.6, QR_CM_MAX = 8;
export const CAPTION_MAX = 24;

const CM = 28.3465;
const A4 = { w: 21 * CM, h: 29.7 * CM };
const LETTER = { w: 21.59 * CM, h: 27.94 * CM };
const MARGIN = 1 * CM;
const QUIET_MODULES = 3;
const PAD = 0.25 * CM;

// El texto libre es solo para leer: la fuente estándar del PDF no soporta todos los caracteres.
export function cleanCaption(raw?: string): string {
  return (raw ?? "").replace(/[^\x20-\x7E\u00A1-\u00FF]/g, "").replace(/\s+/g, " ").trim().slice(0, CAPTION_MAX);
}

// «captions»: texto propio por etiqueta (p. ej. el nombre de cada ubicación); si falta, se usa el del tamaño.
export interface LabelGroup { codes: string[]; size: LabelSize | LabelSpec; captions?: string[] }

// Un solo PDF con varios grupos (p. ej. equipos y memorias): cada grupo usa su propia medida y empieza en hoja nueva.
// El QR contiene únicamente el STU: sin URL, PII ni servicios externos.
export async function buildLabelsPdf(codes: string[], size: LabelSize | LabelSpec, title: string): Promise<Uint8Array> {
  return buildLabelsPdfGroups([{ codes, size }], title);
}

export async function buildLabelsPdfGroups(groups: LabelGroup[], title: string): Promise<Uint8Array> {
  const used = groups.filter(g => g.codes.length);
  if (!used.length) throw new Error("labels_empty");
  const pdf = await PDFDocument.create();
  pdf.setTitle(title); pdf.setCreator("SISTETECNI ERP");
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const footers: { page: ReturnType<typeof pdf.addPage>; note: string }[] = [];
  const total = used.reduce((n, g) => n + g.codes.length, 0);
  for (const group of used) {
  const codes = group.codes;
  const spec: LabelSpec = typeof group.size === "string" ? LABEL_PRESETS[group.size] : group.size;
  if (!(spec.qrCm >= QR_CM_MIN && spec.qrCm <= QR_CM_MAX)) throw new Error("labels_bad_size");
  const caption = cleanCaption(spec.caption);
  const own = group.captions?.map(c => cleanCaption(c));
  const captionAt = (i: number) => own?.[i] || caption;
  const anyCaption = !!caption || !!own?.some(Boolean);
  const widestCaption = [caption, ...(own ?? [])].reduce((a, b) => (b.length > a.length ? b : a), "");
  const strip = spec.layout === "strip";
  const sheet = (spec.sheet ?? (strip ? "letter" : "a4")) === "letter" ? LETTER : A4;
  const side = spec.qrCm * CM;
  const tight = side < 1.5 * CM;
  const pad = strip && tight ? 0.1 * CM : PAD, quiet = strip && tight ? 1 : QUIET_MODULES;
  const widest = codes.reduce((a, b) => (b.length > a.length ? b : a));
  const stripFs = Math.min(14, Math.max(6, side * 0.264)), capFs = stripFs * 0.85;
  const stripTextW = strip ? Math.max(bold.widthOfTextAtSize(widest, stripFs), anyCaption ? regular.widthOfTextAtSize(widestCaption, capFs) : 0) : 0;
  const textH = strip ? 0 : (anyCaption ? 1.1 : 0.6) * CM;
  const cellW = strip ? pad + side + 0.12 * CM + stripTextW + pad : side + pad * 2, cellH = side + textH + pad * 2;
  const cols = Math.max(1, Math.floor((sheet.w - MARGIN * 2) / cellW));
  const rows = Math.max(1, Math.floor((sheet.h - MARGIN * 2 - 0.8 * CM) / cellH));
  const perPage = cols * rows;
  const pages = Math.ceil(codes.length / perPage);
  const gridW = cols * cellW, x0 = (sheet.w - gridW) / 2, yTop = sheet.h - MARGIN;
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([sheet.w, sheet.h]);
    codes.slice(p * perPage, (p + 1) * perPage).forEach((code, i) => {
      const caption = captionAt(p * perPage + i);
      const col = i % cols, row = Math.floor(i / cols);
      const x = x0 + col * cellW, y = yTop - (row + 1) * cellH;
      // Borde de corte tenue.
      page.drawRectangle({ x, y, width: cellW, height: cellH, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.5, borderDashArray: [3, 3] });
      const qr = QRCode.create(code, { errorCorrectionLevel: "M" });
      const n = qr.modules.size, mod = side / (n + quiet * 2);
      const qx = x + pad, qy = y + pad + textH;
      page.drawRectangle({ x: qx, y: qy, width: side, height: side, color: rgb(1, 1, 1) });
      for (let r = 0; r < n; r++) {
        let c = 0;
        while (c < n) {
          if (!qr.modules.get(r, c)) { c++; continue; }
          let end = c; while (end < n && qr.modules.get(r, end)) end++;
          page.drawRectangle({ x: qx + (quiet + c) * mod, y: qy + side - (quiet + r + 1) * mod, width: (end - c) * mod, height: mod, color: rgb(0, 0, 0) });
          c = end;
        }
      }
      if (strip) {
        const tx = qx + side + 0.12 * CM, mid = qy + side / 2;
        if (!caption) { page.drawText(code, { x: tx, y: mid - stripFs * 0.35, size: stripFs, font: bold, color: rgb(0, 0, 0) }); return; }
        page.drawText(code, { x: tx, y: mid + stripFs * 0.12, size: stripFs, font: bold, color: rgb(0, 0, 0) });
        page.drawText(caption, { x: tx, y: mid - capFs * 1.05, size: capFs, font: regular, color: rgb(0, 0, 0) });
        return;
      }
      const fs = Math.min(11, side / CM * 3.2);
      const tw = bold.widthOfTextAtSize(code, fs);
      page.drawText(code, { x: x + (cellW - tw) / 2, y: y + PAD + 0.12 * CM, size: fs, font: bold, color: rgb(0, 0, 0) });
      if (caption) {
        const cfs = Math.min(fs * 0.85, (cellW - pad * 2) / Math.max(1, regular.widthOfTextAtSize(caption, 1)));
        page.drawText(caption, { x: x + (cellW - regular.widthOfTextAtSize(caption, cfs)) / 2, y: y + PAD + 0.12 * CM + fs + 3, size: cfs, font: regular, color: rgb(0, 0, 0) });
      }
    });
    footers.push({ page, note: `${codes.length} etiquetas${caption ? ` «${caption}»` : ""}` });
  }
  }
  footers.forEach(({ page, note }, i) => page.drawText(`${title} · ${note} · ${total} en total · página ${i + 1} de ${footers.length}`, { x: MARGIN, y: 0.5 * CM, size: 7, font: regular, color: rgb(0.4, 0.4, 0.4) }));
  return pdf.save();
}

// ── Hoja adhesiva (cuadrícula descrita por el operador) ──────────────────────────────────────────────────────────────
// Todas las etiquetas fluyen seguidas por la cuadrícula; las celdas ya usadas de la primera hoja se saltan. Sin pie de página
// ni bordes (caerían sobre etiquetas pegables), salvo «guides» para probar la alineación en papel común.
export interface SheetLabel { code: string; caption?: string }
export async function buildSheetLabelsPdf(labels: SheetLabel[], template: SheetTemplate, usedFirst: readonly number[], title: string, guides = false): Promise<Uint8Array> {
  if (!labels.length) throw new Error("labels_empty");
  const geo = sheetGeometry(template);
  if (!geo.ok) throw new Error("labels_bad_sheet");
  const cellFit = sheetCellFit(template);
  if (!cellFit.ok) throw new Error("labels_cell_too_small");
  const pdf = await PDFDocument.create();
  pdf.setTitle(title); pdf.setCreator("SISTETECNI ERP");
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const W = template.paperWcm * CM, H = template.paperHcm * CM;
  const pages: ReturnType<typeof pdf.addPage>[] = [];
  const placements = placeLabels(labels.length, geo.perSheet, usedFirst);
  placements.forEach(({ sheet, cell: index }, i) => {
    while (pages.length <= sheet) pages.push(pdf.addPage([W, H]));
    const page = pages[sheet], cell = geo.cells[index];
    const x = cell.xCm * CM, w = cell.wCm * CM, h = cell.hCm * CM, y = H - cell.yCm * CM - h;
    if (guides) page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.5, borderDashArray: [3, 3] });
    const { code } = labels[i]; const caption = cleanCaption(labels[i].caption);
    const pad = cellFit.padCm * CM, side = cellFit.qrCm * CM;
    if (cellFit.layout === "strip") {
      const qx = x + pad, qy = y + (h - side) / 2;
      drawQr(page, code, qx, qy, side, side < 1.5 * CM ? 1 : QUIET_MODULES);
      const tx = qx + side + 0.12 * CM, availW = x + w - pad - tx;
      const fs = Math.min(14, h * 0.32, availW / Math.max(1, bold.widthOfTextAtSize(code, 1)));
      const cfs = Math.min(fs * 0.85, availW / Math.max(1, regular.widthOfTextAtSize(caption || " ", 1)));
      const mid = y + h / 2;
      if (caption && fs + cfs * 1.2 <= h - pad * 2 && cfs >= 4) {
        page.drawText(code, { x: tx, y: mid + fs * 0.12, size: fs, font: bold, color: rgb(0, 0, 0) });
        page.drawText(caption, { x: tx, y: mid - cfs * 1.05, size: cfs, font: regular, color: rgb(0, 0, 0) });
      } else page.drawText(code, { x: tx, y: mid - fs * 0.35, size: fs, font: bold, color: rgb(0, 0, 0) });
      return;
    }
    const textH = cellFit.textCm * CM, qx = x + (w - side) / 2, qy = y + pad + textH;
    drawQr(page, code, qx, qy, side, side < 1.5 * CM ? 2 : QUIET_MODULES);
    const availW = w - pad * 2;
    const fs = Math.min(11, textH * 0.55, availW / Math.max(1, bold.widthOfTextAtSize(code, 1)));
    page.drawText(code, { x: x + (w - bold.widthOfTextAtSize(code, fs)) / 2, y: y + pad + 0.05 * CM, size: fs, font: bold, color: rgb(0, 0, 0) });
    if (caption) {
      const cfs = Math.min(fs * 0.85, availW / Math.max(1, regular.widthOfTextAtSize(caption, 1)));
      if (textH >= fs + cfs + 0.1 * CM && cfs >= 4) page.drawText(caption, { x: x + (w - regular.widthOfTextAtSize(caption, cfs)) / 2, y: y + pad + 0.05 * CM + fs + 1.5, size: cfs, font: regular, color: rgb(0, 0, 0) });
    }
  });
  return pdf.save();
}

function drawQr(page: { drawRectangle: (o: Record<string, unknown>) => void }, code: string, qx: number, qy: number, side: number, quiet: number) {
  const qr = QRCode.create(code, { errorCorrectionLevel: "M" });
  const n = qr.modules.size, mod = side / (n + quiet * 2);
  page.drawRectangle({ x: qx, y: qy, width: side, height: side, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) { c++; continue; }
      let end = c; while (end < n && qr.modules.get(r, end)) end++;
      page.drawRectangle({ x: qx + (quiet + c) * mod, y: qy + side - (quiet + r + 1) * mod, width: (end - c) * mod, height: mod, color: rgb(0, 0, 0) });
      c = end;
    }
  }
}
