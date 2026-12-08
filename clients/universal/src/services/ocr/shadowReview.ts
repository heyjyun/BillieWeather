// Development-only view model for the OCR safety check shown beside the statement and receipt review.
//
// Everything here is inert unless `shadowSafetyEnabled()` (the Vite dev server or the Dev variant build) is true: Stable and the public Web
// capture nothing, run nothing and show nothing. The report is a suggestion for a person to read. It changes, blocks
// and writes no transaction or receipt, uses no network, keeps the recognition result in memory only, and logs nothing
// (no console output at all: OCR text, amounts and file contents never leave the review screen). Every entry point
// swallows every error, so a failure can never reach the import flow.
import { parseOcrResult, type ImportDraft, type OcrEngine, type OcrResult, type ReceiptExtraction, type ShadowReport } from "@billie/finance-core";
import { receiptSuggestionsEnabled, shadowSafetyEnabled, shadowSafetyReport, type ShadowContext } from "./shadowSafety";
import { suggestLineItems, suggestReceiptFields, type ReceiptFieldSuggestion } from "./receiptSuggestions";

type Decision = ShadowReport["decision"];
type Repair = ShadowReport["proposals"][number];

/** Reason codes that mean "this date is not pinned": the date shows a "check this date" note. */
export const DATE_REASONS: ReadonlySet<string> = new Set([
  "day_month_order_not_proven", "year_position_not_proven", "date_bounded_on_one_side_only", "dates_not_in_order_on_this_document", "date_order_breaks_here",
  "date_taken_from_another_row", "year_guessed", "date_is_one_end_of_a_printed_period",
]);
const TOTAL_REASONS: ReadonlySet<string> = new Set(["identity_fails", "no_identity_tests_it", "jointly_consistent_only", "jointly_consistent_all_read_as_printed", "minor_unit_not_evidenced", "decimal_mark_ambiguous", "another_payable_amount_printed"]);
const CURRENCY_REASONS: ReadonlySet<string> = new Set(["book_currency_assumed"]);

export type ReceiptField = "total" | "date" | "currency";

export interface ShadowNote {
  /** Machine-readable reason code (never document text). */
  code: string;
  decision: Decision;
  /** The note asks for the date to be checked. */
  dateCheck: boolean;
}

export interface ShadowProposal {
  /** One-based row number the proposal is about. */
  row: number;
  /** Last row of the failing span (equal to `row` for a single row). */
  last: number;
  kind: "alternative_reading" | "sign_flip" | "remove_duplicate" | "missing_row" | "ambiguous" | "none";
  fromMinor: number | null;
  toMinor: number | null;
  differenceMinor: number;
  candidates: number;
  /** Always false: a proposal is text for a person, never an edit. */
  applied: false;
}

export interface ShadowView {
  kind: "statement" | "receipt";
  ledgerWriteAuthorized: false;
  failed: boolean;
  docType: string | null;
  decision: Decision;
  counts: Partial<Record<Decision, number>>;
  /** Statement: notes by zero-based transaction index. */
  rows: Record<number, ShadowNote[]>;
  /** Number of transactions the second reader found (statement), for the alignment check. */
  rowCount: number | null;
  /** Receipt: notes by field; `receipt` holds the ones that belong to no single field. */
  fields: Record<ReceiptField | "receipt", ShadowNote[]>;
  proposals: ShadowProposal[];
  unfamiliar: string[];
  legacyComparison: ShadowReport["legacyComparison"];
  /** Decimals of the amounts in the proposals. */
  exponent: number;
  /** Receipt: values H6 read that the safety layer stands behind and the legacy parser missed or read differently. Offered, never applied. */
  suggestions: ReceiptFieldSuggestion[];
  /** Receipt: line items H6 read that add up to the printed subtotal; shown read-only when the legacy parser found none. */
  lineItems: Array<{ description: string; amount: string }>;
}

const rowIndex = (target: string): number | null => {
  const match = /^t(\d+)$/.exec(target);
  return match ? Number(match[1]) - 1 : null;
};

function noteOf(code: string, decision: Decision): ShadowNote {
  return { code, decision, dateCheck: DATE_REASONS.has(code) };
}

function proposalsOf(repairs: readonly Repair[]): ShadowProposal[] {
  return repairs.map((repair) => {
    const row = repair.from + 1;
    const last = repair.from + Math.max(1, repair.span);
    const only = repair.candidates.length === 1 ? repair.candidates[0] : null;
    const base = { last, differenceMinor: repair.differenceMinor, candidates: repair.candidates.length, applied: false as const };
    if (only) {
      const at = only.transaction ? rowIndex(only.transaction) : null;
      return { ...base, row: (at ?? repair.from) + 1, kind: only.kind, fromMinor: only.fromMinor, toMinor: only.toMinor };
    }
    return { ...base, row, kind: repair.candidates.length > 1 ? ("ambiguous" as const) : ("none" as const), fromMinor: null, toMinor: null };
  });
}

