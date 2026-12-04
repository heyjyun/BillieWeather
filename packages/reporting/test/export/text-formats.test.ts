import { buildDocument, documentTables, exportBlock, exportReport, EXPORT_LOCALES, exportLabels, exportLocale, ExportError, parseCsv, reportHtml, tableCsv } from "../../src/export";
import { definition, fakeRenderChart, FIXED_TIME, result } from "./fixtures";

const base = { definition: definition(), result: result(), locale: "en", options: {}, generatedAt: FIXED_TIME };
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("export document model", () => {
  it("keeps definition order, renders sections through their datasets and appends data quality, methodology and rates", () => {
    const doc = buildDocument(base);
    expect(doc.sections.map((s) => s.blockId)).toEqual(["executive_summary", "income_expense", "spending_composition", "cash_flow_history", "assets_liabilities", "budget_vs_actual", "notes_text", "top_merchants", "commentary", "transaction_register"]);
    const summary = doc.sections[0].blocks.find((b) => b.kind === "kpis");
    expect(summary && summary.kind === "kpis" && summary.items.map((k) => [k.label, k.value.text, k.comparison?.text, k.change?.text])).toEqual([
      ["Income", "$30,962.59", "$30,000.00", "+$962.59"],
      ["Spending", "$18,728.89", "$19,000.00", "-$271.11"],
      ["Savings rate", "39.5%", undefined, undefined],
      ["Net worth", "—", undefined, undefined],
    ]);
    const income = doc.sections[1].blocks;
    expect(income.map((b) => b.kind)).toEqual(["heading", "chart", "table"]);
    const table = income[2].kind === "table" ? income[2].table : null;
    expect(table?.columns.map((c) => [c.label, c.align])).toEqual([["Date", "left"], ["Income", "right"], ["Spending", "right"], ["Surplus", "right"]]);
    expect(table?.rows[0].map((c) => c.text)).toEqual(["Jan 2026", "$5,120.00", "$3,120.45", "$1,999.55"]);
    expect(table?.totals?.[0].text).toBe("Total");
    // Unknown is an em dash, never zero.
    const nw = documentTables(doc).find((t) => t.datasetKey === "net_worth")!;
    expect(nw.rows[2].map((c) => c.text)).toEqual(["Mar 2026", "$82,000.00", "—", "—"]);
    expect(nw.rows[2][2].value).toBeNull();
    expect(doc.sections.find((s) => s.blockId === "budget_vs_actual")!.blocks.map((b) => b.kind === "paragraph" || b.kind === "notes" ? b.kind : b.kind)).toEqual(["heading", "paragraph", "notes"]);
    expect(doc.dataQuality?.items).toEqual([
      "2 entries had no exchange rate on their date; their amounts are unknown and are not counted as zero.",
      "1 entries are uncategorized.",
    ]);
    expect(doc.methodology?.paragraphs.some((p) => p.includes("reports-calc/"))).toBe(true);
    expect(doc.exchangeRates?.rows[0].map((c) => c.text)).toEqual(["EUR", "USD", "1.0825", "Mar 14, 2026", "ECB"]);
    const cats = documentTables(doc).find((t) => t.datasetKey === "categories")!;
    expect(cats.rows.map((r) => r[0].text)).toEqual(["Housing", "Food › Groceries", "=HYPERLINK(\"http://evil.example\",\"x\")", "Uncategorized", "Other"]);
    expect(cats.rows[2].slice(2).map((c) => c.text)).toEqual(["—", "—"]);
  });

  it("follows ExportPreferences.include", () => {
    const doc = buildDocument({ ...base, options: { include: { charts: false, transactions: false, aiCommentary: false, methodology: false, dataQuality: false, exchangeRates: false, branding: false } } });
    const kinds = doc.sections.flatMap((s) => s.blocks.map((b) => b.kind));
    expect(kinds).not.toContain("chart");
    expect(doc.sections.map((s) => s.blockId)).not.toContain("transaction_register");
    expect(doc.sections.map((s) => s.blockId)).not.toContain("commentary");
    expect([doc.methodology, doc.dataQuality, doc.exchangeRates, doc.brand]).toEqual([null, null, null, null]);
    // Charts off, tables on: chart data is still there as tables.
    expect(documentTables(doc).some((t) => t.datasetKey === "monthly")).toBe(true);
  });

  it("refuses more than 10 000 transactions with a typed error", () => {
    const r = result();
    const register = r.blocks.transaction_register as { datasets: Record<string, { rows: unknown[][] }> };
    register.datasets.transactions.rows = Array.from({ length: 10_001 }, (_, i) => ["2026-01-01", `t${i}`, "Food", "Checking", 100]);
    expect(() => buildDocument({ ...base, result: r })).toThrowError(ExportError);
    try { buildDocument({ ...base, result: r }); } catch (error) { expect((error as ExportError).code).toBe("too_many_transactions"); }
  });
});

