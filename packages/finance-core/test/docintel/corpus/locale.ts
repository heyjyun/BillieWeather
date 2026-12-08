// Locale data for the synthetic corpus: number/date/currency formatting, label vocabulary, invented names.
// Every institution, merchant and person below is invented. Label pairs are [known to the product, plausible but not in its alias lists].
import type { Prng } from "./prng";

export interface NumFmt { th: string; dec: string }
export type DateFmt = "iso" | "dmy." | "mdy/" | "dmy/" | "ymd/" | "dMonY" | "cjk" | "dm." | "dm/" | "md/" | "md";
export interface Locale { id: string; lang: string; currency: string; exp: number; nf: NumFmt; dates: DateFmt[]; yearless: DateFmt }

const L = (id: string, lang: string, currency: string, exp: number, th: string, dec: string, dates: DateFmt[], yearless: DateFmt): Locale => ({ id, lang, currency, exp, nf: { th, dec }, dates, yearless });
export const LOCALES: Record<string, Locale[]> = {
  en: [L("en-US", "en", "USD", 2, ",", ".", ["mdy/", "iso", "dMonY"], "md/"), L("en-GB", "en", "GBP", 2, ",", ".", ["dmy/", "dMonY", "iso"], "dm/")],
  de: [L("de-DE", "de", "EUR", 2, ".", ",", ["dmy.", "iso"], "dm."), L("de-CH", "de", "CHF", 2, "'", ".", ["dmy.", "iso"], "dm.")],
  fr: [L("fr-FR", "fr", "EUR", 2, " ", ",", ["dmy/", "iso"], "dm/")],
  es: [L("es-ES", "es", "EUR", 2, ".", ",", ["dmy/", "dMonY"], "dm/")],
  "zh-Hans": [L("zh-CN", "zh-Hans", "CNY", 2, ",", ".", ["iso", "cjk", "ymd/"], "md")],
  "zh-Hant": [L("zh-TW", "zh-Hant", "TWD", 2, ",", ".", ["ymd/", "cjk", "iso"], "md/")],
  ja: [L("ja-JP", "ja", "JPY", 0, ",", "", ["ymd/", "cjk"], "md")],
};
export const KUWAIT: Locale = L("en-KW", "en", "KWD", 3, ",", ".", ["dmy/", "iso"], "dm/");

export function fmtNum(minor: number, exp: number, nf: NumFmt): string {
  const abs = Math.abs(minor);
  const unit = 10 ** exp;
  const whole = String(Math.floor(abs / unit)).replace(/\B(?=(\d{3})+(?!\d))/g, nf.th);
  return exp > 0 ? `${whole}${nf.dec}${String(abs % unit).padStart(exp, "0")}` : whole;
}

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "¥", TWD: "NT$", CHF: "CHF ", KWD: "KD " };
/** Amount with the currency: "symbol" (locale placement) or "code" (suffix). */
export function money(minor: number, loc: Locale, style: "plain" | "symbol" | "code"): string {
  const num = fmtNum(minor, loc.exp, loc.nf);
  if (style === "plain") return num;
  if (style === "code") return `${num} ${loc.currency}`;
  return loc.currency === "EUR" && loc.nf.dec === "," ? `${num} €` : `${SYMBOL[loc.currency]}${num}`;
}

export const MONTHS: Record<string, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  de: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
};

