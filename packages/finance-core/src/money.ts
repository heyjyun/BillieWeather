import { currencyExponent } from "./universal/currency";

// Money as integer minor units. 12.34 is 1234. Parsing never goes through floats.

export const MONEY_LIMIT_CENTS = 10 ** 15; // Rails: |amount| < 10**13 units

/** "-12.5" -> -1250. Accepts [+-]digits[.d{1,2}] only (callers strip symbols/commas). */
export function decimalToCents(value: string): number {
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`Not a decimal amount: ${value}`);
  const [, sign, whole, fraction = ""] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return sign === "-" && cents !== 0 ? -cents : cents;
}

/** Ruby BigDecimal#to_s("F"): -1250 -> "-12.5", 10000 -> "100.0", 5 -> "0.05". */
export function centsToDecimalString(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0").replace(/0$/, "") || "0";
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/** Plain number for spreadsheets: 1234 -> 12.34. Exact for |cents| < 2^53. */
export function centsToNumber(cents: number): number {
  return cents / 100;
}

const SYMBOLS: Record<string, string> = { USD: "$", CAD: "CA$", AUD: "A$", NZD: "NZ$", SGD: "S$", HKD: "HK$", EUR: "€", GBP: "£", CNY: "¥", JPY: "¥" };

function legacyFormat(cents: number, currency: string): string {
  const symbol = SYMBOLS[currency] ?? `${currency} `;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

const formatters = new Map<string, Intl.NumberFormat | null>();

function formatterFor(locale: string, currency: string, whole: boolean): Intl.NumberFormat | null {
  const key = `${locale}|${currency}|${whole ? 1 : 0}`;
  let found = formatters.get(key);
  if (found === undefined) {
    try {
      // Storage is always scale 2, so never show more than 2 digits even for 3-digit currencies.
      const digits = whole ? 0 : Math.min(2, currencyExponent(currency));
      found = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch {
      found = null; // invalid currency code or locale
    }
    formatters.set(key, found);
  }
  return found;
}

/**
 * Display only. `cents` is scale-2 minor units (JPY 1000 is stored as 100000).
 * Uses Intl.NumberFormat(locale, currency) with min(2, currencyExponent) fraction digits.
 * Intended changes vs the old hard-coded en output: JPY/KRW and other 0-exponent currencies lose ".00"
 * ("¥1,000"), CNY renders as "CN¥" so it differs from JPY, and SGD/other currencies follow Intl en
 * symbols. USD/EUR/GBP/CAD/AUD/NZD/HKD are unchanged in en. Other locales use their own separators
 * and symbol placement, and Intl may emit U+00A0 / U+202F spaces. Falls back to the legacy en-style
 * output when Intl rejects the currency code or locale.
 */
export function formatMoney(cents: number, currency: string, locale: string = "en"): string {
  const formatter = formatterFor(locale, currency, false);
  if (!formatter) return legacyFormat(cents, currency);
  const roundsToZero = cents === 0 || (currencyExponent(currency) === 0 && Math.abs(cents) < 50);
  return formatter.format(roundsToZero ? 0 : cents / 100);
}

/** Like formatMoney but rounded to whole units with no fraction digits (chart axes). */
export function formatMoneyWhole(cents: number, currency: string, locale: string = "en"): string {
  const formatter = formatterFor(locale, currency, true);
  const units = Math.round(cents / 100);
  return formatter ? formatter.format(units === 0 ? 0 : units) : legacyFormat(units * 100, currency).replace(/\.00$/, "");
}
