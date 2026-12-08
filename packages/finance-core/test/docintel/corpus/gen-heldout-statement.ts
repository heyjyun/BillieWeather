// HELD-OUT bank and card statement generators. Same typesetter and truth conventions as gen-statement.ts (signed minor units, running
// balances exact by construction, opening + net = closing), different layouts and wording: balance column before the amount column,
// unsigned amounts with a DR/CR marker, parentheses / trailing minus with overdrawn balances, day groups with carry-forward rows,
// yearless textual dates with a printed period, two visual lines per transaction, and a card statement with foreign-currency sub-lines.
import { addDays, biasedDigits, daysInMonth, fmtNum, genAmount } from "./locale";
import { A4, wrapPx } from "./gen-statement";
import { HLOCALES, HV, hdate, hmoney, unitBig, type HDateFmt, type HLang, type HLocale, type HVocab } from "./locale-heldout";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, textWidth, type DPage, type Draft, type Tag } from "./render";
import type { H1Transaction, H1Truth } from "./types";

const FONT = 34;
const PITCH = 46;
const p2 = (n: number) => String(n).padStart(2, "0");
const colon = (lang: HLang) => (lang === "fr" ? " : " : ": ");
const maskedAccount = (prng: Prng) => `****${biasedDigits(prng, 4)}`;
const pageText = (V: HVocab, p: number, t: number) => V.page.replace("{p}", String(p)).replace("{t}", String(t));
const numTag = (role: Tag["role"], key: string, row: number): Tag => ({ role, key, row, table: true, num: true });
const labelTag: Tag = { role: "label", row: -1 };

export type NegStyle = "lead" | "paren" | "trail";
export interface SignOpts { minus?: string; plus?: boolean; symbol?: HLocale | null }
/** Amount text: the magnitude (optionally with the currency symbol) in the given negative style. */
export function signed(minor: number, loc: HLocale, neg: NegStyle, o: SignOpts = {}): string {
  const body = o.symbol ? hmoney(Math.abs(minor), loc, "symbol") : fmtNum(Math.abs(minor), loc.exp, loc.nf);
  if (minor < 0) return neg === "paren" ? `(${body})` : neg === "trail" ? `${body}-` : `${o.minus ?? "-"}${body}`;
  return o.plus ? `+${body}` : body;
}

function wrapDescription(prng: Prng, V: HVocab, base: string, wanted: number, maxPx: number): string[] {
  let text = base;
  while (wanted > 1 && textWidth(text, FONT) < (wanted - 1) * maxPx + maxPx * 0.55) text += ` ${prng.pick(V.refw)} ${biasedDigits(prng, prng.int(8, 10))}`;
  return wrapPx(text, FONT, maxPx);
}

const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
function genDates(prng: Prng, start: string, end: string, count: number): string[] {
  const span = dayDiff(start, end) + 1;
  return Array.from({ length: count }, () => prng.int(0, span - 1)).sort((a, b) => a - b).map((offset) => addDays(start, offset));
}

/** Amounts, opening balance and running balances. Arithmetic is exact by construction; `overdraft` lets balances go negative. */
function genMoney(prng: Prng, loc: HLocale, count: number, overdraft: boolean) {
  const { exp } = loc;
  const u = unitBig(loc);
  const scale = exp === 0 ? 8 : 1;
  const bigIndex = prng.int(0, count - 1);
  const smallIndex = (bigIndex + 1 + prng.int(0, count - 2)) % count;
  const amounts = Array.from({ length: count }, (_, i) => {
    const credit = prng.chance(0.22);
    let value = genAmount(prng, exp, credit ? 2 * scale : scale);
    if (i === bigIndex) value = Math.max(value, 1000 * u + prng.int(0, 50 * u));
    if (i === smallIndex && exp > 0) value = prng.int(Math.max(1, u / 20), u - 1);
    return credit ? value : -value;
  });
  let low = 0;
  let run = 0;
  for (const a of amounts) { run += a; low = Math.min(low, run); }
  const opening = overdraft ? prng.int(-500 * u, 200 * u) - low : -low + prng.int(200 * u, 8000 * u);
  let balance = opening;
  const balances = amounts.map((a) => (balance += a));
  return { amounts, opening, balances, closing: balances[count - 1] };
}

