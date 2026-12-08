// Small explicit synthetic pages for the H3 to H6 behaviours. Every cell of a table row is its own line with a box;
// a right-aligned amount column is a shared right edge.
import type { OcrLine, OcrPage, OcrResult } from "../../../src/universal/ocr";
import { analyzeFinancialDocument, type FinancialDocument } from "../../../src/docintel";
import { assessFinancialDocument, type DocumentAssessment } from "../../../src/docintel/safety";

export const TODAY = "2026-12-08";
const CHAR = 6;
const HEIGHT = 12;

export interface Cell { text: string; /** left edge */ x?: number; /** right edge (right-aligned) */ right?: number }

export function cellLine(cell: Cell, y: number): OcrLine {
  const width = Math.max(8, cell.text.length * CHAR);
  const x = cell.right !== undefined ? cell.right - width : cell.x ?? 20;
  return { text: cell.text, x, y, width, height: HEIGHT, confidence: 0.95, words: cell.text.split(/\s+/).filter(Boolean).map((word, index) => ({ text: word, x: x + index * (word.length + 1) * CHAR, y, width: word.length * CHAR, height: HEIGHT, confidence: 0.95 })) };
}

/** One row of cells at row index `row`. */
export function rowLines(cells: Cell[], row: number, top = 60, pitch = 22): OcrLine[] {
  return cells.map((cell) => cellLine(cell, top + row * pitch));
}

export function pageOf(lines: OcrLine[], number = 1): OcrPage {
  return { page: number, width: 600, height: 800, rotation: 0, lines };
}

export function ocr(pages: OcrPage[]): OcrResult {
  return { engine: { id: "synthetic", version: "0" }, languages: ["en-US"], pages, errors: [], unsupported: [] };
}

/** Rows of cells as a single page. */
export function tablePage(rows: Cell[][], number = 1): OcrPage {
  return pageOf(rows.flatMap((cells, index) => rowLines(cells, index)), number);
}

/** A free-text line with its own box, left aligned, on row `row`. */
export const text = (value: string, x = 20): Cell => ({ text: value, x });
export const amount = (value: string, right: number): Cell => ({ text: value, right });

export function analyze(result: OcrResult, extra: Partial<Parameters<typeof analyzeFinancialDocument>[1]> = {}): FinancialDocument {
  return analyzeFinancialDocument(result, { today: TODAY, deviceCurrency: "USD", ...extra });
}

export function assess(document: FinancialDocument): DocumentAssessment {
  return assessFinancialDocument(document, { today: TODAY });
}

export const codes = (items: ReadonlyArray<{ code: string }>) => items.map((item) => item.code);

// ---- statement fixtures (debit, credit and balance columns; right edges 340, 420, 520)
export const HEADER: Cell[] = [text("Date", 20), text("Description", 100), amount("Debit", 340), amount("Credit", 420), amount("Balance", 520)];
export const tx = (date: string, description: string, debit: string, credit: string, balance: string): Cell[] =>
  [text(date, 20), text(description, 100), ...(debit ? [amount(debit, 340)] : []), ...(credit ? [amount(credit, 420)] : []), amount(balance, 520)];
export const opening = (value: string): Cell[] => [text("Opening balance", 100), amount(value, 520)];
export const closing = (value: string): Cell[] => [text("Closing balance", 100), amount(value, 520)];

export type TxRow = [date: string, description: string, debit: string, credit: string, balance: string];

/** The summary of what was read: date, signed amount and printed balance of every transaction. */
export const read = (document: FinancialDocument) => (document.statement?.transactions ?? []).map((record) => [record.date.value, record.amount.value, record.balance.value]);

export const dateReasons = (assessment: DocumentAssessment, index: number): string[] =>
  assessment.transactions[index].fields.find((field) => field.field === "date")?.dimensions.flatMap((dimension) => dimension.reasons) ?? [];
export const fieldOf = (assessment: DocumentAssessment, index: number, name: string) => assessment.transactions[index].fields.find((field) => field.field === name)!;
export const nobodyVerified = (assessment: DocumentAssessment) => assessment.transactions.every((item) => item.decision !== "verified_candidate");
