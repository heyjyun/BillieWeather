// Receipt validation: what the numbers on a receipt prove, field by field.
//
// Deterministic. The inputs are the values as extracted (or as a person typed them in the review
// form); the result says, for each field, `ok`, `needs_review` or `invalid`, and why. The rule that
// matters most is the receipt's own arithmetic:
//     subtotal + tax − discount + tip = total        (exactly, in the currency's smallest unit)
// with tax left out when the receipt says prices include it. OCR confidence only ever adds a
// "needs review" hint for a field the person has not edited; it never makes a field `ok`.
import { KNOWN_CURRENCIES } from "../universal/currency";
import type { ReceiptExtraction, ReceiptIssue } from "../receipt/parse";
import { Check, isRealDate, minorStep, moneyAtScale2, OCR_REVIEW_HINT, worstStatus, type FieldCheck, type FieldStatus } from "./status";

export type ReceiptCheckField = "merchant" | "date" | "currency" | "total" | "subtotal" | "tax" | "tip" | "discount" | "lineItems";
export const RECEIPT_CHECK_FIELDS: readonly ReceiptCheckField[] = ["merchant", "date", "currency", "total", "subtotal", "tax", "tip", "discount", "lineItems"];
const AMOUNT_FIELDS = ["total", "subtotal", "tax", "tip", "discount"] as const;
type AmountField = (typeof AMOUNT_FIELDS)[number];

export type ReceiptReason =
  // presence and form
  | "missing" | "unreadable" | "date_invalid" | "precision" | "too_large" | "not_positive" | "negative"
  // the receipt's own evidence
  | "arithmetic_mismatch" | "tip_not_in_total" | "discount_not_in_total" | "exceeds_total" | "multiple_totals" | "total_inferred"
  | "items_mismatch" | "quantity_mismatch"
  // dates
  | "date_ambiguous" | "date_future" | "date_old"
  // currency
  | "currency_unknown" | "currency_assumed" | "currency_conflict" | "currency_differs_from_book"
  // weak hint only
  | "low_ocr_confidence";

export interface ReceiptValidationInput {
  merchant: string | null;
  /** "YYYY-MM-DD". */
  date: string | null;
  currency: string | null;
  /** Decimal strings ("48.60"); null or "" when absent. */
  total: string | null;
  subtotal?: string | null;
  tax?: string | null;
  tip?: string | null;
  discount?: string | null;
  lineItems?: ReadonlyArray<{ amount: string | null; quantityCheck?: "ok" | "mismatch" | null }>;
  /** The receipt says its prices already contain the tax. */
  taxIncluded?: boolean;
}

export interface ReceiptValidationOptions {
  /** "YYYY-MM-DD"; a date more than one day after it is `date_future`. */
  today?: string | null;
  /** The currency of the book or account the entry would go to. Amounts are never converted. */
  bookCurrency?: string | null;
  /** Engine confidences per field (0..1, null = unknown). A weak hint, and only for fields not in `edited`. */
  confidences?: Partial<Record<ReceiptCheckField, number | null>>;
  /** What the parser reported about how it found the values. Ignored for fields in `edited`. */
  issues?: readonly ReceiptIssue[];
  /** Currencies the text names; more than one is a conflict until the person chooses. */
  currenciesSeen?: readonly string[];
  /** Fields a person typed or changed: parser doubts and OCR hints about them no longer apply. */
  edited?: ReadonlySet<ReceiptCheckField>;
}

export interface ReceiptArithmetic {
  /** Whether a subtotal and a total were both present and readable, so the sum could be checked. */
  checked: boolean;
  /** True when subtotal + tax − discount + tip = total. Null when it could not be checked. */
  balanced: boolean | null;
  /** The total the other amounts imply (scale 2), when checked. */
  expectedMinor: number | null;
  differenceMinor: number | null;
}

export interface ReceiptValidation {
  fields: Record<ReceiptCheckField, FieldCheck<ReceiptReason>>;
  /** The worst field status. */
  status: FieldStatus;
  arithmetic: ReceiptArithmetic;
}

