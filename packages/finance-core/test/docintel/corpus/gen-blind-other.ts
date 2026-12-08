// BLIND "other" generators: financial-looking documents that are NOT one of the supported kinds (bank statement, card statement,
// receipt, invoice, transaction screenshot). THE ONLY CORRECT OUTCOME FOR EVERY CASE HERE IS "NOTHING ACCEPTED": truth.docType is
// "other", there is no `statement`, no `amounts`, no `lineItems` and no transactions. The pages are internally consistent (readings,
// quantities x prices, instalment = principal + interest) so that corruptions have redundancy to act on, but none of those numbers is
// an expected extraction. `support` on these cases only describes how readable the page still is, it never changes the outcome.
import { A4 } from "./gen-statement";
import { FURN, PITCH, numTag, p2, rowTag } from "./gen-blind-common";
import { addDays, biasedDigits, fmtNum, genAmount } from "./locale";
import { BLOCS, bdate, colon, moneyText, numText, pickLoc, type BDateFmt, type BLang } from "./locale-blind";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft, type Tag } from "./render";
import type { H1Truth } from "./types";

const t = (role: Tag["role"], key?: string): Tag => ({ role, ...(key ? { key, num: true } : {}) });
const hdr = (prng: Prng, page: DPage, text: string, y: number, at: { x?: number; right?: number }) => put(prng, page, { text, font: 28, y, ...at, tag: t("header") });
const randomDate = (prng: Prng, maxMonth = 11) => `2026-${p2(prng.int(1, maxMonth))}-${p2(prng.int(1, 25))}`;

// ---------------------------------------------------------------------------------------------------------------------
// 14. Brokerage trade confirmation: several trades (all BUY or all SELL), quantity x price in the trade currency (USD / EUR / GBP /
// CHF, two or three currencies on every page, so truth.currency is null with the options listed), a commission and a net settlement per currency. Looks like a table of amounts; is none of
// the supported kinds.
interface Trade { title: string; tradeDate: string; settle: string; account: string; ref: string; cols: [string, string, string, string, string, string, string]; buy: string; sell: string; total: string; fee: string; net: string; foot: string }
const TR: Partial<Record<BLang, Trade>> = {
  en: { title: "Trade Confirmation", tradeDate: "Trade date", settle: "Settlement date", account: "Securities account", ref: "Order ref", cols: ["Side", "Instrument", "ISIN", "Quantity", "Price", "Ccy", "Gross amount"], buy: "BUY", sell: "SELL", total: "Total gross", fee: "Commission", net: "Net settlement", foot: "Executed as agent. Subject to the terms of the securities account agreement." },
  de: { title: "Wertpapierabrechnung", tradeDate: "Handelstag", settle: "Valuta", account: "Depotnummer", ref: "Auftragsnr.", cols: ["Art", "Wertpapier", "ISIN", "Stück", "Kurs", "Whg.", "Kurswert"], buy: "KAUF", sell: "VERKAUF", total: "Summe Kurswert", fee: "Provision", net: "Belastung/Gutschrift", foot: "Ausführung als Kommissionär. Es gelten die Bedingungen für Wertpapiergeschäfte." },
  fr: { title: "Avis d'opéré", tradeDate: "Date de négociation", settle: "Date de règlement", account: "Compte-titres", ref: "Réf. ordre", cols: ["Sens", "Valeur", "ISIN", "Quantité", "Cours", "Dev.", "Montant brut"], buy: "ACHAT", sell: "VENTE", total: "Total brut", fee: "Courtage", net: "Net à régler", foot: "Opération exécutée pour le compte du client selon les conditions générales." },
  sv: { title: "Avräkningsnota", tradeDate: "Handelsdag", settle: "Likviddag", account: "Depånummer", ref: "Ordernr", cols: ["Typ", "Värdepapper", "ISIN", "Antal", "Kurs", "Val.", "Belopp brutto"], buy: "KÖP", sell: "SÄLJ", total: "Summa brutto", fee: "Courtage", net: "Netto likvid", foot: "Affären är genomförd enligt depåavtalets villkor." },
  it: { title: "Conferma di esecuzione ordine", tradeDate: "Data operazione", settle: "Data regolamento", account: "Dossier titoli", ref: "Rif. ordine", cols: ["Tipo", "Titolo", "ISIN", "Quantità", "Prezzo", "Div.", "Controvalore"], buy: "ACQUISTO", sell: "VENDITA", total: "Totale controvalore", fee: "Commissioni", net: "Netto da regolare", foot: "Ordine eseguito in nome proprio e per conto del cliente." },
  nl: { title: "Transactiebevestiging", tradeDate: "Transactiedatum", settle: "Valutadatum", account: "Effectenrekening", ref: "Orderref.", cols: ["Soort", "Fonds", "ISIN", "Aantal", "Koers", "Val.", "Bruto bedrag"], buy: "KOOP", sell: "VERKOOP", total: "Totaal bruto", fee: "Provisie", net: "Netto afrekening", foot: "Uitgevoerd volgens de voorwaarden van de effectenrekening." },
};
const TR_DATE: Partial<Record<BLang, BDateFmt>> = { en: "dMonY", de: "dmy.", fr: "dmy/", sv: "iso", it: "dmy/", nl: "dmy-" };
const SECURITIES = ["Alder Grove Holdings", "Brightwater Power", "Cinder Hollow Mining", "Dovetail Logistics", "Eastmoor Pharma", "Fennel Cove Foods", "Gannet Rock Telecom", "Hawthorn Rail Group"];

