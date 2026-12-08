// OCR product integration B4: the secondary receipt fields (subtotal, tax, tip, discount, document number, line items) as
// SUGGESTIONS, each marked sufficient only when the document's own evidence stands behind it.
//
// Evidence means two things together:
//   - the field itself was read well: status proven/read/repaired and, where the engine reports one, confidence >= 0.8;
//   - for the amounts, the arithmetic closes: subtotal + tax + tip - discount = total (the tax is already inside the
//     subtotal when the document says so), within the currency's minor-unit tolerance.
// Without a printed subtotal and total the identity cannot be tested, and no amount is offered. Pure; nothing is written.
import registry from "../../../schema/currencies.json";
import type { Field, FinancialDocument } from "../ir";

/** Below this engine confidence a field is not offered (same bar as the receipt review form's CONFIDENT). */
export const EXTRAS_MIN_CONFIDENCE = 0.8;

const EXPONENTS: Readonly<Record<string, number>> = { ...registry.iso, ...registry.historical, ...registry.market };

export interface ReceiptExtraField<T> {
  value: T | null;
  /** True only when the evidence rules above hold. An insufficient value is never shown as a suggestion. */
  sufficient: boolean;
  /** Machine-readable reasons (codes only, never document text). */
  reasons: string[];
}

export interface ReceiptArithmetic {
  status: "balances" | "mismatch" | "not_checkable";
  /** subtotal + tax + tip - discount, in minor units; null when not checkable. */
  expectedMinor: number | null;
  /** printed total - expected. */
  differenceMinor: number | null;
  /** 0 for a zero-decimal currency, otherwise 1 minor unit of rounding. */
  toleranceMinor: number;
  reasons: string[];
}

export interface ReceiptExtras {
  /** Minor-unit exponent the amounts are in: the named currency's own when the document names one. */
  exponent: number;
  arithmetic: ReceiptArithmetic;
  subtotal: ReceiptExtraField<number>;
  tax: ReceiptExtraField<number>;
  tip: ReceiptExtraField<number>;
  discount: ReceiptExtraField<number>;
  number: ReceiptExtraField<string>;
  lineItems: { sufficient: boolean; reasons: string[]; items: Array<{ description: string; amountMinor: number; row: number }> };
}

/** Minor-unit exponent of an ISO/market code from the shared registry; null for a code the registry does not know. */
export const currencyExponent = (code: string | null | undefined): number | null => {
  if (!code) return null;
  const value = EXPONENTS[code.toUpperCase()];
  return typeof value === "number" ? value : null;
};

const usable = (field: Field<unknown>): boolean => (field.status === "proven" || field.status === "read" || field.status === "repaired")
  && (field.confidence === null || field.confidence >= EXTRAS_MIN_CONFIDENCE);

const gone = <T>(): ReceiptExtraField<T> => ({ value: null, sufficient: false, reasons: ["not_read"] });

export function receiptExtras(document: FinancialDocument): ReceiptExtras | null {
  const receipt = document.receipt;
  if (!receipt) return null;
  const named = currencyExponent(document.currency.value);
  const exponent = named ?? document.exponent;
  const tolerance = exponent === 0 ? 0 : 1;
  const amount = (field: Field<number>): number | null => (field.value === null ? null : Math.abs(field.value));

  // ---- the identity
  const arithmetic: ReceiptArithmetic = { status: "not_checkable", expectedMinor: null, differenceMinor: null, toleranceMinor: tolerance, reasons: [] };
  const total = amount(receipt.total);
  const subtotal = amount(receipt.subtotal);
  if (named !== null && named !== document.exponent) arithmetic.reasons.push("minor_unit_disagrees_with_currency");
  else if (total === null || !usable(receipt.total)) arithmetic.reasons.push("total_not_established");
  else if (subtotal === null || !usable(receipt.subtotal)) arithmetic.reasons.push("subtotal_not_established");
  else if ([receipt.tax, receipt.tip, receipt.discount].some((field) => field.value !== null && !usable(field))) arithmetic.reasons.push("a_component_is_not_read_well");
  else {
    const tax = receipt.taxIncluded ? 0 : amount(receipt.tax) ?? 0;
    const expected = subtotal + tax + (amount(receipt.tip) ?? 0) - (amount(receipt.discount) ?? 0);
    const difference = total - expected;
    arithmetic.expectedMinor = expected;
    arithmetic.differenceMinor = difference;
    arithmetic.status = Math.abs(difference) <= tolerance ? "balances" : "mismatch";
    arithmetic.reasons.push(arithmetic.status === "balances" ? "subtotal_tax_tip_discount_equal_total" : "parts_do_not_add_up");
  }
  const balances = arithmetic.status === "balances";

  const money = (field: Field<number>): ReceiptExtraField<number> => {
    if (field.value === null) return gone();
    const reasons: string[] = [];
    const read = usable(field);
    if (!read) reasons.push(field.confidence !== null && field.confidence < EXTRAS_MIN_CONFIDENCE ? "low_confidence" : `status_${field.status}`);
    if (!balances) reasons.push(`arithmetic_${arithmetic.status}`);
    // A tax already inside the subtotal is not part of the identity: only the document's own proof of it counts.
    const outside = field === receipt.tax && receipt.taxIncluded;
    if (outside && field.status !== "proven") reasons.push("included_tax_not_proven");
    const sufficient = read && balances && !(outside && field.status !== "proven");
    if (sufficient) reasons.push("parts_add_up");
    return { value: Math.abs(field.value), sufficient, reasons };
  };

  // ---- the document number
  const numberField: ReceiptExtraField<string> = (() => {
    const text = receipt.number.value?.trim() ?? "";
    if (text === "") return gone();
    const reasons: string[] = [];
    if (!usable(receipt.number)) reasons.push("low_confidence_or_unread");
    if (!/\d/.test(text) || text.length < 3 || text.length > 40) reasons.push("not_shaped_like_an_identifier");
    return { value: text, sufficient: reasons.length === 0, reasons: reasons.length === 0 ? ["document_number_read"] : reasons };
  })();

  // ---- line items: shown when they add up to the subtotal, or to the total when nothing else is printed
  const items = receipt.lineItems.filter((item) => item.amount.value !== null && item.description.trim() !== "")
    .map((item) => ({ description: item.description.trim(), amountMinor: item.amount.value as number, row: item.row }));
  const lineItems: ReceiptExtras["lineItems"] = { sufficient: false, reasons: [], items };
  if (items.length === 0) lineItems.reasons.push("no_line_items");
  else if (!receipt.lineItems.every((item) => item.amount.value === null || usable(item.amount))) lineItems.reasons.push("a_line_is_not_read_well");
  else {
    const sum = items.reduce((all, item) => all + item.amountMinor, 0);
    const target = subtotal !== null && usable(receipt.subtotal) ? subtotal : total !== null && usable(receipt.total) && receipt.tax.value === null && receipt.tip.value === null && receipt.discount.value === null ? total : null;
    if (target === null) lineItems.reasons.push("no_printed_figure_to_add_up_to");
    else if (Math.abs(sum - target) <= tolerance) { lineItems.sufficient = true; lineItems.reasons.push("lines_add_up"); }
    else lineItems.reasons.push("lines_do_not_add_up");
  }

  return { exponent, arithmetic, subtotal: money(receipt.subtotal), tax: money(receipt.tax), tip: money(receipt.tip), discount: money(receipt.discount), number: numberField, lineItems };
}
