// DOCX (WordprocessingML) from the export document: native headings (Heading1–3 styles, so Word's
// navigation pane and table of contents see them), paragraphs, native tables (w:tbl, repeated header
// row, right-aligned numeric cells, bold totals), KPI tables, charts as inline PNG images scaled to the
// text width, and a running header (brand · title) and footer (generated on · Page X of Y as PAGE /
// NUMPAGES fields). The package carries content types, relationships, styles, settings and core
// properties. No external relationships: every image is embedded.
import { zipStored } from "../zip";
import { chartKey, type ChartImages } from "./charts";
import { subtitleLine, type DocBlock, type DocCell, type DocKpi, type DocTable, type ReportDocument } from "./document";
import { contentTypesXml, CORE_REL, CORE_TYPE, corePropsXml, eastAsiaFont, relsXml, XML_HEAD } from "./ooxml";
import { esc, pngSize, utf8 } from "./shared";

const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const DRAWING_NS = `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;
const DOC_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/** Page geometry in twips (1/1440 inch). */
function geometry(doc: ReportDocument) {
  const [w, h] = doc.page.size === "letter" ? [12240, 15840] : [11906, 16838];
  const [width, height] = doc.page.orientation === "landscape" ? [h, w] : [w, h];
  const margin = 1080; // 0.75 in
  return { width, height, margin, contentWidth: width - 2 * margin, contentHeight: height - 2 * margin };
}

/** Runs for text, with line breaks as <w:br/> and tabs as <w:tab/>. */
function runs(text: string, props = ""): string {
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : "";
  return text.split("\n").map((line, i) => {
    const parts = line.split("\t").map((part) => `<w:t xml:space="preserve">${esc(part)}</w:t>`).join("<w:tab/>");
    return `<w:r>${rPr}${i ? "<w:br/>" : ""}${parts}</w:r>`;
  }).join("");
}

const para = (text: string, style?: string, props = "", pPr = "") =>
  `<w:p>${style || pPr ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${pPr}</w:pPr>` : ""}${runs(text, props)}</w:p>`;

/** Column widths in twips, proportional to the longest text in each column (bounded). */
function columnWidths(header: string[], body: string[][], total: number): number[] {
  const len = (s: string) => [...s].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0);
  const weights = header.map((h, i) => Math.min(40, Math.max(4, len(h), ...body.map((r) => len(r[i] ?? "")))));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const widths = weights.map((w) => Math.floor((w / sum) * total));
  widths[widths.length - 1] += total - widths.reduce((a, b) => a + b, 0);
  return widths;
}

