// BLIND-2 statement generators, part B.
//   c2-stmt-booking-value-rows       every record has a second, smaller row with the BOOKED date under the transaction date
//   c2-stmt-carried-forward-pages    multi-page; each page repeats the header, ends with a "carried forward" row (page debit / credit totals and balance) and the next starts with "brought forward"
//   c2-stmt-newest-first-cheque-no   newest transaction first, balance after each row, a numeric cheque-number column left of the narrative
//   c2-stmt-indented-fee-rows        a fee row indented under its parent transaction, with no date of its own and its own running balance
import { A4, PITCH, describeX, datesBetween, flowX, hdr2, monthEnd, numTag, p2, pickDesc, plain, rowTag, top2, addDays } from "./gen-blind2-common";
import { stmtLoc, type X2Lang } from "./gen-blind2-stmt-a";
import { XLAB, XP, numX, xdate, type XDateFmt } from "./locale-blind2";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

const DATE_FMT: Record<X2Lang, XDateFmt> = { fi: "dmy.np", nb: "dmy.", ro: "dmy.", ru: "dmy.", el: "dmy/", en: "dMonY", de: "dmy.", fr: "dmy/", es: "dmy/" };
const money = (amount: number, num: string) => `${amount < 0 ? "-" : ""}${num}`;

