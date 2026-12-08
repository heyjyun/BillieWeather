// BLIND bank statement generators. Truth conventions are those of the other splits: amounts in signed minor units (money out of the
// account is negative), `balanceMinor` is the running balance after the row when the page prints one for that row (otherwise null),
// opening + sum of amounts = closing, ISO dates. Layouts are new: amounts in the leftmost columns, paid-out/paid-in columns with a
// balance printed only on the last row of each day, DR/CR markers on the balance instead of the amounts, a passbook page with era-year
// dates, a multi-currency account with one section per currency, and a statement whose day/month order cannot be told from the page.
import { fmtNum } from "./locale";
import { A4 } from "./gen-statement";
import { FURN, PITCH, describe, genFlow, maskedAccount, monthBounds, monthDates, numTag, p2, plain, rowTag } from "./gen-blind-common";
import { BC, BLOCS, bdate, colon, numText, pickLoc, type BDateFmt, type BLang, type BLoc } from "./locale-blind";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

const HDR = 28;
interface TopLabels { holder: string; account: string; period: string; currency: string }
function topBlock(prng: Prng, page: DPage, lang: BLang, L: TopLabels, o: { institution: string; title: string; holder: string; period: string | null; currency: string | null; right?: number }) {
  put(prng, page, { text: o.institution, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: o.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.holder}${colon(lang)}${o.holder}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 269, tag: plain("meta") });
  if (o.period) put(prng, page, { text: `${L.period}${colon(lang)}${o.period}`, x: 105, y: 313, tag: plain("meta") });
  if (o.currency) put(prng, page, { text: `${L.currency}${colon(lang)}${o.currency}`, right: o.right ?? 1549, y: 223, tag: plain("meta") });
}
const hdr = (prng: Prng, page: DPage, text: string, y: number, at: { x?: number; right?: number }) => put(prng, page, { text, font: HDR, y, ...at, tag: plain("header") });

// ---------------------------------------------------------------------------------------------------------------------
// 1. Amounts in the leftmost columns: [amount][balance][date][description]. Signed amounts with a leading minus; opening and closing
// balance are printed under/over the table with their value in the leftmost column and their label in the description column.
interface AmtLeft extends TopLabels { title: string; amount: string; balance: string; date: string; desc: string; opening: string; closing: string }
const AL: Partial<Record<BLang, AmtLeft>> = {
  pl: { title: "Zestawienie operacji", amount: "Kwota", balance: "Saldo po operacji", date: "Data księg.", desc: "Tytuł operacji", opening: "Saldo na początek okresu", closing: "Saldo na koniec okresu", holder: "Posiadacz", account: "Rachunek", period: "Okres", currency: "Waluta" },
  sv: { title: "Kontohändelser", amount: "Belopp", balance: "Saldo efter", date: "Bokf.dag", desc: "Händelse", opening: "Ingående saldo", closing: "Utgående saldo", holder: "Kontoinnehavare", account: "Konto", period: "Period", currency: "Valuta" },
  cs: { title: "Přehled pohybů na účtu", amount: "Částka", balance: "Zůstatek po", date: "Zaúčtováno", desc: "Popis pohybu", opening: "Počáteční zůstatek", closing: "Konečný zůstatek", holder: "Majitel účtu", account: "Číslo účtu", period: "Období", currency: "Měna" },
  tr: { title: "Hesap Hareketleri", amount: "Tutar", balance: "İşlem Sonrası", date: "İşlem Günü", desc: "Açıklama", opening: "Devreden Bakiye", closing: "Dönem Sonu Bakiye", holder: "Hesap Sahibi", account: "Hesap No", period: "Dönem", currency: "Para Birimi" },
  da: { title: "Kontobevægelser", amount: "Beløb", balance: "Saldo efter", date: "Bogført", desc: "Tekst", opening: "Primo saldo", closing: "Ultimo saldo", holder: "Kontohaver", account: "Konto", period: "Periode", currency: "Valuta" },
  vi: { title: "Sao kê tài khoản", amount: "Số tiền", balance: "Số dư sau GD", date: "Ngày GD", desc: "Nội dung giao dịch", opening: "Số dư đầu kỳ", closing: "Số dư cuối kỳ", holder: "Chủ tài khoản", account: "Số tài khoản", period: "Kỳ sao kê", currency: "Loại tiền" },
};
const AL_DATE: Partial<Record<BLang, BDateFmt>> = { pl: "dmy.", sv: "iso", cs: "csY", tr: "dmy.", da: "dmy-", vi: "dmy/" };

