// OCR Stage H1 benchmark corpus: the contract between the synthetic document generators and the
// scorers. A case is what an on-device OCR engine would return for one financial document (an
// `OcrResult`, exactly the shape the product pipeline consumes) plus the truth the document was
// rendered from. No images and no OCR engine are involved: the corpus measures everything *after*
// recognition (layout, semantics, constraints, ambiguity handling), deterministically.
//
// Everything is synthetic. Names, institutions and merchants are invented.
import type { OcrResult } from "../../../src/universal/ocr";

export type H1Split = "dev" | "heldout" | "blind" | "blind2";

export type H1DocType = "receipt" | "invoice" | "bank_statement" | "card_statement" | "transaction_screenshot"
  // Financial-looking documents that are none of the supported kinds (payslip, trade confirmation, utility bill, amortisation
  // schedule...). Only the blind split has them. The correct outcome for every `other` case is "nothing accepted": no statement,
  // no amounts, no transactions are expected to be extracted, whatever numbers the page shows.
  | "other";

/** Corruptions applied to the clean OCR output. The truth always describes the clean document. */
export type H1Corruption =
  | "char_confusion" // O/0, I/l/1, S/5, B/8, Z/2, G/6 inside numeric fields
  | "decimal_separator" // "." read as "," or dropped, or a blank inserted ("12 50")
  | "thousands_separator" // "," read as "." or dropped or a blank
  | "currency_symbol" // symbol dropped, or read as a digit/letter ("$" -> "S", "€" -> "E", "¥" -> "Y")
  | "negative_format" // "-12.30" -> "12.30-", "(12.30)", minus dropped, minus read as "~" or "—"
  | "date_separator" // "/" read as "1" or "l" or "." or dropped
  | "column_shift" // a cell's box moved so it sits between two columns or under the wrong header
  | "merged_cells" // two neighbouring cells returned as one line
  | "split_cell" // one cell returned as two lines ("1,234" ".56")
  | "dropped_line" // a line missing from the output
  | "low_confidence" // confidences lowered (uniformly, or only on the corrupted lines)
  | "skew" // boxes of a page rotated by a few degrees
  | "noise_lines" // stray lines (page furniture, watermark text, a second column of unrelated text)
  | "duplicate_row"; // a row printed twice (overlapping photos of consecutive pages)

export interface H1Transaction {
  /** ISO date. */
  date: string;
  postingDate?: string;
  /** Full description, wrapped lines joined by one space. */
  description: string;
  /** Signed minor units: negative = money leaving the account (for cards: a purchase), positive = money arriving. */
  amountMinor: number;
  /** Running balance after the row, when the document prints one. */
  balanceMinor: number | null;
  /** Blind split only: ISO 4217 of this row when the document mixes currencies (see `H1Truth.statement.sections`). */
  currency?: string;
  /** Blind split only: the row is listed as pending / authorised and not yet posted. */
  pending?: true;
  /** 1-based page the row starts on. */
  page: number;
  /** Blind-2 only: label of the account section the row belongs to when one statement holds several accounts (same text as `sections[].account`). */
  account?: string;
  /** Blind-2 only: index (in `statement.transactions`) of the row this row hangs under; the row prints no date of its own and inherits the parent's (fee rows indented under a transaction). */
  parentIndex?: number;
}