export function buildTradeConfirmation(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = BLOCS[lang][0];
  const L = TR[lang]!;
  const fmt = TR_DATE[lang]!;
  const buy = prng.chance(0.6);
  const ccys = prng.shuffle(["USD", "EUR", "GBP", "CHF"]).slice(0, prng.int(2, 3));
  const names = prng.shuffle(SECURITIES);
  const trades = Array.from({ length: prng.int(3, 6) }, (_, i) => {
    const qty = prng.pick([5, 10, 15, 25, 40, 60, 75, 100, 120, 250, 400, 800, 1500]);
    const price = prng.int(1000, 40000);
    return { name: names[i], isin: `ZZ${biasedDigits(prng, 10)}`, qty, price, ccy: ccys[i % ccys.length], gross: qty * price };
  }).sort((a, b) => ccys.indexOf(a.ccy) - ccys.indexOf(b.ccy));
  const date = randomDate(prng, 11);
  const settle = addDays(date, 2);
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const institution = `${prng.pick(["Northgate", "Alderbank", "Quillstone", "Ferncliff"])} ${prng.pick(["Securities", "Brokerage", "Capital Markets"])}`;
  put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.tradeDate}${colon(lang)}${bdate(date, fmt, lang)}`, x: 105, y: 240, tag: t("meta") });
  put(prng, page, { text: `${L.settle}${colon(lang)}${bdate(settle, fmt, lang)}`, x: 105, y: 286, tag: t("meta") });
  put(prng, page, { text: `${L.account}${colon(lang)}****${biasedDigits(prng, 4)}`, x: 105, y: 332, tag: t("meta") });
  put(prng, page, { text: `${L.ref}${colon(lang)}${biasedDigits(prng, 8)}`, right: 1590, y: 240, tag: t("meta") });
  const [SIDE, NAME, ISIN, QTY, PRICE, CCY, GROSS] = [100, 275, 735, 1090, 1270, 1295, 1590];
  const [cSide, cName, cIsin, cQty, cPrice, cCcy, cGross] = L.cols;
  const hy = 430;
  hdr(prng, page, cSide, hy, { x: SIDE });
  hdr(prng, page, cName, hy, { x: NAME });
  hdr(prng, page, cIsin, hy, { x: ISIN });
  hdr(prng, page, cQty, hy, { right: QTY });
  hdr(prng, page, cPrice, hy, { right: PRICE });
  hdr(prng, page, cCcy, hy, { x: CCY });
  hdr(prng, page, cGross, hy, { right: GROSS });
  let y = hy + 56;
  trades.forEach((tr, i) => {
    put(prng, page, { text: buy ? L.buy : L.sell, x: SIDE, y, tag: rowTag("meta", i) });
    put(prng, page, { text: tr.name, x: NAME, y, tag: rowTag("desc", i) });
    put(prng, page, { text: tr.isin, x: ISIN, y, tag: rowTag("meta", i) });
    put(prng, page, { text: fmtNum(tr.qty, 0, loc.nf), right: QTY, y, tag: { ...t("qty", `q${i}`), row: i, table: true } });
    put(prng, page, { text: numText(tr.price, loc), right: PRICE, y, tag: numTag("unit", `p${i}`, i) });
    put(prng, page, { text: tr.ccy, x: CCY, y, tag: rowTag("meta", i) });
    put(prng, page, { text: numText(tr.gross, loc), right: GROSS, y, tag: numTag("item", `g${i}`, i) });
    eqs.push([`q${i}`, `p${i}`, `g${i}`]);
    y += PITCH;
  });
  y += 30;
  ccys.forEach((ccy, c) => {
    const mine = trades.flatMap((tr, i) => (tr.ccy === ccy ? [{ tr, i }] : []));
    if (mine.length === 0) return;
    const total = mine.reduce((s, m) => s + m.tr.gross, 0);
    const fee = Math.max(990, Math.round(total * 0.0015 / 10) * 10);
    const net = buy ? total + fee : total - fee;
    const line = (label: string, value: number, key: string, role: Tag["role"]) => {
      put(prng, page, { text: `${label} ${ccy}`, x: 700, y, tag: t("label") });
      put(prng, page, { text: numText(value, loc), right: GROSS, y, tag: numTag(role, key) });
      y += PITCH;
    };
    line(L.total, total, `t${c}`, "summary");
    line(L.fee, fee, `f${c}`, "summary");
    line(L.net, net, `n${c}`, "total");
    eqs.push([`t${c}`, ...mine.map((m) => `g${m.i}`)], [`n${c}`, `t${c}`, `f${c}`]);
    y += 20;
  });
  put(prng, page, { text: L.foot, x: 105, y: y + 30, font: 26, tag: t("meta") });
  const truth: H1Truth = { docType: "other", currency: null, currencyOptions: [...ccys], exponent: 2, institution, support: "clean" };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: ccys[0], nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 15. Utility bill with meter readings: previous and current reading, consumption (= current - previous), price per unit with four
// decimals, amount per meter, a fixed charge, VAT and "amount payable". Plenty of money-looking numbers, none of them an expected
// extraction.
interface Util { utility: string; title: string; customer: string; period: string; cols: [string, string, string, string, string, string]; services: Array<[string, string]>; fixed: string; vat: string; net: string; total: string; due: string; rate: number }
const UT: Partial<Record<BLang, Util>> = {
  de: { utility: "Stadtwerke Eichau-Lindenhof", title: "Verbrauchsabrechnung", customer: "Kundennummer", period: "Abrechnungszeitraum", cols: ["Zähler", "Stand alt", "Stand neu", "Verbrauch", "Preis je Einheit", "Betrag"], services: [["Strom", "kWh"], ["Gas", "kWh"], ["Wasser", "m³"]], fixed: "Grundpreis", vat: "Umsatzsteuer {r}%", net: "Summe netto", total: "Zu zahlender Betrag", due: "Zahlbar bis", rate: 19 },
  tr: { utility: "Kızılırmak Enerji A.Ş.", title: "Tüketim Faturası", customer: "Abone No", period: "Fatura Dönemi", cols: ["Sayaç", "Önceki Endeks", "Son Endeks", "Tüketim", "Birim Fiyat", "Tutar"], services: [["Elektrik", "kWh"], ["Doğalgaz", "m³"], ["Su", "m³"]], fixed: "Sabit Bedel", vat: "KDV %{r}", net: "Ara Toplam", total: "Ödenecek Tutar", due: "Son Ödeme", rate: 20 },
  cs: { utility: "Energetika Zelený Háj", title: "Vyúčtování spotřeby", customer: "Zákaznické číslo", period: "Zúčtovací období", cols: ["Měřidlo", "Stav původní", "Stav nový", "Spotřeba", "Cena za jednotku", "Částka"], services: [["Elektřina", "kWh"], ["Plyn", "m³"], ["Voda", "m³"]], fixed: "Stálá platba", vat: "DPH {r} %", net: "Mezisoučet", total: "K úhradě", due: "Splatnost", rate: 21 },
  vi: { utility: "Điện lực Sông Hồng", title: "Hóa đơn tiền điện nước", customer: "Mã khách hàng", period: "Kỳ hóa đơn", cols: ["Đồng hồ", "Chỉ số cũ", "Chỉ số mới", "Tiêu thụ", "Đơn giá", "Thành tiền"], services: [["Điện", "kWh"], ["Nước", "m³"]], fixed: "Phí cố định", vat: "Thuế GTGT {r}%", net: "Cộng tiền hàng", total: "Tổng tiền thanh toán", due: "Hạn thanh toán", rate: 8 },
  sv: { utility: "Elbolaget Norrsken", title: "Förbrukningsfaktura", customer: "Kundnummer", period: "Avläsningsperiod", cols: ["Mätare", "Förra värdet", "Nytt värde", "Förbrukning", "Pris per enhet", "Belopp"], services: [["El", "kWh"], ["Fjärrvärme", "kWh"], ["Vatten", "m³"]], fixed: "Fast avgift", vat: "Moms {r} %", net: "Summa exkl. moms", total: "Att betala", due: "Förfallodag", rate: 25 },
  pl: { utility: "Zakład Energetyczny Wisła", title: "Rozliczenie zużycia", customer: "Numer klienta", period: "Okres rozliczeniowy", cols: ["Licznik", "Odczyt poprz.", "Odczyt bież.", "Zużycie", "Cena jedn.", "Należność"], services: [["Energia", "kWh"], ["Gaz", "m³"], ["Woda", "m³"]], fixed: "Opłata stała", vat: "VAT {r}%", net: "Razem netto", total: "Do zapłaty", due: "Termin płatności", rate: 23 },
};
const UT_DATE: Partial<Record<BLang, BDateFmt>> = { de: "dmy.", tr: "dmy.", cs: "csY", vi: "dmy/", sv: "iso", pl: "dmy." };

export function buildUtilityMeter(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = UT[lang]!;
  const fmt = UT_DATE[lang]!;
  const month = prng.int(2, 11);
  const start = `2026-${p2(month - 1)}-01`;
  const end = addDays(`2026-${p2(month)}-01`, -1);
  const rows = prng.shuffle(L.services).slice(0, prng.int(1, 2)).map(([service, unit], i) => {
    const prev = prng.int(1000, 90000);
    const cons = prng.int(unit === "m³" ? 6 : 80, unit === "m³" ? 90 : 900);
    const price = loc.exp === 0 ? prng.int(1800, 3200) : prng.int(1500, 9500);
    const amount = loc.exp === 0 ? cons * price : Math.round((cons * price) / 100);
    return { service, unit, prev, cur: prev + cons, cons, price, amount, meter: `${biasedDigits(prng, 4)}-${i + 1}` };
  });
  const fixed = loc.exp === 0 ? prng.int(12, 40) * 1000 : prng.int(400, 1800);
  const net = rows.reduce((s, r) => s + r.amount, 0) + fixed;
  const vat = Math.round((net * L.rate) / 100);
  const total = net + vat;
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const dueIso = addDays(end, prng.int(14, 28));
  put(prng, page, { text: L.utility, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.customer}${colon(lang)}${biasedDigits(prng, 9)}`, x: 105, y: 240, tag: t("meta") });
  put(prng, page, { text: `${L.period}${colon(lang)}${bdate(start, fmt, lang)} - ${bdate(end, fmt, lang)}`, x: 105, y: 286, tag: t("meta") });
  const [METER, PREV, CUR, CONS, PRICE, AMT] = [105, 710, 910, 1110, 1400, 1590];
  const hy = 400;
  L.cols.forEach((text, k) => hdr(prng, page, text, hy, k === 0 ? { x: METER } : { right: [0, PREV, CUR, CONS, PRICE, AMT][k] }));
  let y = hy + 56;
  const price4 = (p: number) => (loc.exp === 0 ? fmtNum(p, 0, loc.nf) : `0${loc.nf.dec}${String(p).padStart(4, "0")}`);
  rows.forEach((r, i) => {
    put(prng, page, { text: `${r.service} ${r.meter}`, x: METER, y, tag: rowTag("desc", i) });
    put(prng, page, { text: fmtNum(r.prev, 0, loc.nf), right: PREV, y, tag: numTag("qty", `v${i}`, i) });
    put(prng, page, { text: fmtNum(r.cur, 0, loc.nf), right: CUR, y, tag: numTag("qty", `w${i}`, i) });
    put(prng, page, { text: `${fmtNum(r.cons, 0, loc.nf)} ${r.unit}`, right: CONS, y, tag: numTag("qty", `c${i}`, i) });
    put(prng, page, { text: price4(r.price), right: PRICE, y, tag: numTag("unit", `u${i}`, i) });
    put(prng, page, { text: numText(r.amount, loc), right: AMT, y, tag: numTag("item", `m${i}`, i) });
    eqs.push([`v${i}`, `w${i}`, `c${i}`], [`c${i}`, `u${i}`, `m${i}`]);
    y += PITCH;
  });
  y += 20;
  const line = (label: string, value: number, key: string, role: Tag["role"]) => {
    put(prng, page, { text: label, x: 700, y, tag: t("label") });
    put(prng, page, { text: role === "total" ? moneyText(value, loc, "symbol") : numText(value, loc), right: AMT, y, tag: numTag(role, key) });
    y += PITCH;
  };
  line(L.fixed, fixed, "f", "item");
  line(L.net, net, "n", "subtotal");
  line(L.vat.replace("{r}", String(L.rate)), vat, "x", "tax");
  line(L.total, total, "t", "total");
  eqs.push([...rows.map((_, i) => `m${i}`), "f", "n"], ["n", "x", "t"]);
  put(prng, page, { text: `${L.due}${colon(lang)}${bdate(dueIso, fmt, lang)}`, x: 700, y: y + 20, tag: t("meta") });
  const truth: H1Truth = { docType: "other", currency: loc.currency, exponent: loc.exp, institution: L.utility, support: "clean" };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 16. Loan amortisation schedule: instalment, principal, interest and remaining balance for 12-16 monthly rows. It is shaped like a