export function buildAmountsLeft(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = AL[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const count = prng.int(8, 13);
  const month = prng.int(1, 11);
  const { start, end } = monthBounds(month);
  const dates = monthDates(prng, count, month);
  const flow = genFlow(prng, exp, loc.currency, count);
  const fmt = AL_DATE[lang]!;
  const printPeriod = prng.chance(0.85);
  const minus = prng.chance(0.2) ? "−" : "-";
  const plus = prng.chance(0.4);
  const page: DPage = { ...A4, lines: [] };
  const [AMT, BAL, DATE_X, DESC_X] = [370, 770, 850, 1110];
  const institution = prng.pick(C.banks);
  topBlock(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(C.holders), period: printPeriod ? `${bdate(start, fmt, lang)} - ${bdate(end, fmt, lang)}` : null, currency: loc.currency });
  put(prng, page, { text: numText(flow.opening, loc), right: AMT, y: 372, tag: numTag("opening", "o") });
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  hdr(prng, page, L.amount, 444, { right: AMT });
  hdr(prng, page, L.balance, 444, { right: BAL });
  hdr(prng, page, L.date, 444, { x: DATE_X });
  hdr(prng, page, L.desc, 444, { x: DESC_X });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describe(prng, lang, prng.pick(amount < 0 ? C.out : C.inn), prng.chance(0.2) ? 2 : 1, 1549 - DESC_X);
    const num = numText(Math.abs(amount), loc);
    put(prng, page, { text: amount < 0 ? `${minus}${num}` : plus ? `+${num}` : num, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numText(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    put(prng, page, { text: bdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push(i === 0 ? ["a0", "b0", "o"] : [`a${i}`, `b${i}`, `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: numText(flow.closing, loc), right: AMT, y, tag: numTag("closing", "c") });
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: printPeriod ? start : null, periodEnd: printPeriod ? end : null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Landscape table with separate paid-out / paid-in columns (a row never fills both), the date printed once per day on the first row
// of the day, and a balance printed only on the last row of each day. Truth: `balanceMinor` is non-null only on those rows. Brought-
// forward and closing balances sit in the balance column of their own rows, and a totals row sums each column.
interface PaidOutIn extends TopLabels { title: string; date: string; desc: string; out: string; inn: string; balance: string; opening: string; closing: string; totals: string }
const PO: Partial<Record<BLang, PaidOutIn>> = {
  en: { title: "Everyday Account Record", date: "Date", desc: "Transaction details", out: "Paid out", inn: "Paid in", balance: "End-of-day balance", opening: "Balance at period start", closing: "Balance at period end", totals: "Period totals", holder: "Account holder", account: "Account number", period: "Statement period", currency: "Currency" },
  fr: { title: "État de compte courant", date: "Date", desc: "Détail des opérations", out: "Sorties de fonds", inn: "Entrées de fonds", balance: "Solde de fin de jour", opening: "Solde d'ouverture", closing: "Solde de clôture", totals: "Totaux de la période", holder: "Titulaire", account: "Numéro de compte", period: "Période", currency: "Devise" },
  es: { title: "Estado de cuenta de cheques", date: "Fecha", desc: "Detalle del movimiento", out: "Retiros", inn: "Depósitos", balance: "Saldo al cierre del día", opening: "Saldo al inicio del periodo", closing: "Saldo al fin del periodo", totals: "Totales del periodo", holder: "Titular", account: "Número de cuenta", period: "Periodo", currency: "Moneda" },
  pt: { title: "Extrato da conta corrente", date: "Data", desc: "Histórico", out: "Saídas", inn: "Entradas", balance: "Saldo do dia", opening: "Saldo transportado", closing: "Saldo final do período", totals: "Totais do período", holder: "Titular", account: "Conta", period: "Período", currency: "Moeda" },
  it: { title: "Estratto delle operazioni", date: "Data", desc: "Dettaglio operazione", out: "Uscite", inn: "Entrate", balance: "Saldo di giornata", opening: "Saldo a inizio periodo", closing: "Saldo a fine periodo", totals: "Totali del periodo", holder: "Intestatario", account: "Rapporto n.", period: "Periodo", currency: "Valuta" },
  nl: { title: "Rekeninguittreksel", date: "Datum", desc: "Omschrijving mutatie", out: "Afgeschreven", inn: "Bijgeschreven", balance: "Saldo einde dag", opening: "Saldo begin periode", closing: "Saldo einde periode", totals: "Totalen periode", holder: "Rekeninghouder", account: "Rekeningnummer", period: "Periode", currency: "Valuta" },
};
const PO_LOC: Partial<Record<BLang, string[]>> = { en: ["en-AU", "en-GB"], fr: ["fr-CA"], es: ["es-MX"], pt: ["pt-BR"], it: ["it-IT"], nl: ["nl-NL"] };
const LAND = { width: 2338, height: 1654 };

export function buildPaidOutIn(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = BLOCS[lang].find((l) => l.id === prng.pick(PO_LOC[lang]!)) ?? BLOCS[lang][0];
  const L = PO[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const month = prng.int(1, 11);
  const { start, end } = monthBounds(month);
  const dayCount = prng.int(5, 7);
  const days = [...new Set(Array.from({ length: dayCount }, () => prng.int(1, 28)))].sort((a, b) => a - b);
  const perDay = days.map(() => (prng.chance(0.5) ? 1 : prng.int(2, 3)));
  const count = perDay.reduce((s, n) => s + n, 0);
  const flow = genFlow(prng, exp, loc.currency, count);
  const yearless = prng.chance(0.5);
  const fmt: BDateFmt = yearless ? "dMon" : "dMonY";
  const perFmt: BDateFmt = "dMonY";
  const page: DPage = { ...LAND, lines: [] };
  const [DATE_X, DESC_X, OUT, INN, BAL] = [110, 400, 1520, 1790, 2230];
  const institution = prng.pick(C.banks);
  topBlock(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(C.holders), period: `${bdate(start, perFmt, lang)} - ${bdate(end, perFmt, lang)}`, currency: loc.currency, right: 2230 });
  hdr(prng, page, L.date, 392, { x: DATE_X });
  hdr(prng, page, L.desc, 392, { x: DESC_X });
  hdr(prng, page, L.out, 392, { right: OUT });
  hdr(prng, page, L.inn, 392, { right: INN });
  hdr(prng, page, L.balance, 392, { right: BAL });
  let y = 444;
  put(prng, page, { text: L.opening, x: DESC_X, y, tag: plain("label") });
  put(prng, page, { text: numText(flow.opening, loc), right: BAL, y, tag: numTag("opening", "o") });
  y += PITCH;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const outKeys: string[] = [];
  const inKeys: string[] = [];
  let i = 0;
  let prevKey = "o";
  days.forEach((day, d) => {
    const iso = `2026-${p2(month)}-${p2(day)}`;
    const dayKeys: string[] = [];
    for (let k = 0; k < perDay[d]; k++, i++) {
      const amount = flow.amounts[i];
      const lines = describe(prng, lang, prng.pick(amount < 0 ? C.out : C.inn), 1, OUT - 340 - DESC_X);
      if (k === 0) put(prng, page, { text: bdate(iso, fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
      lines.forEach((text, n) => put(prng, page, { text, x: DESC_X, y: y + n * PITCH, tag: rowTag("desc", i) }));
      put(prng, page, { text: numText(Math.abs(amount), loc), right: amount < 0 ? OUT : INN, y, tag: numTag(amount < 0 ? "debit" : "credit", `a${i}`, i) });
      (amount < 0 ? outKeys : inKeys).push(`a${i}`);
      dayKeys.push(`a${i}`);
      const last = k === perDay[d] - 1;
      if (last) put(prng, page, { text: numText(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${d}`, i) });
      txs.push({ date: iso, description: lines.join(" "), amountMinor: amount, balanceMinor: last ? flow.balances[i] : null, page: 1 });
      y += lines.length * PITCH;
    }
    eqs.push([`b${d}`, prevKey, ...dayKeys]);
    prevKey = `b${d}`;
  });
  y += 14;
  put(prng, page, { text: L.totals, x: DESC_X, y, tag: plain("label") });
  const sum = (keys: string[]) => keys.reduce((s, k) => s + Math.abs(flow.amounts[Number(k.slice(1))]), 0);
  put(prng, page, { text: numText(sum(outKeys), loc), right: OUT, y, tag: numTag("summary", "to") });
  put(prng, page, { text: numText(sum(inKeys), loc), right: INN, y, tag: numTag("summary", "ti") });
  if (outKeys.length > 0) eqs.push(["to", ...outKeys]);
  if (inKeys.length > 0) eqs.push(["ti", ...inKeys]);
  y += PITCH + 14;
  put(prng, page, { text: L.closing, x: DESC_X, y, tag: plain("label") });
  put(prng, page, { text: numText(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", prevKey]);
  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: start, periodEnd: end, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Amount column signed with a minus, but the BALANCE (and the opening / closing balance) carries a debit/credit marker as a suffix:
// "1.234,56 DR" is an overdrawn balance. A legend line on the page says which marker is which. Truth: DR-type marker = negative balance.
interface DrCr extends TopLabels { title: string; date: string; desc: string; amount: string; balance: string; opening: string; closing: string; markers: [string, string]; legend: string }
const DC: Partial<Record<BLang, DrCr>> = {
  en: { title: "Everyday Account Activity", date: "Processed", desc: "Transaction", amount: "Amount", balance: "Balance (CR/DR)", opening: "Balance forward", closing: "Balance at end", markers: ["DR", "CR"], legend: "DR = account overdrawn, CR = account in funds", holder: "Account holder", account: "Account", period: "Period", currency: "Currency" },
  tr: { title: "Vadesiz Hesap Ekstresi", date: "Tarih", desc: "İşlem", amount: "Tutar", balance: "Bakiye (B/A)", opening: "Önceki Bakiye", closing: "Güncel Bakiye", markers: ["(B)", "(A)"], legend: "(B) = borç bakiye, (A) = alacak bakiye", holder: "Müşteri", account: "Hesap", period: "Dönem", currency: "Para Birimi" },
  pl: { title: "Historia rachunku bieżącego", date: "Data operacji", desc: "Opis operacji", amount: "Kwota", balance: "Saldo (Wn/Ma)", opening: "Saldo przeniesione", closing: "Saldo końcowe", markers: ["Wn", "Ma"], legend: "Wn = saldo debetowe (na minusie), Ma = saldo dodatnie", holder: "Posiadacz", account: "Rachunek", period: "Okres", currency: "Waluta" },
  cs: { title: "Výpis z běžného účtu", date: "Datum", desc: "Popis", amount: "Částka", balance: "Zůstatek (MD/D)", opening: "Přenesený zůstatek", closing: "Zůstatek na konci", markers: ["MD", "D"], legend: "MD = debetní zůstatek (přečerpáno), D = kladný zůstatek", holder: "Majitel", account: "Účet", period: "Období", currency: "Měna" },
};
const DC_DATE: Partial<Record<BLang, BDateFmt>> = { en: "dMonY", tr: "dmy.", pl: "dmy.", cs: "csY" };
export function buildBalanceDrCr(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = DC[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const count = prng.int(8, 12);
  const month = prng.int(1, 11);
  const { start, end } = monthBounds(month);
  const dates = monthDates(prng, count, month);
  let flow = genFlow(prng, exp, loc.currency, count, true);
  while (flow.balances.some((b) => b === 0) || flow.opening === 0) flow = genFlow(prng, exp, loc.currency, count, true);
  const fmt = DC_DATE[lang]!;
  const printPeriod = prng.chance(0.8);
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 380, 1190, 1549];
  const institution = prng.pick(C.banks);
  topBlock(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(C.holders), period: printPeriod ? `${bdate(start, fmt, lang)} - ${bdate(end, fmt, lang)}` : null, currency: loc.currency });
  const bal = (v: number) => `${numText(Math.abs(v), loc)} ${L.markers[v < 0 ? 0 : 1]}`;
  put(prng, page, { text: L.opening, x: DATE_X, y: 372, tag: plain("label") });
  put(prng, page, { text: bal(flow.opening), right: BAL, y: 372, tag: numTag("opening", "o") });
  hdr(prng, page, L.date, 444, { x: DATE_X });
  hdr(prng, page, L.desc, 444, { x: DESC_X });
  hdr(prng, page, L.amount, 444, { right: AMT });
  hdr(prng, page, L.balance, 444, { right: BAL });
  let y = 496;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describe(prng, lang, prng.pick(amount < 0 ? C.out : C.inn), prng.chance(0.15) ? 2 : 1, AMT - 230 - DESC_X);
    put(prng, page, { text: bdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${amount < 0 ? "-" : ""}${numText(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: bal(flow.balances[i]), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push(i === 0 ? ["a0", "b0", "o"] : [`a${i}`, `b${i}`, `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: bal(flow.closing), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  put(prng, page, { text: L.legend, x: DATE_X, y: y + 2 * PITCH, font: 28, tag: plain("meta") });
  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: printPeriod ? start : null, periodEnd: printPeriod ? end : null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 4. Savings passbook page: a narrow page, dates in era years (Japanese Reiwa "R8.03.05", Taiwanese Minguo "115/03/05"), two-digit years
// ("26.03.05", "05 Mar 26"), short descriptions, a carried-forward balance line instead of a dated opening row, no closing line and no
// period. Printer-style "*" fill in front of the paid-out / paid-in amounts in some documents. Taiwanese amounts are printed in whole
// dollars (ISO 4217 exponent 2): the truth minor units are the printed number x 100.
interface Passbook { date: string; desc: string; out: string; inn: string; balance: string; carry: string; unit: string; outs: string[]; inns: string[]; holder: string; title: string }
const PB: Partial<Record<BLang, Passbook>> = {
  ja: { title: "普通預金通帳", date: "年月日", desc: "摘要", out: "お引出し", inn: "お預入れ", balance: "現在高", carry: "繰越", unit: "（単位：円）", outs: ["ATM出金", "カード払", "公共料金", "家賃", "振込出金", "手数料"], inns: ["給与", "振込入金", "利息", "年金"], holder: "口座名義" },
  "zh-Hant": { title: "活期儲蓄存摺", date: "日期", desc: "摘要", out: "提款額", inn: "存款額", balance: "結餘額", carry: "承前頁", unit: "（單位：新臺幣元）", outs: ["ATM提款", "轉帳支出", "水電費", "房租", "手續費"], inns: ["薪資", "轉帳存入", "利息", "退款"], holder: "戶名" },
  ko: { title: "보통예금 통장", date: "일자", desc: "적요", out: "찾으신금액", inn: "맡기신금액", balance: "거래후잔액", carry: "이월", unit: "(단위: 원)", outs: ["ATM출금", "체크카드", "공과금", "월세이체", "수수료"], inns: ["급여", "이체입금", "이자", "환급"], holder: "예금주" },
  en: { title: "Easy Saver Passbook", date: "Date", desc: "Details", out: "Payments out", inn: "Payments in", balance: "Balance", carry: "BROUGHT FWD", unit: "All amounts in GBP", outs: ["CASH POINT", "DIRECT DEBIT", "STANDING ORD", "CARD PURCH", "CHEQUE", "BANK FEE"], inns: ["WAGES", "TRANSFER IN", "INTEREST", "REFUND"], holder: "Account holder" },
};
const PB_DATE: Partial<Record<BLang, BDateFmt>> = { ja: "reiwa", "zh-Hant": "minguo", ko: "yymmdd-", en: "ddMONyy" };
export function buildPassbook(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc: BLoc = lang === "en" ? BLOCS.en[1] : BLOCS[lang][0];
  const L = PB[lang]!;
  const C = BC[lang];
  const wholeDollars = loc.currency === "TWD";
  const mult = wholeDollars ? 100 : 1;
  const count = prng.int(10, 15);
  const month = prng.int(1, 8);
  const span = 85;
  const offsets = Array.from({ length: count }, () => prng.int(0, span)).sort((a, b) => a - b);
  const dates = offsets.map((o) => new Date(Date.UTC(2026, month - 1, 1 + o)).toISOString().slice(0, 10));
  const flow = genFlow(prng, wholeDollars ? 0 : loc.exp, loc.currency, count);
  const fill = prng.chance(0.5);
  const fmt = PB_DATE[lang]!;
  const page: DPage = { width: 1100, height: 1700, lines: [] };
  const [DATE_X, DESC_X, OUT, INN, BAL] = [50, 260, 690, 890, 1050];
  const f = 30;
  const institution = prng.pick(C.banks);
  const cell = (v: number) => {
    const text = fmtNum(Math.abs(v), wholeDollars ? 0 : loc.exp, loc.nf);
    return fill ? text.padStart(10, "*") : text;
  };
  put(prng, page, { text: institution, x: 60, y: 60, font: 38, tag: FURN });
  put(prng, page, { text: L.title, x: 60, y: 130, font: 34, tag: FURN });
  put(prng, page, { text: `${L.holder}${colon(lang)}${prng.pick(C.holders)}`, x: 60, y: 190, font: f, tag: plain("meta") });
  put(prng, page, { text: L.unit, right: 1050, y: 190, font: 26, tag: plain("meta") });
  const hy = 270;
  for (const [text, at] of [[L.date, { x: DATE_X }], [L.desc, { x: DESC_X }], [L.out, { right: OUT }], [L.inn, { right: INN }], [L.balance, { right: BAL }]] as const) put(prng, page, { text, font: 24, y: hy, ...at, tag: plain("header") });
  let y = 330;
  const pitch = 42;
  put(prng, page, { text: L.carry, x: DESC_X, y, font: f, tag: plain("label") });
  put(prng, page, { text: fmtNum(flow.opening, wholeDollars ? 0 : loc.exp, loc.nf), right: BAL, y, font: f, tag: numTag("opening", "o") });
  y += pitch;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const desc = prng.pick(amount < 0 ? L.outs : L.inns);
    put(prng, page, { text: bdate(dates[i], fmt, lang), x: DATE_X, y, font: f, tag: rowTag("date", i) });
    put(prng, page, { text: desc, x: DESC_X, y, font: f, tag: rowTag("desc", i) });
    put(prng, page, { text: cell(amount), right: amount < 0 ? OUT : INN, y, font: f, tag: numTag(amount < 0 ? "debit" : "credit", `a${i}`, i) });
    put(prng, page, { text: fmtNum(flow.balances[i], wholeDollars ? 0 : loc.exp, loc.nf), right: BAL, y, font: f, tag: numTag("balance", `b${i}`, i) });
    y += pitch;
    txs.push({ date: dates[i], description: desc, amountMinor: amount * mult, balanceMinor: flow.balances[i] * mult, page: 1 });
    eqs.push(i === 0 ? ["a0", "b0", "o"] : [`a${i}`, `b${i}`, `b${i - 1}`]);
  });
  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: loc.exp, institution, support: "clean",
    statement: { openingMinor: flow.opening * mult, closingMinor: null, periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 5. Multi-currency account: one section per currency (2-3 of EUR / USD / GBP / CHF, all two-decimal), each with its own opening,
// movements, running balance and closing. The page prints no single document currency: truth.currency is null, `currencyOptions` lists
// the sections' currencies, `statement.sections` holds each section's opening/closing and every transaction carries its `currency`.
// `statement.openingMinor` / `closingMinor` are null (there is no single balance). Dates ascend within each section.
interface Multi extends TopLabels { title: string; sect: string; date: string; desc: string; amount: string; balance: string; opening: string; closing: string }
const MC: Partial<Record<BLang, Multi>> = {
  en: { title: "Multi-currency Account Report", sect: "{c} sub-account", date: "Value", desc: "Details", amount: "Movement", balance: "Balance", opening: "Start {c}", closing: "End {c}", holder: "Account holder", account: "Account", period: "Period", currency: "Currency" },
  de: { title: "Mehrwährungskonto Übersicht", sect: "Unterkonto {c}", date: "Wert", desc: "Vorgang", amount: "Umsatz", balance: "Saldo", opening: "Beginn {c}", closing: "Ende {c}", holder: "Inhaber", account: "Konto", period: "Zeitraum", currency: "Währung" },
  fr: { title: "Compte multidevise relevé", sect: "Sous-compte {c}", date: "Valeur", desc: "Opération", amount: "Mouvement", balance: "Solde", opening: "Début {c}", closing: "Fin {c}", holder: "Titulaire", account: "Compte", period: "Période", currency: "Devise" },
  nl: { title: "Meervoudig valutarekening", sect: "Subrekening {c}", date: "Waarde", desc: "Specificatie", amount: "Mutatie", balance: "Saldo", opening: "Begin {c}", closing: "Eind {c}", holder: "Houder", account: "Rekening", period: "Periode", currency: "Valuta" },
  sv: { title: "Flervalutakonto kontoutdrag", sect: "Delkonto {c}", date: "Valör", desc: "Händelse", amount: "Förändring", balance: "Saldo", opening: "Start {c}", closing: "Slut {c}", holder: "Innehavare", account: "Konto", period: "Period", currency: "Valuta" },
  it: { title: "Conto multivaluta estratto", sect: "Sottoconto {c}", date: "Valuta", desc: "Operazione", amount: "Variazione", balance: "Saldo", opening: "Apertura {c}", closing: "Chiusura {c}", holder: "Titolare", account: "Rapporto", period: "Periodo", currency: "Divisa" },
};
const MC_DATE: Partial<Record<BLang, BDateFmt>> = { en: "dMon", de: "dDotMon", fr: "dm/", nl: "dMon", sv: "iso", it: "dm/" };
export function buildMultiCurrency(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = BLOCS[lang][0];
  const L = MC[lang]!;
  const C = BC[lang];
  const sectionCount = prng.int(2, 3);
  const currencies = prng.shuffle(["EUR", "USD", "GBP", "CHF"]).slice(0, sectionCount);
  const month = prng.int(1, 11);
  const { start, end } = monthBounds(month);
  const fmt = MC_DATE[lang]!;
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 330, 1250, 1549];
  const institution = prng.pick(C.banks);
  topBlock(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(C.holders), period: `${bdate(start, "dMonY", lang)} - ${bdate(end, "dMonY", lang)}`, currency: null });
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  const sections: NonNullable<NonNullable<H1Truth["statement"]>["sections"]> = [];
  let y = 372;
  currencies.forEach((cur, s) => {
    const rows = prng.int(3, sectionCount === 3 ? 4 : 6);
    const dates = monthDates(prng, rows, month);
    const flow = genFlow(prng, 2, cur, rows);
    put(prng, page, { text: L.sect.replace("{c}", cur), x: DATE_X, y, font: 36, tag: plain("label") });
    y += 52;
    hdr(prng, page, L.date, y, { x: DATE_X });
    hdr(prng, page, L.desc, y, { x: DESC_X });
    hdr(prng, page, L.amount, y, { right: AMT });
    hdr(prng, page, L.balance, y, { right: BAL });
    y += 42;
    put(prng, page, { text: L.opening.replace("{c}", cur), x: DESC_X, y, tag: plain("label") });
    put(prng, page, { text: numText(flow.opening, loc), right: BAL, y, tag: numTag("opening", `o${s}`) });
    y += PITCH;
    flow.amounts.forEach((amount, i) => {
      const lines = describe(prng, lang, prng.pick(amount < 0 ? C.out : C.inn), 1, AMT - 230 - DESC_X);
      put(prng, page, { text: bdate(dates[i], fmt, lang), x: DATE_X, y, tag: rowTag("date", txs.length) });
      lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", txs.length) }));
      put(prng, page, { text: `${amount < 0 ? "-" : ""}${numText(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${s}_${i}`, txs.length) });
      put(prng, page, { text: numText(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${s}_${i}`, txs.length) });
      y += lines.length * PITCH;
      txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1, currency: cur });
      eqs.push(i === 0 ? [`a${s}_0`, `b${s}_0`, `o${s}`] : [`a${s}_${i}`, `b${s}_${i}`, `b${s}_${i - 1}`]);
    });
    put(prng, page, { text: L.closing.replace("{c}", cur), x: DESC_X, y, tag: plain("label") });
    put(prng, page, { text: numText(flow.closing, loc), right: BAL, y, tag: numTag("closing", `c${s}`) });
    eqs.push([`c${s}`, `b${s}_${rows - 1}`]);
    sections.push({ currency: cur, exponent: 2, openingMinor: flow.opening, closingMinor: flow.closing });
    y += PITCH + 56;
  });
  const truth: H1Truth = {
    docType: "bank_statement", currency: null, currencyOptions: [...currencies], exponent: 2, institution, support: "clean",
    statement: { openingMinor: null, closingMinor: null, periodStart: start, periodEnd: end, transactions: txs, sections },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: currencies[0], nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 8. AMBIGUOUS BY CONSTRUCTION. Every date on the page is "NN/NN/2026" with BOTH numbers between 1 and 12, the second number is the
// same on every row and the first ascends, so rows are in chronological order under both the day-first and the month-first reading.
// No period, no textual month, no other date appears. The truth holds the generator's reading (even ordinals: day first, odd: month
// first); `alternativeTransactionDates` holds the other. Currency is printed as an ISO code, so only the date order is open.
interface DOrder extends TopLabels { title: string; date: string; desc: string; amount: string; balance: string; opening: string; closing: string }
const DO: Partial<Record<BLang, DOrder>> = {
  en: { title: "Account Transactions", date: "Date", desc: "Narrative", amount: "Amount", balance: "Balance", opening: "Balance brought down", closing: "Balance carried down", holder: "Name", account: "Account no.", period: "", currency: "Currency" },
  es: { title: "Movimientos de la cuenta", date: "Fecha", desc: "Concepto", amount: "Importe", balance: "Saldo", opening: "Saldo anterior al primer movimiento", closing: "Saldo tras el último movimiento", holder: "Nombre", account: "N.º de cuenta", period: "", currency: "Moneda" },
  fr: { title: "Mouvements du compte", date: "Date", desc: "Libellé", amount: "Montant", balance: "Solde", opening: "Solde avant mouvements", closing: "Solde après mouvements", holder: "Nom", account: "N° de compte", period: "", currency: "Devise" },
  pt: { title: "Lançamentos da conta", date: "Data", desc: "Descrição", amount: "Valor", balance: "Saldo", opening: "Saldo antes dos lançamentos", closing: "Saldo após os lançamentos", holder: "Nome", account: "N.º da conta", period: "", currency: "Moeda" },
  it: { title: "Movimenti del conto", date: "Data", desc: "Descrizione", amount: "Importo", balance: "Saldo", opening: "Saldo prima dei movimenti", closing: "Saldo dopo i movimenti", holder: "Nome", account: "Conto n.", period: "", currency: "Valuta" },
};
export function buildDateOrderAmbiguous(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = DO[lang]!;
  const C = BC[lang];
  const dayFirst = ordinal % 2 === 0;
  const count = prng.int(7, 11);
  const second = prng.int(1, 8);
  let firsts = Array.from({ length: count }, () => prng.int(1, 12)).sort((a, b) => a - b);
  while (firsts.every((a) => a === second)) firsts = Array.from({ length: count }, () => prng.int(1, 12)).sort((a, b) => a - b);
  const iso = (a: number, b: number) => (dayFirst ? `2026-${p2(b)}-${p2(a)}` : `2026-${p2(a)}-${p2(b)}`);
  const altIso = (a: number, b: number) => (dayFirst ? `2026-${p2(a)}-${p2(b)}` : `2026-${p2(b)}-${p2(a)}`);
  const dates = firsts.map((a) => iso(a, second));
  const alt = firsts.map((a) => altIso(a, second));
  const flow = genFlow(prng, loc.exp, loc.currency, count);
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 360, 1190, 1549];
  const institution = prng.pick(C.banks);
  topBlock(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(C.holders), period: null, currency: loc.currency });
  put(prng, page, { text: L.opening, x: DATE_X, y: 330, tag: plain("label") });
  put(prng, page, { text: numText(flow.opening, loc), right: BAL, y: 330, tag: numTag("opening", "o") });
  hdr(prng, page, L.date, 410, { x: DATE_X });
  hdr(prng, page, L.desc, 410, { x: DESC_X });
  hdr(prng, page, L.amount, 410, { right: AMT });
  hdr(prng, page, L.balance, 410, { right: BAL });
  let y = 462;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  flow.amounts.forEach((amount, i) => {
    const lines = describe(prng, lang, prng.pick(amount < 0 ? C.out : C.inn), prng.chance(0.15) ? 2 : 1, AMT - 230 - DESC_X);
    put(prng, page, { text: `${p2(firsts[i])}/${p2(second)}/2026`, x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${amount < 0 ? "-" : ""}${numText(Math.abs(amount), loc)}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: numText(flow.balances[i], loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: flow.balances[i], page: 1 });
    eqs.push(i === 0 ? ["a0", "b0", "o"] : [`a${i}`, `b${i}`, `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: numText(flow.closing, loc), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = {
    docType: "bank_statement", currency: loc.currency, exponent: loc.exp, institution, support: "ambiguous",
    inherentlyAmbiguous: true, ambiguity: ["dateOrder"], alternativeTransactionDates: alt,
    statement: { openingMinor: flow.opening, closingMinor: flow.closing, periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
