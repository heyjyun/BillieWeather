// Agent G (Stage F): statements that print day and month only ("02.10.", "01/06", "08/04", "03-01") and the year only
// in the statement period ("Zeitraum: 01.10.2026 - 28.10.2026", "対象期間: 2026年8月1日 - 2026年8月28日") used to come
// out of createOcrDraft with every row rejected (date_unreadable). The year now comes from the labelled period, and
// the day/month order from which reading falls inside it.
// Safety rule checked here: a row the import marks valid must be exactly a printed row (date, amount, running
// balance) — acceptedWrong is always 0. Input is the PP-OCRv6 engine's real output for generated (synthetic)
// statements, frozen in ocr-fixtures/yearless-statements.json.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Categorizer, createOcrDraft, type ImportDraft, type ImportContext, type OcrEngine, type OcrResult } from "@billie/finance-core";
import { toOcrLine } from "../src/services/ocr/onnx/onnxEngine";
import fixture from "./ocr-fixtures/yearless-statements.json";

type Line = [string, number, number, number, number, number];
type Doc = { page: { width: number; height: number; lines: Line[] }; rows: { date: string; amount: string; balance: string }[] };
const documents = (fixture as unknown as { documents: Record<string, Doc> }).documents;

const minor = (decimal: string, exponent: number) => Math.round(Number(decimal) * 10 ** exponent);

function context(ocr: OcrEngine, today = "2026-12-31"): ImportContext {
  return {
    categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: "EUR",
    storableCurrencies: ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "SGD", "HKD", "CNY", "JPY", "KRW"], today, ocr,
  };
}

async function draftFor(doc: Doc, lines: Line[] = doc.page.lines, today?: string) {
  const result = {
    engine: { id: "ppocr-v6-small", version: "3" }, languages: ["en"], errors: [], unsupported: [],
    pages: [{ page: 1, width: doc.page.width, height: doc.page.height, rotation: 0, lines: lines.map(([text, confidence, x0, y0, x1, y1]) =>
      toOcrLine({ text, confidence, polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] })) }],
  } as unknown as OcrResult;
  const engine: OcrEngine = { info: { id: "ppocr-v6-small", location: "device", languages: ["en"] }, recognize: async () => result };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return createOcrDraft({ bytes: png, filename: "statement.png", format: "image", images: [{ page: 1, bytes: png, kind: "png" }] }, context(engine, today));
}

function score(draft: ImportDraft, doc: Doc) {
  const key = (date: string | null, amount: number | null, balance: number | null) => `${date}|${amount}|${balance}`;
  const exponent = draft.rows[0]?.currencyExponent ?? 2;
  const truth = new Set(doc.rows.map((row) => key(row.date, minor(row.amount, exponent), minor(row.balance, exponent))));
  const correct = draft.rows.filter((row) => truth.has(key(row.transactionDate, row.amountMinor, row.balanceMinor)));
  return {
    truth: doc.rows.length, rows: draft.rows.length, correct: correct.length,
    valid: draft.rows.filter((row) => row.status === "valid").length,
    needsReview: draft.rows.filter((row) => row.status === "needs_review").length,
    rejected: draft.rows.filter((row) => row.status === "rejected").length,
    acceptedWrong: draft.rows.filter((row) => row.status === "valid" && !correct.includes(row)).length,
    needs: draft.needs.join(","),
  };
}

// Every printed row read with its right date, amount and balance; ko-statement is the exception: this engine
// build reads Korean text as other glyphs, so no column heading is recognised (engine gap, not a date problem).
const READ_ALL = ["de-statement", "es-statement", "fr-statement", "ja-statement", "zh-Hans-statement", "zh-Hant-statement", "en-statement-columns"];

describe("yearless statement dates take their year from the statement period (OCR)", () => {
  const report: Record<string, ReturnType<typeof score>> = {};

  for (const [name, doc] of Object.entries(documents)) {
    it(`${name}: no row is accepted wrong${READ_ALL.includes(name) ? ", and every printed row is read right" : ""}`, async () => {
      const draft = await draftFor(doc);
      const result = score(draft, doc);
      report[name] = result;
      expect(result.acceptedWrong).toBe(0);
      if (READ_ALL.includes(name)) {
        expect(result.correct).toBe(result.truth);
        // Correct rows are valid (proven by balances) or wait for review; only the closing-balance line is rejected.
        expect(result.valid + result.needsReview).toBe(result.truth);
        expect(draft.rows.filter((row) => row.transactionDate !== null).every((row) => row.issues.some((item) => item.code === "date_year_inferred"))).toBe(true);
      } else {
        expect(draft.needs).toContain("mapping");
      }
    });
  }

  it("without the period line no row gets a year, so none is valid", async () => {
    for (const name of READ_ALL) {
      const doc = documents[name];
      const draft = await draftFor(doc, doc.page.lines.filter(([text]) => !/Zeitraum|Per[ií]odo|Période|Period|期間|周期/.test(text)));
      expect(score(draft, doc).acceptedWrong).toBe(0);
      expect(draft.rows.filter((row) => row.status !== "rejected")).toEqual([]);
      expect(draft.rows.filter((row) => row.issues.some((item) => item.code === "date_year_missing")).length).toBe(doc.rows.length);
    }
  });

  it("a period line read with low confidence keeps every inferred row with a person (balances prove amounts, not years)", async () => {
    for (const name of READ_ALL) {
      const doc = documents[name];
      const doubtful = doc.page.lines.map((line): Line => (/Zeitraum|Per[ií]odo|Période|Period|期間|周期/.test(line[0]) ? [line[0], 0.6, line[2], line[3], line[4], line[5]] : line));
      const draft = await draftFor(doc, doubtful);
      const result = score(draft, doc);
      expect(result.correct).toBe(result.truth);
      expect(result.valid).toBe(0);
      expect(draft.rows.filter((row) => row.issues.some((item) => item.code === "date_year_inferred")).every((row) => row.status === "needs_review" && row.issues.some((item) => item.code === "low_confidence" && item.field === "transactionDate"))).toBe(true);
    }
  });

  it("a period across the new year dates December rows in one year and January rows in the next", async () => {
    // The German page with its rows moved: days 16-28 to December 2026, days 1-15 to January 2027.
    const doc = documents["de-statement"];
    const shift = (day: number) => (day >= 16 ? { printed: `${String(day).padStart(2, "0")}.12.`, iso: `2026-12-${String(day).padStart(2, "0")}` } : { printed: `${String(day).padStart(2, "0")}.01.`, iso: `2027-01-${String(day).padStart(2, "0")}` });
    const lines = doc.page.lines.map(([text, ...rest]): Line => {
      if (text.startsWith("Zeitraum")) return ["Zeitraum: 16.12.2026 - 15.01.2027", ...rest];
      const day = /^(\d{2})\.10\.$/.exec(text);
      return day ? [shift(Number(day[1])).printed, ...rest] : [text, ...rest];
    });
    const moved: Doc = { ...doc, rows: doc.rows.map((row) => ({ ...row, date: shift(Number(row.date.slice(8))).iso })) };
    const result = score(await draftFor(moved, lines, "2027-01-31"), moved);
    expect(result).toMatchObject({ correct: 16, acceptedWrong: 0 });
    expect(result.valid + result.needsReview).toBe(16);
  });

  it("writes the per-document counts when asked", () => {
    if (process.env.OCR_YEARLESS_REPORT) writeFileSync(process.env.OCR_YEARLESS_REPORT, JSON.stringify(report, null, 1));
  });
});