// ---------------------------------------------------------------------------------------------------------------------
// 5. Two rows per record. Row 1: [transaction date][description][amount][balance]. Row 2 (smaller, under the description): "Booked <date>".
// Truth: `date` = the transaction date, `postingDate` = the booked date (same day or up to 3 days later, so some cross a month end).
export function buildBookingRows(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const count = prng.int(7, 11);
  const month = prng.int(1, 10);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const posted = dates.map((d, i) => addDays(d, i % 3 === 2 ? prng.int(1, 3) : prng.int(0, 3)));
  const flow = flowX(prng, exp, count);
  const fmt = DATE_FMT[lang];
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 350, 1230, 1549];
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 500;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), prng.chance(0.15) ? 2 : 1, AMT - 215 - DESC_X);
    put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: money(amount, numX(Math.abs(amount), loc)), right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    put(prng, page, { text: `${L.booked} ${xdate(posted[i], fmt, lang)}`, x: DESC_X + 24, y: y - 6, font: 26, tag: rowTag("pdate", i) });
    y += 44;
    txs.push({ date: dates[i], postingDate: posted[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += 10;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 6. Multi-page statement, columns [date][description][debit][credit][balance] (debit and credit printed as positive numbers). Every page
// repeats the institution, title, "page n/N" and the column headers. A non-final page ends with a "carried forward" row (page debit total,
// page credit total, balance) and the next page starts with a "brought forward" row repeating that balance. The carried/brought rows are not
// transactions. Truth `page` is the page a row is on; opening is printed on page 1, closing on the last page.
export function buildCarriedForward(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const pageCount = prng.int(2, 3);
  const perPage = Array.from({ length: pageCount }, (_, p) => (p === pageCount - 1 ? prng.int(4, 7) : prng.int(7, 10)));
  const count = perPage.reduce((s, n) => s + n, 0);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt = DATE_FMT[lang];
  const [DATE_X, DESC_X, DEB, CRE, BAL] = [105, 340, 1060, 1300, 1549];
  const institution = prng.pick(XP[lang].banks);
  const holder = prng.pick(XP[lang].holders);
  const pages: DPage[] = [];
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  let i = 0;
  let prev = "o";
  for (let p = 0; p < pageCount; p++) {
    const page: DPage = { ...A4, lines: [] };
    pages.push(page);
    put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: { role: "furniture" } });
    put(prng, page, { text: `${L.page} ${p + 1}/${pageCount}`, right: 1549, y: 88, tag: { role: "furniture" } });
    put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: { role: "furniture" } });
    let hy = 260;
    if (p === 0) {
      top2(prng, page, lang, L, { institution: "", title: "", holder, period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
      page.lines = page.lines.filter((l) => l.text !== "");
      put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
      put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
      hy = 444;
    }
    hdr2(prng, page, L.date, hy, { x: DATE_X });
    hdr2(prng, page, L.desc, hy, { x: DESC_X });
    hdr2(prng, page, L.debit, hy, { right: DEB });
    hdr2(prng, page, L.credit, hy, { right: CRE });
    hdr2(prng, page, L.balance, hy, { right: BAL });
    let y = hy + 52;
    if (p > 0) {
      put(prng, page, { text: L.bring, x: DESC_X, y, tag: plain("label") });
      put(prng, page, { text: numX(flow.balances[i - 1], loc), right: BAL, y, tag: numTag("summary", `f${p}`) });
      eqs.push([`f${p}`, `k${p - 1}`]);
      prev = `f${p}`;
      y += PITCH;
    }
    const debitKeys: string[] = [];
    const creditKeys: string[] = [];
    let td = 0;
    let tc = 0;
    for (let k = 0; k < perPage[p]; k++, i++) {
      const amount = flow.amounts[i];
      const lines = describeX(prng, lang, pickDesc(prng, lang, amount), 1, DEB - 215 - DESC_X);
      put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
      lines.forEach((text, n) => put(prng, page, { text, x: DESC_X, y: y + n * PITCH, tag: rowTag("desc", i) }));
      put(prng, page, { text: numX(Math.abs(amount), loc), right: amount < 0 ? DEB : CRE, y, tag: numTag(amount < 0 ? "debit" : "credit", `a${i}`, i) });
      put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
      (amount < 0 ? debitKeys : creditKeys).push(`a${i}`);
      if (amount < 0) td -= amount; else tc += amount;
      y += lines.length * PITCH;
      txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: p + 1 });
      eqs.push([`a${i}`, `b${i}`, prev]);
      prev = `b${i}`;
    }
    y += 14;
    if (p < pageCount - 1) {
      put(prng, page, { text: L.carry, x: DESC_X, y, tag: plain("label") });
      put(prng, page, { text: numX(td, loc), right: DEB, y, tag: numTag("summary", `td${p}`) });
      put(prng, page, { text: numX(tc, loc), right: CRE, y, tag: numTag("summary", `tc${p}`) });
      put(prng, page, { text: numX(flow.balances[i - 1], loc), right: BAL, y, tag: numTag("summary", `k${p}`) });
      eqs.push([`k${p}`, prev]);
      if (debitKeys.length > 0) eqs.push([`td${p}`, ...debitKeys]);
      if (creditKeys.length > 0) eqs.push([`tc${p}`, ...creditKeys]);
    } else {
      put(prng, page, { text: L.closing, x: DESC_X, y, tag: plain("label") });
      put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
      eqs.push(["c", prev]);
    }
  }
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages, eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 7. Reverse-chronological: the newest row is first, the oldest last; the closing balance is printed on top and the opening balance at the
// bottom. The running balance is the balance AFTER each row, so it chains upwards (balance of a row = balance of the row below + its amount).
// A right-aligned cheque / reference number column sits left of the narrative on about half of the rows. Truth transactions are in PRINTED
// order (dates descending); the cheque numbers are not part of the truth and are not amounts.
export function buildNewestFirst(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const count = prng.int(8, 12);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const asc = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt = DATE_FMT[lang];
  const [DATE_X, CHQ, DESC_X, AMT, BAL] = [105, 490, 540, 1240, 1549];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.closing, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y: 372, tag: numTag("closing", "c") });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.chq, 444, { right: CHQ });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  for (let j = 0; j < count; j++) {
    const i = count - 1 - j;
    const amount = flow.amounts[i];
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), 1, AMT - 215 - DESC_X);
    put(prng, page, { text: xdate(asc[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", j) });
    if (amount < 0 && prng.chance(0.65)) put(prng, page, { text: String(prng.int(1000, 399999)), right: CHQ, y, tag: { role: "meta", row: j, table: true } });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", j) }));
    put(prng, page, { text: money(amount, numX(Math.abs(amount), loc)), right: AMT, y, tag: numTag("amount", `a${j}`, j) });
    put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${j}`, j) });
    y += lines.length * PITCH;
    txs.push({ date: asc[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push([`a${j}`, `b${j}`, j === count - 1 ? "o" : `b${j + 1}`]);
  }
  eqs.push(["c", "b0"]);
  y += PITCH;
  put(prng, page, { text: L.opening, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y, tag: numTag("opening", "o") });
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 8. Fee rows: some outgoing transfers are followed by an INDENTED fee row (description only slightly indented, no date cell, own amount and
// own running balance). Truth: the fee row is a transaction of its own, dated like its parent, `parentIndex` = the parent's index.
export function buildIndentedFees(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const unit = 10 ** exp;
  const parents = prng.int(6, 9);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, parents, start, end);
  const base = flowX(prng, exp, parents);
  const feeAfter = base.amounts.map((a, i) => a < 0 && (i % 3 === 1 || prng.chance(0.25)));
  if (!feeAfter.some(Boolean)) feeAfter[base.amounts.findIndex((a) => a < 0)] = true;
  interface Row { date: string; amount: number; desc: string; parent: number | null }
  const rows: Row[] = [];
  base.amounts.forEach((amount, i) => {
    rows.push({ date: dates[i], amount, desc: pickDesc(prng, lang, amount), parent: null });
    if (feeAfter[i]) rows.push({ date: dates[i], amount: -prng.int(Math.round(1.5 * unit), 25 * unit), desc: prng.pick(L.fees), parent: rows.length - 1 });
  });
  let run = base.opening;
  const balances = rows.map((r) => (run += r.amount));
  const fmt = DATE_FMT[lang];
  const [DATE_X, DESC_X, AMT, BAL] = [105, 360, 1230, 1549];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(base.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  rows.forEach((r, i) => {
    const indent = r.parent !== null ? 44 : 0;
    const lines = r.parent !== null ? [r.desc] : describeX(prng, lang, r.desc, prng.chance(0.12) ? 2 : 1, AMT - 215 - DESC_X);
    if (r.parent === null) put(prng, page, { text: xdate(r.date, fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X + indent, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: money(r.amount, numX(Math.abs(r.amount), loc)), right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numX(balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: r.date, description: lines.join(" "), amountMinor: r.amount, balanceMinor: balances[i], page: 1, ...(r.parent !== null ? { parentIndex: r.parent } : {}) });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numX(balances[rows.length - 1], loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${rows.length - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: base.opening, closingMinor: balances[rows.length - 1], periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
