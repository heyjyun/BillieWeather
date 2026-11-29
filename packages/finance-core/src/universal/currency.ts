// ISO 4217 minor units and exact decimal <-> minor-unit conversion. No floating point.
//
// Local storage keeps the historical fixed scale of 2 (`amount_cents`, also for JPY: ¥1000
// is stored as 100000). `toStorageCents` converts canonical minor units into that scale and
// refuses anything it cannot represent exactly (for example 3-decimal currencies like KWD).

import registry from "../../schema/currencies.json";

const EXPONENTS: Readonly<Record<string, number>> = { ...registry.iso, ...registry.historical, ...registry.market };
export const KNOWN_CURRENCIES = new Set(Object.keys(EXPONENTS));

export function currencyExponent(code: string): number {
  return EXPONENTS[code] ?? 2;
}

export const MAX_ABS_MINOR = 10 ** 15; // same limit as MONEY_LIMIT_CENTS; well inside Number.MAX_SAFE_INTEGER

export type DecimalProblem = "unreadable" | "precision" | "too_large";

/**
 * "-1234.5" with exponent 2 -> -123450. Accepts [+-]digits[.digits]. Extra fraction digits
 * are only accepted when they are zeros ("12.340" for USD); otherwise "precision".
 */
export function decimalToMinor(text: string, exponent: number): { ok: true; minor: number } | { ok: false; problem: DecimalProblem } {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return { ok: false, problem: "unreadable" };
  const [, sign, wholeRaw, fractionRaw = ""] = match;
  const significant = fractionRaw.replace(/0+$/, "");
  if (significant.length > exponent) return { ok: false, problem: "precision" };
  const whole = wholeRaw.replace(/^0+(?=\d)/, "");
  if (whole.length > 16) return { ok: false, problem: "too_large" };
  const digits = whole + fractionRaw.slice(0, exponent).padEnd(exponent, "0");
  const value = Number(digits); // an integer string, so this is exact while below 2^53
  if (!Number.isSafeInteger(value) || value >= MAX_ABS_MINOR) return { ok: false, problem: "too_large" };
  return { ok: true, minor: sign === "-" && value !== 0 ? -value : value };
}

/**
 * Spreadsheet numbers are binary doubles written as their shortest decimal text, so a value typed
 * as 0.3 can appear as "0.30000000000000004". Such text is rounded to the currency precision only
 * when the excess digits are clearly representation noise (|error| < 1e-6 of a minor unit);
 * otherwise the value genuinely has too much precision and is refused.
 */
export function spreadsheetNumberToMinor(text: string, exponent: number): { ok: true; minor: number; rounded: boolean } | { ok: false; problem: DecimalProblem } {
  const exact = decimalToMinor(text, exponent);
  if (exact.ok) return { ...exact, rounded: false };
  if (exact.problem !== "precision") return exact;
  const match = /^([+-]?)(\d+)\.(\d+)$/.exec(text);
  if (!match) return { ok: false, problem: "unreadable" };
  const [, sign, whole, fraction] = match;
  const kept = fraction.slice(0, exponent);
  const rest = fraction.slice(exponent);
  // rest is the fraction of one minor unit; noise means it is ~0 (000000x) or ~1 (999999x).
  const nearZero = /^0{6,}/.test(rest);
  const nearOne = /^9{6,}/.test(rest);
  if (!nearZero && !nearOne) return { ok: false, problem: "precision" };
  const base = decimalToMinor(`${whole}${exponent > 0 ? `.${kept}` : ""}`, exponent);
  if (!base.ok) return base;
  const magnitude = base.minor + (nearOne ? 1 : 0);
  if (magnitude >= MAX_ABS_MINOR) return { ok: false, problem: "too_large" };
  return { ok: true, minor: sign === "-" && magnitude !== 0 ? -magnitude : magnitude, rounded: true };
}

/** Canonical minor units -> the fixed scale-2 `amount_cents` used by local storage, or null when not exact. */
export function toStorageCents(minor: number, exponent: number): number | null {
  if (exponent === 2) return minor;
  if (exponent < 2) {
    const value = minor * 10 ** (2 - exponent);
    return Number.isSafeInteger(value) ? value : null;
  }
  const divisor = 10 ** (exponent - 2);
  return minor % divisor === 0 ? minor / divisor : null;
}

/** Display/audit text for a minor-unit amount: (-123450, 2) -> "-1234.50". */
export function minorToDecimalString(minor: number, exponent: number): string {
  const negative = minor < 0;
  const digits = String(Math.abs(minor)).padStart(exponent + 1, "0");
  const whole = exponent === 0 ? digits : digits.slice(0, -exponent);
  const fraction = exponent === 0 ? "" : `.${digits.slice(-exponent)}`;
  return `${negative ? "-" : ""}${whole}${fraction}`;
}
