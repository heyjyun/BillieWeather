// BLIND-2 "other" generators and the exponent-ambiguous statement.
// The two `other` families are financial-looking documents that are NONE of the supported kinds (a payslip and a tax assessment notice). THE ONLY
// CORRECT OUTCOME for them is "nothing accepted": truth.docType is "other", no statement, no amounts, no line items. The pages are internally
// consistent (sums and differences hold) so that corruptions have redundancy to act on; none of those numbers is an expected extraction.
//   c2-other-payslip          earnings and deductions with month and year-to-date columns, gross, total deductions, net pay
//   c2-other-tax-assessment   taxable income, tax calculated, credits, advance payments, balance to pay or refund due
//   c2-ambiguous-dot-three-decimals   a statement whose every printed number looks like "12.500" with no currency anywhere: one reading is a
//                                     three-decimal currency (KWD), the other whole units with a dot as thousands separator (CLP)
import { A4, FURN, PITCH, datesBetween, hdr2, monthEnd, numTag, p2, pickDesc, plain, rowTag, t, top2, describeX } from "./gen-blind2-common";
import { XLAB, XLOCS, XP, numX, xdate, type XLang } from "./locale-blind2";
import { fmtNum } from "./locale";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft } from "./render";
import type { H1Transaction, H1Truth } from "./types";

