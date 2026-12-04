import { exportBlock, exportReport } from "../../src/export";
import { definition, FIXED_TIME, result } from "./fixtures";
import { assertValidPackage, openPackage } from "./ooxml";

const base = { definition: definition(), result: result(), locale: "en", options: {}, generatedAt: FIXED_TIME };

interface ParsedCell { ref: string; style: string | null; formula: string | null; value: string | null; inline: string | null }
function cells(xml: string): Map<string, ParsedCell> {
  const out = new Map<string, ParsedCell>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>([\s\S]*?)<\/c>/g)) {
    const style = /s="(\d+)"/.exec(m[2])?.[1] ?? null;
    const formula = /<f>([\s\S]*?)<\/f>/.exec(m[3])?.[1] ?? null;
    const value = /<v>([\s\S]*?)<\/v>/.exec(m[3])?.[1] ?? null;
    const inline = /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[3])?.[1] ?? null;
    out.set(m[1], { ref: m[1], style, formula, value, inline });
  }
  return out;
}
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");

describe("XLSX export", () => {
  it("is a valid workbook package with the report sheets, formulas, number formats, frozen headers and native charts", async () => {
    const out = await exportReport("xlsx", base);
    expect(out.mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(out.filename).toMatch(/^billieweather-household-report-h1-2026-2026-01-01-to-2026-06-30-2026-07-01\.xlsx$/);
    const files = assertValidPackage(out.bytes);
    const { text } = openPackage(out.bytes);
    const names = [...text("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((m) => unescape(m[1]));
    expect(names).toEqual(["Summary", "Income", "Spending", "Cash flow", "Assets & liabilities", "Transactions", "Data", "Data quality & methodology"]);

    // Summary KPIs: numbers, and change = B - C formulas whose cached value is the engine's change.
    const summary = cells(text("xl/worksheets/sheet1.xml"));
    const kpiRows = [...summary.values()].filter((c) => c.ref.startsWith("A") && c.inline === "Income");
    expect(kpiRows).toHaveLength(1);
    const row = kpiRows[0].ref.slice(1);
    expect(summary.get(`B${row}`)?.value).toBe("30962.59");
    expect(summary.get(`D${row}`)?.formula).toBe(`B${row}-C${row}`);
    expect(Number(summary.get(`D${row}`)?.value)).toBeCloseTo(962.59, 9);

    // Income: SUM totals with the engine's totals cached; frozen header row; money style.
    const incomeXml = text("xl/worksheets/sheet2.xml");
    expect(incomeXml).toMatch(/<pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"\/>/);
    expect(incomeXml).toMatch(/<cols><col min="1" max="1" width="[\d.]+" customWidth="1"\/>/);
    const income = cells(incomeXml);
    expect(income.get("A4")?.inline).toBe("Date");
    expect(income.get("B5")?.value).toBe("5120");
    expect(income.get("A11")?.inline).toBe("Total");
    expect(income.get("B11")?.formula).toBe("SUM(B5:B10)");
    expect(Number(income.get("B11")?.value)).toBeCloseTo(30962.59, 9);
    expect(income.get("C11")?.formula).toBe("SUM(C5:C10)");
    expect(Number(income.get("C11")?.value)).toBeCloseTo(18728.89, 9);

    // Spending: change formulas only where both figures are known; unknown stays "—", never 0;
    // hostile category text is an inline string, never a formula.
    const spendingXml = text("xl/worksheets/sheet3.xml");
    const spending = cells(spendingXml);
    expect(spending.get("D5")?.formula).toBe("B5-C5");
    expect(Number(spending.get("D5")?.value)).toBeCloseTo(300, 9);
    expect(spending.get("A7")?.inline && unescape(spending.get("A7")!.inline!)).toBe("=HYPERLINK(\"http://evil.example\",\"x\")");
    expect(spending.get("A7")?.formula).toBeNull();
    expect(spending.get("C7")?.inline).toBe("—");
    expect(spending.get("D7")?.inline).toBe("—");
    expect([...spending.values()].every((c) => !c.formula || /^(SUM\([A-Z]+\d+:[A-Z]+\d+\)|[A-Z]+\d+-[A-Z]+\d+)$/.test(c.formula))).toBe(true);
    // Totals: engine total with a SUM formula (rows add up exactly); the comparison total is unknown.
    expect(spending.get("B10")?.formula).toBe("SUM(B5:B9)");
    expect(Number(spending.get("B10")?.value)).toBeCloseTo(18728.89, 9);
    expect(spending.get("C10")?.inline).toBe("—");

    // Assets & liabilities: incomplete data is never summed into a total.
    const balances = cells(text("xl/worksheets/sheet5.xml"));
    // Every column there has an unknown value, so the engine totals are written as plain numbers.
    expect([...balances.values()].some((c) => c.formula)).toBe(false);
    expect([...balances.values()].filter((c) => c.inline === "—").length).toBeGreaterThanOrEqual(2);

    // Number formats: currency format id 164 is used by money cells.
    const styles = text("xl/styles.xml");
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00;-&quot;$&quot;#,##0.00"/>');
    expect(income.get("B5")?.style).toBe("4");

    // Native charts: a clustered column chart and a doughnut, anchored by drawings with content types.
    const chart1 = unescape(text("xl/charts/chart1.xml"));
    expect(chart1).toContain('<c:barDir val="col"/><c:grouping val="clustered"/>');
    expect(chart1).toContain("<c:f>'Income'!$B$5:$B$10</c:f>");
    expect(chart1).toContain("<c:f>'Income'!$C$5:$C$10</c:f>");
    const chart2 = unescape(text("xl/charts/chart2.xml"));
    expect(chart2).toContain("<c:doughnutChart>");
    expect(chart2).toContain("<c:f>'Spending'!$B$5:$B$9</c:f>");
    expect(text("[Content_Types].xml")).toContain("/xl/charts/chart2.xml");
    expect(text("xl/worksheets/_rels/sheet2.xml.rels")).toContain("drawing");
    expect(files.has("xl/drawings/drawing2.xml")).toBe(true);

    // Transactions are text + numbers only.
    const tx = cells(text("xl/worksheets/sheet6.xml"));
    expect([...tx.values()].some((c) => c.formula)).toBe(false);
    expect([...tx.values()].map((c) => c.inline && unescape(c.inline))).toContain("@SUM(A1:A9)");

    // Methodology sheet carries data quality, methodology, rates and the disclaimer.
    const method = text("xl/worksheets/sheet8.xml");
    expect(method).toContain("Data quality");
    expect(method).toContain("reports-calc/1.0.0");
    expect(method).toContain("EUR");
  });

  it("omits sheets without data and exports one block as a workbook", async () => {
    const def = definition({ blocks: [{ id: "top_merchants", type: "table", title: "Top merchants", query: { metrics: ["total_spending"], dimensions: [{ id: "merchant" }] } }] });
    const out = await exportReport("xlsx", { ...base, definition: def, options: { include: { methodology: false, dataQuality: false, exchangeRates: false } } });
    const { text } = openPackage(out.bytes);
    expect([...text("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual(["Summary", "Data"]);
    const block = await exportBlock("xlsx", { ...base, blockId: "spending_composition" });
    assertValidPackage(block.bytes);
    expect(block.filename).toContain("-spending-composition-");
  });

  it("localizes sheet names (zh-CN)", async () => {
    const out = await exportReport("xlsx", { ...base, locale: "zh-CN" });
    const { text } = openPackage(out.bytes);
    expect([...text("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual(["摘要", "收入", "支出", "现金流", "资产与负债", "交易", "数据", "数据质量与计算方法"]);
  });
});
