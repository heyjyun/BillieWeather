// Financial Document Intelligence (OCR Stage H1): the unified intermediate representation.
//
// One shape describes receipts, invoices, bank and card statements, transaction screenshots and
// multi-page documents after recognition. It keeps three things apart that the earlier flows mixed:
//   1. what the engine returned (segments: text, box, confidence, engine, page; never altered),
//   2. how the page is laid out (visual rows in reading order, columns, tables, records),
//   3. what the content means (fields with alternatives, the evidence for each, and what proves it).
//
// Rules:
// - Nothing here recognizes text, and nothing is sent anywhere. Pure functions, no I/O.
// - A value is never invented. A field whose reading differs from the recognized text says so
//   (`edits`), keeps the recognized text (`provenance[].text`) and is not `proven` unless the
//   document's own arithmetic leaves no other reading.
// - When several readings fit, they are all kept (`alternatives`) and the field is `ambiguous`.
// - Engine confidences are uncalibrated (OCR_CONFIDENCE_NOTE): they can ask for review, never grant trust.
import type { OcrBox } from "../universal/ocr";

export const DOCINTEL_VERSION = 1;

export type FinDocType = "receipt" | "invoice" | "bank_statement" | "card_statement" | "transaction_screenshot" | "unknown";

/** One recognized piece of text exactly as the engine returned it. */
export interface Segment extends OcrBox {
  /** Index within the document (stable; referenced by provenance). */
  id: number;
  page: number;
  /** Index of the engine line on its page. */
  line: number;
  text: string;
  confidence: number | null;
  engine: string;
  /** The page could not be oriented with certainty: nothing on it may be accepted without review. */
  uncertainPage: boolean;
  /** Centre after the page's residual skew is removed; layout works on these. */
  cx: number;
  cy: number;
  /** H5: what other engines read in the same place when they read something else. Candidates, never replacements. */
  alternates?: Array<{ engine: string; text: string; confidence: number | null }>;
  /** H5: other engines that read the same text here. Agreement is not proof: engines share mistakes. */
  agreedBy?: string[];
}

/** Segments that share a text line, left to right. Rows are in reading order within a page. */
export interface VisualRow {
  id: number;
  page: number;
  segments: Segment[];
  top: number;
  bottom: number;
  text: string;
}

export interface FinPage {
  page: number;
  width: number;
  height: number;
  rotation: number;
  /** Residual skew in radians that layout removed. */
  skew: number;
  engine: string;
  rows: VisualRow[];
}

export type FieldStatus =
  /** The document's own arithmetic proves this value and no other reading fits. */
  | "proven"
  /** Read as recognized; nothing on the document proves or contradicts it. */
  | "read"
  /** The recognized text does not say this literally; a single reading fits and the arithmetic proves it. */
  | "repaired"
  /** More than one reading fits everything on the document. */
  | "ambiguous"
  /** The document's arithmetic contradicts every reading. */
  | "conflict"
  | "missing";

export type EvidenceKind =
  | "label" // a label next to the value names its role
  | "header" // the column header names the role
  | "column_content" // the column's values look like this role
  | "position" // where the value sits on the page
  | "format" // the value's own shape
  | "context" // document-level convention (decimal mark, day/month order, currency, period)
  | "constraint" // an arithmetic identity that holds with this value
  | "ocr_edit"; // the reading differs from the recognized text

export interface Evidence {
  kind: EvidenceKind;
  /** A short code, e.g. "running_balance", "subtotal+tax=total", "O->0", "header:saldo". Never document text. */
  code: string;
}

export interface Provenance {
  segment: number;
  page: number;
  box: OcrBox;
  /** The recognized text the value was read from, unaltered. */
  text: string;
  confidence: number | null;
  engine: string;
}

export interface Alternative<T> {
  value: T;
  /** How far the reading is from the recognized text (0 = literal). */
  cost: number;
  edits: string[];
  /** Whether the document's arithmetic holds with this reading. */
  consistent: boolean;
}

export interface Field<T> {
  value: T | null;
  status: FieldStatus;
  /** Other readings that were considered, best first; the chosen one is not repeated. */
  alternatives: Alternative<T>[];
  evidence: Evidence[];
  provenance: Provenance[];
  /** OCR edits applied to reach `value` ("O->0", "decimal_restored"); empty when read literally. */
  edits: string[];
  /** Lowest engine confidence of the source segments; null when unknown. A review hint only. */
  confidence: number | null;
}

export type ColumnRole = "date" | "posting_date" | "description" | "amount" | "debit" | "credit" | "balance" | "reference" | "currency" | "other";

export interface TableColumn {
  index: number;
  role: ColumnRole;
  /** Horizontal extent in de-skewed page pixels. */
  left: number;
  right: number;
  align: "left" | "right";
  evidence: Evidence[];
}

export interface TransactionRecord {
  id: string;
  page: number;
  /** Visual row ids that make up the record (the anchor row first, then wrapped lines). */
  rows: number[];
  date: Field<string>;
  postingDate: Field<string>;
  description: Field<string>;
  /** Signed minor units: negative leaves the account. */
  amount: Field<number>;
  balance: Field<number>;
  /** The record continues a row from the previous page. */
  continuesAcrossPage: boolean;
  /** H3: index into `StatementUnderstanding.sections` when the document holds several independent tables. */
  section?: number;
  /** H3/H4: the currency of this transaction where its section names one. Absent: the document's currency applies. */
  currency?: Field<string>;
  issues: DocIssue[];
  /** May be recorded without a person: every key field proven, no issue asking for review. */
  accept: boolean;
}