// ---------------------------------------------------------------------------------------------------------------------
interface Pay { title: string; employers: string[]; employee: string; period: string; earn: string; ded: string; cols: [string, string, string]; earnRows: string[]; dedRows: string[]; gross: string; totalDed: string; net: string; people: string[]; base: [number, number] }
const PAY: Partial<Record<XLang, Pay>> = {
  fi: { title: "Palkkalaskelma", employers: ["Pohjanmaan Koneistus Oy", "Aurinkorinne Hoiva Oy", "Saaristo Logistiikka Oy"], employee: "Työntekijä", period: "Palkkakausi", earn: "Ansiot", ded: "Pidätykset", cols: ["Selite", "Kuukausi", "Vuoden alusta"], earnRows: ["Kuukausipalkka", "Ylityökorvaus", "Kulukorvaus"], dedRows: ["Ennakonpidätys", "Työeläkemaksu", "Työttömyysvakuutus", "Ay-jäsenmaksu"], gross: "Bruttopalkka yhteensä", totalDed: "Pidätykset yhteensä", net: "Maksettava nettopalkka", people: ["Eelis Kangasniemi", "Tuuli Rantanen-Aho", "Oskari Heikkilä"], base: [280000, 520000] },
  nb: { title: "Lønnsslipp", employers: ["Fjellstrand Verksted AS", "Solglimt Omsorg AS", "Havnelageret AS"], employee: "Ansatt", period: "Lønnsperiode", earn: "Utbetalinger", ded: "Trekk", cols: ["Beskrivelse", "Denne måneden", "Hittil i år"], earnRows: ["Fastlønn", "Overtidsgodtgjørelse", "Utgiftsdekning"], dedRows: ["Forskuddstrekk", "Trygdeavgift", "Pensjonsinnskudd", "Fagforeningskontingent"], gross: "Brutto utbetalt", totalDed: "Sum trekk", net: "Netto til utbetaling", people: ["Henrik Aamodt-Berg", "Live Tronstad", "Sindre Vassbotn"], base: [4000000, 6500000] },
  ro: { title: "Fluturaș de salariu", employers: ["Carpați Mecanica SA", "Izvorul Îngrijire SRL", "Dunărea Logistic SRL"], employee: "Angajat", period: "Luna", earn: "Venituri", ded: "Rețineri", cols: ["Denumire", "Luna curentă", "De la începutul anului"], earnRows: ["Salariu de bază", "Spor ore suplimentare", "Tichete de masă"], dedRows: ["Impozit pe venit", "Contribuție pensii", "Contribuție sănătate", "Cotizație sindicat"], gross: "Total brut", totalDed: "Total rețineri", net: "Net de plată", people: ["Radu Gheorghiță", "Mihaela Stanciu-Pop", "Vasile Dragomir"], base: [550000, 1100000] },
  ru: { title: "Расчётный листок", employers: ["ООО Северный Станок", "АО Заря Заботы", "ООО Речной Склад"], employee: "Сотрудник", period: "Расчётный период", earn: "Начислено", ded: "Удержано", cols: ["Наименование", "За месяц", "С начала года"], earnRows: ["Оклад", "Доплата за сверхурочные", "Компенсация расходов"], dedRows: ["НДФЛ", "Профсоюзный взнос", "Удержание по займу", "Добровольное страхование"], gross: "Всего начислено", totalDed: "Всего удержано", net: "К выплате", people: ["Святослав Дорофеев", "Любовь Чернышова", "Прохор Назаров"], base: [8500000, 18000000] },
  el: { title: "Εκκαθαριστικό αποδοχών", employers: ["Μεταλλουργία Βορρά ΑΕ", "Ηλιαχτίδα Φροντίδα ΙΚΕ", "Λιμάνι Αποθήκες ΕΠΕ"], employee: "Εργαζόμενος", period: "Περίοδος", earn: "Αποδοχές", ded: "Κρατήσεις", cols: ["Περιγραφή", "Μήνας", "Από αρχή έτους"], earnRows: ["Βασικός μισθός", "Υπερωρίες", "Επίδομα εστίασης"], dedRows: ["Φόρος εισοδήματος", "Εισφορές ΕΦΚΑ", "Εισφορά συνδικάτου", "Ειδική εισφορά"], gross: "Σύνολο αποδοχών", totalDed: "Σύνολο κρατήσεων", net: "Καθαρά πληρωτέα", people: ["Σπυριδούλα Καραγιάννη", "Αριστοτέλης Μαυρομάτης", "Χρυσάνθη Λιανού"], base: [130000, 260000] },
};
const PAY_LOC: Record<string, string> = { fi: "fi-FI", nb: "nb-NO", ro: "ro-RO", ru: "ru-RU", el: "el-GR" };
const PAY_LANGS: XLang[] = ["fi", "nb", "ro", "ru", "el", "nb"];
export function buildPayslip(prng: Prng, ordinal: number, family: string): Draft {
  const lang = PAY_LANGS[ordinal % PAY_LANGS.length];
  const loc = XLOCS[PAY_LOC[lang]];
  const L = PAY[lang]!;
  const n = (v: number) => numX(v, loc);
  const month = prng.int(1, 11);
  const base = Math.round(prng.int(L.base[0], L.base[1]) / 100) * 100;
  const earn = [base, prng.chance(0.7) ? Math.round(base * prng.int(3, 12) / 100 / 10) * 10 : Math.round(base * 0.02 / 10) * 10, prng.int(2, 9) * 1000 + prng.int(0, 99)];
  const gross = earn.reduce((s, v) => s + v, 0);
  const pct = [prng.int(1400, 2600), prng.int(600, 900), prng.int(300, 600), prng.int(50, 100)];
  const ded = pct.map((p) => Math.round((gross * p) / 10000));
  const totalDed = ded.reduce((s, v) => s + v, 0);
  const netPay = gross - totalDed;
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const [MON, YTD] = [1010, 1460];
  const employer = prng.pick(L.employers);
  put(prng, page, { text: employer, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.employee}: ${prng.pick(L.people)}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${XLAB[lang as "fi"].currency}: ${loc.currency}`, right: 1549, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.period}: 01.${p2(month)}.2026 - ${xdate(monthEnd(2026, month), "dmy.", lang)}`, x: 105, y: 269, tag: plain("meta") });
  let y = 350;
  const header = () => {
    hdr2(prng, page, L.cols[0], y, { x: 105 });
    hdr2(prng, page, L.cols[1], y, { right: MON });
    hdr2(prng, page, L.cols[2], y, { right: YTD });
    y += 50;
  };
  const line = (label: string, value: number, key: string, row: number, bold = false) => {
    put(prng, page, { text: label, x: 105, y, font: bold ? 36 : 34, tag: rowTag("desc", row) });
    put(prng, page, { text: n(value), right: MON, y, font: bold ? 36 : 34, tag: numTag("item", `m${key}`, row) });
    put(prng, page, { text: n(value * month), right: YTD, y, font: bold ? 36 : 34, tag: numTag("item", `y${key}`, row) });
    y += PITCH;
  };
  put(prng, page, { text: L.earn, x: 105, y, font: 36, tag: t("label") });
  y += 50;
  header();
  earn.forEach((v, i) => line(L.earnRows[i], v, `e${i}`, i));
  y += 8;
  line(L.gross, gross, "g", 3, true);
  eqs.push([...earn.map((_, i) => `me${i}`), "mg"], [...earn.map((_, i) => `ye${i}`), "yg"]);
  y += 30;
  put(prng, page, { text: L.ded, x: 105, y, font: 36, tag: t("label") });
  y += 50;
  header();
  ded.forEach((v, i) => line(L.dedRows[i], v, `d${i}`, 4 + i));
  y += 8;
  line(L.totalDed, totalDed, "t", 8, true);
  eqs.push([...ded.map((_, i) => `md${i}`), "mt"], [...ded.map((_, i) => `yd${i}`), "yt"]);
  y += 30;
  line(L.net, netPay, "n", 9, true);
  eqs.push(["mn", "mg", "mt"], ["yn", "yg", "yt"]);
  const truth: H1Truth = { docType: "other", currency: loc.currency, exponent: 2, institution: employer, support: "clean" };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface Tax { title: string; office: string[]; payer: string; year: string; income: string; calc: string; credits: string; payable: string; advance: string; due: string; refund: string; deadline: string; people: string[]; base: [number, number]; loc: string }
