// PPTX (PresentationML) from the export document, 16:9. Slides:
//   1. title slide (brand, title, description, period · comparison · currency, generated on);
//   2. per section: a text slide for headings/paragraphs/KPIs/notes, one slide per chart (the PNG scaled
//      to fit the free area without clipping, aspect ratio kept, centred), and table slides (native a:tbl,
//      right-aligned numbers, header repeated, rows paginated to fit, totals on the last page);
//   3. data quality & methodology (and exchange rates) at the end.
// All text is native (a:t, language tagged), every slide carries a footer with the slide number field.
// One master, one blank layout and one theme; no external relationships.
import { zipStored } from "../zip";
import { chartKey, type ChartImages } from "./charts";
import { subtitleLine, type DocBlock, type DocCell, type DocKpi, type DocTable, type ReportDocument } from "./document";
import { EXPORT_LIMITS, ExportError } from "./errors";
import { contentTypesXml, CORE_REL, CORE_TYPE, corePropsXml, eastAsiaFont, relsXml, XML_HEAD } from "./ooxml";
import { esc, pngSize, utf8 } from "./shared";

const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const PML = "application/vnd.openxmlformats-officedocument.presentationml";

// Geometry in EMU (914400 per inch). 13.333 × 7.5 in.
const SLIDE_W = 12192000;
const SLIDE_H = 6858000;
const MARGIN = 457200; // 0.5 in
const CONTENT_W = SLIDE_W - 2 * MARGIN;
const TITLE_Y = 320040;
const TITLE_H = 640080;
const BODY_Y = TITLE_Y + TITLE_H + 91440;
const FOOTER_H = 320040;
const FOOTER_Y = SLIDE_H - FOOTER_H - 137160;
const BODY_BOTTOM = FOOTER_Y - 91440;
const PT = 12700; // EMU per point

interface Para { text: string; size: number; bold?: boolean; color?: string; align?: "l" | "r" | "ctr"; bullet?: boolean }
type Shape =
  | { kind: "text"; x: number; y: number; w: number; h: number; paras: Para[]; anchor?: "t" | "ctr" | "b" }
  | { kind: "table"; x: number; y: number; w: number; header: TCell[]; rows: TCell[][]; bold: boolean[]; size: number; rowH: number; widths: number[] }
  | { kind: "image"; x: number; y: number; w: number; h: number; media: number; title: string };
interface TCell { text: string; right: boolean }
interface Slide { shapes: Shape[]; footer: boolean }

const width = (text: string) => [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 1 : 0.55), 0);
/** Estimated wrapped line count of text at a point size within a box width (EMU). */
function lines(text: string, size: number, boxW: number): number {
  const perLine = Math.max(8, (boxW - 182880) / (size * PT));
  return text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(width(line) / perLine)), 0);
}
const paraHeight = (p: Para, boxW: number) => lines(p.text, p.size, boxW) * p.size * PT * 1.25 + p.size * PT * 0.35;

function runXml(text: string, p: Para, lang: string, ea: string): string {
  const rPr = `<a:rPr lang="${esc(lang)}" altLang="en-US" sz="${Math.round(p.size * 100)}"${p.bold ? ` b="1"` : ""} dirty="0"><a:solidFill><a:srgbClr val="${p.color ?? "1D2321"}"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="${esc(ea)}"/><a:cs typeface="Calibri"/></a:rPr>`;
  return text.split("\n").map((line, i) => `${i ? `<a:br>${rPr}</a:br>` : ""}<a:r>${rPr}<a:t>${esc(line)}</a:t></a:r>`).join("");
}

function parasXml(paras: Para[], lang: string, ea: string): string {
  return paras.map((p) => {
    const bullet = p.bullet ? ` marL="228600" indent="-228600"` : "";
    const pPr = `<a:pPr algn="${p.align ?? "l"}"${bullet}><a:spcAft><a:spcPts val="${Math.round(p.size * 35)}"/></a:spcAft>${p.bullet ? `<a:buFont typeface="Arial"/><a:buChar char="•"/>` : "<a:buNone/>"}</a:pPr>`;
    return `<a:p>${pPr}${runXml(p.text, p, lang, ea)}</a:p>`;
  }).join("") || `<a:p><a:endParaRPr lang="${esc(lang)}"/></a:p>`;
}