// running-balance statement (dates, amounts, a balance that decreases) and is not one.
interface Amort { cur: string; lender: string; title: string; amount: string; rate: string; term: string; inst: string; cols: [string, string, string, string, string, string] }
const AM: Partial<Record<BLang, Amort>> = {
  en: { cur: "Currency", lender: "Hollowbrook Mortgage Society", title: "Loan Repayment Schedule", amount: "Loan amount", rate: "Interest rate p.a.", term: "Term (months)", inst: "Monthly instalment", cols: ["No.", "Due date", "Instalment", "Principal", "Interest", "Remaining balance"] },
  pl: { cur: "Waluta", lender: "Kasa Kredytowa Wiślane Zakole", title: "Harmonogram spłat kredytu", amount: "Kwota kredytu", rate: "Oprocentowanie roczne", term: "Okres (miesiące)", inst: "Rata miesięczna", cols: ["Nr", "Termin", "Rata", "Kapitał", "Odsetki", "Pozostało do spłaty"] },
  es: { cur: "Moneda", lender: "Financiera Tierra Alta", title: "Cuadro de amortización del préstamo", amount: "Capital prestado", rate: "Tipo de interés anual", term: "Plazo (meses)", inst: "Cuota mensual", cols: ["N.º", "Vencimiento", "Cuota", "Amortización", "Intereses", "Capital pendiente"] },
  it: { cur: "Valuta", lender: "Finanziaria Pioppeto", title: "Piano di ammortamento", amount: "Importo finanziato", rate: "Tasso annuo", term: "Durata (mesi)", inst: "Rata mensile", cols: ["N.", "Scadenza", "Rata", "Quota capitale", "Quota interessi", "Debito residuo"] },
  pt: { cur: "Moeda", lender: "Crédito Habitação Serra Verde", title: "Plano de amortização do empréstimo", amount: "Capital inicial", rate: "Taxa anual", term: "Prazo (meses)", inst: "Prestação mensal", cols: ["N.º", "Vencimento", "Prestação", "Capital", "Juros", "Capital em dívida"] },
  sv: { cur: "Valuta", lender: "Lånekassan Björkvik", title: "Amorteringsplan", amount: "Lånebelopp", rate: "Årsränta", term: "Löptid (månader)", inst: "Månadsbetalning", cols: ["Nr", "Förfallodag", "Betalning", "Amortering", "Ränta", "Kvarstående skuld"] },
};
const AM_DATE: Partial<Record<BLang, BDateFmt>> = { en: "dMonY", pl: "dmy.", es: "dmy/", it: "dmy/", pt: "dmy/", sv: "iso" };

