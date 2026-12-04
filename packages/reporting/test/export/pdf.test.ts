import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFName, PDFRawStream, PDFDict } from "pdf-lib";
import { buildDocument, collectText, exportReport, ExportError, needsUnicodeFont, REPORT_FONT_FILE, type LoadFont } from "../../src/export";
import { definition, fakeRenderChart, FIXED_TIME, result } from "./fixtures";

const FONT_DIR = join(__dirname, "../../assets/fonts");
const fontBytes = () => new Uint8Array(readFileSync(join(FONT_DIR, REPORT_FONT_FILE)));
const loadFont: LoadFont = async () => fontBytes();
const base = { definition: definition(), result: result(), locale: "en", options: {}, generatedAt: FIXED_TIME, renderChart: fakeRenderChart };

/** All decoded streams of a parsed PDF, by the dict they belong to. */
function streams(pdf: PDFDocument): Array<{ dict: PDFDict; data: Uint8Array }> {
  const out: Array<{ dict: PDFDict; data: Uint8Array }> = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const filter = object.dict.get(PDFName.of("Filter"));
    const data = filter === PDFName.of("FlateDecode") ? new Uint8Array(inflateSync(object.contents)) : object.contents;
    out.push({ dict: object.dict, data });
  }
  return out;
}
const fontObjects = (pdf: PDFDocument) => [...pdf.context.enumerateIndirectObjects()].map(([, o]) => o).filter((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of("Type")) === PDFName.of("Font"));

