// BLIND-2 statement generators, international conventions.
//   c2-intl-lakh-drcr-trailing-minus   Indian lakh grouping (1,23,456.78), "Dr"/"Cr" suffix on AMOUNTS, overdrawn balances printed with a trailing minus
//   c2-intl-thai-buddhist-mobile       Thai, Buddhist-era years (2569 = 2026), narrow phone-export page with two lines per record
//   c2-intl-three-decimal-date-middle  KWD / BHD / TND (three decimals), columns [debit][credit][date][narrative][balance]: the date sits in the middle
//   c2-intl-yearless-year-boundary     period 15 Dec 2025 - 14 Jan 2026, row dates without a year, so the year must be inferred and rolls over
//   c2-intl-status-zero-decimal        CLP / XOF (no decimals), long month names ("3 de marzo de 2026"), a status column mixing booked and authorised rows
import { A4, PITCH, describeX, datesBetween, flowX, hdr2, numTag, p2, pickDesc, plain, rowTag, top2, addDays, SCALE0, monthEnd } from "./gen-blind2-common";
import { stmtLoc, type X2Lang } from "./gen-blind2-stmt-a";
import { XLAB, XLOCS, XP, numX, xdate, type XDateFmt, type XLang } from "./locale-blind2";
import { genAmount } from "./locale";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

