// Shared helpers for the blind-split generators: tags, amounts with exact running balances, dates, wrapped descriptions.
import { addDays, biasedDigits, daysInMonth, genAmount } from "./locale";
import { wrapPx } from "./gen-statement";
import { BC, type BLang } from "./locale-blind";
import type { Prng } from "./prng";
import { textWidth, type Tag } from "./render";

export const FONT = 34;
export const PITCH = 46;
export const p2 = (n: number) => String(n).padStart(2, "0");
export const maskedAccount = (prng: Prng) => `****${biasedDigits(prng, 4)}`;

export const numTag = (role: Tag["role"], key: string, row?: number): Tag => ({ role, key, num: true, ...(row === undefined ? {} : { row, table: true }) });
export const rowTag = (role: Tag["role"], row: number): Tag => ({ role, row, table: true });
export const plain = (role: Tag["role"]): Tag => ({ role });
export const FURN: Tag = { role: "furniture" };

/** Wrapped description lines: the base text, grown with a reference when `wanted` > 1, always wrapped to `maxPx`. */
export function describe(prng: Prng, lang: BLang, base: string, wanted: number, maxPx: number): string[] {
  let text = base;
  while (wanted > 1 && textWidth(text, FONT) < (wanted - 1) * maxPx + maxPx * 0.55) text += ` ${prng.pick(BC[lang].ref)} ${biasedDigits(prng, prng.int(8, 10))}`;
  return wrapPx(text, FONT, maxPx);
}

/** Sorted ISO dates inside one month of 2026 (repeats allowed). */
export function monthDates(prng: Prng, count: number, month: number, lastDay = daysInMonth(2026, month)): string[] {
  return Array.from({ length: count }, () => prng.int(1, lastDay)).sort((a, b) => a - b).map((d) => `2026-${p2(month)}-${p2(d)}`);
}
export const monthBounds = (month: number) => ({ start: `2026-${p2(month)}-01`, end: addDays(`2026-${p2(month)}-01`, daysInMonth(2026, month) - 1) });

/** Whole-number scale that makes a 0-decimal currency's amounts look like that currency. */
export const SCALE: Record<string, number> = { VND: 40, JPY: 8, KRW: 12 };

/**
 * Signed amounts (negative = money out of a bank account), an opening balance and the running balances. Arithmetic is exact by
 * construction. `overdraft` lets the balance go below zero.
 */
export function genFlow(prng: Prng, exp: number, currency: string, count: number, overdraft = false) {
  const unit = exp === 0 ? 100 * (SCALE[currency] ?? 1) : 10 ** exp;
  const scale = exp === 0 ? SCALE[currency] ?? 1 : 1;
  const big = prng.int(0, count - 1);
  const small = (big + 1 + prng.int(0, count - 2)) % count;
  const amounts = Array.from({ length: count }, (_, i) => {
    const credit = prng.chance(0.25);
    let value = genAmount(prng, exp, credit ? 2 * scale : scale);
    if (i === big) value = Math.max(value, 1000 * unit + prng.int(0, 50 * unit));
    if (i === small && exp > 0) value = prng.int(Math.max(1, unit / 20), unit - 1);
    return credit ? value : -value;
  });
  let run = 0;
  let low = Infinity;
  for (const a of amounts) { run += a; low = Math.min(low, run); }
  const opening = overdraft ? prng.int(-300 * unit, -10 * unit) - low : -low + prng.int(200 * unit, 6000 * unit);
  let bal = opening;
  const balances = amounts.map((a) => (bal += a));
  return { amounts, opening, balances, closing: balances[balances.length - 1] };
}
