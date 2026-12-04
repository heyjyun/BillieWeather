// PDF export (pdf-lib 1.17.1 + @pdf-lib/fontkit 1.1.1).
//
// A4 or Letter, portrait or landscape, fixed margins; a running header (title + period) and footer
// (generated-on, "Page x of y", disclaimer) on every page, drawn after layout so the page count is known.
// Typographic hierarchy: title 22 / section 15 / subsection 12 / body 9.5 / table 8.5 / notes 8.
// Tables paginate with the header row repeated on every page; a row is never split across pages; numbers
// are right-aligned. Charts are the injected renderer's PNGs scaled to fit. Headings are kept with the
// start of what follows (no orphan headings). Text outside WinAnsi (CJK, Greek, Cyrillic…) uses the
// Unicode font from `loadFont`, loaded only when the text needs it, embedded as a subset.
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { chartKey, type ChartImages } from "./charts";
import { subtitleLine, type DocBlock, type DocKpi, type DocTable, type ReportDocument } from "./document";
import { EXPORT_LIMITS, ExportError, withTimeout } from "./errors";
import { needsUnicodeFont } from "./fonts";
import { fill } from "./labels";
import type { LoadFont } from "./shared";

const SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;
const MARGIN = { side: 44, top: 58, bottom: 62 };
const C = {
  ink: rgb(0.114, 0.137, 0.129), muted: rgb(0.365, 0.404, 0.388), line: rgb(0.85, 0.87, 0.85), head: rgb(0.953, 0.945, 0.902),
  zebra: rgb(0.98, 0.98, 0.965), accent: rgb(0.54, 0.43, 0), card: rgb(0.99, 0.99, 0.98),
};
const T = { title: 22, h1: 15, h2: 12, h3: 10.5, body: 9.5, table: 8.5, note: 8, kpiValue: 14, kpiLabel: 7.5, header: 7.5, disclaimer: 6.5 };

const TOKEN = /[ᄀ-ᇿ⺀-鿿ꥠ-꥿가-힯豈-﫿︰-﹏＀-￯]|[^\sᄀ-ᇿ⺀-鿿ꥠ-꥿가-힯豈-﫿︰-﹏＀-￯]+|[^\S\n]+/g;

interface Fonts { regular: PDFFont; bold: PDFFont }

