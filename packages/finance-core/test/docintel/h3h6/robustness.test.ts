// Analyze must not throw on input that violates its type, and must refuse an absurd number of lines.
import type { OcrResult } from "../../../src/universal/ocr";
import { analyzeFinancialDocument, MAX_ANALYZED_LINES } from "../../../src/docintel/analyze";
import { analyze, codes, ocr, pageOf, tablePage, text, tx, HEADER, opening, closing } from "./helpers";

const OPTIONS = { today: "2026-12-08" };

describe("analyze: malformed input", () => {
  test.each([
    ["null result", null],
    ["undefined result", undefined],
    ["no pages", {}],
    ["pages not an array", { pages: "x", engine: { id: "x", version: "1" } }],
    ["null pages", { pages: [null, 7, "x"] }],
    ["pages without lines", { pages: [{ page: 1, width: 100, height: 100, rotation: 0 }, { page: 2, lines: null }] }],
    ["null lines", { pages: [{ page: 1, width: 100, height: 100, rotation: 0, lines: [null, undefined, 3] }] }],
    ["non-string text", { pages: [{ page: 1, width: 100, height: 100, rotation: 0, lines: [{ text: 5, x: 0, y: 0, width: 1, height: 1 }, { text: null, x: 0, y: 0, width: 1, height: 1 }] }] }],
    ["missing words", { pages: [{ page: 1, width: 100, height: 100, rotation: 0, lines: [{ text: "12.50", x: 0, y: 0, width: 10, height: 5, confidence: 1 }, { text: "Total 12.50", x: 0, y: 20, width: 40, height: 5, words: null }] }] }],
    ["non-string words", { pages: [{ page: 1, width: 100, height: 100, rotation: 0, lines: [{ text: "Total 12.50", x: 0, y: 0, width: 40, height: 5, words: [null, { text: 5 }, { text: "12.50", x: 0, y: 0, width: 5, height: 5 }] }] }] }],
  ])("%s does not throw and accepts nothing", (_name, input) => {
    const document = analyzeFinancialDocument(input as unknown as OcrResult, OPTIONS);
    expect(document.accept).toBe(false);
    expect(document.statement).toBeNull();
  });

  test("a well-formed line next to a malformed one is still read", () => {
    const input = {
      engine: { id: "x", version: "1" }, languages: [], errors: [], unsupported: [],
      pages: [null, { page: 1, width: 600, height: 800, rotation: 0, lines: [null, { text: 5 }, ...tablePage([[text("Currency: USD")], HEADER, opening("1,000.00"), tx("2026-03-02", "Coffee", "12.50", "", "987.50"), tx("2026-03-05", "Grocery", "40.00", "", "947.50"), closing("947.50")]).lines] }],
    };
    const document = analyzeFinancialDocument(input as unknown as OcrResult, OPTIONS);
    expect(document.statement!.transactions.map((record) => record.amount.value)).toEqual([-1250, -4000]);
  });
});

describe("analyze: size limit", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => ({ text: `row ${index}`, x: 10, y: index * 2, width: 30, height: 5, confidence: 1, words: [] }));

  test("more than MAX_ANALYZED_LINES lines gives input_too_large, accept false and no statement", () => {
    const document = analyze(ocr([pageOf(lines(MAX_ANALYZED_LINES + 1))]));
    expect(codes(document.issues)).toContain("input_too_large");
    const issue = document.issues.find((item) => item.code === "input_too_large")!;
    expect(issue.severity).toBe("review");
    expect(issue.vars).toEqual({ lines: MAX_ANALYZED_LINES + 1, limit: MAX_ANALYZED_LINES });
    expect(document.accept).toBe(false);
    expect(document.statement).toBeNull();
    expect(document.receipt).toBeNull();
  });

  test("lines are counted over all pages", () => {
    const half = Math.ceil((MAX_ANALYZED_LINES + 1) / 2);
    const document = analyze(ocr([pageOf(lines(half), 1), pageOf(lines(half), 2)]));
    expect(codes(document.issues)).toContain("input_too_large");
  });

  test("stays cautious in the other direction: exactly MAX_ANALYZED_LINES lines is analysed", () => {
    const document = analyze(ocr([pageOf(lines(MAX_ANALYZED_LINES))]));
    expect(codes(document.issues)).not.toContain("input_too_large");
  });
});
