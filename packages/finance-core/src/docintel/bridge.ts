// Hand-off to the existing import pipeline (wired in by createOcrDraft behind ImportContext.structuredStatement; the existing reader is the fallback).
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
import type { OcrResult } from "../universal/ocr";
import { analyzeFinancialDocument, type AnalyzeOptions } from "./analyze";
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
  const sectioned = (statement.sections ?? []).length > 1;
  const money = (minor: number) => minorToDecimalString(minor, document.exponent);
  // Several tables (currencies, sub-accounts): each row names its own currency, taken from its section's labels, never from another row.
  const rows: SourceCell[][] = [[...BRIDGE_HEADERS, ...(sectioned ? ["Currency"] : [])].map((text) => ({ text }))];
  const pageNumbers = [statement.transactions[0]?.page ?? 1];
  const rowBoxes = [{ x: 0, y: 0, width: 0, height: 0 }];
  // Printed balances go above the header, where the pipeline's preamble reader looks for them.
  const preamble: SourceCell[][] = [];
  // A currency the document itself names (a code or symbol it prints); never the book's currency, which the pipeline already knows as its fallback.
  const named = !sectioned && document.currency.value !== null && document.currency.status !== "ambiguous" && !document.currency.evidence.some((item) => item.code === "book_currency_default");
  if (named) preamble.push([{ text: `Currency: ${document.currency.value}` }]);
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
      ...(sectioned ? [{ text: record.currency?.value ?? "" }] : []),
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

/** Why the understood table was not used. The existing layout reader then runs exactly as before. */
export type StructuredFallback =
  | "not_a_statement" | "no_rows" | "layout_not_proven" | "date_unreadable" | "date_order_ambiguous" | "amount_unreadable" | "currency_unresolved" | "analysis_failed";

/** Evidence about how a draft's rows were read, kept on the draft for the review screen. Numbers and codes only, never document text. */
export interface StructuredReadInfo {
  /** True when the rows come from the document-intelligence reading; false when the existing reader was used. */
  used: boolean;
  fallback: StructuredFallback | null;
  docType: string;
  header: "found" | "inferred" | null;
  rows: number;
  pages: number[];
  currency: string | null;
  /** Balance reconciliation as the document's own arithmetic proved it. */
  constraints: Array<{ code: string; holds: boolean; tested: number; held: number; differenceMinor: number | null }>;
  issues: Array<{ code: string; severity: "review" | "info"; field: string | null }>;
  /** Cells held below the review line by the bridge. */
  reviewCells: number;
}

/**
 * Reads a recognized statement with document intelligence and hands it over as the table the pipeline already consumes.
 * `table` is null whenever the layout is not understood well enough to trust over the existing reader (a document that is
 * not a statement, no proven or labelled column structure, a date or amount the reader could not pin down, an unresolved
 * currency); `info` then says why. Never throws.
 */
export function understoodStatementTable(result: OcrResult, format: "image" | "pdf_scanned", options: AnalyzeOptions): { table: SourceTable | null; info: StructuredReadInfo } {
  const base: StructuredReadInfo = { used: false, fallback: null, docType: "unknown", header: null, rows: 0, pages: [], currency: null, constraints: [], issues: [], reviewCells: 0 };
  const stop = (fallback: StructuredFallback, extra: Partial<StructuredReadInfo> = {}) => ({ table: null, info: { ...base, ...extra, fallback } });
  let document: FinancialDocument;
  try { document = analyzeFinancialDocument(result, options); } catch { return stop("analysis_failed"); }
  const statement = document.statement;
  const summary: Partial<StructuredReadInfo> = {
    docType: document.docType, header: statement?.header ?? null, rows: statement?.transactions.length ?? 0,
    pages: [...new Set(statement?.transactions.map((record) => record.page) ?? [])].sort((a, b) => a - b), currency: document.currency.value,
    constraints: document.constraints.map(({ code, holds, tested, held, differenceMinor }) => ({ code, holds, tested, held, differenceMinor })),
    issues: document.issues.map((issue) => ({ code: issue.code, severity: issue.severity, field: issue.field ?? null })),
  };
  if (!statement || (document.docType !== "bank_statement" && document.docType !== "card_statement")) return stop("not_a_statement", summary);
  if (statement.transactions.length === 0) return stop("no_rows", summary);
  // Columns named by a header, or proven by a balance chain that held; a guessed structure with nothing to prove it stays with the existing reader.
  if (statement.header !== "found" && !document.constraints.some((item) => item.held > 0)) return stop("layout_not_proven", summary);
  // A date whose order the document does not settle has no value here; the existing reader asks the person which order it is.
  if (statement.transactions.some((record) => record.date.value === null)) return stop("date_unreadable", summary);
  // ISO cells cannot be re-read in another order, so a day/month order the document leaves open stays a question the existing flow asks.
  if (document.issues.some((issue) => issue.code === "date_order_ambiguous") || statement.transactions.some((record) => record.issues.some((issue) => issue.code === "date_order_ambiguous"))) return stop("date_order_ambiguous", summary);
  if (statement.transactions.some((record) => record.amount.value === null)) return stop("amount_unreadable", summary);
  // Sections each carry their own currency; a transaction without one has none (the document's would be a guess across tables).
  const sectioned = (statement.sections ?? []).length > 1;
  if (sectioned ? statement.transactions.some((record) => !record.currency?.value) : document.currency.status === "ambiguous" || document.currency.value === null) return stop("currency_unresolved", summary);
  const table = statementToSourceTable(document, format);
  if (!table) return stop("not_a_statement", summary);
  return { table, info: { ...base, ...summary, used: true, reviewCells: bridgedReviewCells(table) } };
}
