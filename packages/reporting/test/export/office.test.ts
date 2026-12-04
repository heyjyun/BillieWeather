// DOCX, PPTX and ZIP report package: parsed back from the bytes and compared with the document model.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { buildDocument, chartPlaceholders, documentTables, exportBlock, exportReport, ExportError, parseCsv, pngSize, REPORT_FONT_FILE, tableCsv, type DocTable, type ExportInput } from "../../src/export";
import { unzipStored } from "../../src/zip";
import { definition, fakeRenderChart, FIXED_TIME, result } from "./fixtures";
import { assertValidPackage, assertWellFormedXml, openPackage } from "./ooxml";

const base: ExportInput = { definition: definition(), result: result(), locale: "en", options: {}, generatedAt: FIXED_TIME, renderChart: fakeRenderChart };
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const hostile = `<script>alert("x")</script> & ]]> '<w:t>' </a:t><p:sld> "quoted"`;

interface ParsedCell { text: string; right: boolean }
/** Line breaks and tabs as text, so a cell's text can be compared with the model's. */
const wordBreaks = (xml: string) => xml.replace(/<w:br\/>/g, "<w:t>\n</w:t>").replace(/<w:tab\/>/g, "<w:t>\t</w:t>");
const slideBreaks = (xml: string) => xml.replace(/<a:br>[\s\S]*?<\/a:br>/g, "<a:t>\n</a:t>");
/** Every w:tbl in a WordprocessingML part, as rows of cells. */
function wordTables(xml: string): ParsedCell[][][] {
  return [...xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((t) => [...t[1].matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)].map((r) =>
    [...r[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((c) => ({
      text: unescape([...wordBreaks(c[1]).matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join("")),
      right: /<w:jc w:val="right"\/>/.test(c[1]),
    }))));
}
/** Every a:tbl in a slide, as rows of cells. */
function slideTables(xml: string): ParsedCell[][][] {
  return [...xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)].map((t) => [...t[1].matchAll(/<a:tr [^>]*>([\s\S]*?)<\/a:tr>/g)].map((r) =>
    [...r[1].matchAll(/<a:tc>([\s\S]*?)<\/a:tc>/g)].map((c) => ({
      text: unescape([...slideBreaks(c[1]).matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join("")),
      right: /algn="r"/.test(c[1]),
    }))));
}
const wordText = (xml: string) => unescape([...xml.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join("\n"));
const slideText = (xml: string) => unescape([...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join("\n"));
const expected = (table: DocTable) => [
  table.columns.map((c) => ({ text: c.label, right: c.align === "right" })),
  ...table.rows.map((r) => r.map((c) => ({ text: c.text, right: c.align === "right" }))),
  ...(table.totals ? [table.totals.map((c) => ({ text: c.text, right: c.align === "right" }))] : []),
];
const shownTables = (input: ExportInput) => {
  const doc = buildDocument(input);
  return doc.sections.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "table" ? [b.table] : [])));
};

describe("DOCX export", () => {
  it("is a valid WordprocessingML package: content types, rels, styles, header/footer with page fields", async () => {
    const out = await exportReport("docx", base);
    expect(out.mime).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(out.filename).toMatch(/^billieweather-household-report-h1-2026-2026-01-01-to-2026-06-30-2026-07-01\.docx$/);
    const files = assertValidPackage(out.bytes);
    for (const part of ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/document.xml", "word/_rels/document.xml.rels", "word/styles.xml", "word/settings.xml", "word/header1.xml", "word/footer1.xml"]) expect(files.has(part), part).toBe(true);
    const { text } = openPackage(out.bytes);
    expect(text("[Content_Types].xml")).toContain(`PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"`);
    expect(text("_rels/.rels")).toContain(`Target="word/document.xml"`);
    const document = text("word/document.xml");
    expect(document).toMatch(/<w:headerReference w:type="default" r:id="rIdHeader1"\/><w:footerReference w:type="default" r:id="rIdFooter1"\/><w:pgSz w:w="11906" w:h="16838"\/>/);
    const footer = text("word/footer1.xml");
    expect(footer).toContain("<w:instrText xml:space=\"preserve\"> PAGE </w:instrText>");
    expect(footer).toContain("<w:instrText xml:space=\"preserve\"> NUMPAGES </w:instrText>");
    expect(wordText(footer)).toContain("Page \n1\n of \n1");
    expect(wordText(text("word/header1.xml"))).toContain("BillieWeather · Household report H1 2026");
    for (const id of ["Heading1", "Heading2", "Title", "ReportTable"]) expect(text("word/styles.xml")).toContain(`w:styleId="${id}"`);
    expect(text("docProps/core.xml")).toContain("<dc:title>Household report H1 2026</dc:title>");
  });

  it("has native headings and tables whose cell text and alignment match the document model", async () => {
    const out = await exportReport("docx", base);
    const document = openPackage(out.bytes).text("word/document.xml");
    const doc = buildDocument(base);
    const headings = [...document.matchAll(/<w:pStyle w:val="Heading1"\/><\/w:pPr>([\s\S]*?)<\/w:p>/g)].map((m) => wordText(m[1]));
    expect(headings).toEqual([...doc.sections.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "heading" && b.level === 1 ? [b.text] : []))), "Data quality", "Methodology", "Exchange rates"]);
    const tables = wordTables(document);
    for (const table of [...shownTables(base), doc.exchangeRates!]) {
      expect(tables, table.title).toContainEqual(expected(table));
    }
    // Numbers: right-aligned, formatted exactly as the model formats them ("—" for unknown, never 0).
    const income = tables.find((t) => t[0][0].text === "Date" && t[0][1]?.text === "Income")!;
    expect(income[1][1]).toEqual({ text: "$5,120.00", right: true });
    expect(income.at(-1)![0].text).toBe("Total");
    const accounts = tables.find((t) => t[1]?.[0].text === "Checking" && t[0].length === 3)!;
    expect(accounts[1][2]).toEqual({ text: "—", right: true });
    // KPI table and header row repeated on every page.
    expect(tables.some((t) => t[0][0].text === "Metric" && t[1][0].text === "Income")).toBe(true);
    expect(document).toContain("<w:tblHeader/>");
  });

  it("embeds every chart as an inline PNG image scaled to the text width", async () => {
    const out = await exportReport("docx", base);
    const { files, text } = openPackage(out.bytes);
    const doc = buildDocument(base);
    const charts = chartPlaceholders(doc);
    const media = [...files.keys()].filter((n) => n.startsWith("word/media/"));
    expect(media.length).toBe(charts.length);
    const rels = text("word/_rels/document.xml.rels");
    const document = text("word/document.xml");
    for (const name of media) {
      expect(files.get(name)!.subarray(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
      const rId = new RegExp(`Id="([^"]+)" Type="[^"]+/image" Target="${name.replace("word/", "")}"`).exec(rels)?.[1];
      expect(rId, name).toBeTruthy();
      expect(document).toContain(`<a:blip r:embed="${rId}"/>`);
    }
    const contentWidthEmu = (11906 - 2 * 1080) * 635;
    const drawings = [...document.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>[\s\S]*?<a:blip r:embed="([^"]+)"\/>/g)];
    expect(drawings.length).toBe(charts.length);
    for (const m of drawings) {
      const target = new RegExp(`Id="${m[3]}" Type="[^"]+" Target="([^"]+)"`).exec(rels)![1];
      const png = pngSize(files.get(`word/${target}`)!);
      expect(Number(m[1])).toBeLessThanOrEqual(contentWidthEmu);
      expect(Number(m[1]) / Number(m[2])).toBeCloseTo(png.width / png.height, 2);
    }
    // Without a renderer: no media, the chart data is still in tables.
    const plain = await exportReport("docx", { ...base, renderChart: undefined });
    expect([...openPackage(plain.bytes).files.keys()].some((n) => n.startsWith("word/media/"))).toBe(false);
    expect(wordText(openPackage(plain.bytes).text("word/document.xml"))).toContain("Chart image not available");
  });

  it("preserves zh-CN text as UTF-8 with East Asian fonts and language tags", async () => {
    const def = definition({ title: "家庭财务报告 2026 上半年", description: "收入、支出与余额。" });
    def.blocks.push({ id: "zh_text", type: "text", title: "备注", text: "三月份房租上涨。\n第二行：¥1,234" });
    const input = { ...base, definition: def, locale: "zh-CN" };
    const out = await exportReport("docx", input);
    assertValidPackage(out.bytes);
    const { files, text } = openPackage(out.bytes);
    const document = decode(files.get("word/document.xml")!);
    const all = wordText(document);
    for (const phrase of ["家庭财务报告 2026 上半年", "收入、支出与余额。", "备注", "三月份房租上涨。", "第二行：¥1,234", "数据质量"]) expect(all).toContain(phrase);
    expect(text("word/styles.xml")).toContain(`w:eastAsia="Microsoft YaHei"`);
    expect(text("word/styles.xml")).toContain(`<w:lang w:val="zh-CN" w:eastAsia="zh-CN"`);
    expect(text("docProps/core.xml")).toContain("<dc:title>家庭财务报告 2026 上半年</dc:title>");
    for (const table of shownTables(input)) expect(wordTables(document), table.title).toContainEqual(expected(table));
  });

  it("escapes hostile titles, text and table content", async () => {
    const def = definition({ title: `Report ${hostile}`, description: hostile });
    def.blocks.push({ id: "evil", type: "text", title: hostile, text: `${hostile}\u0001\u000b` });
    const out = await exportReport("docx", { ...base, definition: def });
    assertValidPackage(out.bytes);
    const { text } = openPackage(out.bytes);
    const document = text("word/document.xml");
    expect(document).not.toContain("<script>");
    expect(wordText(document)).toContain(hostile);
    expect(wordText(text("word/header1.xml"))).toContain(`Report ${hostile}`);
    expect(text("docProps/core.xml")).toContain("&lt;script&gt;");
    // Table cells from the fixture: "Grocer <b>One</b>" and the formula-looking merchant stay literal text.
    expect(wordText(document)).toContain("Grocer <b>One</b>");
  });

  it("honours page size and orientation, and is a report-only format", async () => {
    const out = await exportReport("docx", { ...base, options: { pageSize: "letter", orientation: "landscape" } });
    expect(openPackage(out.bytes).text("word/document.xml")).toContain(`<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>`);
    await expect(exportBlock("docx", { ...base, blockId: "top_merchants" })).rejects.toMatchObject({ code: "unsupported_scope" });
  });
});

const SLIDE_W = 12192000;
const SLIDE_H = 6858000;

function slides(bytes: Uint8Array) {
  const { files, text } = openPackage(bytes);
  const count = [...text("ppt/presentation.xml").matchAll(/<p:sldId /g)].length;
  return { files, text, count, slide: (i: number) => text(`ppt/slides/slide${i}.xml`), all: Array.from({ length: count }, (_, i) => text(`ppt/slides/slide${i + 1}.xml`)) };
}

describe("PPTX export", () => {
  it("is a valid PresentationML package with master, layout, theme and one part per slide", async () => {
    const out = await exportReport("pptx", base);
    expect(out.mime).toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
    const files = assertValidPackage(out.bytes);
    for (const part of ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "ppt/presentation.xml", "ppt/_rels/presentation.xml.rels", "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml", "ppt/theme/theme1.xml", "ppt/presProps.xml", "ppt/viewProps.xml", "ppt/tableStyles.xml"]) expect(files.has(part), part).toBe(true);
    const deck = slides(out.bytes);
    expect(deck.count).toBeGreaterThan(8);
    for (let i = 1; i <= deck.count; i++) {
      expect(files.has(`ppt/slides/slide${i}.xml`)).toBe(true);
      expect(deck.text("[Content_Types].xml")).toContain(`PartName="/ppt/slides/slide${i}.xml"`);
      expect(deck.text(`ppt/slides/_rels/slide${i}.xml.rels`)).toContain("slideLayout1.xml");
    }
    expect(deck.text("ppt/presentation.xml")).toContain(`<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/>`);
    // Title slide, then slide numbers on content slides.
    expect(slideText(deck.slide(1))).toContain("Household report H1 2026");
    expect(slideText(deck.slide(1))).toContain("Period: Jan 1, 2026 – Jun 30, 2026");
    expect(deck.slide(2)).toContain(`type="slidenum"`);
    // Methodology / data quality slide.
    const doc = buildDocument(base);
    const appendix = deck.all.find((s) => slideText(s).includes("Methodology"))!;
    expect(slideText(appendix)).toContain(doc.methodology!.paragraphs[0]);
    expect(slideText(appendix)).toContain(doc.dataQuality!.items[0]);
  });

  it("has native a:tbl tables whose rows (across paginated slides) match the document model", async () => {
    const out = await exportReport("pptx", base);
    const deck = slides(out.bytes);
    const tables = deck.all.flatMap(slideTables);
    for (const table of shownTables(base)) {
      const [header, ...rows] = expected(table);
      const pages = tables.filter((t) => JSON.stringify(t[0]) === JSON.stringify(header));
      expect(pages.length, table.title).toBeGreaterThan(0);
      const joined = pages.flatMap((t) => t.slice(1));
      for (const row of rows) expect(joined, table.title).toContainEqual(row);
    }
    const income = tables.find((t) => t[0][0].text === "Date" && t[0][1]?.text === "Income")!;
    expect(income[1][1]).toEqual({ text: "$5,120.00", right: true });
  });

  it("paginates long tables with the header on every slide and the totals once", async () => {
    const r = result();
    const register = r.blocks.transaction_register as { datasets: Record<string, { rows: unknown[][] }> };
    register.datasets.transactions.rows = Array.from({ length: 230 }, (_, i) => ["2026-06-01", `Purchase ${i}`, "Food", "Checking", 100 + i]);
    const input = { ...base, result: r };
    const out = await exportReport("pptx", input);
    assertValidPackage(out.bytes);
    const tables = slides(out.bytes).all.flatMap(slideTables).filter((t) => t[0][1]?.text === "Description");
    expect(tables.length).toBeGreaterThan(5);
    const rows = tables.flatMap((t) => t.slice(1)).map((r) => r[1].text);
    expect(rows).toEqual(Array.from({ length: 230 }, (_, i) => `Purchase ${i}`));
    for (const t of tables) expect(t.length).toBeLessThanOrEqual(25);
  });

  it("embeds each chart image once per chart slide, scaled to fit without clipping", async () => {
    const out = await exportReport("pptx", base);
    const deck = slides(out.bytes);
    const charts = chartPlaceholders(buildDocument(base));
    const media = [...deck.files.keys()].filter((n) => n.startsWith("ppt/media/"));
    expect(media.length).toBe(charts.length);
    let pictures = 0;
    deck.all.forEach((xml, i) => {
      const rels = deck.text(`ppt/slides/_rels/slide${i + 1}.xml.rels`);
      for (const m of xml.matchAll(/<p:pic>[\s\S]*?<a:blip r:embed="([^"]+)"\/>[\s\S]*?<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) {
        pictures++;
        expect(rels).toMatch(new RegExp(`Id="${m[1]}" Type="[^"]+/image" Target="../media/chart\\d+.png"`));
        const [x, y, w, h] = m.slice(2).map(Number);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThan(0);
        expect(x + w).toBeLessThanOrEqual(SLIDE_W);
        expect(y + h).toBeLessThanOrEqual(SLIDE_H - 320040);
        const target = new RegExp(`Id="${m[1]}" Type="[^"]+" Target="../([^"]+)"`).exec(rels)![1];
        const png = pngSize(deck.files.get(`ppt/${target}`)!);
        expect(w / h).toBeCloseTo(png.width / png.height, 2);
      }
    });
    expect(pictures).toBe(charts.length);
  });

  it("preserves zh-CN text and escapes hostile titles", async () => {
    const def = definition({ title: `家庭财务报告 ${hostile}`, description: "收入、支出与余额。" });
    def.blocks.push({ id: "zh_text", type: "text", title: "备注", text: "三月份房租上涨。" });
    const out = await exportReport("pptx", { ...base, definition: def, locale: "zh-CN" });
    assertValidPackage(out.bytes);
    const deck = slides(out.bytes);
    const all = deck.all.map((_x, i) => slideText(decode(deck.files.get(`ppt/slides/slide${i + 1}.xml`)!))).join("\n");
    for (const phrase of [`家庭财务报告 ${hostile}`, "收入、支出与余额。", "三月份房租上涨。", "计算方法", "数据质量"]) expect(all).toContain(phrase);
    expect(deck.slide(1)).toContain(`lang="zh-CN"`);
    expect(deck.slide(1)).toContain(`<a:ea typeface="Microsoft YaHei"/>`);
    for (const xml of deck.all) expect(xml).not.toContain("<script>");
  });

  it("refuses too many transactions with a typed error", async () => {
    const r = result();
    const register = r.blocks.transaction_register as { datasets: Record<string, { rows: unknown[][] }> };
    register.datasets.transactions.rows = Array.from({ length: 10_001 }, (_, i) => ["2026-01-01", `t${i}`, "Food", "Checking", 100]);
    for (const format of ["pptx", "docx", "zip"] as const) {
      await expect(exportReport(format, { ...base, result: r })).rejects.toBeInstanceOf(ExportError);
      await expect(exportReport(format, { ...base, result: r })).rejects.toMatchObject({ code: "too_many_transactions" });
    }
  });
});

