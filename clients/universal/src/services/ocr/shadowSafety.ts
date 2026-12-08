// Development-only shadow of OCR Stage H2 (financial safety assessment) beside the existing receipt flow.
//
// It returns a report for a Development build to show or log, and null everywhere else: Stable and the public Web
// never run it. It changes no field the person reviews, writes nothing, and uses no network. The legacy parser stays
// the source of the review form; the review and commit gates are untouched.
import { shadowFinancialSafety, type OcrResult, type ReceiptExtraction, type ShadowReport } from "@billie/finance-core";

export interface ShadowContext {
  today: string;
  /** The currency of the account the person is importing into, when they have chosen one. */
  accountCurrency: string | null;
  /** The book's currency, used by H1 only as a hint. */
  bookCurrency: string | null;
}

export const shadowSafetyEnabled = (): boolean => import.meta.env.DEV === true;

export function shadowSafetyReport(result: OcrResult, context: ShadowContext, legacy: ReceiptExtraction | null = null): ShadowReport | null {
  if (!shadowSafetyEnabled()) return null;
  return shadowFinancialSafety(result, { today: context.today, deviceCurrency: context.bookCurrency, ...(context.accountCurrency ? { currency: context.accountCurrency } : {}) }, {}, legacy);
}
