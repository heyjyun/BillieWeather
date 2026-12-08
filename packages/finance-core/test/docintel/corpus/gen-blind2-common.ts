// Shared helpers for the blind-2 generators: page frames, wrapped descriptions, flows with exact running balances, date ranges.
import { addDays, biasedDigits, daysInMonth, genAmount } from "./locale";
import { A4, wrapPx } from "./gen-statement";
import { FURN, PITCH, numTag, p2, plain, rowTag } from "./gen-blind-common";
import { XP, XCJK_COLON, type XL, type XLang } from "./locale-blind2";
import type { Prng } from "./prng";
import { put, textWidth, type DPage, type Tag } from "./render";

export { A4, FURN, PITCH, numTag, p2, plain, rowTag, addDays, biasedDigits, daysInMonth };
export const FONT = 34;
export const HDR = 28;
export const LAND = { width: 2338, height: 1654 };
export const maskedAccount = (prng: Prng) => `****${biasedDigits(prng, 4)}`;
export const colon2 = XCJK_COLON;
export const t = (role: Tag["role"], key?: string, extra: Partial<Tag> = {}): Tag => ({ role, ...(key ? { key, num: true } : {}), ...extra });
export const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

/** Wrapped description lines: the base text, grown with a reference when `wanted` > 1, always wrapped to `maxPx`. */
export function describeX(prng: Prng, lang: XLang, base: string, wanted: number, maxPx: number, font = FONT): string[] {
  let text = base;
  while (wanted > 1 && textWidth(text, font) < (wanted - 1) * maxPx + maxPx * 0.55) text += ` ${prng.pick(XP[lang].ref)} ${biasedDigits(prng, prng.int(8, 10))}`;
  return wrapPx(text, font, maxPx);
}
export const pickDesc = (prng: Prng, lang: XLang, amount: number) => prng.pick(amount < 0 ? XP[lang].out : XP[lang].inn);

/** ISO dates between two ISO dates (both inclusive), ascending, repeats allowed. */
export function datesBetween(prng: Prng, count: number, start: string, end: string): string[] {
  const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
  return Array.from({ length: count }, () => prng.int(0, span)).sort((a, b) => a - b).map((o) => addDays(start, o));
}
export const monthEnd = (year: number, month: number) => `${year}-${p2(month)}-${p2(daysInMonth(year, month))}`;

/**
 * Signed amounts (negative = money out), opening balance and running balances; exact by construction. `scale` makes zero-decimal currencies
 * look right (CLP / XOF). `overdraft` lets the running balance go below zero. Same construction as the other splits' flows.
 */
export function flowX(prng: Prng, exp: number, count: number, o: { scale?: number; overdraft?: boolean } = {}) {
  const scale = o.scale ?? 1;
  const unit = exp === 0 ? 100 * scale : 10 ** exp;
  const big = prng.int(0, count - 1);
  const small = (big + 1 + prng.int(0, Math.max(0, count - 2))) % count;
  const amounts = Array.from({ length: count }, (_, i) => {
    const credit = prng.chance(0.25);
    let value = genAmount(prng, exp, credit ? 2 * (exp === 0 ? scale : 1) : exp === 0 ? scale : 1);
    if (i === big) value = Math.max(value, 1000 * unit + prng.int(0, 50 * unit));
    if (i === small && exp > 0 && i !== big) value = prng.int(Math.max(1, unit / 20), unit - 1);
    return credit ? value : -value;
  });
  let run = 0;
  let low = Infinity;
  for (const a of amounts) { run += a; low = Math.min(low, run); }
  const opening = o.overdraft ? prng.int(-300 * unit, -10 * unit) - low : -low + prng.int(200 * unit, 6000 * unit);
  let bal = opening;
  const balances = amounts.map((a) => (bal += a));
  return { amounts, opening, balances, closing: balances[balances.length - 1] };
}
export const SCALE0 = 4;

interface TopOpts { institution: string; title: string; holder: string; period: string | null; currency: string | null; right?: number; lines?: number }
/** Institution, title, holder, masked account, period and currency in the usual header positions (y 88..313). */
export function top2(prng: Prng, page: DPage, lang: XLang, L: Pick<XL, "holder" | "account" | "period" | "currency">, o: TopOpts): void {
  put(prng, page, { text: o.institution, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: o.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.holder}${colon2(lang)}${o.holder}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.account}${colon2(lang)}${maskedAccount(prng)}`, x: 105, y: 269, tag: plain("meta") });
  if (o.period) put(prng, page, { text: `${L.period}${colon2(lang)}${o.period}`, x: 105, y: 313, tag: plain("meta") });
  if (o.currency) put(prng, page, { text: `${L.currency}${colon2(lang)}${o.currency}`, right: o.right ?? 1549, y: 223, tag: plain("meta") });
}
export const hdr2 = (prng: Prng, page: DPage, text: string, y: number, at: { x?: number; right?: number }) => put(prng, page, { text, font: HDR, y, ...at, tag: plain("header") });
export const sign = (amount: number, num: string, minus = "-") => (amount < 0 ? `${minus}${num}` : num);
