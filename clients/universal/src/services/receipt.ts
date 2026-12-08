// Receipt capture on the device: a photo, screenshot or PDF of a receipt -> recognized text lines
// (the platform's on-device OCR engine, or a PDF's own text layer) -> fields with confidences
// (parseReceiptText from @billie/finance-core) -> a person reviews -> duplicate guard against the
// local ledger (matchReceipt) -> one manual expense or refund through LedgerStore.createEntry.
//
// Nothing in this module uses the network. Sending a receipt to the website is a separate,
// explicit action (receiptUpload.ts). No receipt table is written: the saved entry is the record.
import {
  matchReceipt, parseMinor, parseReceiptText, rankReceiptCandidates, validateReceipt,
  type MatchCandidate, type RankedResult, type ReconcileCandidate, type ReconcileState, type MatchResult, type ReceiptCheckField, type ReceiptExtraction, type ReceiptLine, type ReceiptForMatch, type ReceiptValidation,
} from "@billie/finance-core";
import type { Transaction } from "@billie/shared-types";
import type { Account, EntryInput } from "./ledger";
import { initOcrEngine, ocrEngine } from "./ocrEngine";

import { readLocalDocument, type RecognitionListener, type RecognizedReceipt } from "./ocr/readLocalDocument";
export { MAX_DOCUMENT_BYTES as MAX_RECEIPT_BYTES, ReceiptError, receiptLinesFromPages } from "./ocr/readLocalDocument";
export type { ReceiptErrorCode, RecognitionEvent, RecognitionListener, RecognizedReceipt } from "./ocr/readLocalDocument";

export const localToday = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function recognizeReceipt(bytes: Uint8Array, filename: string, signal?: AbortSignal, onEvent?: RecognitionListener): Promise<RecognizedReceipt> {
  return readLocalDocument(bytes, filename, async () => ocrEngine("receipt") ?? await initOcrEngine("receipt"), 5, signal, undefined, onEvent);
}

/** A capture the person fills in by hand (recognition failed or was not wanted): nothing was read. */
export function manualRecognition(): RecognizedReceipt {
  return { lines: [], engine: "manual", source: "manual", pages: 0 };
}

export function extractReceipt(lines: readonly ReceiptLine[] | string, options: { currency: string | null; today?: string }): ReceiptExtraction {
  return parseReceiptText(lines, { defaultCurrency: options.currency, today: options.today ?? localToday(), dateOrder: null });
}

// ------------------------------------------------------------------------------ review values

export type ReceiptFieldKey = "merchant" | "date" | "time" | "total" | "currency" | "subtotal" | "tax" | "discount" | "tip" | "paymentMethod" | "cardLast4" | "receiptNumber";
export const REVIEW_FIELDS: readonly ReceiptFieldKey[] = ["merchant", "date", "time", "total", "currency", "subtotal", "tax", "discount", "tip", "paymentMethod", "cardLast4", "receiptNumber"];

/** What the review form holds: strings as typed. Empty string = nothing. */
export type ReceiptValues = Record<ReceiptFieldKey, string> & { direction: "purchase" | "refund" };

/** How sure the reading is: `missing` (nothing read), `uncertain` (confidence below 0.8) or `read`. */
export type Certainty = "missing" | "uncertain" | "read";

export const CONFIDENT = 0.8;

export function certaintyOf(extraction: ReceiptExtraction, key: ReceiptFieldKey): Certainty {
  const field = extraction[key];
  if (field.value === null || field.value === "") return "missing";
  return field.confidence < CONFIDENT ? "uncertain" : "read";
}

export function initialValues(extraction: ReceiptExtraction): ReceiptValues {
  const values = Object.fromEntries(REVIEW_FIELDS.map((key) => [key, extraction[key].value ?? ""])) as Record<ReceiptFieldKey, string>;
  return { ...values, direction: extraction.direction };
}

