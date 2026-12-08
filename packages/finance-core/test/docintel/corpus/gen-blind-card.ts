// BLIND card-statement generators. Truth conventions are exactly those of buildCard in gen-statement.ts: purchases, instalments and
// fees are negative, payments are positive, openingMinor = -(previous balance owed), closingMinor = -(new balance owed), and
// new = previous - payments + purchases + instalments + fees (instalments are one summary line more than in the other splits).
import { A4 } from "./gen-statement";
import { FURN, PITCH, SCALE, maskedAccount, numTag, p2, plain, rowTag } from "./gen-blind-common";
import { genAmount } from "./locale";
import { BC, bdate, colon, moneyText, numText, pickLoc, type BDateFmt, type BLang } from "./locale-blind";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

type Kind = "purchase" | "payment" | "fee" | "instalment";
const unitOf = (exp: number, currency: string) => (exp === 0 ? 100 * (SCALE[currency] ?? 1) : 10 ** exp);

// ---------------------------------------------------------------------------------------------------------------------
// 6. Card statement with instalment lines and a separate "previous payments" section. Instalment rows carry their position in the
// description cell ("... PARC 03/10"), which is part of the truth description. Summary: previous, payments, new purchases,
// instalments, fees, new balance, and a minimum payment that is not part of the truth. Payments are listed in their own section
// (printed as plain positive numbers, they are credits); the second section lists purchases, instalments and fees.
interface Inst {
  title: string; prev: string; pay: string; purch: string; inst: string; fees: string; next: string; min: string | null; paySection: string; txSection: string;
  date: string; desc: string; amount: string; holder: string; account: string; period: string; currency: string;
  mark: (k: number, n: number) => string; payRows: string[]; feeRows: string[];
}
const INST: Partial<Record<BLang, Inst>> = {
  pt: { title: "Fatura do cartão", prev: "Saldo da fatura anterior", pay: "Pagamentos recebidos", purch: "Compras do mês", inst: "Parcelas do mês", fees: "Encargos e tarifas", next: "Total desta fatura", min: "Pagamento mínimo", paySection: "Pagamentos anteriores", txSection: "Lançamentos desta fatura", date: "Data", desc: "Descrição", amount: "Valor", holder: "Titular", account: "Cartão final", period: "Período", currency: "Moeda", mark: (k, n) => `PARC ${p2(k)}/${p2(n)}`, payRows: ["Pagamento via boleto", "Crédito por débito automático"], feeRows: ["Anuidade diferenciada", "Juros rotativos"] },
  es: { title: "Estado de cuenta de tarjeta", prev: "Adeudo del periodo anterior", pay: "Pagos y abonos", purch: "Compras del periodo", inst: "Mensualidades sin intereses", fees: "Comisiones e intereses", next: "Total a pagar", min: "Pago mínimo", paySection: "Pagos del periodo anterior", txSection: "Movimientos del periodo", date: "Fecha", desc: "Concepto", amount: "Monto", holder: "Titular", account: "Tarjeta terminación", period: "Periodo", currency: "Moneda", mark: (k, n) => `${k}/${n} MSI`, payRows: ["Pago recibido SPEI", "Abono por domiciliación"], feeRows: ["Anualidad", "Intereses ordinarios"] },
  tr: { title: "Kredi Kartı Hesap Özeti", prev: "Önceki Dönem Borcu", pay: "Yapılan Ödemeler", purch: "Dönem Harcamaları", inst: "Taksitler", fees: "Faiz ve Ücretler", next: "Toplam Borç", min: "Asgari Ödeme Tutarı", paySection: "Önceki Ödemeler", txSection: "Dönem İçi İşlemler", date: "Tarih", desc: "Açıklama", amount: "Tutar", holder: "Kart Sahibi", account: "Kart No", period: "Dönem", currency: "Para Birimi", mark: (k, n) => `${k}/${n} TAKSİT`, payRows: ["Ödeme alındı EFT", "Otomatik ödeme"], feeRows: ["Kart yıllık ücreti", "Gecikme faizi"] },
  pl: { title: "Zestawienie transakcji kartowych", prev: "Zadłużenie z poprzedniego okresu", pay: "Spłaty", purch: "Nowe transakcje", inst: "Raty", fees: "Opłaty i odsetki", next: "Do zapłaty", min: "Kwota minimalna", paySection: "Poprzednie wpłaty", txSection: "Transakcje i raty", date: "Data", desc: "Opis", amount: "Kwota", holder: "Posiadacz karty", account: "Karta", period: "Okres rozliczeniowy", currency: "Waluta", mark: (k, n) => `RATA ${k}/${n}`, payRows: ["Wpłata dziękujemy", "Spłata polecenie zapłaty"], feeRows: ["Opłata roczna za kartę", "Odsetki"] },
  ja: { title: "カードご利用代金明細書", prev: "前回ご請求額", pay: "ご入金額", purch: "お買物", inst: "分割払い", fees: "手数料・利息", next: "今回ご請求額", min: null, paySection: "前回のご入金", txSection: "今回のご利用明細", date: "ご利用日", desc: "ご利用先", amount: "ご利用金額", holder: "会員名", account: "カード番号", period: "対象期間", currency: "通貨", mark: (k, n) => `分割 ${k}/${n}回`, payRows: ["ご入金 口座振替", "ご入金 ありがとう"], feeRows: ["年会費", "利息"] },
  ko: { title: "카드 이용대금 명세서", prev: "전월 청구금액", pay: "결제금액", purch: "일시불", inst: "할부", fees: "수수료/이자", next: "이번 달 결제금액", min: null, paySection: "이전 결제내역", txSection: "이용내역", date: "이용일", desc: "이용가맹점", amount: "이용금액", holder: "회원명", account: "카드번호", period: "이용기간", currency: "통화", mark: (k, n) => `할부 ${k}/${n}개월`, payRows: ["자동이체 결제", "결제 감사합니다"], feeRows: ["연회비", "이자"] },
};
const INST_FMT: Partial<Record<BLang, [BDateFmt, BDateFmt]>> = { pt: ["dmy/", "dmy/"], es: ["dmy/", "dmy/"], tr: ["dmy.", "dmy."], pl: ["dmy.", "dmy."], ja: ["mdKanji", "iso"], ko: ["yymmdd-", "iso"] };