describe("ZIP report package", () => {
  it("holds PDF, XLSX, per-table CSVs, chart SVGs, definition/result JSON and a README listing them", async () => {
    const out = await exportReport("zip", base);
    expect(out.mime).toBe("application/zip");
    expect(out.filename).toMatch(/\.zip$/);
    const files = unzipStored(out.bytes);
    const names = [...files.keys()];
    const stem = "report";
    const doc = buildDocument(base);
    const tables = documentTables(doc);
    const charts = chartPlaceholders(doc);
    expect(names[0]).toBe("README.txt");
    expect(names).toEqual(expect.arrayContaining([`${stem}.pdf`, `${stem}.xlsx`, "definition.json", "result.json"]));
    expect(names.filter((n) => n.startsWith("tables/") && n.endsWith(".csv")).length).toBe(tables.length);
    expect(names.filter((n) => n.startsWith("charts/") && n.endsWith(".svg")).length).toBe(charts.length);
    expect(names.length).toBe(1 + 2 + tables.length + charts.length + 2);
    for (const name of names) expect(name).toMatch(/^[A-Za-z0-9._/-]+$/);

    const readme = decode(files.get("README.txt")!);
    for (const name of names) expect(readme).toContain(`- ${name}`);
    expect(readme).toContain("Report package: Household report H1 2026");

    const pdf = await PDFDocument.load(files.get(`${stem}.pdf`)!);
    expect(pdf.getTitle()).toBe("Household report H1 2026");
    assertValidPackage(files.get(`${stem}.xlsx`)!);
    // CSVs are exactly the per-table CSV export, in document order.
    const csvs = names.filter((n) => n.startsWith("tables/"));
    csvs.forEach((name, i) => {
      expect(decode(files.get(name)!)).toBe(tableCsv(tables[i], doc.exponent));
      expect(parseCsv(decode(files.get(name)!))[0]).toEqual(tables[i].columns.map((c) => c.label));
    });
    for (const name of names.filter((n) => n.startsWith("charts/"))) {
      const svg = decode(files.get(name)!);
      assertWellFormedXml(svg, name);
      expect(svg).not.toMatch(/<script|onload=|onclick=|https?:\/\/evil/i);
    }
    expect(JSON.parse(decode(files.get("definition.json")!))).toEqual(JSON.parse(JSON.stringify(base.definition)));
    const parsed = JSON.parse(decode(files.get("result.json")!));
    expect(parsed.result.calculationVersion).toBe(base.result.calculationVersion);
    expect(JSON.stringify(parsed)).not.toContain("contributors");
  });

  it("zh-CN: README translated, PDF needs the bundled font (typed error without it)", async () => {
    const def = definition({ title: "家庭财务报告" });
    await expect(exportReport("zip", { ...base, definition: def, locale: "zh-CN" })).rejects.toMatchObject({ code: "font_required" });
    const font = new Uint8Array(readFileSync(join(__dirname, "../../assets/fonts", REPORT_FONT_FILE)));
    const out = await exportReport("zip", { ...base, definition: def, locale: "zh-CN", loadFont: async () => font });
    const files = unzipStored(out.bytes);
    const readme = decode(files.get("README.txt")!);
    expect(readme).toContain("报告文件包: 家庭财务报告");
    expect(readme).toContain("内容:");
    expect([...files.keys()].every((n) => /^[A-Za-z0-9._/-]+$/.test(n))).toBe(true);
    const pdfName = "report.pdf";
    expect((await PDFDocument.load(files.get(pdfName)!)).getTitle()).toBe("家庭财务报告");
    expect(files.has("fonts/OFL.txt")).toBe(false);
  }, 60_000);

  it("carries the font licence as fonts/OFL.txt when the PDF embeds the bundled font", async () => {
    const def = definition({ title: "家庭财务报告" });
    const font = new Uint8Array(readFileSync(join(__dirname, "../../assets/fonts", REPORT_FONT_FILE)));
    const license = readFileSync(join(__dirname, "../../assets/fonts/OFL.txt"), "utf8");
    const out = await exportReport("zip", { ...base, definition: def, locale: "zh-CN", loadFont: async () => font, loadFontLicense: async () => license });
    const files = unzipStored(out.bytes);
    expect(decode(files.get("fonts/OFL.txt")!)).toContain("SIL Open Font License");
    expect(decode(files.get("README.txt")!)).toContain("fonts/OFL.txt — 字体许可证。");
    // Latin-only reports use the standard PDF fonts: no licence file.
    const latin = unzipStored((await exportReport("zip", { ...base, loadFontLicense: async () => license })).bytes);
    expect(latin.has("fonts/OFL.txt")).toBe(false);
  }, 60_000);
});
