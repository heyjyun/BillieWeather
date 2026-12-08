// OCR Stage H8: financial document <-> ledger transaction matching. See docs/architecture/ocr/DOCUMENT_MATCHING.md.
//
// Everything here is a SUGGESTION. Nothing in this module attaches, creates, merges or deletes anything:
// `autoActionAuthorized` is the literal type `false` on every suggestion and on the outcome.
import type { MatchLevel } from "../../receipt/match";

export type { MatchLevel };

export interface LedgerTransaction {
  id: string;
  /** Posting date, "YYYY-MM-DD". */
  date: string;
  /** Signed minor units: negative = money out. */
  amountMinor: number;
  currency: string;
  description?: string;
  accountId?: string;
  /** Not yet posted by the bank. A pending transaction may be matched at most `probable`. */
  pending?: boolean;
  /** The amount in the original currency, when the bank printed it. Never computed from a rate. */
  foreignAmountMinor?: number;
  foreignCurrency?: string;
}

export type MatchKind =
  | "receipt_payment" | "invoice_payment" | "statement_row" | "refund" | "already_recorded" | "missing_in_ledger" | "possible_duplicate";

export interface CandidateScore {
  transactionIds: string[];
  amount_equal: boolean;
  /** Ledger date minus document date, in days (signed; the smallest absolute value over the document's dates). */
  date_gap_days: number;
  currency_equal: boolean;
  /** Merchant/description similarity, 0..100; null when either side has no description. */
  description_overlap: number | null;
  pending: boolean;
  /** Matched through a printed foreign amount (on the ledger or on the document), not through equal currencies. */
  via_foreign_amount: boolean;
  /** Number of ledger transactions that together make the amount (instalments). */
  parts: number;
  score: number;
  reasons: string[];
}

export interface MatchSuggestion {
  /** Receipt or invoice reference (`options.documentRef`), or the statement record id. */
  documentRef: string;
  kind: MatchKind;
  level: MatchLevel;
  candidates: CandidateScore[];
  /** Why the level is what it is (also why there is no candidate). Codes only. */
  reasons: string[];
  autoActionAuthorized: false;
}

/** A document row that was not matched at all, with the reason. No suggestion is made for it. */
export interface SkippedRef {
  documentRef: string;
  reason: string;
}

export interface MatchOutcome {
  suggestions: MatchSuggestion[];
  skipped: SkippedRef[];
  autoActionAuthorized: false;
}

/** Both amounts as the document itself prints them (for example "EUR 40.00 = USD 43.12"). */
export interface PrintedConversion {
  documentRef: string;
  /** Positive minor units of the original (foreign) amount. */
  amountMinor: number;
  currency: string;
  settlementAmountMinor: number;
  settlementCurrency: string;
}

export interface MatchOptions {
  /** Reference for receipt/invoice documents (they carry no id). Default "document". */
  documentRef?: string;
  /** Only ledger transactions of this account are considered when the transaction names an account. */
  accountId?: string;
  /** Days a statement date and a ledger date may differ. Default 3. */
  statementWindowDays?: number;
  /** Days after the original that a refund may arrive. Default 120. */
  refundWindowDays?: number;
  /** Invoice payments are searched this many days after the later of invoice and due date. Default 30. */
  invoiceWindowDays?: number;
  /** Instalment search bounds. Defaults 4 parts, 12 candidates. */
  maxParts?: number;
  maxCandidates?: number;
  printedConversions?: readonly PrintedConversion[];
}

export const DEFAULT_OPTIONS = {
  statementWindowDays: 3, refundWindowDays: 120, invoiceWindowDays: 30, maxParts: 4, maxCandidates: 12,
} as const;