export function buildAmortisation(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = AM[lang]!;
  const fmt = AM_DATE[lang]!;
  const n = prng.int(12, 16);
  const principal0 = Math.round(genAmount(prng, loc.exp, 10) / 10000) * 10000 || 500000;
  const bp = prng.int(299, 989);
  const monthly = bp / 1200 / 100;
  const raw = (principal0 * monthly) / (1 - (1 + monthly) ** -n);
  const instalment = Math.round(raw);
  const firstDue = `2026-${p2(prng.int(1, 6))}-${p2(prng.int(1, 28))}`;
  const rows: Array<{ due: string; inst: number; princ: number; interest: number; bal: number }> = [];
  let bal = principal0;
  for (let i = 0; i < n; i++) {
    const interest = Math.round((bal * bp) / 120000);
    const last = i === n - 1;
    const princ = last ? bal : instalment - interest;
    const due = new Date(Date.UTC(2026, Number(firstDue.slice(5, 7)) - 1 + i, Number(firstDue.slice(8)))).toISOString().slice(0, 10);
    bal -= princ;
    rows.push({ due, inst: princ + interest, princ, interest, bal });
  }
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  put(prng, page, { text: L.lender, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  const rateText = `${(bp / 100).toFixed(2).replace(".", loc.nf.dec || ".")} %`;
  const meta: Array<[string, string, string | null]> = [[L.amount, numText(principal0, loc), "P"], [L.rate, rateText, null], [L.term, String(n), null], [L.inst, numText(instalment, loc), null]];
  meta.forEach(([label, value, key], k) => {
    put(prng, page, { text: label, x: 105, y: 240 + k * PITCH, tag: t("label") });
    put(prng, page, { text: value, right: 830, y: 240 + k * PITCH, tag: key ? numTag("summary", key) : { role: "meta", num: true } });
  });
  put(prng, page, { text: `${L.cur}${colon(lang)}${loc.currency}`, right: 1590, y: 240, tag: t("meta") });
  const [NO, DUE, INST, PRIN, INT, BAL] = [105, 200, 690, 990, 1280, 1590];
  const hy = 520;
  L.cols.forEach((text, k) => hdr(prng, page, text, hy, k === 0 ? { x: NO } : k === 1 ? { x: DUE } : { right: [0, 0, INST, PRIN, INT, BAL][k] }));
  let y = hy + 56;
  rows.forEach((r, i) => {
    put(prng, page, { text: String(i + 1), x: NO, y, tag: rowTag("meta", i) });
    put(prng, page, { text: bdate(r.due, fmt, lang), x: DUE, y, tag: rowTag("date", i) });
    put(prng, page, { text: numText(r.inst, loc), right: INST, y, tag: numTag("amount", `n${i}`, i) });
    put(prng, page, { text: numText(r.princ, loc), right: PRIN, y, tag: numTag("amount", `p${i}`, i) });
    put(prng, page, { text: numText(r.interest, loc), right: INT, y, tag: numTag("amount", `i${i}`, i) });
    put(prng, page, { text: numText(r.bal, loc), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    eqs.push([`n${i}`, `p${i}`, `i${i}`], i === 0 ? [`b0`, "P", `p0`] : [`b${i}`, `b${i - 1}`, `p${i}`]);
    y += PITCH;
  });
  const truth: H1Truth = { docType: "other", currency: loc.currency, exponent: loc.exp, institution: L.lender, support: "clean" };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