interface Furniture { institution: string; title: string; holder: string; account: string; period: string | null; curLine: string | null; pageLabel: boolean; footer: boolean; right: boolean }
function furnish(prng: Prng, pages: DPage[], V: HVocab, f: Furniture, hdrY: (p: number) => number, header: (page: DPage, y: number) => void): void {
  const total = pages.length;
  pages.forEach((page, p) => {
    if (f.right) put(prng, page, { text: f.institution, right: 1549, y: 88, font: 40, tag: { role: "furniture" } });
    else put(prng, page, { text: f.institution, x: 105, y: 88, font: 40, tag: { role: "furniture" } });
    put(prng, page, { text: f.title, x: 102, y: 168, font: 38, tag: { role: "furniture" } });
    if (f.pageLabel) put(prng, page, { text: pageText(V, p + 1, total), right: 1549, y: 167, tag: { role: "furniture" } });
    if (f.footer) put(prng, page, { text: `${f.institution} · ${pageText(V, p + 1, total)}`, x: 105, y: 2230, font: 28, tag: { role: "furniture" } });
    header(page, hdrY(p));
  });
  const first = pages[0];
  put(prng, first, { text: f.holder, x: 104, y: 223, tag: { role: "meta" } });
  put(prng, first, { text: f.account, x: 105, y: 269, tag: { role: "meta" } });
  if (f.period) put(prng, first, { text: f.period, x: 105, y: 313, tag: { role: "meta" } });
  if (f.curLine) put(prng, first, { text: f.curLine, right: 1549, y: 223, tag: { role: "meta" } });
}

// ---------------------------------------------------------------------------------------------------------------------
export type TableKind = "balfirst" | "drcr" | "paren" | "yearless";

/**
 * Single-page statement tables.
 * - balfirst: balance column before the amount column (even seeds), or description in the middle with balance before amount (odd).
 * - drcr: one unsigned amount column; the debit/credit mark is a separate column (even seeds) or a suffix (odd). Balances are positive.
 * - paren: negatives in parentheses (even seeds) or with a trailing minus (odd), balances overdrawn on most seeds.
 * - yearless: dates without a year ("03 Mar", "Mar 3", "3월 3일"), the year given only by the printed period (a whole month named as
 *   "March 2026" on some seeds); seeds 2 and 5 span 2025-12 to 2026-01, so the year changes inside the document.
 */
