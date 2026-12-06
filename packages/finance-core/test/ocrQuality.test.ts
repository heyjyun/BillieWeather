// OCR recognition quality guards (Stage F3). Synthetic data only. What OCR misreads on degraded pages
// must reach the review, never the ledger as a different number:
//   - a page whose orientation the engine could not establish: every row is reviewed;
//   - a decimal point read as "-" or "," (blurred statements in tools/ocr-bench): unreadable, not re-parsed;
//   - the engine's page frame (rotation, skew, orientation doubt) survives the contract check.
import {
  Categorizer, createDraft, parseAmount, parseOcrResult, layoutToTable, ORIENTATION_UNCERTAIN_CONFIDENCE, LOW_CONFIDENCE,
  type ImportContext, type ImportDraft, type OcrEngine, type OcrPage, type OcrResult,
} from "../src";

function context(overrides: Partial<ImportContext> = {}): ImportContext {
  return {
    categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: "USD",
    storableCurrencies: ["USD", "EUR", "JPY"], today: "2026-12-31", ocr: null, ...overrides,
  };
}
const codes = (draft: ImportDraft, index: number) => draft.rows[index].issues.map((item) => item.code);
const word = (text: string, x: number, y: number, confidence: number | null = 0.99) => ({ text, x, y, width: text.length * 6, height: 10, confidence });
const line = (...words: ReturnType<typeof word>[]) => words.map((item) => ({ ...item, words: [item] }));
const header = line(word("Date", 10, 10), word("Description", 100, 10), word("Debit", 300, 10), word("Credit", 400, 10), word("Balance", 500, 10));
function statement(extra: Partial<OcrPage> = {}, debit2 = "8.00"): OcrPage {
  return {
    page: 1, width: 600, height: 800, rotation: 0, ...extra, lines: [
      line(word("Opening balance: 100.00", 10, -10)), header,
      line(word("2026-03-01", 10, 30), word("Coffee", 100, 30), word("4.50", 300, 30), word("95.50", 500, 30)),
      line(word("2026-03-02", 10, 50), word("Refund", 100, 50), word("10.00", 400, 50), word("105.50", 500, 50)),
      line(word("2026-03-03", 10, 70), word("Taxi", 100, 70), word(debit2, 300, 70), word("97.50", 500, 70)),
    ].flat(),
  };
}
const result = (pages: OcrPage[]): OcrResult => ({ engine: { id: "fake", version: "1" }, languages: ["en"], pages, errors: [], unsupported: [] });
const engineFor = (output: OcrResult): OcrEngine => ({ info: { id: "fake", location: "device", languages: ["en"] }, recognize: async () => output });
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe("OCR page orientation reaches the review", () => {
  it("a confident, balance-proven page is accepted; the same page with uncertain orientation is reviewed row by row", async () => {
    const sure = await createDraft(png, "photo.png", context({ ocr: engineFor(result([statement()])) }));
    expect(sure.rows.map((row) => row.status)).toEqual(["valid", "valid", "valid"]);
    const doubtful = await createDraft(png, "photo.png", context({ ocr: engineFor(result([statement({ rotation: 180, orientationUncertain: true })])) }));
    // Same values read, nothing changed, but nothing is accepted without a person looking at it.
    expect(doubtful.rows.map((row) => row.amountMinor)).toEqual(sure.rows.map((row) => row.amountMinor));
    expect(doubtful.rows.map((row) => row.status)).toEqual(["needs_review", "needs_review", "needs_review"]);
    for (let i = 0; i < 3; i += 1) expect(codes(doubtful, i)).toContain("low_confidence");
  });

  it("caps every cell of an uncertain page below the review line, and only that page", () => {
    expect(ORIENTATION_UNCERTAIN_CONFIDENCE).toBeLessThan(LOW_CONFIDENCE);
    const table = layoutToTable([statement({ orientationUncertain: true }), { ...statement(), page: 2 }], "image");
    const cells = (page: number) => table.rows.filter((_, i) => table.pageNumbers?.[i] === page).flat().filter((cell) => cell.text !== "");
    expect(cells(1).every((cell) => (cell.confidence ?? 1) <= ORIENTATION_UNCERTAIN_CONFIDENCE)).toBe(true);
    expect(cells(2).some((cell) => (cell.confidence ?? 1) > LOW_CONFIDENCE)).toBe(true);
  });

  it("the contract check keeps a well-formed frame (rotation, skew, doubt) and drops a malformed one", () => {
    const parsed = parseOcrResult({ engine: { id: "x", version: "1" }, pages: [
      { page: 1, width: 10, height: 20, rotation: 270, skew: -3.5, orientationUncertain: true, lines: [] },
      { page: 2, width: 10, height: 20, rotation: 45, skew: 90, orientationUncertain: "yes", lines: [] },
      { page: 3, width: 10, height: 20, rotation: 0, skew: 0, lines: [] },
    ] });
    expect(parsed.pages[0]).toMatchObject({ rotation: 270, skew: -3.5, orientationUncertain: true });
    expect(parsed.pages[1].rotation).toBe(0);
    expect(parsed.pages[1]).not.toHaveProperty("skew");
    expect(parsed.pages[1]).not.toHaveProperty("orientationUncertain");
    expect(parsed.pages[2]).not.toHaveProperty("skew");
  });
});

