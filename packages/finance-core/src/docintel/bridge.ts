// Hand-off to the existing import pipeline (not wired in: Stage H1 ships no product behaviour change).
//
// `statementToSourceTable` writes an understood statement as the table the universal pipeline
// already consumes (universal/normalize.ts), so mapping, normalization, relations, the review
// screen and the commit gate stay exactly as they are. The pipeline re-proves every row against
// the running balance on its own; this module only decides what the cells say and how much they
// are trusted:
// - a value read literally keeps its engine confidence,
// - a value whose reading differs from the recognized text, or that is ambiguous or in conflict,
//   is written with a confidence below the review line, so the pipeline asks a person whatever
//   its own checks conclude. The recognized text is kept in an extra "Recognized" column.
import { minorToDecimalString } from "../universal/currency";
import type { SourceCell, SourceTable } from "../universal/normalize";
import { LOW_CONFIDENCE } from "../universal/schema";
import type { Field, FinancialDocument } from "./ir";

/** Confidence given to a cell a person must look at; below LOW_CONFIDENCE by construction. */
export const BRIDGE_REVIEW_CONFIDENCE = 0.5;

export const BRIDGE_HEADERS = ["Date", "Posting date", "Description", "Amount", "Balance", "Recognized"] as const;

function cell<T>(field: Field<T>, text: string, trusted: boolean): SourceCell {
  if (field.value === null) return { text: "" };
  const engine = field.confidence ?? BRIDGE_REVIEW_CONFIDENCE;
  return { text, confidence: trusted ? engine : Math.min(engine, BRIDGE_REVIEW_CONFIDENCE) };
}

/**
 * The statement as a source table with a fixed header row: ISO dates, signed decimal amounts with
 * "." (the pipeline detects both), one row per transaction, wrapped descriptions already joined.
 * Null when the document is not a statement or list of transactions.
 */
export function statementToSourceTable(document: FinancialDocument, format: "image" | "pdf_scanned"): SourceTable | null {
  const statement = document.statement;
  if (!statement) return null;
  const money = (minor: number) => minorToDecimalString(minor, document.exponent);
  const rows: SourceCell[][] = [BRIDGE_HEADERS.map((text) => ({ text }))];
  const pageNumbers = [statement.transactions[0]?.page ?? 1];
  const rowBoxes = [{ x: 0, y: 0, width: 0, height: 0 }];
  // Printed balances go above the header, where the pipeline's preamble reader looks for them.
  const preamble: SourceCell[][] = [];
  if (statement.opening.value !== null && statement.opening.status !== "ambiguous") preamble.push([{ text: `Opening balance: ${money(statement.opening.value)}` }]);
  if (statement.closing.value !== null && statement.closing.status !== "ambiguous") preamble.push([{ text: `Closing balance: ${money(statement.closing.value)}` }]);
  statement.transactions.forEach((record) => {
    const literal = <T>(field: Field<T>) => field.edits.length === 0 && field.status !== "ambiguous" && field.status !== "conflict";
    const review = record.issues.some((issue) => issue.severity === "review" && issue.field === "date");
    const recognized = [...record.date.provenance, ...record.amount.provenance, ...record.balance.provenance].map((item) => item.text).join(" | ");
    rows.push([
      cell(record.date, record.date.value ?? "", literal(record.date) && !review),
      cell(record.postingDate, record.postingDate.value ?? "", literal(record.postingDate)),
      cell(record.description, record.description.value ?? "", true),
      cell(record.amount, record.amount.value === null ? "" : money(record.amount.value), literal(record.amount)),
      cell(record.balance, record.balance.value === null ? "" : money(record.balance.value), literal(record.balance)),
      { text: recognized },
    ]);
    pageNumbers.push(record.page);
    const boxes = [...record.date.provenance, ...record.description.provenance, ...record.amount.provenance, ...record.balance.provenance].filter((item) => item.page === record.page).map((item) => item.box);
    const [left, top] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
    rowBoxes.push(boxes.length === 0 ? { x: 0, y: 0, width: 0, height: 0 }
      : { x: left, y: top, width: Math.max(...boxes.map((box) => box.x + box.width)) - left, height: Math.max(...boxes.map((box) => box.y + box.height)) - top });
  });
  const all = [...preamble, ...rows];
  return {
    format, rows: all, rowNumbers: all.map((_, index) => index + 1),
    pageNumbers: [...preamble.map(() => pageNumbers[0]), ...pageNumbers], rowBoxes: [...preamble.map(() => rowBoxes[0]), ...rowBoxes],
  };
}

/** Whether any cell of the bridged table is held for review by this module (for tests and diagnostics). */
export function bridgedReviewCells(table: SourceTable): number {
  return table.rows.reduce((count, row) => count + row.filter((value) => value.confidence !== undefined && value.confidence < LOW_CONFIDENCE).length, 0);
}