export function buildHTable(prng: Prng, ordinal: number, family: string, langs: readonly HLang[], kind: TableKind): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(HLOCALES[lang]);
  const V = HV[lang];
  const { exp } = loc;
  const crossYear = kind === "yearless" && (ordinal === 2 || ordinal === 5);
  const month = prng.int(1, 11);
  const periodStart = crossYear ? `2025-12-${p2(prng.int(10, 20))}` : `2026-${p2(month)}-01`;
  const periodEnd = crossYear ? addDays(periodStart, 30) : addDays(periodStart, daysInMonth(2026, month) - 1);
  const printPeriod = kind === "yearless" || prng.chance(0.85);
  const fullFmt: HDateFmt = kind === "yearless" ? loc.dates[0] : prng.pick(loc.dates);
  const dateFmt: HDateFmt = kind === "yearless" ? prng.pick(loc.yearless) : fullFmt;
  const monthStyle = kind === "yearless" && !crossYear && prng.chance(0.5);
  const hasBal = kind !== "yearless" || ordinal % 2 === 0;
  const neg: NegStyle = kind === "paren" ? (ordinal % 2 === 0 ? "paren" : "trail") : "lead";
  const suffixMarker = kind === "drcr" && ordinal % 2 === 1;
  const curMode = prng.pick(["line", "head", "symbol"] as const);
  const symLoc = curMode === "symbol" ? loc : null;
  const minus = prng.chance(0.15) ? "−" : "-";
  const plus = prng.chance(0.4);

  const count = kind === "paren" || kind === "yearless" ? prng.int(9, 14) : prng.int(8, 13);
  const dates = genDates(prng, periodStart, periodEnd, count);
  const { amounts, opening, balances, closing } = genMoney(prng, loc, count, kind === "paren");

  // Column geometry per kind.
  const dateX = 102;
  let descX = 330, amountRight = 1100, balRight: number | null = 1549, markerX: number | null = null, maxDesc = 540;
  if (kind === "balfirst") {
    if (ordinal % 2 === 0) { balRight = 640; amountRight = 1000; descX = 1040; maxDesc = 490; } else { balRight = 1170; amountRight = 1549; maxDesc = 590; }
  } else if (kind === "drcr") {
    if (suffixMarker) { amountRight = 1230; maxDesc = 640; } else { amountRight = 1090; markerX = 1130; maxDesc = 540; }
  } else if (kind === "yearless") {
    descX = 300;
    if (hasBal) { amountRight = 1150; maxDesc = 600; } else { amountRight = 1549; balRight = null; maxDesc = 800; }
  }
  const sumRight = balRight ?? amountRight;
  const openAsRow = kind !== "drcr";
  const hdrY = openAsRow ? 400 : 436;
  const rowY = (slot: number) => hdrY + 52 + slot * PITCH;

  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const txs: H1Transaction[] = [];
  let slot = 0;
  const balText = (v: number) => signed(v, loc, kind === "paren" ? neg : "lead", { minus, symbol: symLoc });
  const sumRow = (y: number, text: string, role: "opening" | "closing", key: string, labelText: string, labelX: number, right: number) => {
    put(prng, page, { text: labelText, x: labelX, y, tag: labelTag });
    put(prng, page, { text, right, y, tag: { role, key, num: true } });
  };
  const openLabel = prng.pick(V.opening);
  const closeLabel = prng.pick(V.closing);
  if (openAsRow) { sumRow(rowY(slot), balText(opening), "opening", "o", openLabel, descX, sumRight); slot++; }
  else sumRow(357, balText(opening), "opening", "o", openLabel, 105, 1549);

  amounts.forEach((amount, i) => {
    const credit = amount > 0;
    const lines = wrapDescription(prng, V, prng.pick(credit ? V.inn : V.out), prng.chance(0.1) ? prng.int(2, 3) : 1, maxDesc);
    lines.forEach((text, k) => {
      const y = rowY(slot);
      put(prng, page, { text, x: descX, y, tag: { role: "desc", row: i, table: true } });
      if (k === 0) {
        put(prng, page, { text: hdate(dates[i], dateFmt, lang), x: dateX, y, tag: { role: "date", row: i, table: true } });
        const marker = credit ? V.dc[1] : V.dc[0];
        const absText = fmtNum(Math.abs(amount), exp, loc.nf);
        const text2 = kind === "drcr" ? (suffixMarker ? `${absText} ${marker}` : absText) : signed(amount, loc, neg, { minus, plus });
        put(prng, page, { text: text2, right: amountRight, y, tag: numTag("amount", `a${i}`, i) });
        if (markerX !== null) put(prng, page, { text: marker, x: markerX, y, tag: { role: "meta", row: i, table: true } });
        if (hasBal && balRight !== null) put(prng, page, { text: balText(balances[i]), right: balRight, y, tag: numTag("balance", `b${i}`, i) });
      }
      slot++;
    });
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: hasBal ? balances[i] : null, page: 1 });
  });
  if (openAsRow) sumRow(rowY(slot), balText(closing), "closing", "c", closeLabel, descX, sumRight);
  else sumRow(rowY(slot + 1), balText(closing), "closing", "c", closeLabel, 105, 1549);

  if (hasBal) {
    amounts.forEach((_, i) => { eqs.push(i > 0 ? [`a${i}`, `b${i}`, `b${i - 1}`] : ["a0", "b0", "o"]); });
    eqs.push(["c", `b${count - 1}`]);
  } else eqs.push(["o", "c", ...amounts.map((_, i) => `a${i}`)]);

  const periodText = monthStyle ? hdate(periodStart, "MonthY", lang) : `${hdate(periodStart, fullFmt, lang)} - ${hdate(periodEnd, fullFmt, lang)}`;
  const institution = prng.pick(V.institutions);
  const amountHead = prng.pick(V.amount) + (curMode === "head" ? ` (${loc.currency})` : "");
  const furniture: Furniture = {
    institution, title: prng.pick(V.titles), holder: `${prng.pick(V.holders)}`, account: `${V.account}${colon(lang)}${maskedAccount(prng)}`,
    period: printPeriod ? `${V.period}${colon(lang)}${periodText}` : null, curLine: curMode === "line" ? `${V.currency}${colon(lang)}${loc.currency}` : null,
    pageLabel: prng.chance(0.5), footer: prng.chance(0.3), right: kind === "balfirst" || prng.chance(0.3),
  };
  const dateHead = prng.pick(V.date);
  const descHead = prng.pick(V.desc);
  const balHead = prng.pick(V.balance);
  furnish(prng, [page], V, furniture, () => hdrY, (pg, y) => {
    put(prng, pg, { text: dateHead, x: dateX, y, tag: { role: "header" } });
    put(prng, pg, { text: descHead, x: descX, y, tag: { role: "header" } });
    put(prng, pg, { text: amountHead, right: amountRight, y, tag: { role: "header" } });
    if (markerX !== null) put(prng, pg, { text: V.marker, x: markerX, y, tag: { role: "header" } });
    if (hasBal && balRight !== null) put(prng, pg, { text: balHead, right: balRight, y, tag: { role: "header" } });
  });

  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: opening, closingMinor: closing, periodStart: printPeriod ? periodStart : null, periodEnd: printPeriod ? periodEnd : null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
/**
 * Multi-page statement with day groups. A day with two or more transactions is followed by a "day total" row (net movement and the
 * end-of-day balance); every page ends with a carried-forward row and the next page starts with the same figure as a brought-forward
 * row; headers repeat; the opening balance is the first table row. On odd seeds the date is printed once per day (the following
 * rows leave the date cell empty). Carry-forward and day-total rows are not transactions.
 */