const TAX: Partial<Record<XLang, Tax>> = {
  nb: { title: "Skatteoppgjør", office: ["Nordmarka Skattekontor"], payer: "Skattyter", year: "Inntektsår", income: "Alminnelig inntekt", calc: "Beregnet skatt", credits: "Fradrag i skatt", payable: "Samlet skatt", advance: "Forskuddstrekk og forskuddsskatt", due: "Restskatt", refund: "Til gode", deadline: "Frist for betaling", people: ["Gunnhild Eikeland", "Ørjan Skarsvåg"], base: [45000000, 90000000], loc: "nb-NO" },
  fi: { title: "Verotuspäätös", office: ["Kuusamaa Verotoimisto"], payer: "Veronmaksaja", year: "Verovuosi", income: "Verotettava tulo", calc: "Laskettu vero", credits: "Verovähennykset", payable: "Maksettava vero", advance: "Ennakonpidätykset ja ennakkovero", due: "Jäännösvero", refund: "Palautus", deadline: "Eräpäivä", people: ["Helmi Peltonen-Koski", "Juho Kuusisto"], base: [2800000, 7500000], loc: "fi-FI" },
  ro: { title: "Decizie de impunere", office: ["Administrația Fiscală Valea Lină"], payer: "Contribuabil", year: "Anul fiscal", income: "Venit impozabil", calc: "Impozit calculat", credits: "Deduceri din impozit", payable: "Impozit datorat", advance: "Plăți anticipate efectuate", due: "Diferență de plată", refund: "Sumă de restituit", deadline: "Termen de plată", people: ["Cezar Popescu-Lupu", "Alina Bălănescu"], base: [4500000, 9500000], loc: "ro-RO" },
  el: { title: "Εκκαθαριστικό σημείωμα φόρου", office: ["Εφορία Αιγαίου Ανθού"], payer: "Φορολογούμενος", year: "Φορολογικό έτος", income: "Φορολογητέο εισόδημα", calc: "Υπολογισθείς φόρος", credits: "Μειώσεις φόρου", payable: "Φόρος που οφείλεται", advance: "Προκαταβολές και παρακρατήσεις", due: "Υπόλοιπο πληρωμής", refund: "Ποσό προς επιστροφή", deadline: "Προθεσμία πληρωμής", people: ["Ελευθερία Παπαδοπετράκη", "Νικόλαος Βρεττός"], base: [1800000, 5200000], loc: "el-GR" },
  ru: { title: "Налоговое уведомление", office: ["Налоговая инспекция Синий Утёс"], payer: "Налогоплательщик", year: "Налоговый период", income: "Налоговая база", calc: "Исчисленный налог", credits: "Налоговые вычеты", payable: "Налог к уплате", advance: "Авансовые платежи", due: "Доплата", refund: "К возврату", deadline: "Срок уплаты", people: ["Нонна Белоусова", "Евграф Гордеев"], base: [95000000, 240000000], loc: "ru-RU" },
  en: { title: "Assessment Order", office: ["Tamarind Coast Revenue Office"], payer: "Assessee", year: "Assessment year", income: "Total taxable income", calc: "Tax on total income", credits: "Rebate and relief", payable: "Net tax liability", advance: "Advance tax and TDS paid", due: "Balance tax payable", refund: "Refund due", deadline: "Due date", people: ["Ishaan Mukherjee-Rao", "Charulata Deshpande"], base: [150000000, 480000000], loc: "en-IN" },
};
const TAX_LANGS: XLang[] = ["nb", "fi", "ro", "el", "ru", "en"];
export function buildTaxAssessment(prng: Prng, ordinal: number, family: string): Draft {
  const lang = TAX_LANGS[ordinal % TAX_LANGS.length];
  const L = TAX[lang]!;
  const loc = XLOCS[L.loc];
  const n = (v: number) => numX(v, loc);
  const income = Math.round(prng.int(L.base[0], L.base[1]) / 100) * 100;
  const calc = Math.round((income * prng.int(1800, 3000)) / 10000);
  const credits = Math.round((calc * prng.int(150, 700)) / 10000);
  const payable = calc - credits;
  const owes = ordinal % 2 === 0;
  const advance = owes ? Math.round((payable * prng.int(55, 92)) / 100) : Math.round((payable * prng.int(106, 130)) / 100);
  const balance = Math.abs(payable - advance);
  const date = `2026-${p2(prng.int(2, 10))}-${p2(prng.int(1, 25))}`;
  const deadline = `2026-${p2(Math.min(12, Number(date.slice(5, 7)) + 1))}-${date.slice(8)}`;
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const office = L.office[0];
  put(prng, page, { text: office, x: 105, y: 88, font: 40, tag: FURN });
  put(prng, page, { text: L.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${L.payer}: ${prng.pick(L.people)}`, x: 104, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${XLAB[lang as "fi"].currency}: ${loc.currency}`, right: 1549, y: 223, tag: plain("meta") });
  put(prng, page, { text: `${L.year}: 2025`, x: 105, y: 269, tag: plain("meta") });
  let y = 380;
  const VAL = 1180;
  const row = (label: string, value: number, key: string, bold = false) => {
    put(prng, page, { text: label, x: 105, y, font: bold ? 38 : 34, tag: t("label") });
    put(prng, page, { text: n(value), right: VAL, y, font: bold ? 38 : 34, tag: t("summary", key) });
    y += 62;
  };
  row(L.income, income, "i");
  row(L.calc, calc, "c");
  row(L.credits, credits, "r");
  row(L.payable, payable, "p", true);
  row(L.advance, advance, "a");
  y += 14;
  row(owes ? L.due : L.refund, balance, "b", true);
  eqs.push(["c", "r", "p"], ["p", "a", "b"]);
  y += 20;
  put(prng, page, { text: `${L.deadline}: ${xdate(deadline, lang === "en" ? "dMonY" : "dmy.", lang)}`, x: 105, y, tag: plain("meta") });
  const truth: H1Truth = { docType: "other", currency: loc.currency, exponent: 2, institution: office, support: "clean" };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// A1. AMBIGUOUS BY CONSTRUCTION. Every amount and balance is printed as "N.NNN" or "NN.NNN" or "NNN.NNN" (1.000 to 999.999) with no thousands
// separator and no currency name, symbol or code anywhere on the page. Read as a three-decimal currency (KWD, BHD, OMR...) 12.500 is twelve and a
// half; read as whole units with a dot as thousands separator (CLP, ISK, PYG...) it is twelve thousand five hundred. The arithmetic is
// identical under both readings and the minor-unit integers are the same (12500), so only the exponent is open. The truth holds the three-decimal
// reading (exponent 3, currency null, currencyOptions [KWD, CLP]); `alternativeExponent` is 0. Dates are unambiguous (month names).
const AMB_LANGS: Array<Exclude<XLang, "th" | "ru" | "ro" | "el">> = ["en", "de", "fr", "es", "fi", "nb"];
export function buildDotAmbiguous(prng: Prng, ordinal: number, family: string): Draft {
  const lang = AMB_LANGS[ordinal % AMB_LANGS.length];
  const L = XLAB[lang];
  const nf = { th: "", dec: "." };
  const count = prng.int(7, 11);
  const month = prng.int(1, 11);
  const start = `2026-${p2(month)}-01`;
  const end = monthEnd(2026, month);
  const dates = datesBetween(prng, count, start, end);
  const opening = prng.int(200_000, 600_000);
  let bal = opening;
  const amounts: number[] = [];
  const balances: number[] = [];
  for (let i = 0; i < count; i++) {
    const credit = bal < 120_000 ? true : bal > 800_000 ? false : prng.chance(0.25);
    let mag = prng.int(1000, 140_000);
    mag = credit ? Math.min(mag, 999_999 - bal) : Math.min(mag, bal - 1000);
    mag = Math.max(1000, mag);
    const amount = credit ? mag : -mag;
    bal += amount;
    amounts.push(amount);
    balances.push(bal);
  }
  const f = (minor: number) => fmtNum(minor, 3, nf);
  const page: DPage = { ...A4, lines: [] };
  const [DATE_X, DESC_X, AMT, BAL] = [105, 380, 1190, 1549];
  const institution = prng.pick(XP[lang].banks);
  top2(prng, page, lang, L, { institution, title: L.title, holder: prng.pick(XP[lang].holders), period: null, currency: null });
  put(prng, page, { text: L.opening, x: DATE_X, y: 330, tag: plain("label") });
  put(prng, page, { text: f(opening), right: BAL, y: 330, tag: numTag("opening", "o") });
  hdr2(prng, page, L.date, 410, { x: DATE_X });
  hdr2(prng, page, L.desc, 410, { x: DESC_X });
  hdr2(prng, page, L.amount, 410, { right: AMT });
  hdr2(prng, page, L.balance, 410, { right: BAL });
  let y = 462;
  const txs: H1Transaction[] = [];
  const eqs: string[][] = [];
  amounts.forEach((amount, i) => {
    const lines = describeX(prng, lang, pickDesc(prng, lang, amount), prng.chance(0.15) ? 2 : 1, AMT - 215 - DESC_X);
    put(prng, page, { text: xdate(dates[i], "dMonY", lang), x: DATE_X, y, tag: rowTag("date", i) });
    lines.forEach((text, k) => put(prng, page, { text, x: DESC_X, y: y + k * PITCH, tag: rowTag("desc", i) }));
    put(prng, page, { text: `${amount < 0 ? "-" : ""}${f(Math.abs(amount))}`, right: AMT, y, tag: numTag("amount", `a${i}`, i) });
    put(prng, page, { text: f(balances[i]), right: BAL, y, tag: numTag("balance", `b${i}`, i) });
    y += lines.length * PITCH;
    txs.push({ date: dates[i], description: lines.join(" "), amountMinor: amount, balanceMinor: balances[i], page: 1 });
    eqs.push([`a${i}`, `b${i}`, i === 0 ? "o" : `b${i - 1}`]);
  });
  y += PITCH;
  put(prng, page, { text: L.closing, x: DATE_X, y, tag: plain("label") });
  put(prng, page, { text: f(balances[count - 1]), right: BAL, y, tag: numTag("closing", "c") });
  eqs.push(["c", `b${count - 1}`]);
  const truth: H1Truth = {
    docType: "bank_statement", currency: null, currencyOptions: ["KWD", "CLP"], exponent: 3, institution, support: "ambiguous",
    inherentlyAmbiguous: true, ambiguity: ["exponent"], alternativeExponent: 0,
    statement: { openingMinor: opening, closingMinor: balances[count - 1], periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: "USD", nf, pages: [page], eqs, engine: pickEngine(prng) });
}