const present = (value: string | null | undefined): value is string => value !== null && value !== undefined && value.trim() !== "";

export function validateReceipt(input: ReceiptValidationInput, options: ReceiptValidationOptions = {}): ReceiptValidation {
  const edited = options.edited ?? new Set<ReceiptCheckField>();
  const issues = new Set(options.issues ?? []);
  const checks = Object.fromEntries(RECEIPT_CHECK_FIELDS.map((name) => [name, new Check<ReceiptReason>()])) as Record<ReceiptCheckField, Check<ReceiptReason>>;
  const fresh = (name: ReceiptCheckField) => !edited.has(name);

  // Currency first: it decides the precision of every amount.
  const currency = present(input.currency) ? input.currency.trim().toUpperCase() : null;
  if (currency === null) checks.currency.look("missing");
  else if (!/^[A-Z]{3}$/.test(currency) || !KNOWN_CURRENCIES.has(currency)) checks.currency.bad("currency_unknown");
  else {
    const book = options.bookCurrency?.trim().toUpperCase() || null;
    if (book && book !== currency) checks.currency.bad("currency_differs_from_book");
    if (fresh("currency")) {
      const seen = new Set((options.currenciesSeen ?? []).map((code) => code.toUpperCase()));
      if (seen.size > 1) checks.currency.look("currency_conflict");
      if (issues.has("currency_assumed")) checks.currency.look("currency_assumed");
    }
  }
  const precisionCurrency = currency !== null && KNOWN_CURRENCIES.has(currency) ? currency : null;

  // Amounts: form, precision and sign.
  const minor: Partial<Record<AmountField, number>> = {};
  for (const name of AMOUNT_FIELDS) {
    const raw = input[name];
    if (!present(raw)) {
      if (name === "total") checks.total.bad("missing");
      continue;
    }
    const parsed = moneyAtScale2(raw, precisionCurrency);
    if (!parsed.ok) {
      checks[name].bad(parsed.problem);
      continue;
    }
    if (name === "total" && parsed.minor <= 0) checks.total.bad("not_positive");
    else if (parsed.minor < 0) checks[name].bad("negative");
    else minor[name] = parsed.minor;
  }
  if (fresh("total")) {
    if (issues.has("total_inferred")) checks.total.look("total_inferred");
    if (issues.has("multiple_totals")) checks.total.look("multiple_totals");
  }
  for (const name of ["tax", "tip", "discount"] as const) {
    if (minor[name] !== undefined && minor.total !== undefined && minor[name]! > minor.total) checks[name].look("exceeds_total");
  }

  // The receipt's arithmetic. Only an exact match in the currency's smallest unit balances.
  const arithmetic: ReceiptArithmetic = { checked: false, balanced: null, expectedMinor: null, differenceMinor: null };
  const readable = AMOUNT_FIELDS.every((name) => !present(input[name]) || minor[name] !== undefined);
  if (minor.total !== undefined && minor.subtotal !== undefined && readable) {
    const tax = input.taxIncluded ? 0 : minor.tax ?? 0;
    const tip = minor.tip ?? 0;
    const discount = minor.discount ?? 0;
    const expected = minor.subtotal + tax - discount + tip;
    const step = minorStep(precisionCurrency);
    arithmetic.checked = true;
    arithmetic.expectedMinor = expected;
    arithmetic.differenceMinor = minor.total - expected;
    arithmetic.balanced = Math.abs(arithmetic.differenceMinor) < step;
    if (!arithmetic.balanced) {
      // Two near misses have a name, because the person can settle them at a glance.
      if (tip > 0 && minor.total === expected - tip) {
        checks.total.look("tip_not_in_total");
        checks.tip.look("tip_not_in_total");
      } else if (discount > 0 && minor.total === expected + discount) {
        checks.total.look("discount_not_in_total");
        checks.discount.look("discount_not_in_total");
      } else {
        for (const name of AMOUNT_FIELDS) if (minor[name] !== undefined && (name !== "tax" || !input.taxIncluded)) checks[name].look("arithmetic_mismatch");
      }
    }
  }

  // Line items: informative. Engines drop lines, so a mismatch asks for a look and blocks nothing.
  const items = input.lineItems ?? [];
  if (items.some((item) => item.quantityCheck === "mismatch")) checks.lineItems.look("quantity_mismatch");
  const itemMinor = items.map((item) => (present(item.amount) ? moneyAtScale2(item.amount, null) : null));
  if (items.length > 0 && itemMinor.every((value) => value !== null && value.ok)) {
    const sum = itemMinor.reduce((total, value) => total + (value as { ok: true; minor: number }).minor, 0);
    const target = minor.subtotal ?? (minor.total !== undefined ? minor.total - (input.taxIncluded ? 0 : minor.tax ?? 0) - (minor.tip ?? 0) + (minor.discount ?? 0) : undefined);
    // Discount lines may be among the items or not: both sums are accepted.
    if (target !== undefined && sum !== target && sum !== target - (minor.discount ?? 0) && sum !== target + (minor.discount ?? 0)) checks.lineItems.look("items_mismatch");
  }

  // Merchant.
  if (!present(input.merchant)) checks.merchant.look("missing");

  // Date.
  if (!present(input.date)) checks.date.bad("missing");
  else if (!isRealDate(input.date)) checks.date.bad("date_invalid");
  else {
    if (options.today && isRealDate(options.today)) {
      const day = (text: string) => Date.parse(`${text}T00:00:00Z`) / 86_400_000;
      if (day(input.date) > day(options.today) + 1) checks.date.look("date_future");
      else if (day(options.today) - day(input.date) > 3653) checks.date.look("date_old");
    }
    if (fresh("date") && issues.has("date_ambiguous")) checks.date.look("date_ambiguous");
  }

  // OCR confidence: a hint to look at a value nobody has touched. Never the reverse.
  for (const name of RECEIPT_CHECK_FIELDS) {
    const confidence = options.confidences?.[name];
    const has = name === "lineItems" ? items.length > 0 : present(input[name] as string | null | undefined);
    if (has && fresh(name) && typeof confidence === "number" && confidence < OCR_REVIEW_HINT) checks[name].look("low_ocr_confidence");
  }

  const fields = Object.fromEntries(RECEIPT_CHECK_FIELDS.map((name) => [name, checks[name].done()])) as Record<ReceiptCheckField, FieldCheck<ReceiptReason>>;
  return { fields, status: worstStatus(RECEIPT_CHECK_FIELDS.map((name) => fields[name].status)), arithmetic };
}

