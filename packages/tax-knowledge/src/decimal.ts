// Exact decimal arithmetic for tax amounts: BigInt fixed point with 12 fractional digits. Every product the rule
// packs need (money with 2 decimals × rates with ≤4 decimals, applied at most twice) fits exactly, so results
// match Ruby's BigDecimal in app/services/tax/calculator.rb. Never Number for authoritative amounts.

const DIGITS = 12;
const SCALE = 10n ** BigInt(DIGITS);

export type Dec = bigint & { readonly __dec?: true };

export function dec(value: string | number | bigint): Dec {
  if (typeof value === "bigint") return (value * SCALE) as Dec;
  const text = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error(`Not a decimal: ${value}`);
  const [, sign, whole, fraction = ""] = match;
  if (fraction.length > DIGITS) throw new Error(`Too many decimals: ${value}`);
  const magnitude = BigInt(whole) * SCALE + BigInt(fraction.padEnd(DIGITS, "0"));
  return (sign === "-" ? -magnitude : magnitude) as Dec;
}

export const ZERO = 0n as Dec;
export const add = (a: Dec, b: Dec): Dec => (a + b) as Dec;
export const sub = (a: Dec, b: Dec): Dec => (a - b) as Dec;
export const max = (a: Dec, b: Dec): Dec => (a > b ? a : b);
export const min = (a: Dec, b: Dec): Dec => (a < b ? a : b);

/** Exact while the true product has at most 12 decimals (always the case for the rule packs). */
export function mul(a: Dec, b: Dec): Dec {
  const product = a * b;
  // Truncating would silently differ from BigDecimal, so an inexact product is an error, never a rounding.
  if (product % SCALE !== 0n) throw new Error("decimal product exceeds 12 fractional digits");
  return (product / SCALE) as Dec;
}

export function mulInt(a: Dec, n: number): Dec {
  return (a * BigInt(n)) as Dec;
}

/** Half up to cents, like BigDecimal#round(2, ROUND_HALF_UP) (away from zero on .5). */
export function cents(a: Dec): Dec {
  const unit = SCALE / 100n;
  const negative = a < 0n;
  const abs = negative ? -a : a;
  const rounded = ((abs + unit / 2n) / unit) * unit;
  return (negative ? -rounded : rounded) as Dec;
}

/** "5071.50" style, as Tax::Money.to_s. */
export function toMoneyString(a: Dec): string {
  const c = cents(a);
  const negative = c < 0n;
  const abs = negative ? -c : c;
  const whole = abs / SCALE;
  const fraction = (abs % SCALE) / (SCALE / 100n);
  return `${negative ? "-" : ""}${whole}.${fraction.toString().padStart(2, "0")}`;
}