export type DocIssueCode =
  | "balance_chain_break" | "totals_mismatch" | "sum_mismatch" | "date_out_of_sequence" | "date_outside_period" | "duplicate_row"
  | "ocr_repaired" | "ocr_ambiguous" | "currency_ambiguous" | "currency_unknown" | "decimal_ambiguous" | "date_order_ambiguous"
  | "direction_unproven" | "unverified" | "low_confidence" | "page_uncertain" | "column_uncertain" | "row_incomplete"
  | "precision" | "missing_pages" | "doc_type_uncertain" | "year_inferred" | "garbled"
  // H3: the date was printed once for a group of rows and this row takes it from the group, not from its own line.
  | "date_inherited" | "calendar_converted" | "input_too_large";

export interface DocIssue {
  code: DocIssueCode;
  /** "review": a person must look. "info": shown only. */
  severity: "review" | "info";
  field?: string;
  /** Numbers and codes only. */
  vars?: Record<string, string | number>;
}

export interface ConstraintCheck {
  /** e.g. "running_balance", "opening+net=closing", "subtotal+tax+tip-discount=total", "items=subtotal", "tender=total". */
  code: string;
  holds: boolean;
  /** How many independent instances were tested and held (rows of a chain). */
  tested: number;
  held: number;
  differenceMinor: number | null;
}

export interface StatementUnderstanding {
  columns: TableColumn[];
  /** Whether a header row named the columns, or the roles were inferred from content and arithmetic. */
  header: "found" | "inferred";
  opening: Field<number>;
  closing: Field<number>;
  periodStart: string | null;
  periodEnd: string | null;
  transactions: TransactionRecord[];
  /** How the printed amounts map to signed amounts. */
  sign: "debit_credit_columns" | "signed" | "from_balance" | "card_positive_is_charge" | "unproven";
  repeatedHeaders: number;
  /**
   * H3: independent tables in one document (sub-accounts, currencies, a card's payments and purchases), each with its
   * own opening and closing balance and its own arithmetic. Absent or empty: one table. With sections, `opening` and
   * `closing` above are empty: no single balance describes the document.
   */
  sections?: StatementSection[];
}

export interface StatementSection {
  index: number;
  /** The line that introduces the section, as printed. */
  title: string | null;
  /** The currency the section's own labels name; null when they name none. */
  currency: Field<string>;
  opening: Field<number>;
  closing: Field<number>;
  sign: StatementUnderstanding["sign"];
  header: StatementUnderstanding["header"];
  /** Findings that concern this table only (its column roles are contested, say); they do not taint the other sections. */
  issues: DocIssue[];
  /** Index of the section's first transaction in `transactions`, and how many it holds. */
  first: number;
  count: number;
}

export interface ReceiptUnderstanding {
  merchant: Field<string>;
  date: Field<string>;
  dueDate: Field<string>;
  number: Field<string>;
  total: Field<number>;
  subtotal: Field<number>;
  tax: Field<number>;
  tip: Field<number>;
  discount: Field<number>;
  taxIncluded: boolean;
  lineItems: Array<{ description: string; amount: Field<number>; row: number }>;
  /**
   * H6: figures that are not the total and must not be taken for it. `prepaid` is an advance already paid and deducted;
   * `amountDue` what is then still owed; `tendered` what was handed over (several means of payment added up) and
   * `change` what came back. Present only when the document's arithmetic identifies them.
   */
  prepaid?: Field<number>;
  amountDue?: Field<number>;
  tendered?: Field<number>;
  change?: Field<number>;
}

export interface FinancialDocument {
  version: typeof DOCINTEL_VERSION;
  docType: FinDocType;
  /** Every type considered with its score (higher is likelier) and why. */
  docTypeCandidates: Array<{ type: FinDocType; score: number; evidence: Evidence[] }>;
  pages: FinPage[];
  /** The day the analysis took as "today" (dates after it are not accepted), and whether a person fixed the date order. */
  today?: string;
  dateOrderChosen?: boolean;
  /** H5: present when more than one engine's reading of the pages was given. */
  fusion?: { engines: string[]; compared: number; agreed: number; disagreed: number; unmatched: number };
  engines: string[];
  languages: string[];
  currency: Field<string>;
  /** Minor-unit exponent amounts were read with. */
  exponent: number;
  decimal: "." | "," | null;
  institution: Field<string>;
  statement: StatementUnderstanding | null;
  receipt: ReceiptUnderstanding | null;
  constraints: ConstraintCheck[];
  issues: DocIssue[];
  /** Nothing in the document needs a person: every key value is proven and no issue asks for review. */
  accept: boolean;
}

export const emptyField = <T>(): Field<T> => ({ value: null, status: "missing", alternatives: [], evidence: [], provenance: [], edits: [], confidence: null });

export function provenanceOf(segments: readonly Segment[]): Provenance[] {
  return segments.map((segment) => ({
    segment: segment.id, page: segment.page, box: { x: segment.x, y: segment.y, width: segment.width, height: segment.height },
    text: segment.text, confidence: segment.confidence, engine: segment.engine,
  }));
}

export function lowestConfidence(segments: readonly Segment[]): number | null {
  const known = segments.map((segment) => segment.confidence).filter((value): value is number => value !== null);
  return known.length > 0 ? Math.min(...known) : null;
}