/** "48.60", "48,60", "1,234.56" -> cents; null when not a plain positive amount (zero allowed for tax and tip). */
export function amountCents(text: string, allowZero = false): number | null {
  const clean = text.replace(/\s/g, "").replace(/^[+$€£¥]/, "");
  if (clean === "") return null;
  const normalized = /^\d+,\d{1,2}$/.test(clean) ? clean.replace(",", ".") : clean.replace(/,(?=\d{3}(\D|$))/g, "");
  const minor = parseMinor(normalized);
  return minor !== null && (minor > 0 || (allowZero && minor === 0)) ? minor : null;
}

const decimal = (cents: number | null) => (cents === null ? null : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`);

// ------------------------------------------------------------------------------ financial checks

const CHECKED: Partial<Record<ReceiptFieldKey, ReceiptCheckField>> = { merchant: "merchant", date: "date", currency: "currency", total: "total", subtotal: "subtotal", tax: "tax", tip: "tip", discount: "discount" };

/** Amount text as typed ("48,60", "$1,234.56") -> the plain decimal the validator reads; unreadable text is passed through. */
function plainAmount(text: string): string {
  const clean = text.replace(/\s/g, "").replace(/^[+$€£¥]/, "");
  if (clean === "") return "";
  return /^-?\d+,\d{1,2}$/.test(clean) ? clean.replace(",", ".") : clean.replace(/,(?=\d{3}(\D|$))/g, "");
}

/**
 * The review form's values checked by the shared financial rules: per field ok / needs review /
 * invalid with reasons. Confidences are only a hint, and only for fields the person has not edited.
 */
export function checkReceipt(values: ReceiptValues, extraction: ReceiptExtraction, options: { edited: ReadonlySet<ReceiptFieldKey>; bookCurrency: string | null; today?: string; manual?: boolean }): ReceiptValidation {
  const edited = new Set<ReceiptCheckField>([...options.edited].flatMap((key) => (CHECKED[key] ? [CHECKED[key]!] : [])));
  return validateReceipt({
    merchant: values.merchant, date: values.date, currency: values.currency, total: plainAmount(values.total), subtotal: plainAmount(values.subtotal),
    tax: plainAmount(values.tax), tip: plainAmount(values.tip), discount: plainAmount(values.discount),
    lineItems: options.manual ? [] : extraction.lineItems, taxIncluded: extraction.taxIncluded === true,
  }, {
    today: options.today ?? localToday(), bookCurrency: options.bookCurrency, edited,
    issues: options.manual ? [] : extraction.issues, currenciesSeen: options.manual ? [] : extraction.currenciesSeen ?? [],
    confidences: options.manual ? {} : {
      merchant: extraction.merchant.confidence, date: extraction.date.confidence, total: extraction.total.confidence, subtotal: extraction.subtotal.confidence,
      tax: extraction.tax.confidence, tip: extraction.tip.confidence, discount: extraction.discount.confidence,
    },
  });
}

/** The check of a review field, or null for fields the financial rules do not cover (time, card, number). */
export function fieldCheck(validation: ReceiptValidation, key: ReceiptFieldKey) {
  const name = CHECKED[key];
  return name ? validation.fields[name] : null;
}

// ------------------------------------------------------------------------------ duplicate guard

/** Live ledger entries near the receipt date as matcher candidates (signed from the account's view). */
export function matchCandidates(transactions: readonly Transaction[], accounts: readonly Account[], bookCurrency: string | null): MatchCandidate[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return transactions.map((transaction) => {
    const account = transaction.accountId === null || transaction.accountId === undefined ? undefined : byId.get(transaction.accountId);
    return {
      id: transaction.id,
      amountMinor: transaction.amountCents,
      currency: account?.currency ?? bookCurrency,
      date: transaction.bookedOn,
      description: transaction.description,
      kind: transaction.kind ?? (transaction.amountCents > 0 ? "income" : "expense"),
      accountLast4: account?.last4 ?? null,
    };
  });
}

/**
 * B6: the ranked candidates with reasons for the confirmed receipt values, through finance-core's `rankReceiptCandidates`
 * (which wraps `matchReceipt`). Scope: this device's ledger is the one user's (storage is single-user), restricted to the
 * accounts the app lists; a transaction with no account is kept because manual entries have none. `decisions` is the
 * in-session confirm/reject log.
 */
export function rankedCandidates(receiptRef: string, values: ReceiptValues, transactions: readonly Transaction[], accounts: readonly Account[], bookCurrency: string | null, decisions: ReconcileState): RankedResult | null {
  const receipt = receiptForMatch(values);
  if (!receipt) return null;
  const candidates: ReconcileCandidate[] = matchCandidates(transactions, accounts, bookCurrency).map((candidate, index) => ({ ...candidate, accountId: transactions[index].accountId ?? null }));
  return rankReceiptCandidates(receiptRef, receipt, candidates, { accountIds: accounts.map((account) => account.id), allowUnassigned: true }, decisions);
}

/** The receipt as the person confirmed it, for matching. Null when the date or total is not usable. */
export function receiptForMatch(values: ReceiptValues): ReceiptForMatch | null {
  const cents = amountCents(values.total);
  if (cents === null || !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) return null;
  return {
    amountMinor: cents, direction: values.direction, currency: values.currency.trim().toUpperCase() || null, date: values.date,
    merchant: values.merchant.trim() || null, cardLast4: /^\d{4}$/.test(values.cardLast4) ? values.cardLast4 : null,
    receiptNumber: values.receiptNumber.trim() || null, tipMinor: values.tip.trim() ? amountCents(values.tip, true) : null,
    // The person reviewed and confirmed merchant, date and total before the check runs.
    confident: true,
  };
}

export function checkDuplicates(values: ReceiptValues, candidates: readonly MatchCandidate[]): MatchResult {
  const receipt = receiptForMatch(values);
  if (!receipt) return { level: "none", best: null, proposals: [] };
  return matchReceipt(receipt, candidates);
}

// ------------------------------------------------------------------------------ saving

export interface ReceiptNoteWords {
  fromReceipt: string;
  number: string;
  tax: string;
  tip: string;
}

/** The manual entry a confirmed receipt becomes: an expense (purchase) or a refund, merchant as description. */
export function entryFromReceipt(values: ReceiptValues, options: { accountId: number; category: string | null; words: ReceiptNoteWords }): EntryInput {
  const cents = amountCents(values.total);
  const merchant = values.merchant.trim() || null;
  const parts = [options.words.fromReceipt];
  if (values.receiptNumber.trim()) parts.push(options.words.number.replace("{number}", values.receiptNumber.trim()));
  const tax = decimal(values.tax.trim() ? amountCents(values.tax, true) : null);
  const tip = decimal(values.tip.trim() ? amountCents(values.tip, true) : null);
  if (tax) parts.push(options.words.tax.replace("{amount}", tax));
  if (tip) parts.push(options.words.tip.replace("{amount}", tip));
  return {
    kind: values.direction === "refund" ? "refund" : "expense",
    amountCents: cents ?? Number.NaN,
    occurredOn: values.date,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(values.time) ? values.time : null,
    accountId: options.accountId,
    category: options.category || "Uncategorized",
    description: merchant,
    merchant,
    note: parts.join(" · "),
    // A refund from a receipt is not linked to an expense automatically (the person can link it later).
    refundOf: undefined,
  };
}

// ------------------------------------------------------------------------------ sending (payload only)

/** The website's receipt fields, from the reviewed values (decimal strings, "YYYY-MM-DD", "HH:MM"). */
export function webFields(values: ReceiptValues) {
  const money = (text: string, allowZero = false) => decimal(text.trim() ? amountCents(text, allowZero) : null);
  return {
    merchant: values.merchant.trim() || null,
    date: /^\d{4}-\d{2}-\d{2}$/.test(values.date) ? values.date : null,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(values.time) ? values.time : null,
    total: money(values.total),
    currency: values.currency.trim().toUpperCase() || null,
    tax: money(values.tax, true),
    tip: money(values.tip, true),
    payment_method: values.paymentMethod || null,
    card_last4: /^\d{4}$/.test(values.cardLast4) ? values.cardLast4 : null,
    receipt_number: values.receiptNumber.trim() || null,
    direction: values.direction,
  };
}

export type WebReceiptFields = ReturnType<typeof webFields>;