function tableXml(header: Array<{ text: string; right: boolean }>, body: Array<Array<{ text: string; right: boolean }>>, totals: Array<{ text: string; right: boolean }> | null, width: number): string {
  if (!header.length) return "";
  const widths = columnWidths(header.map((h) => h.text), [...body, ...(totals ? [totals] : [])].map((r) => r.map((c) => c.text)), width);
  const cell = (c: { text: string; right: boolean }, i: number, kind: "head" | "body" | "total") => {
    const shade = kind === "head" ? `<w:shd w:val="clear" w:color="auto" w:fill="F3F1E6"/>` : "";
    const border = kind === "total" ? `<w:tcBorders><w:top w:val="single" w:sz="12" w:space="0" w:color="1D2321"/></w:tcBorders>` : "";
    const jc = c.right ? `<w:jc w:val="right"/>` : "";
    const bold = kind === "body" ? "" : "<w:b/><w:bCs/>";
    return `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${border}${shade}</w:tcPr><w:p><w:pPr><w:pStyle w:val="TableText"/>${jc}</w:pPr>${runs(c.text, bold)}</w:p></w:tc>`;
  };
  const rows = [
    `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${header.map((c, i) => cell(c, i, "head")).join("")}</w:tr>`,
    ...body.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((c, i) => cell(c, i, "body")).join("")}</w:tr>`),
    ...(totals ? [`<w:tr><w:trPr><w:cantSplit/></w:trPr>${totals.map((c, i) => cell(c, i, "total")).join("")}</w:tr>`] : []),
  ];
  return `<w:tbl><w:tblPr><w:tblStyle w:val="ReportTable"/><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows.join("")}</w:tbl><w:p><w:pPr><w:pStyle w:val="AfterTable"/></w:pPr></w:p>`;
}

const docCell = (cell: DocCell) => ({ text: cell.text, right: cell.align === "right" });

function docTable(table: DocTable, width: number): string {
  return tableXml(
    table.columns.map((c) => ({ text: c.label, right: c.align === "right" })),
    table.rows.map((row) => row.map(docCell)),
    table.totals ? table.totals.map(docCell) : null,
    width,
  );
}

function kpiTable(doc: ReportDocument, items: DocKpi[], width: number): string {
  const L = doc.labels;
  const hasComparison = items.some((k) => k.comparison);
  const hasChange = items.some((k) => k.change);
  const header = [{ text: L.metric, right: false }, { text: L.value, right: true }, ...(hasComparison ? [{ text: L.comparison, right: true }] : []), ...(hasChange ? [{ text: L.change, right: true }] : [])];
  const body = items.map((k) => [
    { text: k.label, right: false }, docCell(k.value),
    ...(hasComparison ? [k.comparison ? docCell(k.comparison) : { text: "", right: true }] : []),
    ...(hasChange ? [k.change ? docCell(k.change) : { text: "", right: true }] : []),
  ]);
  return tableXml(header, body, null, width);
}

interface Media { rId: string; name: string; png: Uint8Array }

function imageXml(media: Media, id: number, title: string, cx: number, cy: number): string {
  return `<w:p><w:pPr><w:pStyle w:val="Figure"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Chart ${id}" descr="${esc(title)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(media.name)}" descr="${esc(title)}"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="${media.rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

/** "Page {page} of {pages}" with PAGE / NUMPAGES fields in place of the placeholders. */
function pageFieldRuns(template: string): string {
  const field = (name: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${name} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  return template.split(/(\{page\}|\{pages\})/).map((part) => (part === "{page}" ? field("PAGE") : part === "{pages}" ? field("NUMPAGES") : part ? runs(part) : "")).join("");
}

function stylesXml(doc: ReportDocument): string {
  const ea = eastAsiaFont(doc.locale);
  const style = (id: string, name: string, pPr: string, rPr: string, extra = "") =>
    `<w:style w:type="paragraph"${id === "Normal" ? ` w:default="1"` : ""} w:styleId="${id}"><w:name w:val="${name}"/>${id === "Normal" ? "" : `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>`}${extra}<w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
  return `${XML_HEAD}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="${esc(ea)}" w:cs="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="${esc(doc.locale)}" w:eastAsia="${esc(doc.locale)}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + style("Normal", "Normal", "", `<w:color w:val="1D2321"/>`)
    + style("Title", "Title", `<w:spacing w:before="0" w:after="120"/>`, `<w:b/><w:bCs/><w:sz w:val="48"/><w:szCs w:val="48"/>`)
    + style("Brand", "Brand", `<w:spacing w:after="40"/>`, `<w:b/><w:caps/><w:color w:val="8A6D00"/><w:sz w:val="18"/><w:szCs w:val="18"/>`)
    + style("Subtitle", "Subtitle", `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="1D2321"/></w:pBdr><w:spacing w:after="240"/>`, `<w:color w:val="5D6763"/>`)
    + style("Heading1", "heading 1", `<w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="2" w:color="D9DED9"/></w:pBdr><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/>`, `<w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/>`)
    + style("Heading2", "heading 2", `<w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/>`, `<w:b/><w:bCs/><w:sz w:val="26"/><w:szCs w:val="26"/>`)
    + style("Heading3", "heading 3", `<w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/>`, `<w:b/><w:bCs/><w:sz w:val="22"/><w:szCs w:val="22"/>`)
    + style("Muted", "Muted", "", `<w:color w:val="5D6763"/>`)
    + style("Note", "Note", `<w:spacing w:after="60"/>`, `<w:color w:val="5D6763"/><w:sz w:val="18"/><w:szCs w:val="18"/>`)
    + style("TableText", "Table Text", `<w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/>`, `<w:sz w:val="18"/><w:szCs w:val="18"/>`)
    + style("AfterTable", "After Table", `<w:spacing w:after="120"/>`, `<w:sz w:val="8"/><w:szCs w:val="8"/>`)
    + style("Figure", "Figure", `<w:keepNext/><w:jc w:val="center"/><w:spacing w:before="120" w:after="40"/>`, "")
    + style("Caption", "caption", `<w:jc w:val="center"/><w:spacing w:after="200"/>`, `<w:color w:val="5D6763"/><w:sz w:val="18"/><w:szCs w:val="18"/>`)
    + style("Divider", "Divider", `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="D9DED9"/></w:pBdr><w:spacing w:before="120" w:after="240"/>`, "")
    + style("Header", "header", `<w:tabs><w:tab w:val="right" w:pos="${geometry(doc).contentWidth}"/></w:tabs><w:spacing w:after="0"/>`, `<w:color w:val="5D6763"/><w:sz w:val="16"/><w:szCs w:val="16"/>`)
    + style("Footer", "footer", `<w:tabs><w:tab w:val="right" w:pos="${geometry(doc).contentWidth}"/></w:tabs><w:spacing w:after="0"/>`, `<w:color w:val="5D6763"/><w:sz w:val="16"/><w:szCs w:val="16"/>`)
    + `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
    + `<w:style w:type="table" w:styleId="ReportTable"><w:name w:val="Report Table"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="D9DED9"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D9DED9"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9DED9"/></w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
    + `</w:styles>`;
}

/** The DOCX package bytes for a report document. */
export function reportDocx(doc: ReportDocument, charts: ChartImages): Uint8Array {
  const L = doc.labels;
  const g = geometry(doc);
  const body: string[] = [];
  const media: Media[] = [];
  const mediaByKey = new Map<string, Media>();
  let drawingId = 0;

  if (doc.brand) body.push(para(doc.brand, "Brand"));
  body.push(para(doc.title, "Title"));
  if (doc.description) body.push(para(doc.description, "Muted"));
  body.push(para(subtitleLine(doc), "Subtitle"));

  const chartXml = (block: Extract<DocBlock, { kind: "chart" }>): string | null => {
    const image = charts.get(chartKey(block));
    if (!image) return null;
    const key = chartKey(block);
    let item = mediaByKey.get(key);
    if (!item) {
      item = { rId: `rIdImg${media.length + 1}`, name: `chart${media.length + 1}.png`, png: image.png };
      media.push(item);
      mediaByKey.set(key, item);
    }
    const { width, height } = pngSize(image.png);
    // Fit the text width, and at most 55% of the text height, keeping the image's aspect ratio.
    const maxW = g.contentWidth * 635;
    const maxH = Math.floor(g.contentHeight * 0.55) * 635;
    const scale = Math.min(maxW / width, maxH / height);
    drawingId += 1;
    return imageXml(item, drawingId, block.title, Math.round(width * scale), Math.round(height * scale)) + para(block.title, "Caption");
  };

  for (const section of doc.sections) {
    section.blocks.forEach((block, index) => {
      switch (block.kind) {
        case "heading": body.push(para(block.text, `Heading${block.level}`)); break;
        case "paragraph": body.push(para(block.text, block.tone === "body" ? undefined : block.tone === "muted" ? "Muted" : "Note")); break;
        case "divider": body.push(`<w:p><w:pPr><w:pStyle w:val="Divider"/></w:pPr></w:p>`); break;
        case "notes": for (const item of block.items) body.push(para(`• ${item}`, "Note")); break;
        case "kpis": body.push(kpiTable(doc, block.items, g.contentWidth)); break;
        case "table": body.push(docTable(block.table, g.contentWidth)); break;
        case "chart": {
          const xml = chartXml(block);
          if (xml) body.push(xml);
          else {
            body.push(para(L.chartUnavailable, "Note"));
            if (section.blocks[index + 1]?.kind !== "table") body.push(docTable(block.data, g.contentWidth));
          }
          break;
        }
      }
    });
  }

  const appendix: string[] = [];
  if (doc.dataQuality) {
    appendix.push(para(L.dataQuality.title, "Heading1"));
    for (const item of doc.dataQuality.items) appendix.push(para(`• ${item}`));
  }
  if (doc.methodology) {
    appendix.push(para(L.methodology.title, "Heading1"));
    for (const p of doc.methodology.paragraphs) appendix.push(para(p));
  }
  if (doc.exchangeRates) {
    appendix.push(para(L.exchangeRates.title, "Heading1"));
    appendix.push(docTable(doc.exchangeRates, g.contentWidth));
  } else if (doc.include.exchangeRates && doc.methodology) appendix.push(para(L.exchangeRates.none, "Note"));
  if (appendix.length) {
    body.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);
    body.push(...appendix);
  }
  body.push(para(doc.generatedOnText, "Note"));
  body.push(para(L.disclaimer, "Note"));

  const sectPr = `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader1"/><w:footerReference w:type="default" r:id="rIdFooter1"/><w:pgSz w:w="${g.width}" w:h="${g.height}"${doc.page.orientation === "landscape" ? ` w:orient="landscape"` : ""}/><w:pgMar w:top="${g.margin}" w:right="${g.margin}" w:bottom="${g.margin}" w:left="${g.margin}" w:header="540" w:footer="540" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>`;
  const documentXml = `${XML_HEAD}<w:document ${W_NS} ${DRAWING_NS}><w:body>${body.join("")}${sectPr}</w:body></w:document>`;
  const headerText = [doc.brand, doc.title].filter(Boolean).join(" · ");
  const headerXml = `${XML_HEAD}<w:hdr ${W_NS}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr>${runs(headerText)}<w:r><w:tab/></w:r>${runs(doc.period.text)}</w:p></w:hdr>`;
  const footerXml = `${XML_HEAD}<w:ftr ${W_NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${runs(doc.generatedOnText)}<w:r><w:tab/></w:r>${pageFieldRuns(L.page)}</w:p></w:ftr>`;
  const settingsXml = `${XML_HEAD}<w:settings ${W_NS}><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

  return zipStored([
    { name: "[Content_Types].xml", data: utf8(contentTypesXml([
      ["/word/document.xml", `${DOC_TYPE}.document.main+xml`],
      ["/word/styles.xml", `${DOC_TYPE}.styles+xml`],
      ["/word/settings.xml", `${DOC_TYPE}.settings+xml`],
      ["/word/header1.xml", `${DOC_TYPE}.header+xml`],
      ["/word/footer1.xml", `${DOC_TYPE}.footer+xml`],
      CORE_TYPE,
    ], [["png", "image/png"]])) },
    { name: "_rels/.rels", data: utf8(relsXml([{ id: "rId1", type: "officeDocument", target: "word/document.xml" }, { id: "rId2", ...CORE_REL }])) },
    { name: "docProps/core.xml", data: utf8(corePropsXml(doc)) },
    { name: "word/document.xml", data: utf8(documentXml) },
    { name: "word/_rels/document.xml.rels", data: utf8(relsXml([
      { id: "rIdStyles", type: "styles", target: "styles.xml" },
      { id: "rIdSettings", type: "settings", target: "settings.xml" },
      { id: "rIdHeader1", type: "header", target: "header1.xml" },
      { id: "rIdFooter1", type: "footer", target: "footer1.xml" },
      ...media.map((m) => ({ id: m.rId, type: "image", target: `media/${m.name}` })),
    ])) },
    { name: "word/styles.xml", data: utf8(stylesXml(doc)) },
    { name: "word/settings.xml", data: utf8(settingsXml) },
    { name: "word/header1.xml", data: utf8(headerXml) },
    { name: "word/footer1.xml", data: utf8(footerXml) },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.png })),
  ]);
}