export function buildHDaily(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(HLOCALES[lang]);
  const V = HV[lang];
  const { exp } = loc;
  const month = prng.int(1, 11);
  const periodStart = `2026-${p2(month)}-01`;
  const periodEnd = addDays(periodStart, daysInMonth(2026, month) - 1);
  const fullFmt = prng.pick(loc.dates);
  const curMode = prng.pick(["line", "head"] as const);
  const minus = prng.chance(0.2) ? "−" : "-";
  const blankRepeat = ordinal % 2 === 1;
  const count = prng.int(20, 28);
  const pool = [...new Set(Array.from({ length: prng.int(9, 12) }, () => prng.int(1, daysInMonth(2026, month))))].sort((a, b) => a - b);
  const dates = Array.from({ length: count }, () => `2026-${p2(month)}-${p2(prng.pick(pool))}`).sort();
  const { amounts, opening, balances, closing } = genMoney(prng, loc, count, false);

  const [dateX, descX, amountRight, balRight, maxDesc] = [102, 330, 1100, 1549, 540];
  const pages: DPage[] = [{ ...A4, lines: [] }];
  const cap = prng.int(14, 17);
  const slotY = (pg: number, s: number) => (pg === 0 ? 452 : 302) + s * PITCH;
  let used = 0;
  let running = opening;
  let lastIdx = -1;
  const eqs: string[][] = [];
  const txs: H1Transaction[] = [];
  const summary = (pg: number, s: number, labelText: string, value: number, role: Tag["role"], key: string) => {
    put(prng, pages[pg], { text: labelText, x: descX, y: slotY(pg, s), tag: labelTag });
    put(prng, pages[pg], { text: signed(value, loc, "lead", { minus }), right: balRight, y: slotY(pg, s), tag: { role, key, num: true } });
  };
  const breakPage = () => {
    const pg = pages.length - 1;
    summary(pg, used, V.cf, running, "summary", `cf${pg}`);
    pages.push({ ...A4, lines: [] });
    used = 1;
    summary(pg + 1, 0, V.bf, running, "summary", `bf${pg + 1}`);
    eqs.push([`cf${pg}`, `bf${pg + 1}`, `b${lastIdx}`]);
  };
  summary(0, 0, prng.pick(V.opening), opening, "opening", "o");
  used = 1;

  const groups: number[][] = [];
  dates.forEach((date, i) => { if (groups.length > 0 && dates[groups[groups.length - 1][0]] === date) groups[groups.length - 1].push(i); else groups.push([i]); });
  groups.forEach((group, g) => {
    group.forEach((i, j) => {
      const lines = wrapDescription(prng, V, prng.pick(amounts[i] > 0 ? V.inn : V.out), prng.chance(0.1) ? 2 : 1, maxDesc);
      if (used + lines.length > cap - 1) breakPage();
      const pg = pages.length - 1;
      lines.forEach((text, k) => {
        const y = slotY(pg, used);
        put(prng, pages[pg], { text, x: descX, y, tag: { role: "desc", row: i, table: true } });
        if (k === 0) {
          if (!blankRepeat || j === 0) put(prng, pages[pg], { text: hdate(dates[i], fullFmt, lang), x: dateX, y, tag: { role: "date", row: i, table: true } });
          put(prng, pages[pg], { text: signed(amounts[i], loc, "lead", { minus }), right: amountRight, y, tag: numTag("amount", `a${i}`, i) });
          put(prng, pages[pg], { text: signed(balances[i], loc, "lead", { minus }), right: balRight, y, tag: numTag("balance", `b${i}`, i) });
        }
        used++;
      });
      running = balances[i];
      lastIdx = i;
      txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amounts[i], balanceMinor: balances[i], page: pg + 1 });
      eqs.push(i > 0 ? [`a${i}`, `b${i}`, `b${i - 1}`] : ["a0", "b0", "o"]);
    });
    if (group.length >= 2) {
      if (used + 1 > cap - 1) breakPage();
      const pg = pages.length - 1;
      const y = slotY(pg, used);
      put(prng, pages[pg], { text: V.dayTotal, x: descX, y, tag: labelTag });
      put(prng, pages[pg], { text: signed(group.reduce((s, i) => s + amounts[i], 0), loc, "lead", { minus }), right: amountRight, y, tag: { role: "summary", key: `ds${g}`, num: true } });
      put(prng, pages[pg], { text: signed(balances[group[group.length - 1]], loc, "lead", { minus }), right: balRight, y, tag: { role: "summary", key: `db${g}`, num: true } });
      eqs.push([`ds${g}`, ...group.map((i) => `a${i}`)], [`db${g}`, `b${group[group.length - 1]}`]);
      used++;
    }
  });
  summary(pages.length - 1, used, prng.pick(V.closing), closing, "closing", "c");
  eqs.push(["c", `b${count - 1}`]);

  const institution = prng.pick(V.institutions);
  const amountHead = prng.pick(V.amount) + (curMode === "head" ? ` (${loc.currency})` : "");
  const [dateHead, descHead, balHead] = [prng.pick(V.date), prng.pick(V.desc), prng.pick(V.balance)];
  const furniture: Furniture = {
    institution, title: prng.pick(V.titles), holder: prng.pick(V.holders), account: `${V.account}${colon(lang)}${maskedAccount(prng)}`,
    period: `${V.period}${colon(lang)}${hdate(periodStart, fullFmt, lang)} - ${hdate(periodEnd, fullFmt, lang)}`, curLine: curMode === "line" ? `${V.currency}${colon(lang)}${loc.currency}` : null,
    pageLabel: true, footer: true, right: false,
  };
  furnish(prng, pages, V, furniture, (p) => (p === 0 ? 400 : 250), (pg, y) => {
    put(prng, pg, { text: dateHead, x: dateX, y, tag: { role: "header" } });
    put(prng, pg, { text: descHead, x: descX, y, tag: { role: "header" } });
    put(prng, pg, { text: amountHead, right: amountRight, y, tag: { role: "header" } });
    put(prng, pg, { text: balHead, right: balRight, y, tag: { role: "header" } });
  });
  pages.slice(0, -1).forEach((pg) => put(prng, pg, { text: V.cont, right: 1549, y: 2150, font: 28, tag: { role: "furniture" } }));

  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: opening, closingMinor: closing, periodStart, periodEnd, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages, eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
