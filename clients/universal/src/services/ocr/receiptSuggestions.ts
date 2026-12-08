// Review guidance from H6 (receipt understanding) plus the financial safety layer, for the receipt review form.
//
// A pure mapping: the legacy extraction the form was prefilled from and the shadow report -> the fields where H6 read a
// different value, or one the legacy parser left empty, and where the safety layer stands behind that value. The caller
// shows each as "Suggested: value - Use"; a click copies the value into the editable field and the person still saves.
// Nothing is replaced automatically, nothing is invented (every value is one H6 read), and a currency is never guessed:
// without a currency H6 read from the document there is no currency suggestion.
import type { ReceiptExtraction, ShadowReceiptField, ShadowReport } from "@billie/finance-core";

export type SuggestedField = "total" | "date" | "currency" | "merchant" | "subtotal" | "tax" | "tip" | "discount" | "receiptNumber";

/** Why the value is offered, as a key into the copy. */
export type SuggestionReason = "total_checks_out" | "date_as_printed" | "currency_named" | "merchant_header" | "parts_add_up" | "document_number_read";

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

  // B4: the secondary amounts and the document number. Each is offered only with `sufficient` evidence (read well, and the
  // arithmetic subtotal + tax + tip - discount = total closes within the currency's minor-unit tolerance); a value the
  // legacy parser already holds is only replaced as a suggestion the person may decline, never by itself.
  const extras = output.extras;
  if (extras && extras.arithmetic.status === "balances") {
    for (const key of ["subtotal", "tax", "tip", "discount"] as const) {
      const part = extras[key];
      if (!part.sufficient || part.value === null || part.value <= 0 || !Number.isInteger(part.value)) continue;
      const has = !blank(legacy[key].value);
      if (has && minorOf(String(legacy[key].value), extras.exponent) === part.value) continue;
      found.push({ field: key, value: (part.value / 10 ** extras.exponent).toFixed(extras.exponent), kind: has ? "differs" : "fills", reason: "parts_add_up" });
    }
  }
  if (extras?.number.sufficient && extras.number.value !== null) {
    const has = !blank(legacy.receiptNumber.value);
    if (!has || legacy.receiptNumber.value!.trim() !== extras.number.value) found.push({ field: "receiptNumber", value: extras.number.value, kind: has ? "differs" : "fills", reason: "document_number_read" });
  }
  return found;
}

/** Line items H6 read that add up to the printed subtotal (or total); empty otherwise and when the legacy parser already has lines. */
export function suggestLineItems(legacy: ReceiptExtraction, report: ShadowReport | null): Array<{ description: string; amount: string }> {
  const output = report?.status === "ok" ? report.receiptOutput : null;
  const extras = output?.extras;
  if (!output || output.capped || !extras?.lineItems.sufficient || legacy.lineItems.length > 0) return [];
  return extras.lineItems.items.map((item) => ({ description: item.description, amount: (item.amountMinor / 10 ** extras.exponent).toFixed(extras.exponent) }));
}
