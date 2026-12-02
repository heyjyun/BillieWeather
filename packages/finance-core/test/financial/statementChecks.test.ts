// Statement page continuity and per-field status. Synthetic rows only.
import { Categorizer } from "../../src/categorizer";
import { commitPlan, createOcrDraft, issue, markPageBoundaryRepeats, statementFieldChecks, UNKNOWN_ACCOUNT, type CanonicalTransaction, type ImportContext, type OcrPage } from "../../src";

let n = 0;
function row(page: number, date: string, amount: number, description: string, balance: number | null = null): CanonicalTransaction {
  n += 1;
  return {
    schemaVersion: 1, id: `r${n}`, source: { format: "pdf_scanned", fileSha256: "x", filename: "s.pdf", page, row: n }, raw: {}, account: UNKNOWN_ACCOUNT,
    transactionDate: date, postingDate: null, originalDescription: description, normalizedMerchant: null, amountMinor: amount, currency: "USD", currencyExponent: 2,
    direction: amount < 0 ? "debit" : "credit", balanceMinor: balance, bankReference: null, category: null, categorySource: null, pending: false, kindHints: [],
    confidence: {}, issues: [], status: "valid",
  };
}

describe("markPageBoundaryRepeats", () => {
  it("marks the last row of a page repeated at the top of the next one", () => {
    const rows = [row(1, "2026-11-01", -500, "COFFEE"), row(1, "2026-11-02", -1200, "GROCER"), row(2, "2026-11-02", -1200, "Grocer "), row(2, "2026-11-03", -300, "BUS")];
    expect(markPageBoundaryRepeats(rows)).toBe(1);
    expect(rows[2].status).toBe("needs_review");
    expect(rows[2].issues[0]).toMatchObject({ code: "repeated_row_in_file", vars: { page: 1 } });
    expect(rows[1].status).toBe("valid");
  });
  it("never touches two identical purchases on one page, or rows whose balances differ", () => {
    const same = [row(1, "2026-11-02", -1200, "GROCER"), row(1, "2026-11-02", -1200, "GROCER")];
    expect(markPageBoundaryRepeats(same)).toBe(0);
    const balanced = [row(1, "2026-11-02", -1200, "GROCER", 5000), row(2, "2026-11-02", -1200, "GROCER", 3800)];
    expect(markPageBoundaryRepeats(balanced)).toBe(0);
  });
  it("ignores pages that are not consecutive", () => {
    expect(markPageBoundaryRepeats([row(1, "2026-11-02", -1200, "GROCER"), row(3, "2026-11-02", -1200, "GROCER")])).toBe(0);
  });
});

describe("statementFieldChecks", () => {
  it("maps issues onto fields with their severity", () => {
    const checked = statementFieldChecks({ issues: [
      issue("date_order_ambiguous", "review", "transactionDate"), issue("amount_precision", "error", "amount"), issue("balance_mismatch", "review", "balance"),
      issue("direction_conflict", "review", "direction"), issue("ocr_unverified", "review", "amount"), issue("edited_by_user", "info"),
    ] });
    expect(checked.transactionDate).toEqual({ status: "needs_review", reasons: ["date_order_ambiguous"] });
    expect(checked.amount).toEqual({ status: "invalid", reasons: ["amount_precision", "ocr_unverified"] });
    expect(checked.balance.status).toBe("needs_review");
    expect(checked.direction.status).toBe("needs_review");
    expect(checked.description.status).toBe("ok");
    expect(checked.status).toBe("invalid");
  });
  it("row-level doubts (duplicates) are shown on the amount", () => {
    expect(statementFieldChecks({ issues: [issue("possible_duplicate", "review")] }).amount.reasons).toEqual(["possible_duplicate"]);
  });
});

describe("scanned statement without a balance column (pipeline)", () => {
  const word = (text: string, x: number, y: number) => ({ text, x, y, width: text.length * 8, height: 12, confidence: 0.99, words: [] as never[] });
  const header = [word("Date", 10, 10), word("Description", 160, 10), word("Amount", 360, 10)];
  const page = (number: number, rows: Array<[string, string, string]>): OcrPage => ({ page: number, width: 600, height: 800, rotation: 0,
    lines: [...header, ...rows.flatMap(([date, text, amount], index) => [word(date, 10, 30 + index * 20), word(text, 160, 30 + index * 20), word(amount, 360, 30 + index * 20)])] });
  const context = (ocr: ImportContext["ocr"]): ImportContext => ({ categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(),
    deviceCurrency: "USD", storableCurrencies: ["USD"], today: "2026-12-31", ocr });
  it("marks the row repeated at the top of page 2, and nothing is committable before a decision", async () => {
    const pages = [page(1, [["2026-03-01", "Coffee", "-4.50"], ["2026-03-02", "Grocer", "-12.00"]]), page(2, [["2026-03-02", "Grocer", "-12.00"], ["2026-03-03", "Bus", "-2.50"]])];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const draft = await createOcrDraft({ bytes: png, filename: "s.pdf", format: "pdf_scanned", images: [1, 2].map((n) => ({ page: n, bytes: png, kind: "png" as const })) },
      context({ info: { id: "fake", location: "device", languages: ["en"] }, recognize: async () => ({ engine: { id: "fake", version: "1" }, languages: ["en"], pages, errors: [], unsupported: [] }) }));
    const repeated = draft.rows.filter((item) => item.issues.some((entry) => entry.code === "repeated_row_in_file"));
    expect(repeated.map((item) => [item.source.page, item.originalDescription])).toEqual([[2, "Grocer"]]);
    // Zero writes before confirmation: OCR rows are unproven, so the plan refuses until a person decides.
    expect(commitPlan(draft, context(null))).toMatchObject({ ok: false });
  });
});