/** Validation of a fresh extraction: its values, its parser issues and its confidences as weak hints. */
export function validateReceiptExtraction(extraction: ReceiptExtraction, options: Pick<ReceiptValidationOptions, "today" | "bookCurrency"> = {}): ReceiptValidation {
  const value = (name: "merchant" | "date" | "currency" | AmountField) => extraction[name].value;
  return validateReceipt({
    merchant: value("merchant"), date: value("date"), currency: value("currency"), total: value("total"), subtotal: value("subtotal"),
    tax: value("tax"), tip: value("tip"), discount: value("discount"), lineItems: extraction.lineItems, taxIncluded: extraction.taxIncluded === true,
  }, {
    ...options, issues: extraction.issues, currenciesSeen: extraction.currenciesSeen ?? [],
    confidences: {
      merchant: extraction.merchant.confidence, date: extraction.date.confidence, total: extraction.total.confidence, subtotal: extraction.subtotal.confidence,
      tax: extraction.tax.confidence, tip: extraction.tip.confidence, discount: extraction.discount.confidence,
      lineItems: extraction.lineItems.length > 0 ? Math.min(...extraction.lineItems.map((item) => item.confidence)) : null,
    },
  });
}

/**
 * Whether a receipt may be recorded without a person: never from this function alone. It is the
 * financial half of the gate (every key field `ok` and the arithmetic proven); callers must still
 * require confirmation, because no workflow in the clients records a receipt automatically.
 */
export function receiptProven(validation: ReceiptValidation): boolean {
  return validation.status === "ok" && validation.arithmetic.balanced === true;
}
