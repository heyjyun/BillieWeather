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

/**
 * Pure gate. The panel is on in the Vite dev server (`DEV`) and in the Dev variant build (`VITE_BILLIE_DEVELOPER_AI=1`,
 * which scripts/tauri.mjs sets only for BILLIE_VARIANT=dev and blanks for Stable). Dev.app is a release `vite build`,
 * where `DEV` is false, so `DEV` alone never showed the panel there. Stable and the public Web build have neither.
 */
export const shadowSafetyAllowed = (env: { DEV?: unknown; VITE_BILLIE_DEVELOPER_AI?: unknown }): boolean =>
  env.DEV === true || env.VITE_BILLIE_DEVELOPER_AI === "1";

export const shadowSafetyEnabled = (): boolean => shadowSafetyAllowed(import.meta.env);

/**
 * Whether the receipt review form offers "Suggested: value - Use" from H6 and the safety layer. Development only for now,
 * because it follows `shadowSafetyEnabled()`: Stable and the public Web build show nothing and run nothing. Turning it on
 * for Stable later means changing this one function (for example to read a flag); no caller changes.
 */
export const receiptSuggestionsEnabled = (): boolean => shadowSafetyEnabled();

export function shadowSafetyReport(result: OcrResult, context: ShadowContext, legacy: ReceiptExtraction | null = null): ShadowReport | null {
  if (!shadowSafetyEnabled()) return null;
  return shadowFinancialSafety(result, { today: context.today, deviceCurrency: context.bookCurrency, ...(context.accountCurrency ? { currency: context.accountCurrency } : {}) }, {}, legacy);
}

/**
 * Whether Statements Import reads scanned statements and photos with document intelligence first (docintel H1/H3), falling back to the
 * existing reader when the layout is not understood. Development only for now, like the safety panel; Stable and the public Web build
 * keep the existing reader. Turning it on elsewhere means changing this one function.
 */
export const structuredStatementEnabled = (): boolean => shadowSafetyEnabled();