/** Unicode text the PDF declares through its ToUnicode CMaps (what copy/paste and search see). */
function toUnicodeText(pdf: PDFDocument): string {
  let text = "";
  for (const font of fontObjects(pdf)) {
    const ref = font.get(PDFName.of("ToUnicode"));
    if (!ref) continue;
    const stream = pdf.context.lookup(ref) as PDFRawStream;
    const cmap = new TextDecoder().decode(new Uint8Array(inflateSync(stream.contents)));
    for (const m of cmap.matchAll(/<[0-9A-Fa-f]+>\s*<([0-9A-Fa-f]+)>/g)) {
      const hex = m[1];
      const units: number[] = [];
      for (let i = 0; i < hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
      text += String.fromCharCode(...units);
    }
  }
  return text;
}

describe("PDF export", () => {
  it("English report: valid PDF, standard fonts, page count, metadata, running header/footer", async () => {
    const out = await exportReport("pdf", base);
    expect(out.mime).toBe("application/pdf");
    expect(new TextDecoder().decode(out.bytes.subarray(0, 5))).toBe("%PDF-");
    const pdf = await PDFDocument.load(out.bytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(3);
    expect(pdf.getTitle()).toBe("Household report H1 2026");
    const [w, h] = [pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()];
    expect([Math.round(w), Math.round(h)]).toEqual([595, 842]);
    const baseFonts = fontObjects(pdf).map((f) => f.get(PDFName.of("BaseFont"))?.toString());
    expect(baseFonts).toEqual(expect.arrayContaining(["/Helvetica", "/Helvetica-Bold"]));
    // The page content streams carry the footer text "Page x of y" on every page (WinAnsi strings).
    const content = streams(pdf).map((s) => new TextDecoder("latin1").decode(s.data)).join("\n");
    const pages = pdf.getPageCount();
    const hex = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").toUpperCase();
    for (let i = 1; i <= pages; i++) expect(content).toContain(`<${hex(`Page ${i} of ${pages}`)}>`);
    expect(content).toContain(`<${hex("Generated on Jul 1, 2026")}>`);
    // Charts are embedded PNG images (from the injected renderer).
    const images = streams(pdf).filter((s) => s.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
    expect(images.length).toBeGreaterThanOrEqual(4);
  });

  it("honours Letter landscape and paginates long tables with repeated headers, never splitting rows", async () => {
    const r = result();
    const register = r.blocks.transaction_register as { datasets: Record<string, { rows: unknown[][] }> };
    register.datasets.transactions.rows = Array.from({ length: 400 }, (_, i) => [`2026-06-${String((i % 28) + 1).padStart(2, "0")}`, `Entry ${i} ${"long description ".repeat(i % 5)}`, "Food", "Checking", 1000 + i]);
    const out = await exportReport("pdf", { ...base, result: r, options: { pageSize: "letter", orientation: "landscape" } });
    const pdf = await PDFDocument.load(out.bytes);
    expect([Math.round(pdf.getPage(0).getWidth()), Math.round(pdf.getPage(0).getHeight())]).toEqual([792, 612]);
    const pageStreams = pdf.getPages().map((page) => {
      const ref = page.node.get(PDFName.of("Contents"));
      const contents = pdf.context.lookup(ref);
      const list = contents instanceof PDFRawStream ? [contents] : (contents as unknown as { asArray(): unknown[] }).asArray().map((r) => pdf.context.lookup(r as never) as PDFRawStream);
      return list.map((s) => new TextDecoder("latin1").decode(new Uint8Array(inflateSync(s.contents)))).join("\n");
    });
    const hex = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").toUpperCase();
    const headerCell = `<${hex("Description")}>`;
    const withEntries = pageStreams.filter((s) => s.includes(`<${hex("Entry ")}`) || /<456E74727920/.test(s));
    expect(withEntries.length).toBeGreaterThanOrEqual(4);
    // The header row repeats on every page that carries register rows.
    for (const s of withEntries) expect(s).toContain(headerCell);
    // Every entry appears exactly once (no row lost or split).
    const all = pageStreams.join("\n");
    for (const i of [0, 1, 199, 399]) expect(all.match(new RegExp(`<${hex(`Entry ${i}`)}(20[0-9A-F]*)?>`, "g"))?.length).toBe(1);
  });

  it("zh-CN report embeds the bundled CJK font subset and declares the Chinese text", async () => {
    const font = fontBytes();
    expect(statSync(join(FONT_DIR, REPORT_FONT_FILE)).size).toBeLessThan(8_000_000);
    const loads: string[] = [];
    const out = await exportReport("pdf", { ...base, locale: "zh-CN", loadFont: async (locale) => { loads.push(locale); return font; } });
    expect(loads).toEqual(["zh-CN"]);
    const pdf = await PDFDocument.load(out.bytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(3);
    // An embedded TrueType subset (FontFile2), much smaller than the bundled font.
    const files = [...pdf.context.enumerateIndirectObjects()].map(([, o]) => o)
      .filter((o): o is PDFDict => o instanceof PDFDict && !!o.get(PDFName.of("FontFile2")))
      .map((descriptor) => pdf.context.lookup(descriptor.get(PDFName.of("FontFile2"))) as PDFRawStream)
      .map((stream) => ({ data: new Uint8Array(inflateSync(stream.contents)) }));
    expect(files).toHaveLength(1);
    expect(files[0].data.length).toBeLessThan(font.length / 5);
    const embedded = fontkit.create(files[0].data as never) as unknown as { numGlyphs: number };
    expect(embedded.numGlyphs).toBeGreaterThan(100);
    // The text is declared (ToUnicode) and every character has a real glyph in the bundled font.
    const declared = toUnicodeText(pdf);
    for (const phrase of ["执行摘要", "收入与支出", "数据质量", "计算方法", "第", "页", "生成于"]) for (const ch of phrase) expect(declared).toContain(ch);
    const source = fontkit.create(font as never) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
    const doc = buildDocument({ ...base, locale: "zh-CN" });
    const missing = new Set<string>();
    for (const text of collectText(doc)) for (const ch of text) if (ch.trim() && !source.hasGlyphForCodePoint(ch.codePointAt(0)!)) missing.add(ch);
    expect([...missing]).toEqual([]);
  });

  it.each(["ja", "ko", "zh-TW"])("%s report renders with the same bundled font and full glyph coverage", async (locale) => {
    const out = await exportReport("pdf", { ...base, locale, loadFont, renderChart: undefined });
    const pdf = await PDFDocument.load(out.bytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(2);
    const source = fontkit.create(fontBytes() as never) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
    const missing = new Set<string>();
    for (const text of collectText(buildDocument({ ...base, locale }))) for (const ch of text) if (ch.trim() && !source.hasGlyphForCodePoint(ch.codePointAt(0)!)) missing.add(ch);
    expect([...missing]).toEqual([]);
  });

  it("loads the Unicode font only when the text needs it, and refuses CJK without a font", async () => {
    expect(needsUnicodeFont(collectText(buildDocument(base)))).toBe(false);
    let calls = 0;
    await exportReport("pdf", { ...base, loadFont: async () => { calls++; return fontBytes(); } });
    expect(calls).toBe(0);
    await expect(exportReport("pdf", { ...base, locale: "ja" })).rejects.toBeInstanceOf(ExportError);
    await expect(exportReport("pdf", { ...base, locale: "ja" })).rejects.toMatchObject({ code: "font_required" });
    // An English report with a Chinese merchant name also needs (and gets) the font.
    const r = result();
    (r.blocks.top_merchants as { rows: unknown[][] }).rows[0][0] = "全家便利店";
    await exportReport("pdf", { ...base, result: r, loadFont: async () => { calls++; return fontBytes(); } });
    expect(calls).toBe(1);
  });
});