/** Pure mapping of a report to the view model. Exported for tests. */
export function viewFromReport(kind: ShadowView["kind"], report: ShadowReport, exponent = 2): ShadowView {
  const rows: Record<number, ShadowNote[]> = {};
  const fields: ShadowView["fields"] = { total: [], date: [], currency: [], receipt: [] };
  let rowCount: number | null = null;
  for (const item of report.attention) {
    const codes = [...new Set(item.reasons)];
    if (item.target === "receipt") {
      for (const code of codes) {
        const field: ReceiptField | "receipt" = DATE_REASONS.has(code) ? "date" : TOTAL_REASONS.has(code) ? "total" : CURRENCY_REASONS.has(code) ? "currency" : "receipt";
        fields[field].push(noteOf(code, item.decision));
      }
      continue;
    }
    const index = rowIndex(item.target);
    if (index === null) continue;
    rows[index] = codes.length ? codes.map((code) => noteOf(code, item.decision)) : [noteOf("", item.decision)];
  }
  if (kind === "statement") {
    const highest = Math.max(-1, ...report.attention.map((item) => rowIndex(item.target) ?? -1), ...report.proposals.map((repair) => repair.from + repair.span - 1));
    rowCount = highest >= 0 ? highest + 1 : null;
  }
  return {
    kind, ledgerWriteAuthorized: false, failed: report.status !== "ok", docType: report.docType, decision: report.decision, counts: report.counts, rows, rowCount, fields,
    proposals: proposalsOf(report.proposals), unfamiliar: report.unfamiliar.map((flag) => flag.code), legacyComparison: report.legacyComparison, exponent, suggestions: [], lineItems: [],
  };
}

// ----------------------------------------------------------------------------- capturing the recognition result

/** A page-merging accumulator: an engine may be called once per page batch. */
function merge(into: OcrResult | null, next: OcrResult): OcrResult {
  return into ? { ...into, pages: [...into.pages, ...next.pages].sort((a, b) => a.page - b.page), errors: [...into.errors, ...next.errors] } : next;
}

let pendingStatement: OcrResult | null = null;
const statements = new Map<string, OcrResult>();
const receipts = new WeakMap<object, OcrResult>();
const MAX_KEPT = 8;

/**
 * Statement import: the engine the draft pipeline reads with, plus (DEV only) a copy of what it recognised kept in memory.
 * Outside DEV the engine is returned as is.
 */
export function captureStatementEngine(engine: OcrEngine): OcrEngine {
  if (!shadowSafetyEnabled()) return engine;
  pendingStatement = null;
  return {
    get info() { return engine.info; },
    async recognize(input) {
      const raw = await engine.recognize(input);
      try { pendingStatement = merge(pendingStatement, parseOcrResult(raw)); } catch { /* the shadow never affects the import */ }
      return raw;
    },
  };
}

/** Called once the draft exists: files the captured result under the draft's file hash. */
export function rememberStatementDraft(draft: Pick<ImportDraft, "fileSha256">): void {
  if (!shadowSafetyEnabled()) return;
  try {
    if (pendingStatement) {
      statements.set(draft.fileSha256, pendingStatement);
      while (statements.size > MAX_KEPT) statements.delete(statements.keys().next().value as string);
    }
  } catch { /* ignore */ }
  pendingStatement = null;
}

/** Receipt import: DEV only. `results` are the recognition results of the pages read for `recognized`. */
export function rememberReceipt(recognized: object, results: readonly OcrResult[]): void {
  if (!shadowSafetyEnabled() || results.length === 0) return;
  try { receipts.set(recognized, results.reduce<OcrResult | null>((all, one) => merge(all, one), null)!); } catch { /* ignore */ }
}

/** Parses a raw engine result for the receipt sink; never throws. */
export function sinkReceiptResult(sink: OcrResult[] | undefined, raw: unknown): void {
  if (!sink || !shadowSafetyEnabled()) return;
  try { sink.push(parseOcrResult(raw)); } catch { /* ignore */ }
}

// ----------------------------------------------------------------------------- the two views

const exponentOf = (currency: string | null | undefined): number => (currency && /^(JPY|KRW|VND|CLP|ISK|UGX|PYG|RWF|XAF|XOF)$/.test(currency) ? 0 : 2);

/** The statement draft's view; null outside DEV, without a captured recognition, or on any failure. */
export function shadowStatementView(draft: Pick<ImportDraft, "fileSha256" | "fallbackCurrency" | "effective">, context: { today: string; deviceCurrency: string | null }): ShadowView | null {
  if (!shadowSafetyEnabled()) return null;
  try {
    const result = statements.get(draft.fileSha256);
    if (!result) return null;
    const currency = draft.effective.currency ?? draft.fallbackCurrency;
    const report = shadowSafetyReport(result, { today: context.today, accountCurrency: currency, bookCurrency: context.deviceCurrency });
    return report ? viewFromReport("statement", report, exponentOf(currency)) : null;
  } catch {
    return null;
  }
}

/** The receipt's view; null outside DEV, without a recognition result (a text-layer PDF, a manual entry), or on any failure. */
export function shadowReceiptView(recognized: object, extraction: ReceiptExtraction | null, context: ShadowContext): ShadowView | null {
  if (!shadowSafetyEnabled()) return null;
  try {
    const result = receipts.get(recognized);
    if (!result) return null;
    const report = shadowSafetyReport(result, context, extraction);
    if (!report) return null;
    const view = viewFromReport("receipt", report, exponentOf(context.accountCurrency ?? context.bookCurrency));
    return extraction && receiptSuggestionsEnabled() ? { ...view, suggestions: suggestReceiptFields(extraction, report), lineItems: suggestLineItems(extraction, report) } : view;
  } catch {
    return null;
  }
}

/** Test hook: forgets everything captured. */
export function clearShadowCapture(): void {
  pendingStatement = null;
  statements.clear();
}
