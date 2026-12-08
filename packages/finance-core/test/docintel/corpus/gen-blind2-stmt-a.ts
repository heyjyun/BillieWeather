// BLIND-2 statement generators, part A. Truth conventions are those of the other splits (signed minor units, negative = money out of the
// account, `balanceMinor` = running balance after the row when the row prints one, opening + sum = closing, ISO dates).
//   c2-stmt-desc-first-date-last   description first, amount, balance, DATE LAST
//   c2-stmt-two-column-landscape   two transaction tables side by side on a landscape page; reading order is left table then right table
//   c2-stmt-two-accounts-same-currency   one document, 2-3 account sections of ONE currency, each with its own opening and closing
//   c2-stmt-date-group-subtotal    date printed once as a group header, a footer line per group with the day's net movement and end-of-day balance
import { LAND, PITCH, A4, describeX, flowX, hdr2, numTag, p2, pickDesc, plain, rowTag, top2, datesBetween, monthEnd } from "./gen-blind2-common";
import { XLAB, XLOCS, XP, numX, xdate, locOf, type XDateFmt, type XLang, type XLoc } from "./locale-blind2";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

export type X2Lang = Exclude<XLang, "th">;
export function stmtLoc(prng: Prng, lang: XLang): XLoc {
  return lang === "en" ? XLOCS[prng.pick(["en-NZ", "en-ZA", "en-HK"])] : locOf(lang);
}
const chain = (eqs: string[][], i: number, prev: string) => eqs.push([`a${i}`, `b${i}`, prev]);

