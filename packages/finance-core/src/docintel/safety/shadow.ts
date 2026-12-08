// Shadow mode: what the product may see of H1 + H2 while both are under evaluation.
//
// The existing import flow is unchanged: the legacy receipt parser still produces the fields a person reviews, and the
// existing review and commit gates still decide what reaches the ledger. This module only computes, beside that flow, a
// report a Development build can show or log:
//
//   - what H2 decided for the document and for each transaction, with reasons a person can read;
//   - where the legacy parser and the H1 understanding agree or disagree on a receipt (two readers of the same page:
//     agreement is weak support, disagreement is a reason to look);
//   - proposals (single-edit repairs) as suggestions, never applied.
//
// It never throws, never writes anywhere, uses no network, and every report says `ledgerWriteAuthorized: false`.
import type { OcrResult } from "../../universal/ocr";
import type { ReceiptExtraction } from "../../receipt/parse";
import type { AnalyzeOptions } from "../analyze";
import { receiptExtras, type ReceiptExtras } from "./receiptExtras";
import { analyzeAndAssess, type SafetyOptions } from "./assess";
import type { SpanRepair } from "./corrections";
import type { Decision, DistributionFlag } from "./types";

export interface ShadowSuggestion {
  /** Transaction id in the H1 understanding, or "receipt". */
  target: string;
  decision: Decision;
  /** Machine-readable reasons, most important first. */
  reasons: string[];
}

/** One field of the H6 receipt reading with the safety layer's decision about it. Values are exactly what H6 read; nothing is filled in. */
export interface ShadowReceiptField<T> {
  value: T | null;
  decision: Decision;
  /** Machine-readable reasons of the field's assessment. */
  reasons: string[];
}

/** What H6 read on a receipt, for a screen that wants to offer it as a suggestion. Never a ground for a write. */
export interface ShadowReceiptOutput {
  /** Decimals of `total` (minor units). */
  exponent: number;
  /** True when a document-level cap (an unfamiliar layout, an unsupported document) means nothing on it is verified. */
  capped: boolean;
  /** The printed total in minor units, absolute (direction is a separate question). */
  total: ShadowReceiptField<number>;
  /** ISO date. */
  date: ShadowReceiptField<string>;
  /** Only a currency the document itself evidences has a decision better than review; a currency assumed from the book never does. */
  currency: ShadowReceiptField<string>;
  merchant: ShadowReceiptField<string>;
  /** B4: subtotal, tax, tip, discount, document number and line items, each with `sufficient` evidence or not. Absent from older reports. */
  extras?: ReceiptExtras | null;
}

export interface ShadowReport {
  mode: "shadow";
  status: "ok" | "failed";
  /** Always false: a shadow report can never be the ground for a ledger write. */
  ledgerWriteAuthorized: false;
  docType: string | null;
  decision: Decision;
  counts: Partial<Record<Decision, number>>;
  /** Units H2 would not stand behind, with reasons. Verified candidates are counted, not listed. */
  attention: ShadowSuggestion[];
  /** Single-edit repairs of failing sums. Shown to a person; never applied. */
  proposals: SpanRepair[];
  unfamiliar: DistributionFlag[];
  /** Receipt only: the legacy parser's total, date and currency against H1's. Null when there is nothing to compare. */
  /** Receipt only: H6's total, date, currency and merchant with the decision on each. Null for other documents. */
  receiptOutput?: ShadowReceiptOutput | null;
  legacyComparison: { total: "agree" | "disagree" | "one_missing"; date: "agree" | "disagree" | "one_missing"; currency: "agree" | "disagree" | "one_missing" } | null;
  ms: number;
  error: string | null;
}

const compare = (a: string | number | null | undefined, b: string | number | null | undefined): "agree" | "disagree" | "one_missing" =>
  (a === null || a === undefined || a === "" || b === null || b === undefined || b === "" ? "one_missing" : String(a) === String(b) ? "agree" : "disagree");

const FAILED = (ms: number, error: string): ShadowReport => ({
  mode: "shadow", status: "failed", ledgerWriteAuthorized: false, docType: null, decision: "insufficient_evidence", counts: {}, attention: [], proposals: [], unfamiliar: [], legacyComparison: null, ms, error,
});

/**
 * Run H1 and H2 beside the existing flow. `legacy` is the extraction the product already made from the same page, when
 * there is one. The legacy total is in major units as text ("48.60"); it is compared in minor units.
 */
export function shadowFinancialSafety(result: OcrResult, analyze: AnalyzeOptions, safety: Partial<SafetyOptions> = {}, legacy: ReceiptExtraction | null = null): ShadowReport {
  const started = Date.now();
  // Not a recognition result at all (a failed bridge call handed over null): there is nothing to report on.
  if (typeof result !== "object" || result === null || !Array.isArray(result.pages)) return FAILED(0, "not_a_recognition_result");
  try {
    const { document, assessment } = analyzeAndAssess(result, analyze, safety);
    const attention: ShadowSuggestion[] = assessment.transactions.filter((item) => item.decision !== "verified_candidate").map((item) => ({ target: item.id, decision: item.decision, reasons: item.reasons }));
    if (assessment.receipt && assessment.receipt.decision !== "verified_candidate") attention.push({ target: "receipt", decision: assessment.receipt.decision, reasons: assessment.receipt.reasons });
    let legacyComparison: ShadowReport["legacyComparison"] = null;
    if (legacy && document.receipt) {
      const legacyTotal = legacy.total.value === null || legacy.total.value === "" ? null : Math.round(Number(String(legacy.total.value).replace(/[^\d.-]/g, "")) * 10 ** document.exponent);
      const ours = document.receipt.total.value === null ? null : Math.abs(document.receipt.total.value);
      legacyComparison = { total: compare(legacyTotal !== null && Number.isFinite(legacyTotal) ? Math.abs(legacyTotal) : null, ours), date: compare(legacy.date.value, document.receipt.date.value), currency: compare(legacy.currency.value, document.currency.value) };
    }
    let receiptOutput: ShadowReceiptOutput | null = null;
    if (document.receipt && assessment.receipt) {
      const of = <T>(name: string, value: T | null): ShadowReceiptField<T> => {
        const item = assessment.receipt!.fields.find((entry) => entry.field === name);
        return { value, decision: item ? item.decision : "insufficient_evidence", reasons: item ? [...item.reasons] : [] };
      };
      receiptOutput = {
        exponent: document.exponent,
        capped: assessment.receipt.reasons.includes("document_level_cap") || assessment.distribution.some((flag) => flag.severity === "hard"),
        total: of("total", document.receipt.total.value === null ? null : Math.abs(document.receipt.total.value)),
        date: of("date", document.receipt.date.value),
        currency: of("currency", document.currency.value),
        merchant: of("merchant", document.receipt.merchant.value),
        extras: receiptExtras(document),
      };
    }
    const counts = Object.fromEntries(Object.entries(assessment.counts).filter(([, count]) => count > 0)) as Partial<Record<Decision, number>>;
    return { mode: "shadow", status: "ok", ledgerWriteAuthorized: false, docType: document.docType, decision: assessment.decision, counts, attention, proposals: assessment.repairs, unfamiliar: assessment.distribution, receiptOutput, legacyComparison, ms: Date.now() - started, error: null };
  } catch (error) {
    // A shadow must never break the flow it runs beside.
    return FAILED(Date.now() - started, error instanceof Error ? error.name : "unknown_error");
  }
}