describe("OCR misreads of the decimal point are never re-parsed into another number", () => {
  // Readings of blurred statement amounts by PP-OCRv6 (tools/ocr-bench, en-statement-blur): 82,525.38 -> "82,525-38", -43.20 -> "-43-20".
  it.each(["82,525-38", "-43-20", "483-30", "83,543-29", "1,286,56", "43,20", "1.286.56", "12..30", "4 3.20"])("%s is unreadable with a '.' decimal", (text) => {
    expect(parseAmount(text, ".", 2).ok).toBe(false);
  });

  // Readings of a blurred German statement (tools/ocr-bench fixtures-a, de-statement-blur2.6): 164,95 -> "164.95", 60.143,53 -> "60.143.53".
  it.each(["164.95", "60.143.53", "399.32", "61.205.36"])("%s is unreadable with a ',' decimal", (text) => {
    expect(parseAmount(text, ",", 2).ok).toBe(false);
  });

  it("an amount recovered from a blurred decimal point (engine confidence 0.85) is reviewed, never accepted as is", async () => {
    // amountRecovery.ts (Stage F A4) caps a recovered line at 0.85: the value is offered, the row stays in review.
    const page = statement();
    page.lines = page.lines.map((item) => (item.text === "8.00" ? { ...item, confidence: 0.85, words: item.words.map((w) => ({ ...w, confidence: 0.85 })) } : item));
    const draft = await createDraft(png, "photo.png", context({ ocr: engineFor(result([page])) }));
    expect(draft.rows[2].amountMinor).toBe(-800);
    expect(draft.rows[2].status).toBe("needs_review");
    expect(codes(draft, 2)).toContain("low_confidence");
    expect(draft.rows[0].status).toBe("valid");
  });

  it("keeps currency precision exact: 0, 2 and 3 decimals; extra digits are refused, never rounded", () => {
    expect(parseAmount("¥3,280", ".", 0)).toMatchObject({ ok: true, value: { minor: 3280 } });
    expect(parseAmount("¥3,280.5", ".", 0).ok).toBe(false);
    expect(parseAmount("12.345", ".", 3)).toMatchObject({ ok: true, value: { minor: 12345 } });
    expect(parseAmount("12.345", ".", 2).ok).toBe(false);
    expect(parseAmount("1.234,56 €", ",", 2)).toMatchObject({ ok: true, value: { minor: 123456, currencyHint: "€" } });
  });

  it("negative styles read by OCR keep their sign: minus, Unicode minus, parentheses, trailing minus, DR", () => {
    for (const text of ["-12.30", "−12.30", "(12.30)", "12.30-", "12.30 DR", "DR 12.30"]) {
      expect(parseAmount(text, ".", 2), text).toMatchObject({ ok: true, value: { minor: -1230 } });
    }
    expect(parseAmount("12.30 CR", ".", 2)).toMatchObject({ ok: true, value: { minor: 1230, absolute: true } });
    expect(parseAmount("-12.30 CR", ".", 2).ok).toBe(false); // contradictory: refused, not guessed
  });

  it("a statement row whose amount was misread is held for review with no amount, not committed as a guess", async () => {
    const draft = await createDraft(png, "photo.png", context({ ocr: engineFor(result([statement({}, "8-00")])) }));
    const taxi = draft.rows[2];
    expect(taxi.amountMinor).toBeNull();
    expect(taxi.status).not.toBe("valid");
    expect(draft.rows[0].status).toBe("valid");
  });
});
