// "Suggested: 42.17 - Use" under a receipt review field (services/ocr/receiptSuggestions.ts). Development only for now.
// A suggestion is offered, never applied: the button copies the value into the editable field and nothing else happens;
// the person still saves explicitly. No confidence numbers; a short reason says why the value can be trusted.
import { interpolate, useI18n } from "../../i18n";
import { shadowCopy } from "../../i18n/shadowSafety";
import type { ReceiptFieldSuggestion } from "../../services/ocr/receiptSuggestions";
import { receiptSuggestionsEnabled } from "../../services/ocr/shadowSafety";
import "./recognition.css";

export function FieldSuggestion({ suggestion, fieldLabel, onUse }: { suggestion: ReceiptFieldSuggestion | undefined; fieldLabel: string; onUse: (suggestion: ReceiptFieldSuggestion) => void }) {
  const copy = shadowCopy[useI18n().locale].suggest;
  if (!receiptSuggestionsEnabled() || !suggestion) return null;
  return (
    <small className="bw-field-suggestion" data-field-suggestion={suggestion.field} data-suggestion-kind={suggestion.kind}>
      <span>{interpolate(copy.suggested, { value: suggestion.value })}</span>
      <button type="button" className="bw-link-button" aria-label={interpolate(copy.useLabel, { value: suggestion.value, field: fieldLabel })} onClick={() => onUse(suggestion)}>{copy.use}</button>
      <span className="bw-field-suggestion-reason">{copy.reasons[suggestion.reason]}</span>
    </small>
  );
}

/** Line items H6 read that add up to the printed subtotal: read-only, for the person to compare. Nothing is copied anywhere. */
export function LineItemSuggestion({ items }: { items: ReadonlyArray<{ description: string; amount: string }> }) {
  const copy = shadowCopy[useI18n().locale].suggest;
  if (!receiptSuggestionsEnabled() || items.length === 0) return null;
  return <small className="bw-field-suggestion" data-line-item-suggestion>{interpolate(copy.lineItems, { items: items.map((item) => `${item.description} ${item.amount}`).join("; ") })}</small>;
}