describe("export labels", () => {
  it("cover every app locale with the same keys and map BCP 47 tags", () => {
    const keys = (value: unknown, prefix = ""): string[] => value && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}${k}.`)) : [prefix];
    const en = keys(exportLabels("en")).sort();
    for (const locale of EXPORT_LOCALES) {
      const labels = exportLabels(locale);
      expect(keys(labels).sort()).toEqual(en);
      expect(labels.page).toContain("{page}");
      expect(labels.methodology.paragraphs).toHaveLength(4);
    }
    expect(exportLabels("zh-CN").sections.executive_summary).toBe("执行摘要");
    expect(exportLabels("zh-TW").sections.data_quality).toBe("資料品質");
    expect([exportLocale("zh-Hant-TW"), exportLocale("zh"), exportLocale("es-MX"), exportLocale("fr"), exportLocale("ja-JP")]).toEqual(["zh-TW", "zh-CN", "es", "en", "ja"]);
  });
});

describe("CSV export", () => {
  it("is RFC 4180 with a UTF-8 BOM, headers, exact decimals and formula injection neutralized", async () => {
    const out = await exportBlock("csv", { ...base, blockId: "transaction_register" });
    expect(out.mime).toBe("text/csv;charset=utf-8");
    expect(out.filename).toBe("billieweather-household-report-h1-2026-2026-01-01-to-2026-06-30-transaction-register-2026-07-01.csv");
    expect([...out.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const raw = text(out.bytes);
    expect(raw.endsWith("\r\n")).toBe(true);
    const rows = parseCsv(raw);
    expect(rows[0]).toEqual(["Date", "Description", "Category", "Account", "Amount"]);
    expect(rows.slice(1).map((r) => r[1])).toEqual(["'@SUM(A1:A9)", "Coffee, \"large\"\nwith newline", "'+cmd|' /C calc'!A0", "'-2+3", "'\tTabbed"]);
    expect(rows.slice(1).map((r) => r[4])).toEqual(["45.12", "4.50", "—", "1800.00", "-5412.34"]);
    expect(rows.every((r) => r.length === 5)).toBe(true);
    // Every cell that starts with a formula trigger is a neutralized text cell (numbers are plain decimals).
    for (const row of rows.slice(1)) for (const cell of row) if (/^[=+@\t\r]/.test(cell)) throw new Error(`unsafe cell ${cell}`);
  });

  it("exports aggregated section data with totals, and a chosen dataset", async () => {
    const out = await exportBlock("csv", { ...base, blockId: "spending_composition", dataset: "categories" });
    const rows = parseCsv(text(out.bytes));
    expect(rows[0]).toEqual(["Category", "Spending", "Spending (comparison)", "Change"]);
    expect(rows[3]).toEqual(["'=HYPERLINK(\"http://evil.example\",\"x\")", "990.01", "—", "—"]);
    expect(rows[rows.length - 1]).toEqual(["Total", "18728.89", "—", "—"]);
    expect(rows[5]).toEqual(["Other", "2218.88", "2300.00", "-81.12"]);
  });

  it("round-trips through tableCsv/parseCsv for every table of the report", () => {
    const doc = buildDocument(base);
    for (const table of documentTables(doc)) {
      const rows = parseCsv(tableCsv(table, doc.exponent));
      expect(rows.length).toBe(1 + table.rows.length + (table.totals ? 1 : 0));
      expect(rows.every((r) => r.length === table.columns.length)).toBe(true);
    }
  });

  it("is not a report-scope format", async () => {
    await expect(exportReport("csv", base)).rejects.toMatchObject({ code: "unsupported_scope" });
  });
});

describe("JSON export", () => {
  it("is {definition, result, generatedAt, calculationVersion}, stable, without drill-down ids", async () => {
    const a = await exportReport("json", base);
    const b = await exportReport("json", { ...base, result: JSON.parse(JSON.stringify(result())) });
    expect(text(a.bytes)).toBe(text(b.bytes));
    const parsed = JSON.parse(text(a.bytes));
    expect(Object.keys(parsed)).toEqual(["calculationVersion", "definition", "generatedAt", "result"]);
    expect(parsed.generatedAt).toBe(FIXED_TIME);
    expect(parsed.definition).toEqual(definition());
    expect(parsed.result.blocks.top_merchants.contributors).toBeUndefined();
    expect(text(a.bytes)).not.toContain("\"t3\"");
    expect(a.mime).toBe("application/json");
  });

  it("strips drill-down ids from a block export too, scoped to one dataset or the whole section", async () => {
    const table = await exportBlock("json", { ...base, blockId: "top_merchants" });
    const tableParsed = JSON.parse(text(table.bytes));
    expect(tableParsed.data.contributors).toBeUndefined();
    expect(text(table.bytes)).not.toContain("\"t3\"");
    const scoped = await exportBlock("json", { ...base, blockId: "spending_composition", dataset: "categories" });
    const scopedParsed = JSON.parse(text(scoped.bytes));
    expect(scopedParsed.data.contributors).toBeUndefined();
    expect(text(scoped.bytes)).not.toContain("\"t4\"");
    const section = await exportBlock("json", { ...base, blockId: "spending_composition" });
    const sectionParsed = JSON.parse(text(section.bytes));
    expect(sectionParsed.data.datasets.categories.contributors).toBeUndefined();
    expect(text(section.bytes)).not.toContain("\"t4\"");
  });
});

describe("HTML export", () => {
  const hostile = '<script>alert("x")</script><img src="https://evil.example/p.png" onerror="steal()"><a href="javascript:alert(1)">x</a><link rel="stylesheet" href="https://evil.example/x.css"><style>@import url(https://evil.example/y.css)</style>';
  const tags = (html: string) => html.match(/<[a-zA-Z][^>]*>/g) ?? [];

  it("is self-contained even with hostile titles, descriptions, text and chart SVG", async () => {
    const def = definition({ title: `Report ${hostile}`, description: `Desc ${hostile}` });
    def.blocks.push({ id: "evil_text", type: "text", title: hostile, text: hostile });
    const out = await exportReport("html", { ...base, definition: def, renderChart: fakeRenderChart });
    const html = text(out.bytes);
    expect(out.mime).toBe("text/html;charset=utf-8");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<iframe|<object|<embed|<foreignObject/i);
    // Active CSS lives only in the one <style> element (hostile text is escaped into element content).
    const styles = html.match(/<style>[\s\S]*?<\/style>/g) ?? [];
    expect(styles).toHaveLength(1);
    expect(styles[0]).not.toMatch(/@import|@font-face|url\(|https?:/i);
    for (const tag of tags(html)) {
      expect(tag, tag).not.toMatch(/\son[a-z]+\s*=/i);
      expect(tag, tag).not.toMatch(/\s(src|href|xlink:href|action|formaction|srcset|poster|background)\s*=/i);
      expect(tag, tag).not.toMatch(/https?:|javascript:/i);
    }
    // Hostile text is present only as escaped text.
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    // Charts are inline SVG.
    expect(html).toMatch(/<figure role="img" aria-label="Income and spending"><svg /);
    expect(html).toContain("@page{size:A4 portrait");
    expect(html).toContain("@media print");
    expect(html).toContain("default-src 'none'");
  });

  it("falls back to data tables without a chart renderer and honours page options", () => {
    const doc = buildDocument({ ...base, options: { pageSize: "letter", orientation: "landscape" } });
    const html = reportHtml(doc, new Map());
    expect(html).toContain("@page{size:letter landscape");
    expect(html).toContain("Chart image not available");
    expect(html).toContain("<td class=\"num\">$5,120.00</td>");
    expect(html).toContain("Data quality");
    expect(html).toContain("Methodology");
  });
});