function shapeXml(shape: Shape, id: number, lang: string, ea: string, rIdOf: (media: number) => string): string {
  const xfrm = (x: number, y: number, w: number, h: number, tag = "a") => `<${tag}:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></${tag}:xfrm>`;
  if (shape.kind === "text") {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(shape.x, shape.y, shape.w, shape.h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${shape.anchor ?? "t"}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${parasXml(shape.paras, lang, ea)}</p:txBody></p:sp>`;
  }
  if (shape.kind === "image") {
    return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Chart ${id}" descr="${esc(shape.title)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rIdOf(shape.media)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(shape.x, shape.y, shape.w, shape.h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
  }
  const cell = (c: TCell, kind: "head" | "body" | "total", band: boolean) => {
    const p: Para = { text: c.text, size: shape.size, bold: kind !== "body", align: c.right ? "r" : "l" };
    const fill = kind === "head" ? "F3F1E6" : band ? "FAFAF6" : "FFFFFF";
    const line = (tag: string, w: number, color: string) => `<a:${tag} w="${w}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:${tag}>`;
    const borders = `${line("lnL", 0, "FFFFFF")}${line("lnR", 0, "FFFFFF")}${kind === "total" ? line("lnT", 19050, "1D2321") : line("lnT", 6350, "D9DED9")}${line("lnB", 6350, "D9DED9")}`;
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${p.align}"><a:buNone/></a:pPr>${runXml(p.text, p, lang, ea)}</a:p></a:txBody><a:tcPr marL="64008" marR="64008" marT="27432" marB="27432" anchor="ctr">${borders}<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill></a:tcPr></a:tc>`;
  };
  const rows = [
    `<a:tr h="${shape.rowH}">${shape.header.map((c) => cell(c, "head", false)).join("")}</a:tr>`,
    ...shape.rows.map((r, i) => `<a:tr h="${shape.rowH}">${r.map((c) => cell(c, shape.bold[i] ? "total" : "body", i % 2 === 1)).join("")}</a:tr>`),
  ];
  const h = shape.rowH * (shape.rows.length + 1);
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(shape.x, shape.y, shape.w, h, "p")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${shape.widths.map((w) => `<a:gridCol w="${w}"/>`).join("")}</a:tblGrid>${rows.join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function columnWidths(header: TCell[], body: TCell[][], total: number): number[] {
  const weights = header.map((h, i) => Math.min(36, Math.max(4, width(h.text), ...body.map((r) => width(r[i]?.text ?? "")))));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const widths = weights.map((w) => Math.floor((w / sum) * total));
  widths[widths.length - 1] += total - widths.reduce((a, b) => a + b, 0);
  return widths;
}

const tcell = (cell: DocCell): TCell => ({ text: cell.text, right: cell.align === "right" });

class Deck {
  slides: Slide[] = [];
  media: Uint8Array[] = [];
  mediaIndex = new Map<string, number>();
  constructor(readonly doc: ReportDocument) {}

  add(slide: Slide): void {
    if (this.slides.length >= EXPORT_LIMITS.pdfPages) throw new ExportError("too_many_pages", { limit: EXPORT_LIMITS.pdfPages, format: "pptx" });
    this.slides.push(slide);
  }

  titleShape(text: string, kicker?: string): Shape {
    const paras: Para[] = [...(kicker ? [{ text: kicker, size: 12, color: "8A6D00", bold: true }] : []), { text, size: 26, bold: true }];
    return { kind: "text", x: MARGIN, y: TITLE_Y, w: CONTENT_W, h: TITLE_H, paras, anchor: "b" };
  }

  /** Flows paragraphs onto slides titled `title`, continuing onto new slides when the body is full. */
  textSlides(title: string, paras: Para[], kicker?: string): void {
    const boxW = CONTENT_W;
    const available = BODY_BOTTOM - BODY_Y;
    let current: Para[] = [];
    let used = 0;
    const flush = () => {
      if (!current.length) return;
      this.add({ footer: true, shapes: [this.titleShape(title, kicker), { kind: "text", x: MARGIN, y: BODY_Y, w: boxW, h: available, paras: current }] });
      current = [];
      used = 0;
    };
    for (const para of paras) {
      // A paragraph taller than a whole slide is split into slide-sized pieces.
      for (const piece of this.split(para, boxW, available)) {
        const h = paraHeight(piece, boxW);
        if (used + h > available && current.length) flush();
        current.push(piece);
        used += h;
      }
    }
    flush();
  }

  split(para: Para, boxW: number, available: number): Para[] {
    if (paraHeight(para, boxW) <= available) return [para];
    const perLine = Math.max(8, (boxW - 182880) / (para.size * PT));
    const maxLines = Math.max(1, Math.floor(available / (para.size * PT * 1.25)) - 1);
    const budget = perLine * maxLines;
    const out: Para[] = [];
    let chunk = "";
    for (const ch of para.text) {
      if (width(chunk + ch) > budget) { out.push({ ...para, text: chunk }); chunk = ""; }
      chunk += ch;
    }
    if (chunk) out.push({ ...para, text: chunk });
    return out;
  }

  /** Native table across as many slides as its rows need; header on every slide, totals on the last. */
  tableSlides(title: string, header: TCell[], body: TCell[][], totals: TCell[] | null, notes: string[], kicker?: string): void {
    const cols = header.length;
    if (!cols) return;
    const size = cols <= 4 ? 12 : cols <= 7 ? 10 : 8;
    const rowH = Math.round(size * PT * 2.1);
    const notesH = notes.length ? notes.reduce((h, n) => h + paraHeight({ text: n, size: 10 }, CONTENT_W), 0) + 45720 : 0;
    const perSlide = Math.max(1, Math.floor((BODY_BOTTOM - BODY_Y - notesH) / rowH) - 1);
    const all = [...body.map((r) => ({ r, total: false })), ...(totals ? [{ r: totals, total: true }] : [])];
    const pages = Math.max(1, Math.ceil(all.length / perSlide));
    const widths = columnWidths(header, all.map((x) => x.r), CONTENT_W);
    for (let page = 0; page < pages; page++) {
      const slice = all.slice(page * perSlide, (page + 1) * perSlide);
      const shapes: Shape[] = [this.titleShape(pages > 1 ? `${title} (${page + 1}/${pages})` : title, kicker)];
      shapes.push({ kind: "table", x: MARGIN, y: BODY_Y, w: CONTENT_W, header, rows: slice.map((x) => x.r), bold: slice.map((x) => x.total), size, rowH, widths });
      if (page === pages - 1 && notes.length) {
        shapes.push({ kind: "text", x: MARGIN, y: BODY_BOTTOM - notesH, w: CONTENT_W, h: notesH, paras: notes.map((n) => ({ text: n, size: 10, color: "5D6763", bullet: true })), anchor: "b" });
      }
      this.add({ footer: true, shapes });
    }
  }

  docTableSlides(table: DocTable, notes: string[], kicker?: string): void {
    this.tableSlides(table.title, table.columns.map((c) => ({ text: c.label, right: c.align === "right" })), table.rows.map((r) => r.map(tcell)), table.totals ? table.totals.map(tcell) : null, notes, kicker);
  }

  kpiSlide(title: string, items: DocKpi[], notes: string[], kicker?: string): void {
    const L = this.doc.labels;
    const hasCmp = items.some((k) => k.comparison);
    const hasChg = items.some((k) => k.change);
    const header: TCell[] = [{ text: L.metric, right: false }, { text: L.value, right: true }, ...(hasCmp ? [{ text: L.comparison, right: true }] : []), ...(hasChg ? [{ text: L.change, right: true }] : [])];
    const body = items.map((k) => [{ text: k.label, right: false }, tcell(k.value), ...(hasCmp ? [k.comparison ? tcell(k.comparison) : { text: "", right: true }] : []), ...(hasChg ? [k.change ? tcell(k.change) : { text: "", right: true }] : [])]);
    this.tableSlides(title, header, body, null, notes, kicker);
  }

  chartSlide(block: Extract<DocBlock, { kind: "chart" }>, png: Uint8Array, notes: string[], kicker?: string): void {
    const key = chartKey(block);
    let media = this.mediaIndex.get(key);
    if (media === undefined) {
      media = this.media.length;
      this.media.push(png);
      this.mediaIndex.set(key, media);
    }
    const notesH = notes.length ? notes.reduce((h, n) => h + paraHeight({ text: n, size: 10 }, CONTENT_W), 0) + 45720 : 0;
    const boxW = CONTENT_W;
    const boxH = BODY_BOTTOM - BODY_Y - notesH;
    const { width: pw, height: ph } = pngSize(png);
    const scale = Math.min(boxW / pw, boxH / ph);
    const w = Math.floor(pw * scale);
    const h = Math.floor(ph * scale);
    const shapes: Shape[] = [this.titleShape(block.title, kicker), { kind: "image", x: MARGIN + Math.floor((boxW - w) / 2), y: BODY_Y + Math.floor((boxH - h) / 2), w, h, media, title: block.title }];
    if (notes.length) shapes.push({ kind: "text", x: MARGIN, y: BODY_BOTTOM - notesH, w: CONTENT_W, h: notesH, paras: notes.map((n) => ({ text: n, size: 10, color: "5D6763", bullet: true })), anchor: "b" });
    this.add({ footer: true, shapes });
  }
}

function buildDeck(doc: ReportDocument, charts: ChartImages): Deck {
  const L = doc.labels;
  const deck = new Deck(doc);
  // 1. Title slide.
  const titleParas: Para[] = [
    ...(doc.brand ? [{ text: doc.brand, size: 14, bold: true, color: "8A6D00" }] : []),
    { text: doc.title, size: 40, bold: true },
    ...(doc.description ? [{ text: doc.description, size: 18, color: "5D6763" }] : []),
  ];
  deck.add({ footer: false, shapes: [
    { kind: "text", x: MARGIN * 2, y: 1371600, w: SLIDE_W - MARGIN * 4, h: 2743200, paras: titleParas, anchor: "b" },
    { kind: "text", x: MARGIN * 2, y: 4206240, w: SLIDE_W - MARGIN * 4, h: 1371600, paras: [{ text: subtitleLine(doc), size: 14, color: "5D6763" }, { text: doc.generatedOnText, size: 12, color: "5D6763" }] },
  ] });

  // 2. Sections.
  for (const section of doc.sections) {
    const sectionTitle = section.title || (section.blocks.find((b) => b.kind === "heading") as { text?: string } | undefined)?.text || doc.title;
    const blocks = section.blocks;
    // Heading-only sections become divider slides.
    if (blocks.every((b) => b.kind === "heading" || b.kind === "divider")) {
      const text = blocks.filter((b): b is Extract<DocBlock, { kind: "heading" }> => b.kind === "heading").map((b) => b.text).join("\n");
      if (text) deck.add({ footer: true, shapes: [{ kind: "text", x: MARGIN * 2, y: 0, w: SLIDE_W - MARGIN * 4, h: SLIDE_H, paras: [{ text, size: 36, bold: true }], anchor: "ctr" }] });
      continue;
    }
    let text: Para[] = [];
    const flushText = () => { if (text.length) deck.textSlides(sectionTitle, text); text = []; };
    const notesAfter = (index: number): string[] => {
      const next = blocks[index + 1];
      return next?.kind === "notes" ? next.items : [];
    };
    const consumed = new Set<number>();
    for (let index = 0; index < blocks.length; index++) {
      if (consumed.has(index)) continue;
      const block = blocks[index];
      const kicker = sectionTitle;
      switch (block.kind) {
        case "heading": {
          if (block.level === 1 && block.text === sectionTitle) break;
          // A dataset subtitle directly above its chart/table is that slide's title already.
          const next = blocks[index + 1];
          const nextTitle = next?.kind === "chart" ? next.title : next?.kind === "table" ? next.table.title : null;
          if (nextTitle === block.text) break;
          text.push({ text: block.text, size: block.level === 1 ? 20 : 16, bold: true });
          break;
        }
        case "paragraph": text.push({ text: block.text, size: block.tone === "note" ? 12 : 16, color: block.tone === "body" ? undefined : "5D6763" }); break;
        case "divider": break;
        case "notes": for (const item of block.items) text.push({ text: item, size: 12, color: "5D6763", bullet: true }); break;
        case "kpis": {
          flushText();
          const notes = notesAfter(index);
          if (notes.length) consumed.add(index + 1);
          deck.kpiSlide(sectionTitle, block.items, notes);
          break;
        }
        case "table": {
          flushText();
          const notes = notesAfter(index);
          if (notes.length) consumed.add(index + 1);
          deck.docTableSlides(block.table, notes, block.table.title === sectionTitle ? undefined : kicker);
          break;
        }
        case "chart": {
          flushText();
          const image = charts.get(chartKey(block));
          const followedByTable = blocks[index + 1]?.kind === "table";
          if (image) {
            const notes = followedByTable ? [] : notesAfter(index);
            if (notes.length) consumed.add(index + 1);
            deck.chartSlide(block, image.png, notes, block.title === sectionTitle ? undefined : kicker);
          } else if (!followedByTable) {
            const notes = [L.chartUnavailable, ...notesAfter(index)];
            if (notes.length > 1) consumed.add(index + 1);
            deck.docTableSlides(block.data, notes, block.title === sectionTitle ? undefined : kicker);
          }
          break;
        }
      }
    }
    flushText();
  }

  // 3. Data quality & methodology.
  const appendix: Para[] = [];
  if (doc.dataQuality) {
    appendix.push({ text: L.dataQuality.title, size: 18, bold: true });
    for (const item of doc.dataQuality.items) appendix.push({ text: item, size: 13, bullet: true });
  }
  if (doc.methodology) {
    appendix.push({ text: L.methodology.title, size: 18, bold: true });
    for (const p of doc.methodology.paragraphs) appendix.push({ text: p, size: 13 });
    if (!doc.exchangeRates && doc.include.exchangeRates) appendix.push({ text: L.exchangeRates.none, size: 12, color: "5D6763" });
  }
  appendix.push({ text: L.disclaimer, size: 11, color: "5D6763" });
  const appendixTitle = [doc.dataQuality ? L.dataQuality.title : null, doc.methodology ? L.methodology.title : null].filter(Boolean).join(" · ") || doc.title;
  deck.textSlides(appendixTitle, appendix);
  if (doc.exchangeRates) deck.docTableSlides(doc.exchangeRates, []);
  return deck;
}

function slideXml(doc: ReportDocument, slide: Slide, number: number, total: number): string {
  const lang = doc.locale;
  const ea = eastAsiaFont(doc.locale);
  let id = 1;
  const shapes = slide.shapes.map((s) => shapeXml(s, ++id, lang, ea, (m) => `rIdImg${m + 1}`)).join("");
  let footer = "";
  if (slide.footer) {
    const left: Para = { text: [doc.brand, doc.title].filter(Boolean).join(" · "), size: 10, color: "5D6763" };
    const rPr = `<a:rPr lang="${esc(lang)}" sz="1000" dirty="0"><a:solidFill><a:srgbClr val="5D6763"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="${esc(ea)}"/></a:rPr>`;
    footer = shapeXml({ kind: "text", x: MARGIN, y: FOOTER_Y, w: CONTENT_W * 0.8, h: FOOTER_H, paras: [left], anchor: "ctr" }, ++id, lang, ea, () => "")
      + `<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="Slide Number ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${MARGIN + Math.round(CONTENT_W * 0.8)}" y="${FOOTER_Y}"/><a:ext cx="${Math.round(CONTENT_W * 0.2)}" cy="${FOOTER_H}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="r"><a:buNone/></a:pPr><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum">${rPr}<a:t>${number}</a:t></a:fld><a:r>${rPr}<a:t> / ${total}</a:t></a:r></a:p></p:txBody></p:sp>`;
  }
  return `${XML_HEAD}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}${footer}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const EMPTY_TREE = `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>`;

function themeXml(doc: ReportDocument): string {
  const ea = eastAsiaFont(doc.locale);
  const solid = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
  const fonts = (latin: string) => `<a:latin typeface="${latin}"/><a:ea typeface="${esc(ea)}"/><a:cs typeface=""/>`;
  return `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="BillieWeather Report"><a:themeElements><a:clrScheme name="BillieWeather"><a:dk1><a:srgbClr val="1D2321"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="3A4440"/></a:dk2><a:lt2><a:srgbClr val="F3F1E6"/></a:lt2><a:accent1><a:srgbClr val="C9A000"/></a:accent1><a:accent2><a:srgbClr val="2F6F8F"/></a:accent2><a:accent3><a:srgbClr val="5E8C4A"/></a:accent3><a:accent4><a:srgbClr val="B5543C"/></a:accent4><a:accent5><a:srgbClr val="6B5B95"/></a:accent5><a:accent6><a:srgbClr val="8A6D00"/></a:accent6><a:hlink><a:srgbClr val="2F6F8F"/></a:hlink><a:folHlink><a:srgbClr val="6B5B95"/></a:folHlink></a:clrScheme><a:fontScheme name="BillieWeather"><a:majorFont>${fonts("Calibri")}</a:majorFont><a:minorFont>${fonts("Calibri")}</a:minorFont></a:fontScheme><a:fmtScheme name="BillieWeather"><a:fillStyleLst>${solid("FFFFFF")}${solid("F3F1E6")}${solid("D9DED9")}</a:fillStyleLst><a:lnStyleLst><a:ln w="6350">${solid("D9DED9")}</a:ln><a:ln w="12700">${solid("5D6763")}</a:ln><a:ln w="19050">${solid("1D2321")}</a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${solid("FFFFFF")}${solid("FAFAF6")}${solid("F3F1E6")}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

/** The PPTX package bytes for a report document. */
export function reportPptx(doc: ReportDocument, charts: ChartImages): Uint8Array {
  const deck = buildDeck(doc, charts);
  const n = deck.slides.length;
  const files: Array<{ name: string; data: Uint8Array }> = [];
  const overrides: Array<[string, string]> = [
    ["/ppt/presentation.xml", `${PML}.presentation.main+xml`],
    ["/ppt/slideMasters/slideMaster1.xml", `${PML}.slideMaster+xml`],
    ["/ppt/slideLayouts/slideLayout1.xml", `${PML}.slideLayout+xml`],
    ["/ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"],
    ["/ppt/presProps.xml", `${PML}.presProps+xml`],
    ["/ppt/viewProps.xml", `${PML}.viewProps+xml`],
    ["/ppt/tableStyles.xml", "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"],
    CORE_TYPE,
  ];
  // Which media each slide uses (images are shared parts, referenced from every slide that shows them).
  deck.slides.forEach((slide, i) => {
    const used = [...new Set(slide.shapes.flatMap((s) => (s.kind === "image" ? [s.media] : [])))];
    overrides.push([`/ppt/slides/slide${i + 1}.xml`, `${PML}.slide+xml`]);
    files.push({ name: `ppt/slides/slide${i + 1}.xml`, data: utf8(slideXml(doc, slide, i + 1, n)) });
    files.push({ name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: utf8(relsXml([
      { id: "rIdLayout", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" },
      ...used.map((m) => ({ id: `rIdImg${m + 1}`, type: "image", target: `../media/chart${m + 1}.png` })),
    ])) });
  });
  deck.media.forEach((png, i) => files.push({ name: `ppt/media/chart${i + 1}.png`, data: png }));

  const presentation = `${XML_HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst>${deck.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rIdSlide${i + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="${esc(doc.locale)}"/></a:defPPr></p:defaultTextStyle></p:presentation>`;
  const master = `${XML_HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${EMPTY_TREE}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rIdLayout1"/></p:sldLayoutIdLst></p:sldMaster>`;
  const layout = `${XML_HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${EMPTY_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const presProps = `${XML_HEAD}<p:presentationPr ${NS}/>`;
  const viewProps = `${XML_HEAD}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`;
  const tableStyles = `${XML_HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;

  return zipStored([
    { name: "[Content_Types].xml", data: utf8(contentTypesXml(overrides, [["png", "image/png"]])) },
    { name: "_rels/.rels", data: utf8(relsXml([{ id: "rId1", type: "officeDocument", target: "ppt/presentation.xml" }, { id: "rId2", ...CORE_REL }])) },
    { name: "docProps/core.xml", data: utf8(corePropsXml(doc)) },
    { name: "ppt/presentation.xml", data: utf8(presentation) },
    { name: "ppt/_rels/presentation.xml.rels", data: utf8(relsXml([
      { id: "rIdMaster", type: "slideMaster", target: "slideMasters/slideMaster1.xml" },
      ...deck.slides.map((_, i) => ({ id: `rIdSlide${i + 1}`, type: "slide", target: `slides/slide${i + 1}.xml` })),
      { id: "rIdTheme", type: "theme", target: "theme/theme1.xml" },
      { id: "rIdPresProps", type: "presProps", target: "presProps.xml" },
      { id: "rIdViewProps", type: "viewProps", target: "viewProps.xml" },
      { id: "rIdTableStyles", type: "tableStyles", target: "tableStyles.xml" },
    ])) },
    { name: "ppt/presProps.xml", data: utf8(presProps) },
    { name: "ppt/viewProps.xml", data: utf8(viewProps) },
    { name: "ppt/tableStyles.xml", data: utf8(tableStyles) },
    { name: "ppt/slideMasters/slideMaster1.xml", data: utf8(master) },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: utf8(relsXml([{ id: "rIdLayout1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }, { id: "rIdTheme", type: "theme", target: "../theme/theme1.xml" }])) },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: utf8(layout) },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: utf8(relsXml([{ id: "rIdMaster", type: "slideMaster", target: "../slideMasters/slideMaster1.xml" }])) },
    { name: "ppt/theme/theme1.xml", data: utf8(themeXml(doc)) },
    ...files,
  ]);
}
