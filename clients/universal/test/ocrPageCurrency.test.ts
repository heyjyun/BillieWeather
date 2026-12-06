// OCR statements often print the currency once, outside the amount columns (ja-statement: "¥4,378,782" on the
// closing line only). Before, the import then fell back to the device currency silently, so a yen statement
// became EUR rows (132,560 yen read as 132,560.00 EUR). Synthetic statements, real PP-OCRv6 output (fixture
// from Agent G, yearless-statements.json).
import { describe, expect, it } from "vitest";
import { Categorizer, createOcrDraft, reviseDraft, type ImportContext, type OcrEngine, type OcrResult } from "@billie/finance-core";
import { toOcrLine } from "../src/services/ocr/onnx/onnxEngine";
import fixture from "./ocr-fixtures/yearless-statements.json";

type Line = [string, number, number, number, number, number];
type Doc = { page: { width: number; height: number; lines: Line[] }; rows: { date: string; amount: string; balance: string }[] };
const documents = (fixture as unknown as { documents: Record<string, Doc> }).documents;

function context(deviceCurrency: string | null, ocr: OcrEngine | null = null): ImportContext {
  return {
    categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency,
    storableCurrencies: ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "SGD", "HKD", "CNY", "JPY"], today: "2026-12-31", ocr,
  } as ImportContext;
}

async function draftFor(doc: Doc, deviceCurrency: string | null) {
  const result = {
    engine: { id: "ppocr-v6-small", version: "5" }, languages: ["ja"], errors: [], unsupported: [],
    pages: [{ page: 1, width: doc.page.width, height: doc.page.height, rotation: 0, lines: doc.page.lines.map(([text, confidence, x0, y0, x1, y1]) =>
      toOcrLine({ text, confidence, polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] })) }],
  } as unknown as OcrResult;
  const engine: OcrEngine = { info: { id: "ppocr-v6-small", location: "device", languages: ["ja"] }, recognize: async () => result };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return createOcrDraft({ bytes: png, filename: "statement.png", format: "image", images: [{ page: 1, bytes: png, kind: "png" }] }, context(deviceCurrency, engine));
}

describe("OCR statement currency printed outside the amount columns", () => {
  it("a yen page with a EUR device asks for the currency instead of booking EUR rows", async () => {
    const draft = await draftFor(documents["ja-statement"], "EUR");
    expect(draft.needs).toContain("currency");
    expect(draft.rows.filter((row) => row.status === "valid")).toEqual([]);
    expect(draft.rows.some((row) => row.currency === "EUR")).toBe(false);
  });

  it("the person's choice (JPY) gives exact yen amounts with no decimals", async () => {
    const doc = documents["ja-statement"];
    const draft = await draftFor(doc, "EUR");
    const chosen = reviseDraft(draft, { conventions: { currency: "JPY" } }, context("EUR"));
    const first = chosen.rows.find((row) => row.transactionDate === doc.rows[0].date)!;
    expect(first).toMatchObject({ currency: "JPY", currencyExponent: 0, amountMinor: Math.round(Number(doc.rows[0].amount)) });
  });

  it("a yen page on a JPY device needs no question (the device currency is one of the symbol's currencies)", async () => {
    const draft = await draftFor(documents["ja-statement"], "JPY");
    expect(draft.needs).not.toContain("currency");
    expect(draft.rows.filter((row) => row.transactionDate !== null).every((row) => row.currency === "JPY" && row.currencyExponent === 0)).toBe(true);
  });

  it("euro pages keep EUR; yuan and dollar pages on a EUR device ask instead of booking EUR (they were EUR rows before)", async () => {
    for (const name of ["de-statement", "es-statement", "fr-statement"]) {
      const draft = await draftFor(documents[name], "EUR");
      expect(draft.needs).not.toContain("currency");
      expect(draft.rows.filter((row) => row.transactionDate !== null).every((row) => row.currency === "EUR")).toBe(true);
    }
    for (const [name, home] of [["zh-Hans-statement", "CNY"], ["en-statement-columns", "USD"]] as const) {
      const away = await draftFor(documents[name], "EUR");
      expect(away.needs).toContain("currency");
      expect(away.rows.filter((row) => row.status === "valid")).toEqual([]);
      const local = await draftFor(documents[name], home);
      expect(local.needs).not.toContain("currency");
      expect(local.rows.filter((row) => row.transactionDate !== null).every((row) => row.currency === home)).toBe(true);
    }
  });
});