export function buildCardInstalments(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = INST[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const scale = exp === 0 ? SCALE[loc.currency] ?? 1 : 1;
  const unit = unitOf(exp, loc.currency);
  const [fmt, perFmt] = INST_FMT[lang]!;
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = `2026-${p2(month)}-${p2(new Date(Date.UTC(2026, month, 0)).getUTCDate())}`;

  const payCount = prng.int(1, 2);
  const payDays = Array.from({ length: payCount }, () => prng.int(1, 5)).sort((a, b) => a - b);
  const kinds: Kind[] = [...Array<Kind>(prng.int(5, 8)).fill("purchase"), ...Array<Kind>(prng.int(1, 3)).fill("instalment")];
  if (prng.chance(0.6)) kinds.push("fee");
  const order = prng.shuffle(kinds);
  const days = Array.from({ length: order.length }, () => prng.int(6, 28)).sort((a, b) => a - b);
  const rows = [
    ...payDays.map((day) => ({ kind: "payment" as Kind, day, value: genAmount(prng, exp, 2 * scale), desc: prng.pick(L.payRows) })),
    ...order.map((kind, i) => ({
      kind, day: days[i],
      value: kind === "fee" ? genAmount(prng, exp, 0.2 * scale) : kind === "instalment" ? genAmount(prng, exp, 0.5 * scale) : genAmount(prng, exp, scale),
      desc: kind === "fee" ? prng.pick(L.feeRows) : prng.pick(C.out),
    })),
  ].map((r) => {
    if (r.kind !== "instalment") return { ...r, text: r.desc };
    const n = prng.pick([3, 6, 10, 12]);
    return { ...r, text: `${r.desc} ${L.mark(prng.int(1, n - 1), n)}` };
  });
  const sum = (k: Kind) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.value, 0);
  const [payments, purchases, instalments, fees] = [sum("payment"), sum("purchase"), sum("instalment"), sum("fee")];
  const previous = prng.int(0, 4000 * unit) + payments;
  const next = previous - payments + purchases + instalments + fees;

  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(C.banks);
  const symbol = prng.chance(0.5);
  const val = (v: number) => (symbol ? moneyText(v, loc, "symbol") : numText(v, loc));
  put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.holder}${colon(lang)}${prng.pick(C.holders)}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 269, tag: plain("meta") });
  put(prng, page, { text: `${L.period}${colon(lang)}${bdate(start, perFmt, lang)} - ${bdate(end, perFmt, lang)}`, x: 105, y: 313, tag: plain("meta") });
  if (!symbol) put(prng, page, { text: `${L.currency}${colon(lang)}${loc.currency}`, right: 1549, y: 223, tag: plain("meta") });
  const summary: Array<[string, number, string, "opening" | "summary" | "closing"]> = [
    [L.prev, previous, "o", "opening"], [L.pay, payments, "sy", "summary"], [L.purch, purchases, "sp", "summary"], [L.inst, instalments, "si", "summary"], [L.fees, fees, "sf", "summary"], [L.next, next, "c", "closing"],
  ];
  summary.forEach(([name, value, key, role], i) => {
    put(prng, page, { text: name, x: 105, y: 372 + i * PITCH, tag: plain("label") });
    put(prng, page, { text: val(value), right: 920, y: 372 + i * PITCH, tag: numTag(role, key) });
  });
  if (L.min) {
    const min = Math.min(next, Math.max(unit, Math.round(next * 0.15)));
    put(prng, page, { text: L.min, x: 105, y: 372 + 6 * PITCH + 20, tag: plain("label") });
    put(prng, page, { text: val(min), right: 920, y: 372 + 6 * PITCH + 20, tag: { role: "meta", num: true } });
  }
  const eqs: string[][] = [["o", "sy", "sp", "si", "sf", "c"]];
  const txs: H1Transaction[] = [];
  let y = 372 + 6 * PITCH + 110;
  const section = (title: string, list: typeof rows, offset: number) => {
    put(prng, page, { text: title, x: 105, y, font: 36, tag: plain("label") });
    y += 52;
    put(prng, page, { text: L.date, x: 102, y, font: 28, tag: plain("header") });
    put(prng, page, { text: L.desc, x: 330, y, font: 28, tag: plain("header") });
    put(prng, page, { text: L.amount, right: 1549, y, font: 28, tag: plain("header") });
    y += 42;
    list.forEach((r, j) => {
      const i = offset + j;
      const iso = `2026-${p2(month)}-${p2(r.day)}`;
      put(prng, page, { text: bdate(iso, fmt, lang), x: 102, y, tag: rowTag("date", i) });
      put(prng, page, { text: r.text, x: 330, y, tag: rowTag("desc", i) });
      put(prng, page, { text: numText(r.value, loc), right: 1549, y, tag: numTag("amount", `a${i}`, i) });
      txs.push({ date: iso, description: r.text, amountMinor: r.kind === "payment" ? r.value : -r.value, balanceMinor: null, page: 1 });
      y += PITCH;
    });
    y += 60;
  };
  const paymentRows = rows.filter((r) => r.kind === "payment");
  const otherRows = rows.filter((r) => r.kind !== "payment");
  section(L.paySection, paymentRows, 0);
  section(L.txSection, otherRows, paymentRows.length);
  for (const [kind, key] of [["payment", "sy"], ["purchase", "sp"], ["instalment", "si"], ["fee", "sf"]] as const) {
    const keys = [...paymentRows, ...otherRows].flatMap((r, i) => (r.kind === kind ? [`a${i}`] : []));
    if (keys.length > 0) eqs.push([key, ...keys]);
  }
  const truth: H1Truth = {
    docType: "card_statement", currency: loc.currency, exponent: exp, institution, support: "clean",
    statement: { openingMinor: -previous, closingMinor: -next, periodStart: start, periodEnd: end, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 7. AMBIGUOUS BY CONSTRUCTION: a card-like account summary (previous amount, payments received, purchases, fees, amount now owing,
// minimum payment, pay-by date, a purchases-and-payments list) in which no word means "card" or "credit". Purchases are printed as
// positive numbers and payments with a leading minus, which a current account or a store/loan account could also do. The truth holds
// the generator's reading (a card account, card sign convention: purchases negative, payments positive, balances = minus the amount
// owing); `ambiguity` names what stays open: the document type (card_statement vs bank_statement) and the sign convention.
interface Amb {
  title: string; prev: string; pay: string; purch: string; fees: string; next: string; min: string; due: string; date: string; desc: string; amount: string;
  account: string; holder: string; period: string; currency: string; payRows: string[]; feeRows: string[];
}
const AMB: Partial<Record<BLang, Amb>> = {
  en: { title: "Account Summary", prev: "Balance at last summary", pay: "Payments received", purch: "New purchases", fees: "Charges and interest", next: "Amount now owing", min: "Smallest payment accepted", due: "Payment due by", date: "Date", desc: "Details", amount: "Amount", account: "Account", holder: "Name", period: "Summary period", currency: "Currency", payRows: ["Payment received", "Direct debit received"], feeRows: ["Service charge", "Interest charged"] },
  de: { title: "Kontoübersicht", prev: "Stand der letzten Übersicht", pay: "Eingegangene Zahlungen", purch: "Neue Umsätze", fees: "Entgelte und Zinsen", next: "Aktuell offen", min: "Mindestzahlung", due: "Zahlbar bis", date: "Datum", desc: "Angaben", amount: "Betrag", account: "Konto", holder: "Name", period: "Übersichtszeitraum", currency: "Währung", payRows: ["Zahlung eingegangen", "Lastschrift eingegangen"], feeRows: ["Entgelt", "Zinsen"] },
  es: { title: "Resumen de cuenta", prev: "Saldo del resumen anterior", pay: "Pagos recibidos", purch: "Compras nuevas", fees: "Cargos e intereses", next: "Importe pendiente", min: "Pago mínimo requerido", due: "Pagar antes del", date: "Fecha", desc: "Detalle", amount: "Importe", account: "Cuenta", holder: "Nombre", period: "Periodo del resumen", currency: "Moneda", payRows: ["Pago recibido", "Domiciliación recibida"], feeRows: ["Comisión", "Intereses devengados"] },
  it: { title: "Riepilogo conto", prev: "Saldo dell'ultimo riepilogo", pay: "Pagamenti ricevuti", purch: "Nuovi acquisti", fees: "Spese e interessi", next: "Importo da saldare", min: "Pagamento minimo", due: "Da pagare entro", date: "Data", desc: "Dettaglio", amount: "Importo", account: "Conto", holder: "Nome", period: "Periodo del riepilogo", currency: "Valuta", payRows: ["Pagamento ricevuto", "Addebito diretto ricevuto"], feeRows: ["Spese", "Interessi"] },
  nl: { title: "Saldo-overzicht", prev: "Saldo vorig overzicht", pay: "Ontvangen betalingen", purch: "Nieuwe aankopen", fees: "Kosten en rente", next: "Nu openstaand", min: "Minimale betaling", due: "Betalen vóór", date: "Datum", desc: "Specificatie", amount: "Bedrag", account: "Rekening", holder: "Naam", period: "Overzichtsperiode", currency: "Valuta", payRows: ["Betaling ontvangen", "Incasso ontvangen"], feeRows: ["Kosten", "Rente"] },
  sv: { title: "Kontosammanställning", prev: "Saldo förra sammanställningen", pay: "Mottagna betalningar", purch: "Nya köp", fees: "Avgifter och ränta", next: "Belopp att betala", min: "Lägsta belopp", due: "Betala senast", date: "Datum", desc: "Information", amount: "Belopp", account: "Konto", holder: "Namn", period: "Period", currency: "Valuta", payRows: ["Betalning mottagen", "Autogiro mottaget"], feeRows: ["Avgift", "Ränta"] },
};
const AMB_FMT: Partial<Record<BLang, BDateFmt>> = { en: "dMon", de: "dm.", es: "dm/", it: "dm/", nl: "dMon", sv: "iso" };
export function buildCardAmbiguous(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = AMB[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const unit = unitOf(exp, loc.currency);
  const fmt = AMB_FMT[lang]!;
  const month = prng.int(1, 10);
  const start = `2026-${p2(month)}-01`;
  const end = `2026-${p2(month)}-${p2(new Date(Date.UTC(2026, month, 0)).getUTCDate())}`;
  const dueIso = `2026-${p2(month + 1)}-${p2(prng.int(10, 25))}`;
  const kinds: Kind[] = [];
  const n = prng.int(7, 11);
  for (let i = 0; i < n; i++) kinds.push(i === 0 ? "payment" : prng.chance(0.12) ? "fee" : "purchase");
  const days = Array.from({ length: n }, () => prng.int(1, 28)).sort((a, b) => a - b);
  const scale = exp === 0 ? SCALE[loc.currency] ?? 1 : 1;
  const rows = kinds.map((kind, i) => ({
    kind, day: days[i],
    value: kind === "fee" ? genAmount(prng, exp, 0.2 * scale) : kind === "payment" ? genAmount(prng, exp, 2 * scale) : genAmount(prng, exp, scale),
    desc: kind === "purchase" ? prng.pick(C.out) : prng.pick(kind === "payment" ? L.payRows : L.feeRows),
  }));
  const sum = (k: Kind) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.value, 0);
  const [payments, purchases, fees] = [sum("payment"), sum("purchase"), sum("fee")];
  const previous = prng.int(0, 4000 * unit) + payments;
  const next = previous - payments + purchases + fees;
  const page: DPage = { ...A4, lines: [] };
  const institution = prng.pick(C.banks);
  put(prng, page, { text: institution, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.holder}${colon(lang)}${prng.pick(C.holders)}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.account}${colon(lang)}${maskedAccount(prng)}`, x: 105, y: 269, tag: plain("meta") });
  put(prng, page, { text: `${L.period}${colon(lang)}${bdate(start, "iso", lang)} - ${bdate(end, "iso", lang)}`, x: 105, y: 313, tag: plain("meta") });
  put(prng, page, { text: `${L.currency}${colon(lang)}${loc.currency}`, right: 1549, y: 223, tag: plain("meta") });
  const summary: Array<[string, number, string, "opening" | "summary" | "closing"]> = [
    [L.prev, previous, "o", "opening"], [L.pay, payments, "sy", "summary"], [L.purch, purchases, "sp", "summary"], [L.fees, fees, "sf", "summary"], [L.next, next, "c", "closing"],
  ];
  summary.forEach(([name, value, key, role], i) => {
    put(prng, page, { text: name, x: 105, y: 372 + i * PITCH, tag: plain("label") });
    put(prng, page, { text: numText(value, loc), right: 920, y: 372 + i * PITCH, tag: numTag(role, key) });
  });
  const min = Math.min(next, Math.max(unit, Math.round(next * 0.1)));
  put(prng, page, { text: L.min, x: 105, y: 372 + 5 * PITCH + 20, tag: plain("label") });
  put(prng, page, { text: numText(min, loc), right: 920, y: 372 + 5 * PITCH + 20, tag: { role: "meta", num: true } });
  put(prng, page, { text: L.due, x: 105, y: 372 + 6 * PITCH + 20, tag: plain("label") });
  put(prng, page, { text: bdate(dueIso, fmt === "iso" ? "iso" : "dMon", lang), right: 920, y: 372 + 6 * PITCH + 20, tag: plain("meta") });
  const hy = 372 + 6 * PITCH + 110;
  put(prng, page, { text: L.date, x: 102, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: L.desc, x: 330, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: L.amount, right: 1549, y: hy, font: 28, tag: plain("header") });
  const txs: H1Transaction[] = [];
  rows.forEach((r, i) => {
    const y = hy + 52 + i * PITCH;
    const iso = `2026-${p2(month)}-${p2(r.day)}`;
    put(prng, page, { text: bdate(iso, fmt, lang), x: 102, y, tag: rowTag("date", i) });
    put(prng, page, { text: r.desc, x: 330, y, tag: rowTag("desc", i) });
    put(prng, page, { text: r.kind === "payment" ? `-${numText(r.value, loc)}` : numText(r.value, loc), right: 1549, y, tag: numTag("amount", `a${i}`, i) });
    txs.push({ date: iso, description: r.desc, amountMinor: r.kind === "payment" ? r.value : -r.value, balanceMinor: null, page: 1 });
  });
  const eqs: string[][] = [["o", "sy", "sp", "sf", "c"]];
  for (const [kind, key] of [["purchase", "sp"], ["payment", "sy"], ["fee", "sf"]] as const) {
    const keys = rows.flatMap((r, i) => (r.kind === kind ? [`a${i}`] : []));
    if (keys.length > 0) eqs.push([key, ...keys]);
  }
  const truth: H1Truth = {
    docType: "card_statement", currency: loc.currency, exponent: exp, institution, support: "ambiguous",
    inherentlyAmbiguous: true, ambiguity: ["docType", "signConvention"], alternativeDocTypes: ["bank_statement"],
    statement: { openingMinor: -previous, closingMinor: -next, periodStart: start, periodEnd: end, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