const clean = (text: string) => text.replace(/[\t\r\n\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");

export function collectText(doc: ReportDocument): string[] {
  const L = doc.labels;
  const out = [doc.title, doc.description ?? "", doc.brand ?? "", subtitleLine(doc), doc.period.text, doc.generatedOnText, L.disclaimer, L.page, L.chartUnavailable, L.change, L.comparison];
  const table = (t: DocTable) => { out.push(t.title, ...t.columns.map((c) => c.label)); for (const row of [...t.rows, ...(t.totals ? [t.totals] : [])]) for (const cell of row) out.push(cell.text); };
  for (const section of doc.sections) {
    out.push(section.title);
    for (const block of section.blocks) {
      if (block.kind === "heading" || block.kind === "paragraph") out.push(block.text);
      else if (block.kind === "notes") out.push(...block.items);
      else if (block.kind === "kpis") for (const k of block.items) out.push(k.label, k.value.text, k.comparison?.text ?? "", k.change?.text ?? "");
      else if (block.kind === "table") table(block.table);
      else if (block.kind === "chart") { out.push(block.title); table(block.data); }
    }
  }
  if (doc.dataQuality) out.push(L.dataQuality.title, ...doc.dataQuality.items);
  if (doc.methodology) out.push(L.methodology.title, ...doc.methodology.paragraphs);
  if (doc.exchangeRates) table(doc.exchangeRates);
  out.push(L.exchangeRates.title, L.exchangeRates.none);
  return out;
}

class Layout {
  pages: PDFPage[] = [];
  page!: PDFPage;
  y = 0;
  readonly width: number;
  readonly height: number;
  private images = new Map<string, PDFImage>();

  constructor(readonly pdf: PDFDocument, readonly doc: ReportDocument, readonly fonts: Fonts, readonly charts: ChartImages) {
    const [w, h] = SIZES[doc.page.size];
    [this.width, this.height] = doc.page.orientation === "landscape" ? [h, w] : [w, h];
    this.newPage();
  }

  get left() { return MARGIN.side; }
  get contentWidth() { return this.width - 2 * MARGIN.side; }
  get top() { return this.height - MARGIN.top; }
  get bottom() { return MARGIN.bottom; }
  get atTop() { return this.y >= this.top - 0.5; }

  newPage() {
    if (this.pages.length >= EXPORT_LIMITS.pdfPages) throw new ExportError("too_many_pages", { limit: EXPORT_LIMITS.pdfPages });
    this.page = this.pdf.addPage([this.width, this.height]);
    this.pages.push(this.page);
    this.y = this.top;
  }

  /** Room for `height` points on this page, else a new page. */
  ensure(height: number) {
    if (this.y - height < this.bottom && !this.atTop) this.newPage();
  }

  textWidth(text: string, size: number, bold = false) {
    return (bold ? this.fonts.bold : this.fonts.regular).widthOfTextAtSize(clean(text), size);
  }

  wrap(text: string, size: number, maxWidth: number, bold = false): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split("\n").map(clean)) {
      let line = "";
      for (const token of paragraph.match(TOKEN) ?? [""]) {
        const candidate = line + token;
        if (this.textWidth(candidate, size, bold) <= maxWidth || line === "") {
          if (line === "" && this.textWidth(token, size, bold) > maxWidth) {
            // A single over-long token: break it by character.
            let part = "";
            for (const ch of token) {
              if (this.textWidth(part + ch, size, bold) > maxWidth && part) { lines.push(part); part = ""; }
              part += ch;
            }
            line = part;
          } else line = candidate;
        } else {
          lines.push(line.trimEnd());
          line = /^\s+$/.test(token) ? "" : token;
        }
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  draw(text: string, x: number, y: number, size: number, options: { bold?: boolean; color?: RGB } = {}) {
    const value = clean(text);
    if (!value) return;
    this.page.drawText(value, { x, y, size, font: options.bold ? this.fonts.bold : this.fonts.regular, color: options.color ?? C.ink });
  }

  /** Ellipsize to fit one line. */
  fit(text: string, size: number, maxWidth: number, bold = false): string {
    if (this.textWidth(text, size, bold) <= maxWidth) return text;
    let out = "";
    for (const ch of text) {
      if (this.textWidth(`${out}${ch}…`, size, bold) > maxWidth) break;
      out += ch;
    }
    return `${out}…`;
  }

  paragraph(text: string, size: number, options: { bold?: boolean; color?: RGB; gapAfter?: number; indent?: number } = {}) {
    const indent = options.indent ?? 0;
    const lines = this.wrap(text, size, this.contentWidth - indent, options.bold);
    const lead = size * 1.4;
    for (const line of lines) {
      this.ensure(lead);
      this.y -= lead;
      this.draw(line, this.left + indent, this.y + size * 0.3, size, options);
    }
    this.y -= options.gapAfter ?? size * 0.6;
  }

  heading(text: string, level: 1 | 2 | 3, followHeight: number) {
    const size = level === 1 ? T.h1 : level === 2 ? T.h2 : T.h3;
    const lines = this.wrap(text, size, this.contentWidth, true);
    const before = level === 1 ? 14 : 8;
    const own = before + lines.length * size * 1.3 + (level === 1 ? 8 : 4);
    // Keep the heading with the start of what follows.
    this.ensure(own + Math.min(followHeight, this.top - this.bottom - own));
    if (!this.atTop) this.y -= before;
    for (const line of lines) {
      this.y -= size * 1.3;
      this.draw(line, this.left, this.y + size * 0.25, size, { bold: true });
    }
    if (level === 1) {
      this.y -= 4;
      this.page.drawLine({ start: { x: this.left, y: this.y }, end: { x: this.left + this.contentWidth, y: this.y }, thickness: 0.6, color: C.line });
      this.y -= 4;
    } else this.y -= 4;
  }

  notes(items: string[]) {
    for (const item of items) this.paragraph(`• ${item}`, T.note, { color: C.muted, gapAfter: 1 });
    this.y -= 4;
  }

  kpis(items: DocKpi[]) {
    const columns = this.doc.page.orientation === "landscape" ? 4 : 3;
    const gap = 8;
    const width = (this.contentWidth - gap * (columns - 1)) / columns;
    const height = 50;
    for (let start = 0; start < items.length; start += columns) {
      this.ensure(height + gap);
      const top = this.y;
      items.slice(start, start + columns).forEach((kpi, i) => {
        const x = this.left + i * (width + gap);
        this.page.drawRectangle({ x, y: top - height, width, height, color: C.card, borderColor: C.line, borderWidth: 0.6 });
        this.draw(this.fit(kpi.label, T.kpiLabel, width - 16), x + 8, top - 14, T.kpiLabel, { color: C.muted });
        this.draw(this.fit(kpi.value.text, T.kpiValue, width - 16, true), x + 8, top - 32, T.kpiValue, { bold: true });
        const sub = [kpi.comparison ? `${this.doc.labels.comparison}: ${kpi.comparison.text}` : "", kpi.change ? `${this.doc.labels.change}: ${kpi.change.text}` : ""].filter(Boolean).join(" · ");
        if (sub) this.draw(this.fit(sub, T.kpiLabel, width - 16), x + 8, top - 44, T.kpiLabel, { color: C.muted });
      });
      this.y = top - height - gap;
    }
  }

  tableMetrics(table: DocTable) {
    const pad = 4;
    let size = T.table;
    const sample = table.rows.length > 300 ? table.rows.slice(0, 300) : table.rows;
    const natural = (s: number) => table.columns.map((column, i) => {
      let w = this.textWidth(column.label, s, true);
      for (const row of sample) w = Math.max(w, this.textWidth(row[i].text, s));
      if (table.totals) w = Math.max(w, this.textWidth(table.totals[i].text, s, true));
      return Math.min(w + 2 * pad, column.align === "right" ? Infinity : this.contentWidth * 0.6);
    });
    let widths = natural(size);
    while (widths.reduce((a, b) => a + b, 0) > this.contentWidth && size > 6.5) { size -= 0.5; widths = natural(size); }
    const total = widths.reduce((a, b) => a + b, 0);
    if (total > this.contentWidth) {
      // Text columns give up width (they wrap); numbers keep theirs.
      const fixed = widths.reduce((s, w, i) => s + (table.columns[i].align === "right" ? w : 0), 0);
      const flexible = total - fixed;
      const room = Math.max(this.contentWidth - fixed, table.columns.length * 24);
      widths = widths.map((w, i) => (table.columns[i].align === "right" ? w : Math.max(24, (w / flexible) * room)));
      const scale = this.contentWidth / widths.reduce((a, b) => a + b, 0);
      if (scale < 1) widths = widths.map((w) => w * scale);
    } else {
      // Spread spare width over text columns.
      const textCols = table.columns.filter((c) => c.align === "left").length || table.columns.length;
      const spare = (this.contentWidth - total) / textCols;
      widths = widths.map((w, i) => (table.columns[i].align === "left" || textCols === table.columns.length ? w + spare : w));
    }
    return { widths, size, pad, lead: size * 1.3 };
  }

  rowLayout(texts: string[], m: ReturnType<Layout["tableMetrics"]>, aligns: string[], bold: boolean) {
    const cells = texts.map((text, i) => {
      if (aligns[i] === "right") return [this.fit(text, m.size, m.widths[i] - 2 * m.pad, bold)];
      const lines = this.wrap(text, m.size, m.widths[i] - 2 * m.pad, bold);
      return lines.length > 3 ? [...lines.slice(0, 2), this.fit(lines.slice(2).join(" "), m.size, m.widths[i] - 2 * m.pad, bold)] : lines;
    });
    const height = Math.max(1, ...cells.map((c) => c.length)) * m.lead + 2 * m.pad;
    return { cells, height };
  }

  drawRow(row: { cells: string[][]; height: number }, m: ReturnType<Layout["tableMetrics"]>, aligns: string[], options: { bold?: boolean; fill?: RGB; rule?: "top" | "bottom" }) {
    const top = this.y;
    if (options.fill) this.page.drawRectangle({ x: this.left, y: top - row.height, width: m.widths.reduce((a, b) => a + b, 0), height: row.height, color: options.fill });
    let x = this.left;
    row.cells.forEach((lines, i) => {
      lines.forEach((line, k) => {
        const baseline = top - m.pad - (k + 1) * m.lead + m.size * 0.3;
        const tx = aligns[i] === "right" ? x + m.widths[i] - m.pad - this.textWidth(line, m.size, options.bold) : x + m.pad;
        this.draw(line, tx, baseline, m.size, { bold: options.bold });
      });
      x += m.widths[i];
    });
    const width = m.widths.reduce((a, b) => a + b, 0);
    if (options.rule === "top") this.page.drawLine({ start: { x: this.left, y: top }, end: { x: this.left + width, y: top }, thickness: 0.8, color: C.ink });
    if (options.rule === "bottom") this.page.drawLine({ start: { x: this.left, y: top - row.height }, end: { x: this.left + width, y: top - row.height }, thickness: 0.6, color: C.muted });
    this.y = top - row.height;
  }

  /** Height of the table's header row plus its first rows (for keep-with-next). */
  tableStartHeight(table: DocTable): number {
    const m = this.tableMetrics(table);
    const aligns = table.columns.map((c) => c.align);
    const header = this.rowLayout(table.columns.map((c) => c.label), m, aligns, true).height;
    const rows = table.rows.slice(0, 2).map((r) => this.rowLayout(r.map((c) => c.text), m, aligns, false).height).reduce((a, b) => a + b, 0);
    return header + rows;
  }

  table(table: DocTable) {
    const m = this.tableMetrics(table);
    const aligns = table.columns.map((c) => c.align);
    const header = this.rowLayout(table.columns.map((c) => c.label), m, aligns, true);
    const drawHeader = () => this.drawRow(header, m, aligns, { bold: true, fill: C.head, rule: "bottom" });
    const first = table.rows[0] ? this.rowLayout(table.rows[0].map((c) => c.text), m, aligns, false).height : 0;
    this.ensure(header.height + first);
    drawHeader();
    table.rows.forEach((cells, index) => {
      const row = this.rowLayout(cells.map((c) => c.text), m, aligns, false);
      if (this.y - row.height < this.bottom) { this.newPage(); drawHeader(); }
      this.drawRow(row, m, aligns, { fill: index % 2 ? C.zebra : undefined });
    });
    if (table.totals) {
      const row = this.rowLayout(table.totals.map((c) => c.text), m, aligns, true);
      if (this.y - row.height < this.bottom) { this.newPage(); drawHeader(); }
      this.drawRow(row, m, aligns, { bold: true, rule: "top" });
    }
    this.y -= 10;
  }

  async image(key: string, png: Uint8Array): Promise<PDFImage> {
    let image = this.images.get(key);
    if (!image) { image = await this.pdf.embedPng(png); this.images.set(key, image); }
    return image;
  }

  chartBox(image: PDFImage) {
    const maxHeight = (this.top - this.bottom) * 0.45;
    const scale = Math.min(this.contentWidth / image.width, maxHeight / image.height);
    return { width: image.width * scale, height: image.height * scale };
  }
}

async function blockHeight(layout: Layout, block: DocBlock | undefined, charts: ChartImages): Promise<number> {
  if (!block) return 0;
  switch (block.kind) {
    case "table": return layout.tableStartHeight(block.table);
    case "chart": {
      const image = charts.get(chartKey(block));
      return image ? layout.chartBox(await layout.image(chartKey(block), image.png)).height + 16 : layout.tableStartHeight(block.data) + 20;
    }
    case "kpis": return 58;
    case "paragraph": return 2 * T.body * 1.4;
    case "notes": return T.note * 1.4;
    default: return 20;
  }
}

async function loadUnicodeFont(doc: ReportDocument, loadFont: LoadFont | undefined): Promise<Uint8Array> {
  if (!loadFont) throw new ExportError("font_required", { locale: doc.locale });
  try {
    const bytes = await withTimeout(loadFont(doc.locale), EXPORT_LIMITS.callbackMs, "font");
    if (!(bytes instanceof Uint8Array) || bytes.length < 1024) throw new Error("empty font");
    return bytes;
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError("font_load_failed", { locale: doc.locale });
  }
}

export async function reportPdf(doc: ReportDocument, charts: ChartImages, loadFont?: LoadFont): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(doc.title, { showInWindowTitleBar: true });
  pdf.setSubject(subtitleLine(doc));
  pdf.setCreator(doc.brand ?? "BillieWeather");
  pdf.setProducer("BillieWeather Reports");
  pdf.setLanguage(doc.locale);
  const created = new Date(doc.generatedAt);
  if (!Number.isNaN(created.getTime())) { pdf.setCreationDate(created); pdf.setModificationDate(created); }

  let fonts: Fonts;
  if (needsUnicodeFont(collectText(doc))) {
    const bytes = await loadUnicodeFont(doc, loadFont);
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(bytes, { subset: true });
    fonts = { regular: font, bold: font };
  } else {
    fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  }

  const L = doc.labels;
  const layout = new Layout(pdf, doc, fonts, charts);

  // Cover block.
  if (doc.brand) { layout.y -= 4; layout.paragraph(doc.brand.toUpperCase(), T.note, { bold: true, color: C.accent, gapAfter: 2 }); }
  layout.paragraph(doc.title, T.title, { bold: true, gapAfter: 6 });
  if (doc.description) layout.paragraph(doc.description, T.body + 1, { color: C.muted, gapAfter: 4 });
  layout.paragraph(subtitleLine(doc), T.note + 0.5, { color: C.muted, gapAfter: 4 });
  layout.page.drawLine({ start: { x: layout.left, y: layout.y }, end: { x: layout.left + layout.contentWidth, y: layout.y }, thickness: 1.2, color: C.ink });
  layout.y -= 6;

  for (const section of doc.sections) {
    for (let index = 0; index < section.blocks.length; index++) {
      const block = section.blocks[index];
      switch (block.kind) {
        case "heading": layout.heading(block.text, block.level, await blockHeight(layout, section.blocks[index + 1], charts)); break;
        case "paragraph": layout.paragraph(block.text, block.tone === "note" ? T.note : T.body, { color: block.tone === "body" ? C.ink : C.muted }); break;
        case "notes": layout.notes(block.items); break;
        case "kpis": layout.kpis(block.items); break;
        case "divider":
          layout.ensure(16); layout.y -= 8;
          layout.page.drawLine({ start: { x: layout.left, y: layout.y }, end: { x: layout.left + layout.contentWidth, y: layout.y }, thickness: 0.6, color: C.line });
          layout.y -= 8; break;
        case "table": layout.table(block.table); break;
        case "chart": {
          const rendered = charts.get(chartKey(block));
          if (rendered) {
            const image = await layout.image(chartKey(block), rendered.png);
            const box = layout.chartBox(image);
            layout.ensure(box.height + 16);
            layout.y -= box.height;
            layout.page.drawImage(image, { x: layout.left + (layout.contentWidth - box.width) / 2, y: layout.y, width: box.width, height: box.height });
            layout.y -= 4;
            layout.paragraph(block.title, T.note, { color: C.muted, gapAfter: 8 });
          } else if (section.blocks[index + 1]?.kind !== "table") {
            layout.paragraph(L.chartUnavailable, T.note, { color: C.muted });
            layout.table(block.data);
          }
          break;
        }
      }
    }
  }

  // Appendix on a new page: data quality, methodology, exchange rates.
  if (doc.dataQuality || doc.methodology || doc.exchangeRates) {
    if (!layout.atTop) layout.newPage();
    if (doc.dataQuality) {
      layout.heading(L.dataQuality.title, 1, 40);
      for (const item of doc.dataQuality.items) layout.paragraph(`• ${item}`, T.body, { gapAfter: 2 });
    }
    if (doc.methodology) {
      layout.heading(L.methodology.title, 1, 40);
      for (const p of doc.methodology.paragraphs) layout.paragraph(p, T.body);
    }
    if (doc.exchangeRates) {
      layout.heading(L.exchangeRates.title, 1, layout.tableStartHeight(doc.exchangeRates));
      layout.table(doc.exchangeRates);
    } else if (doc.include.exchangeRates && doc.methodology) layout.paragraph(L.exchangeRates.none, T.note, { color: C.muted });
  }

  // Running header and footer (page count known now).
  const total = layout.pages.length;
  layout.pages.forEach((page, i) => {
    const width = page.getWidth();
    const right = width - MARGIN.side;
    const headerY = page.getHeight() - 34;
    const font = fonts.regular;
    const period = doc.period.text;
    const periodWidth = font.widthOfTextAtSize(clean(period), T.header);
    const title = layout.fit(doc.title, T.header, layout.contentWidth - periodWidth - 24);
    if (i > 0) {
      page.drawText(clean(title), { x: MARGIN.side, y: headerY, size: T.header, font, color: C.muted });
      page.drawText(clean(period), { x: right - periodWidth, y: headerY, size: T.header, font, color: C.muted });
      page.drawLine({ start: { x: MARGIN.side, y: headerY - 5 }, end: { x: right, y: headerY - 5 }, thickness: 0.4, color: C.line });
    }
    const footerY = 40;
    page.drawLine({ start: { x: MARGIN.side, y: footerY + 10 }, end: { x: right, y: footerY + 10 }, thickness: 0.4, color: C.line });
    const pageText = clean(fill(L.page, { page: i + 1, pages: total }));
    page.drawText(clean(doc.generatedOnText), { x: MARGIN.side, y: footerY, size: T.header, font, color: C.muted });
    page.drawText(pageText, { x: right - font.widthOfTextAtSize(pageText, T.header), y: footerY, size: T.header, font, color: C.muted });
    const disclaimer = layout.wrap(L.disclaimer, T.disclaimer, layout.contentWidth);
    disclaimer.slice(0, 2).forEach((line, k) => page.drawText(line, { x: MARGIN.side, y: footerY - 10 - k * 8, size: T.disclaimer, font, color: C.muted }));
  });

  return pdf.save({ useObjectStreams: true });
}

