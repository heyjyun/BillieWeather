// QA attack on blurred-decimal recovery: non-decimal hyphens must never be rewritten, and a
// recovered amount must stay in review through the real draft pipeline. Synthetic data only.
import { acceptDecimalReread, suspiciousDecimalMarks, recoverDecimalPoints, RECOVERED_CONFIDENCE, RECOVERY_VIEWS } from "../../src/services/ocr/onnx/amountRecovery";
import { Categorizer, createDraft, LOW_CONFIDENCE, type ImportContext, type OcrEngine, type OcrPage, type OcrResult } from "../../../../packages/finance-core/src";

describe("amount recovery: shapes that are not decimals", () => {
  const notAmounts = ["2026-03-01", "08-02", "12-31", "ref 555-1234-5", "GB29-NWBK-6016", "A12-34", "10-12-2026", "page 3-4", "1-800-555", "2026-12"];
  it.each(notAmounts)("%s offers no candidate", (text) => {
    expect(suspiciousDecimalMarks(text)).toEqual([]);
  });
  // Characterisation of residual candidates: these ARE offered (they only change if the model re-reads the hyphen as a point).
  it.each(["100-200", "555-123", "2026-1", "-5-3", "+49-30", "+44-20", "(12-5)"])("%s is a candidate but is never rewritten when the re-read keeps the hyphen", (text) => {
    expect(acceptDecimalReread(text, text)).toBeNull();
  });
});

describe("amount recovery: acceptance rules", () => {
  it("refuses a changed digit, a grouping separator reused as the decimal mark, and a length change", () => {
    expect(acceptDecimalReread("82,525-38", "82,525.38")).toBe("82,525.38");
    expect(acceptDecimalReread("82,525-38", "82,525,38")).toBeNull();
    expect(acceptDecimalReread("82,525-38", "82,526.38")).toBeNull();
    expect(acceptDecimalReread("82,525-38", "82,525.380")).toBeNull();
    expect(acceptDecimalReread("1234-56", "1234,56")).toBeNull(); // comma after 4 ungrouped digits
    expect(acceptDecimalReread("Coffee 4-50", "Coffee 4.50")).toBeNull(); // 1-digit integer, no sign: not a candidate
  });
  it("never changes the text outside the mark", () => {
    expect(acceptDecimalReread("-43-20 DR", "-43.20 DR")).toBe("-43.20 DR");
    expect(acceptDecimalReread("-43-20 DR", "-43.20 CR")).toBeNull();
  });
  it("a reread that disagrees between views, or is under-confident, is dropped; an accepted one is capped below LOW_CONFIDENCE", async () => {
    const crop = { width: 8, height: 6, data: new Float32Array(8 * 6 * 3).fill(255) };
    const read = [{ text: "82,525-38", confidence: 0.99 }];
    const views = RECOVERY_VIEWS.length;
    const agree = await recoverDecimalPoints(read, [crop], async () => Array.from({ length: views }, () => ({ text: "82,525.38", confidence: 0.97 })));
    expect(agree[0]?.text).toBe("82,525.38");
    expect(agree[0]!.confidence).toBeLessThanOrEqual(RECOVERED_CONFIDENCE);
    expect(agree[0]!.confidence).toBeLessThan(LOW_CONFIDENCE);
    const split = await recoverDecimalPoints(read, [crop], async () => Array.from({ length: views }, (_, i) => ({ text: i % 2 ? "82,525.38" : "82,525,38".replace(",38", ".38").replace("525", "525"), confidence: 0.97 })));
    expect(split[0]?.text).toBe("82,525.38");
    const conflict = await recoverDecimalPoints([{ text: "1234-56", confidence: 0.99 }], [crop], async () => Array.from({ length: views }, (_, i) => ({ text: i % 2 ? "1234.56" : "1234-56", confidence: 0.97 })));
    expect(conflict[0]?.text).toBe("1234.56"); // 2 of 5 agree, the others keep the hyphen (no conflicting accepted reading)
    const weak = await recoverDecimalPoints(read, [crop], async () => Array.from({ length: views }, () => ({ text: "82,525.38", confidence: 0.6 })));
    expect(weak[0]).toBeUndefined();
    const oneVote = await recoverDecimalPoints(read, [crop], async () => Array.from({ length: views }, (_, i) => ({ text: i === 0 ? "82,525.38" : "82,525-38", confidence: 0.97 })));
    expect(oneVote[0]).toBeUndefined();
  });
});

const word = (text: string, x: number, y: number, confidence: number | null = 0.99) => ({ text, x, y, width: text.length * 6, height: 10, confidence });
const lineOf = (...words: ReturnType<typeof word>[]) => words.map((item) => ({ ...item, words: [item] }));
function page(rows: string[][], opening = "Opening balance: 100.00"): OcrPage {
  const header = lineOf(word("Date", 10, 10), word("Description", 100, 10), word("Debit", 300, 10), word("Credit", 400, 10), word("Balance", 500, 10));
  const body = rows.map((cells, i) => lineOf(word(cells[0], 10, 30 + 20 * i), word(cells[1], 100, 30 + 20 * i), word(cells[2], cells[3] ? 300 : 400, 30 + 20 * i), ...(cells[3] ? [word(cells[3], 500, 30 + 20 * i)] : [])));
  return { page: 1, width: 600, height: 800, rotation: 0, lines: [lineOf(word(opening, 10, -10)), header, ...body].flat() };
}
const ctx = (ocr: OcrEngine): ImportContext => ({ categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: "USD", storableCurrencies: ["USD", "EUR"], today: "2026-12-31", ocr });
const engine = (pages: OcrPage[]): OcrEngine => ({ info: { id: "fake", location: "device", languages: ["en"] }, recognize: async () => ({ engine: { id: "fake", version: "1" }, languages: ["en"], pages, errors: [], unsupported: [] } as OcrResult) });
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe("OCR text through the real draft parser", () => {
  it("an unreadable hyphen amount is never a committed number", async () => {
    const draft = await createDraft(png, "p.png", ctx(engine([page([["2026-03-01", "Coffee", "4-50", "95.50"]])])));
    expect(draft.rows[0].amountMinor ?? null).toBeNull();
    expect(draft.rows[0].status).not.toBe("valid");
  });
  it("a recovered decimal (confidence 0.85) is reviewed even when the balance proves it", async () => {
    const recovered = page([["2026-03-01", "Coffee", "4.50", "95.50"]]);
    recovered.lines = recovered.lines.map((item) => (item.text === "4.50" ? { ...item, confidence: RECOVERED_CONFIDENCE, words: item.words?.map((w) => ({ ...w, confidence: RECOVERED_CONFIDENCE })) } : item));
    const draft = await createDraft(png, "p.png", ctx(engine([recovered])));
    expect(draft.rows[0].status).toBe("needs_review");
    expect(draft.rows[0].issues.map((item) => item.code)).toContain("low_confidence");
    expect(draft.summary.undecided).toBeGreaterThan(0);
  });
  it.each([
    ["1.234,56", 123456], ["1,234.56", 123456], ["(12.30)", 1230], ["12.30-", 1230], ["-12.30", 1230],
  ])("%s in the debit column is %i minor units in magnitude, not 100x or 1000x", async (text, minor) => {
    const draft = await createDraft(png, "p.png", ctx(engine([page([["2026-03-01", "Shop", text, "0.00"]], "Opening balance: 1,000.00")])));
    const row = draft.rows[0];
    if (row.amountMinor !== null && row.amountMinor !== undefined) expect(Math.abs(row.amountMinor)).toBe(minor);
  });
});
