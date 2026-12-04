// Export security beyond text-formats.test.ts: every spreadsheet formula starter is neutralized in CSV text
// cells (labels, dimension values, headers) while numbers stay numbers, and the document-wide row bound is
// enforced with a typed error.
import { buildDocument, exportBlock, ExportError, EXPORT_LIMITS, parseCsv } from "../../src/export";
import type { Dataset, ReportDefinition, ReportResult } from "../../src/studio";
import { definition, FIXED_TIME, result } from "./fixtures";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const STARTERS = ["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd", "＝1", "＋1", "－1", "＠x", "  =1", "　=1"];

function oneTable(labels: string[]): { def: ReportDefinition; res: ReportResult } {
  const def = definition({ blocks: [{ id: "evil", type: "table", title: "=HYPERLINK(\"http://evil.example\")", query: { metrics: ["total_spending"], dimensions: [{ id: "merchant" }] } }] });
  const dataset: Dataset = {
    columns: [{ key: "merchant", kind: "dimension", ref: "merchant" }, { key: "merchant__key", kind: "dimension", ref: "merchant" }, { key: "total_spending", kind: "metric", ref: "total_spending", unit: "money" }],
    rows: labels.map((label, i) => [label, label, i === 0 ? -1234 : 100 * (i + 1)]),
    totals: { total_spending: 0 }, overlapping: false, notes: [], complete: true,
  };
  return { def, res: { ...result(), blocks: { evil: dataset } } };
}

describe("export security", () => {
  it("CSV neutralizes every formula starter in text cells and keeps numbers numeric", async () => {
    const { def, res } = oneTable(STARTERS);
    const out = await exportBlock("csv", { definition: def, result: res, locale: "en", options: {}, blockId: "evil", generatedAt: FIXED_TIME });
    const rows = parseCsv(text(out.bytes));
    const body = rows.slice(1, 1 + STARTERS.length);
    expect(body).toHaveLength(STARTERS.length);
    expect(body.every((row) => row.length >= 2 && row[0] !== "")).toBe(true);
    for (const [i, row] of body.entries()) {
      for (const cell of row.slice(0, -1)) if (cell) expect([STARTERS[i], cell.startsWith("'")]).toEqual([STARTERS[i], true]);
    }
    expect(body[0][body[0].length - 1]).toBe("-12.34"); // a negative amount is a number, not a neutralized string
    for (const cell of rows[0]) expect(/^[\s　]*[=+\-@\t\r＝＋－＠]/.test(cell)).toBe(false);
  });

  it("refuses a document over the total row bound with a typed error", () => {
    const { def, res } = oneTable(Array.from({ length: EXPORT_LIMITS.totalRows + 1 }, (_, i) => `m${i}`));
    let error: unknown = null;
    try { buildDocument({ definition: def, result: res, locale: "en", generatedAt: FIXED_TIME }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ExportError);
    expect((error as ExportError).code).toBe("too_many_rows");
  });
});
