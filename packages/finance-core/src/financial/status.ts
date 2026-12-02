// Per-field validation status shared by receipts, account screenshots and statements.
//
// The financial layer decides these from the document's own arithmetic and from the rules of the
// currency, never from how sure a text engine says it is. OCR confidences are engine-specific and
// uncalibrated: a low one adds a "look at this" hint; a high one proves nothing and clears nothing.
import { currencyExponent } from "../universal/currency";

export type FieldStatus = "ok" | "needs_review" | "invalid";

export interface FieldCheck<Reason extends string = string> {
  status: FieldStatus;
  /** Why the field is not `ok`, most serious first. Empty when `ok`. */
  reasons: Reason[];
}

/** Below this an engine's confidence is shown as a hint to look. It is never used the other way round. */
export const OCR_REVIEW_HINT = 0.8;

const RANK: Record<FieldStatus, number> = { ok: 0, needs_review: 1, invalid: 2 };

export const worstStatus = (statuses: readonly FieldStatus[]): FieldStatus => statuses.reduce<FieldStatus>((worst, status) => (RANK[status] > RANK[worst] ? status : worst), "ok");

/** Collects reasons for one field; the status is the worst one added. */
export class Check<Reason extends string> {
  private invalid: Reason[] = [];
  private review: Reason[] = [];
  bad(reason: Reason): this { if (!this.invalid.includes(reason)) this.invalid.push(reason); return this; }
  look(reason: Reason): this { if (!this.review.includes(reason)) this.review.push(reason); return this; }
  done(): FieldCheck<Reason> {
    return { status: this.invalid.length > 0 ? "invalid" : this.review.length > 0 ? "needs_review" : "ok", reasons: [...this.invalid, ...this.review] };
  }
}

export type MoneyProblem = "unreadable" | "precision" | "too_large";

/**
 * A decimal string ("48.60", "1200", "-3.5") as an integer at scale 2 (the ledger's fixed scale: ¥1200
 * is 120000), checked against the currency's own precision: JPY and KRW have no minor unit, so "1200.50"
 * is refused, and nothing has more than two decimals here. No floating point.
 */
export function moneyAtScale2(text: string, currency: string | null): { ok: true; minor: number } | { ok: false; problem: MoneyProblem } {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return { ok: false, problem: "unreadable" };
  const [, sign, whole, fraction = ""] = match;
  const significant = fraction.replace(/0+$/, "");
  const exponent = Math.min(2, currency ? currencyExponent(currency.toUpperCase()) : 2);
  if (significant.length > exponent) return { ok: false, problem: "precision" };
  if (whole.replace(/^0+/, "").length > 11) return { ok: false, problem: "too_large" };
  const minor = Number(whole) * 100 + Number(significant.padEnd(2, "0"));
  return { ok: true, minor: sign === "-" && minor !== 0 ? -minor : minor };
}

/** One unit of the currency's smallest denomination, at scale 2: 1 for USD, 100 for JPY. */
export const minorStep = (currency: string | null): number => 10 ** (2 - Math.min(2, currency ? currencyExponent(currency.toUpperCase()) : 2));

/** A real calendar date in "YYYY-MM-DD". */
export function isRealDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