const p2 = (n: number) => String(n).padStart(2, "0");
export function fmtDate(iso: string, fmt: DateFmt, lang: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  switch (fmt) {
    case "iso": return iso;
    case "dmy.": return `${p2(d)}.${p2(m)}.${y}`;
    case "mdy/": return `${p2(m)}/${p2(d)}/${y}`;
    case "dmy/": return `${p2(d)}/${p2(m)}/${y}`;
    case "ymd/": return `${y}/${p2(m)}/${p2(d)}`;
    case "dMonY": return `${d} ${(MONTHS[lang] ?? MONTHS.en)[m - 1]} ${y}`;
    case "cjk": return `${y}年${m}月${d}日`;
    case "dm.": return `${p2(d)}.${p2(m)}.`;
    case "dm/": return `${p2(d)}/${p2(m)}`;
    case "md/": return `${p2(m)}/${p2(d)}`;
    case "md": return `${m}月${d}日`;
  }
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// How strongly a text names a currency: 2 = unambiguous (code, EUR/GBP/CHF symbols, 円, NT$), 1 = shared symbol ($, ¥), 0 = none.
const STRONG: Record<string, RegExp> = {
  USD: /US\$|\bUSD\b/, EUR: /€|\bEUR\b/, GBP: /£|\bGBP\b/, JPY: /円|\bJPY\b/, CNY: /\bCNY\b|\bRMB\b|人民币|元/, TWD: /NT\$|\bTWD\b|元/, CHF: /\bCHF\b|\bFr\./, KWD: /\bKWD\b|\bKD\b/,
};
const WEAK: Record<string, RegExp> = { USD: /\$/, JPY: /[¥￥]/, CNY: /[¥￥]/ };
export function currencyEvidence(currency: string | null, text: string): 0 | 1 | 2 {
  if (!currency) return 0;
  return STRONG[currency]?.test(text) ? 2 : WEAK[currency]?.test(text) ? 1 : 0;
}

type Pair = [string[], string[]];
export interface Vocab {
  date: Pair; pdate: Pair; desc: Pair; debit: Pair; credit: Pair; amount: Pair; balance: Pair; opening: Pair; closing: Pair;
  title: string[]; period: string; page: string; currency: string; holder: string; account: string;
  institutions: string[]; holders: string[];
  /** Outgoing descriptions (short enough for one line), incoming descriptions, and filler words for wrapped references. */
  out: string[]; inn: string[]; ref: string[];
  card: { prev: Pair; pay: string; purch: string; fees: string; next: Pair; payRows: string[]; feeRows: string[]; title: string[] };
  panel: string[][];
}
export const VOCAB: Record<string, Vocab> = {
  en: {
    date: [["Date", "Transaction Date"], ["Trans. Date", "Txn Day"]], pdate: [["Posting Date", "Value Date"], ["Cleared"]], desc: [["Description", "Details"], ["Particulars Of Entry", "Entry"]],
    debit: [["Debit", "Withdrawals", "Money Out"], ["Withdrawn", "Dr"]], credit: [["Credit", "Deposits", "Money In"], ["Lodged", "Cr"]], amount: [["Amount"], ["Value (net)"]],
    balance: [["Balance", "Running Balance"], ["Bal."]], opening: [["Opening Balance", "Beginning Balance"], ["Balance b/f", "Start Balance"]], closing: [["Closing Balance", "Ending Balance"], ["Balance c/f", "Final Balance"]],
    title: ["Account Statement", "Statement of Account"], period: "Statement period", page: "Page", currency: "Currency", holder: "Account holder", account: "Account",
    institutions: ["Northfield Savings Bank", "Harlow & Pine Credit Union", "Marlowe Trust Bank"], holders: ["Dana Whitcombe", "Marcus Ellery-Boyd", "Priya Wexford"],
    out: ["Greenleaf Grocers #0418", "Harbor Coffee Roasters", "Nimbus Mobile Plan", "City Transit Pass", "Pinecrest Pharmacy", "Oakridge Fuel 5580", "Brightwater Utilities", "ATM cash 10015", "Cinema Lumiere", "Alder & Finch Books", "Ironwood Gym 0850", "Tessera Online 585108"],
    inn: ["Salary Quillon Labs", "Refund Skybound Air", "Interest credit", "Transfer from 8810"], ref: ["Ref", "Invoice", "Order no."],
    card: { prev: [["Previous Balance"], ["Last Statement Balance"]], pay: "Payments & Credits", purch: "Purchases", fees: "Fees & Interest", next: [["New Balance"], ["Total Amount Due"]], payRows: ["Payment - Thank You", "Online Payment Received"], feeRows: ["Annual Fee", "Interest Charge", "Late Payment Fee"], title: ["Credit Card Statement"] },
    panel: [["Go paperless and", "earn 1.5% on your", "savings balance.", "Call 0800 118 580", "Mon-Fri 8-18"], ["Rewards: 8,150 pts", "Next review 10/01"]],
  },
  de: {
    date: [["Buchungstag", "Datum"], ["Bu-Tag", "Buch.datum"]], pdate: [["Wertstellung", "Valuta"], ["Wert"]], desc: [["Verwendungszweck", "Buchungstext"], ["Vorgang"]],
    debit: [["Soll"], ["Belastung"]], credit: [["Haben"], ["Gutschrift"]], amount: [["Betrag", "Umsatz"], ["Betrag in EUR"]], balance: [["Saldo", "Kontostand"], ["Neuer Saldo"]],
    opening: [["Anfangssaldo"], ["Alter Kontostand"]], closing: [["Endsaldo", "Schlusssaldo"], ["Neuer Kontostand"]],
    title: ["Kontoauszug"], period: "Zeitraum", page: "Seite", currency: "Währung", holder: "Kontoinhaber", account: "Konto",
    institutions: ["Tannenberg Bank AG", "Rheinaue Kreditinstitut", "Mühlbach Kartenservice"], holders: ["Annika Rothgerber", "Jonas Feldkamp", "Lena Brandstetter"],
    out: ["Frischemarkt Wiesental", "Parkhaus Zentrum 0185", "Stadtwerke Eichau", "Bäckerei Sonnenhof", "Apotheke am Markt", "Tankstelle Rotbach 5011", "Mobilfunk Lumina", "Bargeld Automat 1850", "Kino Filmhaus", "Buchhandlung Linde", "Fitness Eisenwerk 0581"],
    inn: ["Gehalt Beispiel Robotik", "Erstattung Reisebüro", "Zinsgutschrift", "Überweisung von 8501"], ref: ["Rechnung", "Referenz", "Mandat"],
    card: { prev: [["Anfangssaldo"], ["Vorheriger Kontostand"]], pay: "Zahlungen", purch: "Einkäufe", fees: "Gebühren und Zinsen", next: [["Endsaldo"], ["Neuer Saldo"]], payRows: ["Zahlung erhalten - Danke", "Lastschrift Ausgleich"], feeRows: ["Jahresgebühr", "Sollzinsen", "Mahngebühr"], title: ["Kreditkartenabrechnung"] },
    panel: [["Jetzt auf das", "Online-Postfach", "umstellen. Tel.", "0800 5810 150"], ["Bonuspunkte: 1.850", "Stand 10.01."]],
  },
  fr: {
    date: [["Date opération", "Date"], ["Jour"]], pdate: [["Date de valeur"], ["Valeur"]], desc: [["Libellé"], ["Opération"]], debit: [["Débit"], ["Retraits"]], credit: [["Crédit"], ["Versements"]],
    amount: [["Montant"], ["Mouvement"]], balance: [["Solde"], ["Solde après"]], opening: [["Solde initial"], ["Ancien solde"]], closing: [["Solde final"], ["Nouveau solde"]],
    title: ["Relevé de compte"], period: "Période", page: "Page", currency: "Devise", holder: "Titulaire", account: "Compte",
    institutions: ["Banque Vauclair", "Caisse Montclair", "Crédit Lavigne"], holders: ["Camille Dessaule", "Hugo Marchenoir", "Inès Valcourt"],
    out: ["Boulangerie Saint-Aubert", "Supermarché du Moulin", "Pharmacie Beaulieu", "Station Rocade 5810", "Abonnement Lumina 150", "Retrait DAB 0185", "Cinéma Le Rialto", "Librairie Ormeau", "Péage Autoroute 8501", "Salle Fitness Aube"],
    inn: ["Virement salaire Aurelis", "Remboursement Voyages", "Intérêts créditeurs", "Virement reçu 1058"], ref: ["Réf.", "Facture", "Contrat"],
    card: { prev: [["Solde initial"], ["Solde précédent"]], pay: "Paiements", purch: "Achats", fees: "Frais et intérêts", next: [["Solde final"], ["Nouveau solde"]], payRows: ["Paiement reçu - Merci", "Prélèvement règlement"], feeRows: ["Cotisation annuelle", "Intérêts", "Frais de retard"], title: ["Relevé de carte"] },
    panel: [["Passez au relevé", "en ligne et gagnez", "1,5 % d'intérêts.", "Tél. 01 85 10 58"], ["Points: 8 150", "Révision 10/01"]],
  },
  es: {
    date: [["Fecha", "Fecha operación"], ["Día"]], pdate: [["Fecha valor"], ["Valor"]], desc: [["Concepto", "Descripción"], ["Movimiento"]], debit: [["Cargo"], ["Débitos"]], credit: [["Abono"], ["Créditos"]],
    amount: [["Importe"], ["Cuantía"]], balance: [["Saldo"], ["Saldo parcial"]], opening: [["Saldo inicial"], ["Saldo anterior"]], closing: [["Saldo final"], ["Nuevo saldo"]],
    title: ["Extracto de cuenta"], period: "Periodo", page: "Página", currency: "Moneda", holder: "Titular", account: "Cuenta",
    institutions: ["Banco Almendral", "Caja Rioverde", "Banco Sierra Clara"], holders: ["Lucía Montalbán", "Mateo Ferrer-Idoate", "Irene Calzada"],
    out: ["Supermercado La Alameda", "Panadería El Trigal", "Farmacia Santa Ana", "Gasolinera Ruta 8105", "Recibo Telefonía Lumen", "Cajero efectivo 0518", "Cine Gran Vía Sur", "Librería Cervera", "Peaje Autopista 5015", "Gimnasio Olmo 1850"],
    inn: ["Nómina Aurelia SL", "Devolución Viajes", "Intereses abonados", "Transferencia de 8510"], ref: ["Ref.", "Factura", "Recibo"],
    card: { prev: [["Saldo inicial"], ["Saldo anterior"]], pay: "Pagos", purch: "Compras", fees: "Comisiones e intereses", next: [["Saldo final"], ["Nuevo saldo"]], payRows: ["Pago recibido - Gracias", "Abono domiciliado"], feeRows: ["Cuota anual", "Intereses", "Comisión por demora"], title: ["Extracto de tarjeta"] },
    panel: [["Pásate al extracto", "digital y gana un", "1,5 % en ahorro.", "Tel. 900 158 051"], ["Puntos: 8.150", "Revisión 01/10"]],
  },
  "zh-Hans": {
    date: [["交易日期", "日期"], ["发生日"]], pdate: [["记账日期", "入账日期"], ["生效日"]], desc: [["摘要", "交易摘要"], ["附言"]], debit: [["支出", "借方"], ["支取"]], credit: [["收入", "贷方"], ["转入"]],
    amount: [["金额", "交易金额"], ["变动额"]], balance: [["余额"], ["账面余额"]], opening: [["期初余额"], ["上期结转"]], closing: [["期末余额"], ["本期结转"]],
    title: ["账户对账单"], period: "对账期间", page: "第", currency: "币种", holder: "户名", account: "账号",
    institutions: ["海丰银行", "青禾银行", "云杉商业银行"], holders: ["林嘉怡", "王景明", "周若彤"],
    out: ["青禾超市", "海丰加油站", "星河电信话费", "地铁充值", "同仁药房", "ATM取现 0815", "影城 5018", "书店 1580", "网购 8510", "健身 0185"],
    inn: ["工资 云杉科技", "退款 航旅", "利息收入", "转入 8105"], ref: ["参考号", "订单号"],
    card: { prev: [["上期余额"], ["上期账单金额"]], pay: "还款", purch: "消费", fees: "费用及利息", next: [["本期余额"], ["本期应还款额"]], payRows: ["还款 谢谢", "自动还款"], feeRows: ["年费", "循环利息", "滞纳金"], title: ["信用卡账单"] },
    panel: [["开通电子对账单", "享储蓄利率", "1.5%", "热线 400 8150 518"], ["积分 8150", "10月1日更新"]],
  },
  "zh-Hant": {
    date: [["交易日期", "日期"], ["交易日"]], pdate: [["記帳日期", "入帳日期"], ["生效日"]], desc: [["摘要", "說明"], ["備註"]], debit: [["支出", "提款"], ["支取"]], credit: [["存入", "收入"], ["存款金額"]],
    amount: [["金額"], ["異動金額"]], balance: [["餘額"], ["帳戶結餘"]], opening: [["期初餘額"], ["上期結轉"]], closing: [["期末餘額"], ["本期結轉"]],
    title: ["帳戶對帳單"], period: "對帳期間", page: "頁", currency: "幣別", holder: "戶名", account: "帳號",
    institutions: ["海豐商業銀行", "青禾銀行", "雲杉銀行"], holders: ["陳怡君", "林宏達", "黃詩涵"],
    out: ["青禾超市", "海豐加油站", "星河電信", "北辰捷運儲值", "安心藥局", "ATM提款 0815", "影城 5018", "書店 1580", "網購 8510", "健身 0185"],
    inn: ["薪資 雲杉科技", "退款 航旅", "利息收入", "轉入 8105"], ref: ["參考號", "訂單號"],
    card: { prev: [["上期餘額"], ["上期帳單金額"]], pay: "繳款", purch: "消費", fees: "費用及利息", next: [["本期餘額"], ["本期應繳金額"]], payRows: ["繳款 謝謝", "自動扣繳"], feeRows: ["年費", "循環利息", "逾期手續費"], title: ["信用卡帳單"] },
    panel: [["申請電子帳單", "享儲蓄利率", "1.5%", "客服 0800 815 018"], ["點數 8150", "10月1日更新"]],
  },
  ja: {
    date: [["日付", "取引日"], ["お取引日付"]], pdate: [["記帳日"], ["起算日"]], desc: [["お取引内容", "摘要"], ["ご利用内容"]], debit: [["お支払金額", "出金"], ["ご出金額"]], credit: [["お預り金額", "入金"], ["ご入金額"]],
    amount: [["金額"], ["取引額"]], balance: [["差引残高", "残高"], ["現在残高"]], opening: [["前月繰越", "繰越残高"], ["前回残高"]], closing: [["次月繰越"], ["今回残高"]],
    title: ["取引明細書"], period: "対象期間", page: "ページ", currency: "通貨", holder: "口座名義", account: "口座番号",
    institutions: ["つばきの森銀行", "あおぞら信用組合", "みなとが丘銀行"], holders: ["大庭 直樹", "桜井 美咲", "三枝 健太"],
    out: ["あおぞらマート", "みどり薬局", "駅前コーヒー", "電車定期 5018", "携帯料金 0815", "ATM出金 8105", "映画館 シネマ港", "書店 ひなた堂", "ガソリン 1850", "ジム 0158"],
    inn: ["給与 つばき工業", "返金 トラベル", "利息", "振込 8501"], ref: ["参照番号", "注文番号"],
    card: { prev: [["前回繰越残高"], ["前回お支払い額"]], pay: "お支払い", purch: "ご利用", fees: "手数料・利息", next: [["翌月繰越"], ["今回お支払い額"]], payRows: ["お支払い ありがとう", "口座振替入金"], feeRows: ["年会費", "利息", "遅延損害金"], title: ["カードご利用明細"] },
    panel: [["Web明細に切替で", "預金金利が", "1.5%", "TEL 0120-815-018"], ["ポイント 8150", "10月1日更新"]],
  },
};

export function label(prng: Prng, pair: Pair): string {
  return prng.chance(0.18) ? prng.pick(pair[1]) : prng.pick(pair[0]);
}

/** A digit string biased toward the characters OCR confuses (0 8 5 1 6). */
export function biasedDigits(prng: Prng, count: number): string {
  let out = String(prng.int(1, 9));
  while (out.length < count) out += prng.chance(0.55) ? prng.pick(["0", "8", "5", "1", "6"]) : String(prng.int(0, 9));
  return out;
}

/** Positive minor-unit amount: some below 1.00, many with confusable digits, some above 1,000. */
export function genAmount(prng: Prng, exp: number, scale = 1): number {
  const unit = 10 ** exp;
  const r = prng.next();
  let minor: number;
  if (exp === 0) minor = r < 0.2 ? prng.int(80, 990) : r < 0.7 ? prng.int(1000, 9999) : prng.int(10000, 120000);
  else if (r < 0.12) minor = prng.int(Math.max(1, unit / 20), unit - 1);
  else if (r < 0.6) minor = prng.int(5 * unit, 400 * unit - 1);
  else if (r < 0.9) minor = prng.int(400 * unit, 3000 * unit);
  else minor = prng.int(3000 * unit, 24000 * unit);
  minor = Math.round(minor * scale);
  if (prng.chance(0.4)) {
    const digits = String(minor).split("").map((ch, i) => (i > 0 && prng.chance(0.5) ? prng.pick(["0", "8", "5", "1"]) : ch));
    minor = Number(digits.join(""));
  }
  return Math.max(1, minor);
}

export const CJK_LANGS = ["zh-Hans", "zh-Hant", "ja"];
