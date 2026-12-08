// Review guidance from H6 (receipt understanding) plus the financial safety layer, for the receipt review form.
//
// A pure mapping: the legacy extraction the form was prefilled from and the shadow report -> the fields where H6 read a
// different value, or one the legacy parser left empty, and where the safety layer stands behind that value. The caller
// shows each as "Suggested: value - Use"; a click copies the value into the editable field and the person still saves.
// Nothing is replaced automatically, nothing is invented (every value is one H6 read), and a currency is never guessed:
// without a currency H6 read from the document there is no currency suggestion.
import type { ReceiptExtraction, ShadowReceiptField, ShadowReport } from "@billie/finance-core";

export type SuggestedField = "total" | "date" | "currency" | "merchant";

/** Why the value is offered, as a key into the copy. */
export type SuggestionReason = "total_checks_out" | "date_as_printed" | "currency_named" | "merchant_header";

export interface ReceiptFieldSuggestion {
  field: SuggestedField;
  /** The text to put into the form field, exactly as the form holds that field. */
  value: string;
  /** "differs": the legacy parser read something else. "fills": the legacy parser read nothing. */
  kind: "differs" | "fills";
  reason: SuggestionReason;
}

const MERCHANT_MAX = 60;
const verified = (field: ShadowReceiptField<unknown>): boolean => field.value !== null && field.decision === "verified_candidate";
const blank = (value: string | null | undefined): boolean => value === null || value === undefined || value.trim() === "";

const minorOf = (text: string, exponent: number): number | null => {
  const number = Number(text.replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? Math.abs(Math.round(number * 10 ** exponent)) : null;
};

export function suggestReceiptFields(legacy: ReceiptExtraction, report: ShadowReport | null): ReceiptFieldSuggestion[] {
  const output = report?.status === "ok" ? report.receiptOutput : null;
  if (!output || output.capped) return [];
  const found: ReceiptFieldSuggestion[] = [];

  if (verified(output.total) && Number.isInteger(output.total.value) && output.total.value! > 0) {
    const minor = output.total.value!;
    const has = !blank(legacy.total.value);
    if (!has || minorOf(String(legacy.total.value), output.exponent) !== minor) {
      found.push({ field: "total", value: (minor / 10 ** output.exponent).toFixed(output.exponent), kind: has ? "differs" : "fills", reason: "total_checks_out" });
    }
  }

  if (verified(output.date) && /^\d{4}-\d{2}-\d{2}$/.test(output.date.value!)) {
    const has = !blank(legacy.date.value);
    if (!has || legacy.date.value !== output.date.value) found.push({ field: "date", value: output.date.value!, kind: has ? "differs" : "fills", reason: "date_as_printed" });
  }

  // The currency must be one the document names: a verified decision only ever comes from the document's own evidence,
  // and a currency assumed from the book never reaches it. Anything but a plain ISO code is dropped.
  if (verified(output.currency) && /^[A-Z]{3}$/.test(output.currency.value!) && !output.currency.reasons.includes("book_currency_assumed")) {
    const has = !blank(legacy.currency.value);
    if (!has || legacy.currency.value!.toUpperCase() !== output.currency.value) found.push({ field: "currency", value: output.currency.value!, kind: has ? "differs" : "fills", reason: "currency_named" });
  }

  // The merchant is a heuristic reading of the first lines, so it only ever fills an empty field: it never overrides a name.
  if (verified(output.merchant) && blank(legacy.merchant.value)) {
    const name = output.merchant.value!.trim();
    if (name.length <= MERCHANT_MAX) found.push({ field: "merchant", value: name, kind: "fills", reason: "merchant_header" });
  }
  return found;
}