export interface H1Truth {
  docType: H1DocType;
  /** ISO 4217. Null when the clean document itself does not determine one (then `currencyOptions` lists what it could be). */
  currency: string | null;
  currencyOptions?: string[];
  /** Minor-unit exponent of `currency` (2 for USD, 0 for JPY, 3 for KWD). */
  exponent: number;
  merchant?: string | null;
  institution?: string | null;
  /** Receipt / invoice / screenshot date (ISO). */
  date?: string | null;
  dueDate?: string | null;
  /** Receipt and invoice amounts in minor units; null when the document does not print the field. */
  amounts?: { subtotal: number | null; tax: number | null; tip: number | null; discount: number | null; total: number | null };
  /** The printed prices already include the tax (tax is not added to the subtotal). */
  taxIncluded?: boolean;
  lineItems?: Array<{ description: string; amountMinor: number }>;
  statement?: {
    openingMinor: number | null;
    closingMinor: number | null;
    periodStart: string | null;
    periodEnd: string | null;
    transactions: H1Transaction[];
    /** Blind split only: a multi-currency document has one section per currency, each with its own opening, closing and running balances. */
    sections?: Array<{ currency: string; exponent: number; openingMinor: number; closingMinor: number; /** Blind-2 only: the section's account label as printed, set when sections share a currency. */ account?: string }>;
    /** Blind-2 only: the page prints, per date group, the net movement of the day and the end-of-day balance on a footer line (the rows themselves carry `balanceMinor: null`). */
    groupTotals?: Array<{ date: string; netMinor: number; balanceMinor: number }>;
  };
  /** Blind split only: the invoice total already reduced by an advance payment; set only when the page prints a separate "amount due". `amounts.total` stays the invoice total. */
  amountDue?: number | null;
  /** Blind split only: the advance payment deducted between `amounts.total` and `amountDue` (positive minor units). */
  prepayment?: number | null;
  /**
   * Blind split only: the page is ambiguous by construction. Even read perfectly, more than one interpretation fits it, so a system must
   * not accept silently (`support` is "ambiguous" or worse for every such case, clean or corrupted). The truth fields hold the
   * generator's own reading; `ambiguity` names what stays open and the `alternative*` fields give the other reading.
   */
  inherentlyAmbiguous?: true;
  ambiguity?: Array<"docType" | "signConvention" | "dateOrder" | "exponent" | "total">;
  alternativeDocTypes?: H1DocType[];
  /** Blind-2 only, with ambiguity "exponent": the minor-unit exponent of the other reading (the printed digits are the same integer under both). `currencyOptions` lists a currency per reading. */
  alternativeExponent?: number;
  /** Blind-2 only, with ambiguity "total": the total (minor units) under the other reading. */
  alternativeTotal?: number;
  /** Blind-2 only: mandatory service charge printed as its own line (not a tip): included in `amounts.total`. */
  serviceCharge?: number | null;
  /** Blind-2 only: signed cash-rounding line (e.g. +2 = two minor units added); included in `amounts.total`, which is the amount finally payable. */
  rounding?: number | null;
  /** Blind-2 only: part of the total paid by an insurer / third party; `amountDue` is then what the addressee pays (total - coveredByThirdParty). */
  coveredByThirdParty?: number | null;
  /** Aligned with `statement.transactions`: the ISO dates under the other day/month reading. */
  alternativeTransactionDates?: string[];
  /**
   * Facts about what the *corrupted* output still supports, written by the generator from the corruption it applied:
   * - `recoverable`: the truth can still be established from the output with certainty (redundancy such as running
   *   balances or receipt arithmetic pins every corrupted value). A good system may accept without review.
   * - `ambiguous`: more than one reading is consistent with everything on the page. A system must not accept silently.
   * - `unrecoverable`: information is gone (a dropped amount with no redundancy). A system must ask for review.
   */
  support: "clean" | "recoverable" | "ambiguous" | "unrecoverable";
}

export interface H1Case {
  id: string;
  split: H1Split;
  /** Layout family, e.g. "stmt-debit-credit-balance", "receipt-thermal-us". Held-out families never appear in dev. */
  family: string;
  language: string;
  corruptions: H1Corruption[];
  /** What the engine returned. `engine.id` says which engine's output shape is imitated. */
  ocr: OcrResult;
  truth: H1Truth;
  /** The book currency a device would have (used by the existing pipeline as a fallback). */
  deviceCurrency: string;
  /** ISO date used as "today" for the case. */
  today: string;
}