/**
 * Two visual lines per transaction: booking date and description on the first line, value date and the amount and balance on the
 * second. Truth: `date` is the booking date, `postingDate` the value date.
 */
export function buildHTwoLine(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(HLOCALES[lang]);
  const V = HV[lang];
  const { exp } = loc;
  const month = prng.int(1, 11);
  const periodStart = `2026-${p2(month)}-01`;
  const periodEnd = addDays(periodStart, daysInMonth(2026, month) - 1);
  const fullFmt = prng.pick(loc.dates);
  const curMode = prng.pick(["line", "head", "symbol"] as const);
  const symLoc = curMode === "symbol" ? loc : null;
  const minus = prng.chance(0.2) ? "−" : "-";
  const count = prng.int(7, 10);
  const dates = genDates(prng, periodStart, periodEnd, count);
  const { amounts, opening, balances, closing } = genMoney(prng, loc, count, false);
  const valueDates = dates.map((d) => { const v = addDays(d, prng.int(0, 3)); return v > periodEnd ? periodEnd : v; });

  const [dateX, descX, amountRight, balRight] = [102, 330, 1150, 1549];
  const page: DPage = { ...A4, lines: [] };
  const hdrY = 430;
  const y0 = 552;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const text = (v: number) => signed(v, loc, "lead", { minus, symbol: symLoc });
  put(prng, page, { text: prng.pick(V.opening), x: 105, y: 357, tag: labelTag });
  put(prng, page, { text: text(opening), right: 1549, y: 357, tag: { role: "opening", key: "o", num: true } });
  amounts.forEach((amount, i) => {
    const y1 = y0 + i * 106;
    const y2 = y1 + PITCH;
    const desc = prng.pick(amount > 0 ? V.inn : V.out);
    put(prng, page, { text: hdate(dates[i], fullFmt, lang), x: dateX, y: y1, tag: { role: "date", row: i, table: true } });
    put(prng, page, { text: desc, x: descX, y: y1, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: hdate(valueDates[i], fullFmt, lang), x: dateX, y: y2, tag: { role: "pdate", row: i, table: true } });
    put(prng, page, { text: text(amount), right: amountRight, y: y2, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: text(balances[i]), right: balRight, y: y2, tag: numTag("balance", `b${i}`, i) });
    txs.push({ date: dates[i], postingDate: valueDates[i], description: desc, amountMinor: amount, balanceMinor: balances[i], page: 1 });
    eqs.push(i > 0 ? [`a${i}`, `b${i}`, `b${i - 1}`] : ["a0", "b0", "o"]);
  });
  const yEnd = y0 + count * 106 + 10;
  put(prng, page, { text: prng.pick(V.closing), x: 105, y: yEnd, tag: labelTag });
  put(prng, page, { text: text(closing), right: 1549, y: yEnd, tag: { role: "closing", key: "c", num: true } });
  eqs.push(["c", `b${count - 1}`]);

  const institution = prng.pick(V.institutions);
  const furniture: Furniture = {
    institution, title: prng.pick(V.titles), holder: prng.pick(V.holders), account: `${V.account}${colon(lang)}${maskedAccount(prng)}`,
    period: `${V.period}${colon(lang)}${hdate(periodStart, fullFmt, lang)} - ${hdate(periodEnd, fullFmt, lang)}`, curLine: curMode === "line" ? `${V.currency}${colon(lang)}${loc.currency}` : null,
    pageLabel: prng.chance(0.5), footer: false, right: prng.chance(0.5),
  };
  const amountHead = prng.pick(V.amount) + (curMode === "head" ? ` (${loc.currency})` : "");
  const [dateHead, valueHead, descHead, balHead] = [prng.pick(V.date), prng.pick(V.value), prng.pick(V.desc), prng.pick(V.balance)];
  furnish(prng, [page], V, furniture, () => hdrY, (pg, y) => {
    put(prng, pg, { text: dateHead, x: dateX, y, tag: { role: "header" } });
    put(prng, pg, { text: descHead, x: descX, y, tag: { role: "header" } });
    put(prng, pg, { text: valueHead, x: dateX, y: y + PITCH, tag: { role: "header" } });
    put(prng, pg, { text: amountHead, right: amountRight, y: y + PITCH, tag: { role: "header" } });
    put(prng, pg, { text: balHead, right: balRight, y: y + PITCH, tag: { role: "header" } });
  });

  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: opening, closingMinor: closing, periodStart, periodEnd, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface CardWords {
  title: string[]; prev: string; pay: string; purch: string; fees: string; next: string; min: string; due: string; limit: string; avail: string; closing: string;
  cols: [string, string, string, string]; payRows: string[]; feeRows: string[];
}
const CARD: Partial<Record<HLang, CardWords>> = {
  en: { title: ["Card Billing Summary", "Credit Card Account Summary"], prev: "Balance from last bill", pay: "Payments received", purch: "New purchases", fees: "Interest and fees charged", next: "Statement balance", min: "Minimum payment due", due: "Payment due date", limit: "Credit limit", avail: "Available credit", closing: "Statement closing date", cols: ["Sale date", "Posted", "Merchant / details", "Amount"], payRows: ["Payment received - thanks", "Direct debit payment"], feeRows: ["Annual card fee", "Interest on purchases", "Late payment charge"] },
  ko: { title: ["신용카드 이용대금 명세서"], prev: "이전 청구금액", pay: "결제 금액", purch: "신규 이용금액", fees: "수수료 및 이자", next: "이번 달 청구금액", min: "최소 결제금액", due: "결제 예정일", limit: "이용한도", avail: "잔여 한도", closing: "결제 기준일", cols: ["이용일", "매입일", "이용처", "이용금액"], payRows: ["대금 결제 감사합니다", "자동이체 결제"], feeRows: ["연회비", "카드론 이자", "연체 수수료"] },
  it: { title: ["Estratto conto carta di credito"], prev: "Saldo estratto precedente", pay: "Pagamenti ricevuti", purch: "Nuovi acquisti", fees: "Interessi e commissioni", next: "Saldo da pagare", min: "Rata minima", due: "Scadenza pagamento", limit: "Plafond", avail: "Disponibilità residua", closing: "Chiusura estratto conto", cols: ["Acquisto", "Data reg.", "Esercente", "Importo"], payRows: ["Pagamento ricevuto - grazie", "Addebito su conto"], feeRows: ["Canone annuo carta", "Interessi", "Commissione ritardato pagamento"] },
  de: { title: ["Ihre Kartenabrechnung"], prev: "Saldo letzte Abrechnung", pay: "Eingegangene Zahlungen", purch: "Neue Umsätze", fees: "Zinsen und Entgelte", next: "Neuer Abrechnungssaldo", min: "Mindestbetrag", due: "Zahlbar bis", limit: "Verfügungsrahmen", avail: "Noch verfügbar", closing: "Abrechnungsstichtag", cols: ["Belegdatum", "Buchung", "Verwendung", "Betrag"], payRows: ["Zahlungseingang - Danke", "Einzug vom Girokonto"], feeRows: ["Jahresentgelt Karte", "Sollzinsen", "Mahnentgelt"] },
  pt: { title: ["Fatura do cartão de crédito"], prev: "Saldo da fatura anterior", pay: "Pagamentos recebidos", purch: "Novas compras", fees: "Juros e encargos", next: "Total da fatura", min: "Pagamento mínimo", due: "Data limite de pagamento", limit: "Limite de crédito", avail: "Crédito disponível", closing: "Data de fecho", cols: ["Data compra", "Data lanç.", "Estabelecimento", "Valor"], payRows: ["Pagamento recebido - obrigado", "Débito direto"], feeRows: ["Anuidade do cartão", "Juros", "Comissão por atraso"] },
  nl: { title: ["Creditcardoverzicht"], prev: "Saldo vorig overzicht", pay: "Ontvangen betalingen", purch: "Nieuwe aankopen", fees: "Rente en kosten", next: "Totaal te betalen", min: "Minimaal te betalen", due: "Uiterste betaaldatum", limit: "Kredietlimiet", avail: "Nog beschikbaar", closing: "Overzichtsdatum", cols: ["Koopdatum", "Verwerkt", "Omschrijving", "Bedrag"], payRows: ["Betaling ontvangen - dank u", "Incasso van betaalrekening"], feeRows: ["Jaarbijdrage kaart", "Rente", "Kosten te late betaling"] },
};
// Home-currency units per foreign unit (approximate; invented for the corpus).
const FX: Record<string, Record<string, number>> = {
  EUR: { USD: 0.92, GBP: 1.17, CHF: 1.04 }, GBP: { USD: 0.79, EUR: 0.86, CHF: 0.89 }, USD: { EUR: 1.08, GBP: 1.27, CHF: 1.12 },
  CHF: { EUR: 0.96, USD: 0.89, GBP: 1.1 }, KRW: { USD: 1372, EUR: 1480, GBP: 1750 },
};

/**
 * Card statement laid out as a billing summary: summary block on the left, payment-due block on the right (minimum payment, credit
 * limit, available credit: numbers that are NOT part of the truth), a table with transaction date, posting date, merchant and amount.
 * Charges are printed positive, payments negative (minus, trailing minus or parentheses), some purchases carry a foreign-currency
 * sub-line. Truth follows buildCard: account-signed (purchase and fee negative, payment positive; opening and closing = -owed).
 * The sub-line is not part of the description.
 */
export function buildHCard(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(HLOCALES[lang]);
  const V = HV[lang];
  const C = CARD[lang]!;
  const { exp } = loc;
  const u = unitBig(loc);
  const scale = exp === 0 ? 6 : 1;
  const month = prng.int(1, 11);
  const periodStart = `2026-${p2(month)}-01`;
  const periodEnd = addDays(periodStart, daysInMonth(2026, month) - 1);
  const fullFmt = loc.dates[0];
  const rowFmt: HDateFmt = ordinal % 2 === 1 ? loc.yearless[0] : fullFmt;
  const negStyle = (["lead", "trail", "paren"] as const)[ordinal % 3];
  const symOn = prng.chance(0.5);
  const n = prng.int(9, 13);
  const kinds: Array<"purchase" | "payment" | "fee"> = [];
  for (let i = 0; i < n; i++) kinds.push(i === 0 && prng.chance(0.7) ? "payment" : prng.chance(0.12) ? "fee" : "purchase");
  const dates = genDates(prng, periodStart, periodEnd, n);
  const rows = kinds.map((kind, i) => ({
    kind, date: dates[i], post: ((): string => { const p = addDays(dates[i], prng.int(0, 3)); return p > periodEnd ? periodEnd : p; })(),
    value: kind === "fee" ? genAmount(prng, exp, 0.1 * scale) : kind === "payment" ? genAmount(prng, exp, 2 * scale) : i === 1 ? Math.max(genAmount(prng, exp, scale), 1000 * u + 5 * u) : genAmount(prng, exp, scale),
    desc: kind === "purchase" ? prng.pick(V.out) : prng.pick(kind === "payment" ? C.payRows : C.feeRows), foreign: null as null | { cur: string; amount: number; rate: number },
  }));
  if (exp > 0 && !rows.some((r) => r.kind === "purchase" && r.value < u)) rows[n - 1] = { ...rows[n - 1], kind: "purchase", desc: prng.pick(V.out), value: prng.int(Math.max(1, u / 20), u - 1) };
  const rateTable = FX[loc.currency] ?? FX.EUR;
  const foreignCurrencies = Object.keys(rateTable);
  rows.forEach((row, i) => {
    if (row.kind !== "purchase" || row.value < u || i === n - 1 || !prng.chance(0.3)) return;
    const cur = prng.pick(foreignCurrencies);
    const rate = Math.round(rateTable[cur] * (exp === 0 ? 100 : 10_000) * (1 + prng.int(-150, 150) / 10_000));
    const amount = prng.int(500, 40_000);
    const charged = Math.round((amount * rate) / 10_000);
    if (charged < 1) return;
    row.value = charged;
    row.foreign = { cur, amount, rate };
  });
  const sum = (k: string) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.value, 0);
  const [purchases, payments, fees] = [sum("purchase"), sum("payment"), sum("fee")];
  const previous = prng.int(0, 4000 * u) + payments;
  const next = previous - payments + purchases + fees;
  const minDue = Math.min(next, Math.max(Math.round(next * 0.03), 25 * u));
  const limit = Math.ceil((next + prng.int(500 * u, 9000 * u)) / (500 * u)) * 500 * u;

  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const fnf = exp === 0 ? { th: ",", dec: "." } : loc.nf;
  const fmt = (v: number) => (symOn ? hmoney(v, loc, "symbol") : fmtNum(v, exp, loc.nf));
  const negText = (v: number) => (negStyle === "paren" ? `(${fmt(v)})` : negStyle === "trail" ? `${fmt(v)}-` : `-${fmt(v)}`);
  const institution = prng.pick(V.institutions);
  put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: { role: "furniture" } });
  put(prng, page, { text: prng.pick(C.title), x: 102, y: 168, font: 38, tag: { role: "furniture" } });
  put(prng, page, { text: `${V.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 223, tag: { role: "meta" } });
  put(prng, page, { text: `${V.period}${colon(lang)}${hdate(periodStart, fullFmt, lang)} - ${hdate(periodEnd, fullFmt, lang)}`, x: 105, y: 269, tag: { role: "meta" } });
  if (!symOn) put(prng, page, { text: `${V.currency}${colon(lang)}${loc.currency}`, right: 1549, y: 169, tag: { role: "meta" } });
  const summary: Array<[string, string, string, Tag["role"]]> = [
    [C.prev, fmt(previous), "o", "opening"], [C.pay, payments > 0 ? negText(payments) : fmt(0), "sy", "summary"], [C.purch, fmt(purchases), "sp", "summary"], [C.fees, fmt(fees), "sf", "summary"], [C.next, fmt(next), "c", "closing"],
  ];
  summary.forEach(([name, text, key, role], i) => {
    put(prng, page, { text: name, x: 105, y: 340 + i * PITCH, tag: labelTag });
    put(prng, page, { text, right: 800, y: 340 + i * PITCH, tag: { role, key, num: true } });
  });
  const info: Array<[string, string]> = [[C.min, fmt(minDue)], [C.due, hdate(addDays(periodEnd, 21), fullFmt, lang)], [C.limit, fmt(limit)], [C.avail, fmt(limit - next)], [C.closing, hdate(periodEnd, fullFmt, lang)]];
  info.forEach(([name, text], i) => {
    put(prng, page, { text: name, x: 860, y: 340 + i * PITCH, font: 30, tag: { role: "meta" } });
    put(prng, page, { text, right: 1549, y: 340 + i * PITCH, font: 30, tag: { role: "meta" } });
  });
  const hy = 340 + 5 * PITCH + 60;
  put(prng, page, { text: C.cols[0], x: 102, y: hy, tag: { role: "header" } });
  put(prng, page, { text: C.cols[1], x: 330, y: hy, tag: { role: "header" } });
  put(prng, page, { text: C.cols[2], x: 560, y: hy, tag: { role: "header" } });
  put(prng, page, { text: C.cols[3], right: 1549, y: hy, tag: { role: "header" } });
  const txs: H1Transaction[] = [];
  let y = hy + 52;
  rows.forEach((row, i) => {
    put(prng, page, { text: hdate(row.date, rowFmt, lang), x: 102, y, tag: { role: "date", row: i, table: true } });
    put(prng, page, { text: hdate(row.post, rowFmt, lang), x: 330, y, tag: { role: "pdate", row: i, table: true } });
    put(prng, page, { text: row.desc, x: 560, y, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: row.kind === "payment" ? negText(row.value) : fmt(row.value), right: 1549, y, tag: numTag("amount", `a${i}`, i) });
    if (row.foreign) {
      const sub = `${row.foreign.cur} ${fmtNum(row.foreign.amount, 2, fnf)} @ ${fmtNum(row.foreign.rate, exp === 0 ? 2 : 4, fnf)}`;
      put(prng, page, { text: sub, x: 584, y: y + 40, font: 26, tag: { role: "meta", row: i, table: true } });
      y += 34;
    }
    y += PITCH;
    txs.push({ date: row.date, postingDate: row.post, description: row.desc, amountMinor: row.kind === "payment" ? row.value : -row.value, balanceMinor: null, page: 1 });
  });
  eqs.push(["o", "sy", "sp", "sf", "c"]);
  for (const [kind, key] of [["purchase", "sp"], ["payment", "sy"], ["fee", "sf"]] as const) {
    const keys = rows.flatMap((r, i) => (r.kind === kind ? [`a${i}`] : []));
    if (keys.length > 0) eqs.push([key, ...keys]);
  }
  const truth: H1Truth = {
    docType: "card_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: -previous, closingMinor: -next, periodStart, periodEnd, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