// ---------------------------------------------------------------------------------------------------------------------
// 9. INR statement. Amounts carry "Dr" (money out) or "Cr" (money in) as a suffix and no sign; an overdrawn running balance is printed with a
// trailing minus ("12,345.00-"), a positive one plainly. Lakh grouping from 1,00,000. Truth: Dr = negative amount; balances signed.
const IN_OUT = ["Aarav Provision Store", "Metro Smart Card Recharge", "Chai Corner UPI 214", "Sundaram Hardware", "Meghdoot Mobile Recharge", "Lakshmi Dry Cleaners", "Indira Pet Clinic", "Highway 48 Fuel Point", "Ganga Talkies", "Fort Book Depot", "Konkan Fresh Fish", "Rent Transfer Bhandari"];
const IN_INN = ["Salary Tandon Textiles", "Refund Himalaya Tours", "FD interest credit", "Transfer from savings"];
export function buildLakhDrCr(prng: Prng, ordinal: number, family: string): Draft {
  const loc = XLOCS["en-IN"];
  const L = XLAB.en;
  const overdraft = ordinal % 2 === 1;
  const count = prng.int(8, 12);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const unit = 100 * 8;
  let amounts: number[] = [];
  let opening = 0;
  let balances: number[] = [];
  for (let attempt = 0; attempt < 60; attempt++) {
    const base = flowX(prng, 2, count);
    amounts = base.amounts.map((a) => a * 8);
    const idx = prng.int(0, count - 1);
    amounts[idx] = prng.chance(0.5) ? prng.int(10_000_000, 38_000_000) : -prng.int(10_000_000, 22_000_000);
    let run = 0;
    let low = Infinity;
    for (const a of amounts) { run += a; low = Math.min(low, run); }
    opening = overdraft ? prng.int(-300 * unit, -10 * unit) - low : -low + prng.int(200 * unit, 4000 * unit);
    let bal = opening;
    balances = amounts.map((a) => (bal += a));
    const lakh = amounts.some((a) => Math.abs(a) >= 10_000_000);
    if (lakh && opening !== 0 && (!overdraft || balances.some((b) => b < 0)) && balances.every((b) => b !== 0)) break;
  }
  const fmt: XDateFmt = ordinal % 2 === 0 ? "dMonY" : "dmy-";
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 330, 1290, 1549];
  const institution = prng.pick(["Tamarind Coast Co-operative Bank", "Vindhya Valley Savings Bank", "Kaveri Ridge Urban Bank"]);
  top2(prng, page, "en", L, { institution, title: "Account Ledger Extract", holder: prng.pick(["Rukmini Venkataraghavan", "Dhruv Anantharaman", "Padmaja Kulkarni-Sen"]), period: `${xdate(start, fmt, "en")} - ${xdate(end, fmt, "en")}`, currency: "INR" });
  const bal = (v: number) => (v < 0 ? `${numX(-v, loc)}-` : numX(v, loc));
  put(prng, page, { text: "Opening Bal.", x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: bal(opening), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, "Txn Date", 444, { x: DATE_X });
  hdr2(prng, page, "Narration", 444, { x: DESC_X });
  hdr2(prng, page, "Amount (Dr/Cr)", 444, { right: AMT });
  hdr2(prng, page, "Closing Bal.", 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  amounts.forEach((amount, i) => {
    const text = amount < 0 ? prng.pick(IN_OUT) : prng.pick(IN_INN);
    const lines = describeX(prng, "en", text, 1, AMT - 280 - DESC_X);
    put(prng, page, { text: xdate(dates[i], fmt, "en"), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((l, k) => put(prng, page, { text: l, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${numX(Math.abs(amount), loc)} ${amount < 0 ? "Dr" : "Cr"}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: bal(balances[i]), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: "Closing Bal.", x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: bal(balances[count - 1]), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  put(prng, page, { text: "Dr = debit, Cr = credit. A balance followed by - is overdrawn.", x: DATE_X, y: y + 2 * PITCH, font: 28, tag: plain("meta") });
  const truth: H1Truth = { docType: "bank_statement", currency: "INR", exponent: 2, institution, support: "clean", statement: { openingMinor: opening, closingMinor: balances[count - 1], periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: "en", truth, deviceCurrency: "INR", nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 10. Thai phone export: a narrow page (780 px wide). Each record is two lines: description and signed amount; below it the date (Buddhist
// era: "03/03/2569" or "3 มี.ค. 69") and the balance after the row. Truth dates are Gregorian ISO (2569 - 543 = 2026).
const TH = { title: "รายการเคลื่อนไหวบัญชี", holder: "ชื่อบัญชี", account: "เลขที่บัญชี", period: "ช่วงเวลา", currency: "สกุลเงิน", opening: "ยอดยกมา", closing: "ยอดคงเหลือสิ้นงวด", balance: "คงเหลือ" };
export function buildThaiMobile(prng: Prng, ordinal: number, family: string): Draft {
  const loc = XLOCS["th-TH"];
  const { exp } = loc;
  const count = prng.int(8, 12);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt: XDateFmt = ordinal % 2 === 0 ? "beNum" : "beMon";
  const page: DPage = { width: 780, height: 0, lines: [] };
  const [X0, R] = [40, 740];
  const institution = prng.pick(XP.th.banks);
  put(prng, page, { text: institution, x: X0, y: 50, font: 36, tag: { role: "furniture" } });
  put(prng, page, { text: TH.title, x: X0, y: 110, font: 34, tag: { role: "furniture" } });
  put(prng, page, { text: `${TH.holder}: ${prng.pick(XP.th.holders)}`, x: X0, y: 166, font: 28, tag: plain("meta") });
  put(prng, page, { text: `${TH.account}: ****${p2(prng.int(10, 99))}${p2(prng.int(10, 99))}`, x: X0, y: 204, font: 28, tag: plain("meta") });
  put(prng, page, { text: `${TH.period}: ${xdate(start, fmt, "th")} - ${xdate(end, fmt, "th")}`, x: X0, y: 242, font: 28, tag: plain("meta") });
  put(prng, page, { text: `${TH.currency}: THB`, x: X0, y: 280, font: 28, tag: plain("meta") });
  put(prng, page, { text: TH.opening, x: X0, y: 346, font: 30, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: R, y: 346, font: 30, tag: numTag("opening", "o") });
  let y = 420;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const text = pickDesc(prng, "th", amount);
    put(prng, page, { text, x: X0, y, tag: rowTag("desc", i) });
    put(prng, page, { text: `${amount < 0 ? "-" : "+"}${numX(Math.abs(amount), loc)}`, right: R, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: xdate(dates[i], fmt, "th"), x: X0, y: y + 46, font: 26, tag: rowTag("date", i) });
    put(prng, page, { text: TH.balance, x: 400, y: y + 46, font: 26, tag: { role: "label", row: i, table: true } });
    put(prng, page, { text: numX(flow.balances[i], loc), right: R, y: y + 46, font: 26, tag: numTag("balance", `b${i}`, i) });
    y += 108;
    txs.push({ date: dates[i], description: text, amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  put(prng, page, { text: TH.closing, x: X0, y, font: 30, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: R, y, font: 30, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  page.height = y + 220;
  const truth: H1Truth = { docType: "bank_statement", currency: "THB", exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: "th", truth, deviceCurrency: "THB", nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 11. Three-decimal dinar statements. Columns [debit][credit][date][narrative][balance]; debit and credit are positive numbers in their own
// columns, the date column sits between the amounts and the narrative.
const TD_LOCS = ["en-KW", "en-BH", "fr-TN", "en-KW", "en-BH", "fr-TN"];
export function buildThreeDecimal(prng: Prng, ordinal: number, family: string): Draft {
  const loc = XLOCS[TD_LOCS[ordinal % TD_LOCS.length]];
  const lang: XLang = loc.lang;
  const L = XLAB[lang as X2Lang];
  const { exp } = loc;
  const count = prng.int(8, 12);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const flow = flowX(prng, exp, count);
  const fmt: XDateFmt = lang === "en" ? "dMonY" : "dmy/";
  const [DEB, CRE, DATE_X, DESC_X, BAL] = [300, 560, 610, 845, 1549];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(lang === "en" ? ["Gulf Pearl Commercial Bank", "Dilmun Crest Bank", "Sandbar Islamic Finance"] : ["Banque des Oasis du Sud", "Caisse Médina Verte", "Banque Cap Bon"]);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(lang === "en" ? ["Yusuf Al-Hamdan Verma", "Salma Qureshi-Dunn", "Idris Bakhtiar"] : ["Hédi Ben Salem-Roux", "Nour Chaouachi", "Slim Mestiri"]), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.debit, 444, { right: DEB });
  hdr2(prng, page, L.credit, 444, { right: CRE });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), prng.chance(0.15) ? 2 : 1, BAL - 215 - DESC_X);
    put(prng, page, { text: numX(Math.abs(amount), loc), right: amount < 0 ? DEB : CRE, y, tag: numTag(amount < 0 ? "debit" : "credit", `a${i}`, i) });
    put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 12. Billing-cycle statement that crosses New Year: the period is printed with full years ("15.12.2025 - 14.01.2026") but the rows print only
// day and month. Truth dates carry the inferred year (2025 for December rows, 2026 for January rows).
const YB_DATE: Record<X2Lang, XDateFmt> = { fi: "dm.np", nb: "dm.", ro: "dm.", ru: "dm.", el: "dm/", en: "dMon", de: "dm.", fr: "dm/", es: "dm/" };
export function buildYearBoundary(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = stmtLoc(prng, lang);
  const L = XLAB[lang];
  const { exp } = loc;
  const day = prng.int(8, 24);
  const start = `2025-12-${p2(day)}`;
  const end = `2026-01-${p2(day - 1)}`;
  const decCount = prng.int(3, 5);
  const janCount = prng.int(3, 5);
  const dates = [...datesBetween(prng, decCount, start, "2025-12-31"), ...datesBetween(prng, janCount, "2026-01-01", end)];
  const count = dates.length;
  const flow = flowX(prng, exp, count);
  const fmt = YB_DATE[lang];
  const perFmt: XDateFmt = lang === "en" ? "dMonY" : "dmy.";
  const [DATE_X, DESC_X, AMT, BAL] = [105, 300, 1230, 1549];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, perFmt, lang)} - ${xdate(end, perFmt, lang)}`, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), prng.chance(0.15) ? 2 : 1, AMT - 215 - DESC_X);
    put(prng, page, { text: xdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${amount < 0 ? "-" : ""}${numX(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numX(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 13. Zero-decimal currency (CLP, XOF), long month names, and a STATUS column: "booked" rows carry the running balance, "authorised" rows (card
// holds) do not. Authorised rows are interleaved by date with the booked ones. Truth: authorised rows have `pending: true` and a null balance;
// opening/closing and the balance chain cover the booked rows only.
export function buildStatusColumn(prng: Prng, ordinal: number, family: string, langs: readonly X2Lang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = XLOCS[lang === "es" ? "es-CL" : "fr-SN"];
  const L = XLAB[lang];
  const { exp } = loc;
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const bookedCount = prng.int(6, 9);
  const pendingCount = prng.int(2, 4);
  const flow = flowX(prng, exp, bookedCount, { scale: SCALE0 });
  const bookedDates = datesBetween(prng, bookedCount, start, end);
  const pendDates = datesBetween(prng, pendingCount, addDays(end, -11), end);
  interface Row { date: string; amount: number; pending: boolean; balance: number | null; desc: string }
  const rows: Row[] = [
    ...flow.amounts.map((a, i): Row => ({ date: bookedDates[i], amount: a, pending: false, balance: flow.balances[i], desc: pickDesc(prng, lang, a) })),
    ...pendDates.map((d): Row => { const a = -genAmount(prng, exp, SCALE0); return { date: d, amount: a, pending: true, balance: null, desc: pickDesc(prng, lang, a) }; }),
  ].map((r, k) => ({ ...r, k })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : Number(a.pending) - Number(b.pending) || a.k - b.k));
  const fmt: XDateFmt = "dMonL";
  const [DATE_X, DESC_X, STAT_X, AMT, BAL] = [100, 500, 940, 1370, 1580];
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: `${xdate(start, fmt, lang)} - ${xdate(end, fmt, lang)}`, currency: loc.currency, right: 1580 });
  put(prng, page, { text: L.opening, x: DESC_X, y: 372, tag: plain("label") });
  put(prng, page, { text: numX(flow.opening, loc), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr2(prng, page, L.date, 444, { x: DATE_X });
  hdr2(prng, page, L.desc, 444, { x: DESC_X });
  hdr2(prng, page, L.status, 444, { x: STAT_X });
  hdr2(prng, page, L.amount, 444, { right: AMT });
  hdr2(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  let prev = "o";
  rows.forEach((r, i) => {
    const lines = describeX(prng, lang, r.desc, 1, STAT_X - 20 - DESC_X);
    put(prng, page, { text: xdate(r.date, fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: r.pending ? L.stAuth : L.stBooked, x: STAT_X, y, font: 28, tag: { role: "label", row: i, table: true } });
    put(prng, page, { text: `${r.amount < 0 ? "-" : ""}${numX(Math.abs(r.amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    if (!r.pending) {
      put(prng, page, { text: numX(r.balance!, loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
      eqs.push([`a${i}`, `b${i}`, prev]);
      prev = `b${i}`;
    }
    y += lines.length * PITCH;
    txs.push({ date: r.date, description: lines.join(" "), amountMinor: r.amount, balanceMinor: r.balance, page: 1, ...(r.pending ? { pending: true as const } : {}) });
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DESC_X, y, tag: plain("label") });
  put(prng, page, { text: numX(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", prev]);
  const truth: H1Truth = { docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean", statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs } };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
