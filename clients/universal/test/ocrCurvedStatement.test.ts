// A7 (Stage F): on a curled statement whose long lines are only descriptions, the PP-OCRv6 pipeline used to be
// neither flattened nor flagged, and cells were paired into the wrong rows (Agent A, RESULTS.md §13). Since A8
// (pipeline 5) de-statement-curve is flattened and read correctly and curveheavy is flagged uncertain; the
// fixture holds the pipeline 5 output. Since A9 (Agent G) its yearless dates ("02.10.") resolve from the period line
// ("Zeitraum: ..."), so de-statement-curve is read without a question and its proven rows are valid.
// Safety rule checked here: no such row may reach the ledger without a person — a row the import marks
// valid must be exactly a printed row (date, amount, running balance). Input is the engine's real output
// for two generated (synthetic) statements, frozen in ocr-fixtures/curved-statements.json.
import { describe, expect, it } from "vitest";
import { Categorizer, createOcrDraft, reviseDraft, type ImportDraft, type ImportContext, type OcrEngine, type OcrResult } from "@billie/finance-core";
import { toOcrLine } from "../src/services/ocr/onnx/onnxEngine";
import fixture from "./ocr-fixtures/curved-statements.json";

type Doc = { page: { width: number; height: number; rotation: number; uncertain: boolean; lines: { text: string; confidence: number; polygon: [number, number][] }[] }; rows: { date: string; amount: string; balance: string }[] };

const minor = (decimal: string) => Math.round(Number(decimal) * 100);

function context(ocr: OcrEngine): ImportContext {
  return {
    categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: "EUR",
    storableCurrencies: ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "SGD", "HKD", "CNY", "JPY"], today: "2026-12-31", ocr,
  };
}

async function draftFor(doc: Doc) {
  const result: OcrResult = {
    engine: { id: "ppocr-v6-small", version: "3" }, languages: ["de"], errors: [], unsupported: [],
    pages: [{ page: 1, width: doc.page.width, height: doc.page.height, rotation: 0, orientationUncertain: doc.page.uncertain, lines: doc.page.lines.map((line) => toOcrLine({ ...line, polygon: line.polygon })) }],
  } as OcrResult;
  const engine: OcrEngine = { info: { id: "ppocr-v6-small", location: "device", languages: ["de"] }, recognize: async () => result };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return createOcrDraft({ bytes: png, filename: "statement.png", format: "image", images: [{ page: 1, bytes: png, kind: "png" }] }, context(engine));
}

function acceptedWrong(draft: ImportDraft, doc: Doc) {
  const truth = new Set(doc.rows.map((row) => `${row.date}|${minor(row.amount)}|${minor(row.balance)}`));
  return draft.rows.filter((row) => row.status === "valid" && !truth.has(`${row.transactionDate}|${row.amountMinor}|${row.balanceMinor}`))
    .map((row) => ({ id: row.id, date: row.transactionDate, amount: row.amountMinor, balance: row.balanceMinor }));
}

describe("curled statement rows are never accepted unproven (A7)", () => {
  for (const [name, doc] of Object.entries((fixture as unknown as { documents: Record<string, Doc> }).documents)) {
    it(`${name}: the draft stops for a person and accepts no wrong row, before and after the person answers`, async () => {
      const draft = await draftFor(doc);
      // Nothing wrong can be committed silently: the import asks a question (decimal or mapping), or rows were read
      // and every valid one is exactly a printed row.
      expect(draft.needs.length > 0 || (draft.rows.length > 0 && acceptedWrong(draft, doc).length === 0)).toBe(true);
      expect(acceptedWrong(draft, doc)).toEqual([]);
      // The person gives the right answers for a German statement and confirms the proposed columns.
      const answered = reviseDraft(draft, { conventions: { decimal: ",", dateOrder: "dmy" }, confirmMapping: true }, context({} as OcrEngine));
      // Not vacuous: either rows were read (and must stay out of 'valid' when wrong) or a question remains.
      expect(answered.rows.length > 0 || answered.needs.length > 0).toBe(true);
      expect(acceptedWrong(answered, doc)).toEqual([]);
    });
  }
});