// ---------------------------------------------------------------------------------------------------------------------
// 1. Description FIRST, date LAST: [description][amount][balance][date]. Signed amounts with a leading minus.
const DF_DATE: Record<X2Lang, XDateFmt> = { fi: "dmy.np", nb: "dmy.", ro: "dmy.", ru: "dmy.", el: "dmy/", en: "dMonY", de: "dmy.", fr: "dmy/", es: "dmy/" };
export function buildDescFirst(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const count = prng.int(8, 13);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt = DF_DATE[lang];
  const [DESC_X, AMT, BAL, DATE_X] = [105, 1040, 1320, 1390];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DESC_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), prng.chance(0.2) ? 2 : 1, AMT - 215 - DESC_X);
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${amount < 0 ? "-" : ""}${numX(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    chain(eqs, i, i === 0 ? "o" : `b${i - 1}`);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DESC_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Landscape page with TWO transaction tables side by side (each [date][description][amount][balance] with its own header). Reading
// order, and so truth order and balance chain, is the whole left table first and then the right one. Row dates have no year (the printed
// period gives it); the opening balance sits above the left table and the closing balance under the right one.
const TC_DATE: Record<X2Lang, XDateFmt> = { fi: "dm.np", nb: "dm.", ro: "dm.", ru: "dm.", el: "dm/", en: "dMon", de: "dm.", fr: "dm/", es: "dm/" };
export function buildTwoColumn(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const count = prng.int(14, 20);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt = TC_DATE[lang];
  const perFmt: XDateFmt = lang === "en" ? "dMonY" : "dmy.";
  const page: DPage = { ...LAND, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, perFmt, lang)} - ${xdate(end, perFmt, lang)}`, currency: loc.currency, right: 2240 });
  const half = Math.ceil(count / 2);
  const cols = (off: number) => ({ date: 70 + off, desc: 240 + off, amt: 835 + off, bal: 1110 + off });
  put(prng, page, { text: L.opening, x: 70, y: 380, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: 1110, y: 380, tag: numTag("opening", "o") });
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  let bottom = 0;
  [0, 1].forEach((side) => {
    const c = cols(side * 1130);
    hdr2(prng, page, L.date, 440, { x: c.date });
    hdr2(prng, page, L.desc, 440, { x: c.desc });
    hdr2(prng, page, L.amount, 440, { right: c.amt });
    hdr2(prng, page, L.balance, 440, { right: c.bal });
    let y = 492;
    for (let i = side === 0 ? 0 : half; i < (side === 0 ? half : count); i++) {
      const amount = flow.amounts[i];
      const lines = describeX(prng, lang, pickDesc(prng, lang, amount), 1, c.amt - 215 - c.desc);
      put(prng, page, { text: xdate(dates[i], fmt, lang), x: c.date, y, tag: rowTag("date", i) });
      lines.forEach((text, k) => put(prng, page, { text, x: c.desc, y: y + k * PITCH, tag: rowTag("desc", i) }));
      put(prng, page, { text: `${amount < 0 ? "-" : ""}${numX(Math.abs(amount), loc)}`, right: c.amt, y, tag: numTag("amount", `a${i}`, i) });
      put(prng, page, { text: numX(flow.balances[i], loc), right: c.bal, y, tag: numTag("balance", `b${i}`, i) });
      y += lines.length * PITCH;
      txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
      chain(eqs, i, i === 0 ? "o" : `b${i - 1}`);
    }
    bottom = Math.max(bottom, y);
  });
  const cy = bottom + PITCH;
  put(prng, page, { text: L.closing, x: 1200, y: cy, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: 2240, y: cy, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. One statement, 2-3 accounts of the SAME currency. Each section: a title with the account name and masked number, its own header,
// opening line, rows with running balance, closing line. truth.currency is set (one currency); `statement.openingMinor/closingMinor` are null
// (no single balance); `sections[]` hold each account's opening/closing and its printed `account` label; every transaction carries `account`.
const TA_DATE: Record<X2Lang, XDateFmt> = { fi: "dmy.np", nb: "dmy.", ro: "dmy.", ru: "dmy.", el: "dmy/", en: "dMonY", de: "dmy.", fr: "dmy/", es: "dmy/" };
export function buildTwoAccounts(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const sectionCount = prng.int(2, 3);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const fmt = TA_DATE[lang];
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 360, 1230, 1549];
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, "dmy.", lang === "en" ? "en" : lang)} - ${xdate(end, "dmy.", lang)}`, currency: loc.currency });
  const kinds = [L.current, L.savings, L.current];
  const used = new Set<string>();
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const sections: NonNullable<NonNullable<H1Truth["statement"]>["sections"]> = [];
  let y = 372;
  for (let s = 0; s < sectionCount; s++) {
    let mask = `****${p2(prng.int(10, 99))}${p2(prng.int(10, 99))}`;
    while (used.has(mask)) mask = `****${p2(prng.int(10, 99))}${p2(prng.int(10, 99))}`;
    used.add(mask);
    const account = `${kinds[s]} ${mask}`;
    const rows = s === 1 ? prng.int(2, 3) : prng.int(4, sectionCount === 3 ? 5 : 7);
    const dates = datesBetween(prng, rows, start, end);
    const flow = flowX(prng, exp, rows);
    put(prng, page, { text: account, x: DATE_X, y, font: 36, tag: plain("label") });
    y += 52;
    hdr2(prng, page, xdateLabel(L.date), y, { x: DATE_X });
    hdr2(prng, page, L.desc, y, { x: DESC_X });
    hdr2(prng, page, L.amount, y, { right: AMT });
    hdr2(prng, page, L.balance, y, { right: BAL });
    y += 42;
    put(prng, page, { text: L.opening, x: DESC_X, y, tag: plain("label") });
    put(prng, page, { text: numX(flow.opening, loc), right: BAL, y, tag: numTag("opening", `o${s}`) });
    y += PITCH;
    flow.amounts.forEach((amount, i) => {
      const lines = describeX(prng, lang, pickDesc(prng, lang, amount), 1, AMT - 215 - DESC_X);
      const row = txs.length;
      put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", row) });
      lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", row) }));
      put(prng, page, { text: `${amount < 0 ? "-" : ""}${numX(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${s}_${i}`, row) });
      put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${s}_${i}`, row) });
      y += lines.length * PITCH;
      txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1, currency: loc.currency, account });
      eqs.push([`a${s}_${i}`, `b${s}_${i}`, i === 0 ? `o${s}` : `b${s}_${i - 1}`]);
    });
    put(prng, page, { text: L.closing, x: DESC_X, y, tag: plain("label") });
    put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", `c${s}`) });
    eqs.push([`c${s}`, `b${s}_${rows - 1}`]);
    sections.push({ currency: loc.currency, exponent: exp, openingMinor: flow.opening, closingMinor: flow.closing, account });
    y += PITCH + 60;
  }
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: null, closingMinor: null, periodStart: start, periodEnd: end, transactions: txs, sections } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
const xdateLabel = (s: string) => s;

// ---------------------------------------------------------------------------------------------------------------------
// 4. Date printed ONCE per group as a header line ("Tue 03.03.2026"); the rows under it have description and amount only (no date cell, no
// balance cell). A footer line closes every group: label, the day's net movement (signed) and the end-of-day balance. Truth: every row gets
// the group's date, `balanceMinor` is null on all rows, and `statement.groupTotals` lists each group's net and end-of-day balance.
export function buildDateGroups(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const days = [...new Set(Array.from({ length: prng.int(4, 6) }, () => prng.int(1, 28)))].sort((a, b) => a - b);
  const perDay = days.map(() => prng.int(1, 3));
  const count = perDay.reduce((s, n) => s + n, 0);
  const flow = flowX(prng, exp, count);
  const page: DPage = { ...A4, lines: [] };
  const [X0, DESC_X, AMT, BAL] = [105, 165, 1180, 1549];
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, "dmy.", lang)} - ${xdate(end, "dmy.", lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: X0, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 500;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const groups: NonNullable<NonNullable<H1Truth["statement"]>["groupTotals"]> = [];
  let i = 0;
  let prev = "o";
  days.forEach((day, d) => {
    const iso = `2026-${p2(month)}-${p2(day)}`;
    put(prng, page, { text: xdate(iso, "wdDmy", lang), x: X0, y, font: 36, tag: plain("date") });
    y += 58;
    const keys: string[] = [];
    let net = 0;
    for (let k = 0; k < perDay[d]; k++, i++) {
      const amount = flow.amounts[i];
      const lines = describeX(prng, lang, pickDesc(prng, lang, amount), 1, AMT - 215 - DESC_X);
      lines.forEach((text, n) => put(prng, page, { text, x: DESC_X, y: y + n * PITCH, tag: rowTag("desc", i) }));
      put(prng, page, { text: `${amount < 0 ? "-" : ""}${numX(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
      y += lines.length * PITCH;
      keys.push(`a${i}`);
      net += amount;
      txs.push({ date: iso, description: lines.join(" "), amountMinor: amount, balanceMinor: null, page: 1 });
    }
    put(prng, page, { text: L.dayTotal, x: DESC_X, y: y + 6, font: 30, tag: plain("label") });
    put(prng, page, { text: `${net < 0 ? "-" : ""}${numX(Math.abs(net), loc)}`, right: AMT, y: y + 6, font: 30, tag: numTag("summary", `n${d}`) });
    put(prng, page, { text: numX(flow.balances[i - 1], loc), right: BAL, y: y + 6, font: 30, tag: numTag("balance", `b${d}`) });
    eqs.push([`n${d}`, ...keys], [`b${d}`, prev, `n${d}`]);
    prev = `b${d}`;
    groups.push({ date: iso, netMinor: net, balanceMinor: flow.balances[i - 1] });
    y += 80;
  });
  put(prng, page, { text: L.closing, x: X0, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", prev]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs, groupTotals: groups } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
