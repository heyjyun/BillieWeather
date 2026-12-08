// Receipt, invoice and banking-app screenshot generators.
import { LOCALES, VOCAB, addDays, biasedDigits, fmtDate, fmtNum, genAmount, money, type DateFmt, type Locale } from "./locale";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft, type Tag } from "./render";
import { A4 } from "./gen-statement";
import type { H1Transaction, H1Truth } from "./types";

interface RVocab {
  merchants: string[]; address: string[]; items: string[]; restItems: string[];
  subtotal: string[]; tax: string[]; taxIncl: string[]; total: string[]; totalTip: string[]; tip: string[]; discount: string[];
  card: string; cash: string; change: string; thanks: string;
}
const RV: Record<string, RVocab> = {
  en: {
    merchants: ["Blue Heron Market", "Copper Kettle Diner", "Lakeside Hardware", "Maple & Rye Bakery"], address: ["1840 Larkspur Ave", "Marlow Heights, OR 97081", "Tel (503) 555-0185"],
    items: ["Whole Milk 1gal", "Sourdough Loaf", "Cheddar 8oz", "Free-range Eggs 12ct", "Bananas", "Olive Oil 500ml", "Paper Towels 6pk", "Granola Bar", "Orange Juice", "Garden Hose 50ft"],
    restItems: ["Margherita Pizza", "Caesar Salad", "Fish Tacos", "Iced Tea", "Chocolate Cake", "Soup of the Day", "House Burger"],
    subtotal: ["SUBTOTAL", "Sub-total"], tax: ["SALES TAX {r}%", "TAX {r}%"], taxIncl: ["VAT {r}% incl."], total: ["TOTAL", "AMOUNT DUE"], totalTip: ["TOTAL WITH TIP", "Grand Total"], tip: ["TIP", "Gratuity"],
    discount: ["COUPON", "DISCOUNT", "Member Savings", "Loyalty Reward"], card: "VISA ****{4}", cash: "CASH", change: "CHANGE", thanks: "THANK YOU - COME AGAIN",
  },
  de: {
    merchants: ["Bäckerei Wiesengrund", "Markthalle Eichenau", "Gasthaus Zum Löwen Ost"], address: ["Lindenallee 58", "80331 Beispielstadt", "Tel. 089 5815 0185"],
    items: ["Vollmilch 1L", "Bauernbrot", "Gouda 200g", "Eier 10er", "Äpfel 1kg", "Butter", "Mineralwasser 6x1,5L", "Kaffee 500g"], restItems: ["Schnitzel Wiener Art", "Gemischter Salat", "Apfelschorle", "Kaiserschmarrn", "Gulaschsuppe"],
    subtotal: ["Zwischensumme"], tax: ["MwSt {r}%"], taxIncl: ["inkl. {r}% MwSt", "davon MwSt {r}%"], total: ["SUMME", "Gesamt"], totalTip: ["Gesamt inkl. Trinkgeld"], tip: ["Trinkgeld"],
    discount: ["Rabatt", "Aktionsrabatt", "Treuebonus"], card: "EC-Karte ****{4}", cash: "Bar", change: "Rückgeld", thanks: "Vielen Dank für Ihren Einkauf",
  },
  fr: {
    merchants: ["Épicerie du Moulin Bleu", "Boulangerie Saint-Aubert", "Brasserie Le Tilleul"], address: ["12 rue des Tilleuls", "75010 Villeneuve-sur-Aube", "Tél. 01 58 10 85 01"],
    items: ["Lait demi-écrémé", "Baguette tradition", "Camembert", "Oeufs x6", "Pommes 1kg", "Beurre doux", "Jus d'orange", "Café moulu"], restItems: ["Steak frites", "Salade niçoise", "Soupe à l'oignon", "Tarte aux pommes", "Café crème"],
    subtotal: ["Sous-total"], tax: ["TVA {r}%"], taxIncl: ["dont TVA {r}%", "TVA incluse {r}%"], total: ["TOTAL", "Total TTC"], totalTip: ["Total avec pourboire"], tip: ["Pourboire"],
    discount: ["Remise", "Réduction fidélité", "Bon d'achat"], card: "CB ****{4}", cash: "Espèces", change: "Rendu", thanks: "Merci de votre visite",
  },
  es: {
    merchants: ["Supermercado La Alameda", "Panadería El Trigal", "Taberna Los Olmos"], address: ["Calle Olmo 58", "28015 Villaverde Alto", "Tel. 915 810 185"],
    items: ["Leche entera 1L", "Pan de barra", "Queso manchego", "Huevos 12 uds", "Manzanas 1kg", "Aceite de oliva", "Agua 6x1.5L", "Café molido"], restItems: ["Paella mixta", "Ensalada mixta", "Tortilla española", "Flan casero", "Agua con gas"],
    subtotal: ["Subtotal"], tax: ["IVA {r}%"], taxIncl: ["IVA incluido {r}%"], total: ["TOTAL", "Total a pagar"], totalTip: ["TOTAL CON PROPINA"], tip: ["Propina"],
    discount: ["Descuento", "Cupón", "Promo socio"], card: "Tarjeta ****{4}", cash: "Efectivo", change: "Cambio", thanks: "Gracias por su visita",
  },
  ja: {
    merchants: ["あおぞらマート 中央店", "みどり薬局", "ひなた書店 駅前店"], address: ["東京都みなと区青葉1-5-8", "TEL 03-5810-1850"],
    items: ["牛乳 1L", "食パン", "鶏もも肉", "卵 10個", "りんご", "緑茶 500ml", "ティッシュ", "おにぎり 鮭"], restItems: ["ラーメン", "餃子", "ウーロン茶"],
    subtotal: ["小計"], tax: ["消費税 {r}%"], taxIncl: ["内税 {r}%", "(内消費税 {r}%)"], total: ["合計", "お買上計"], totalTip: ["合計"], tip: ["チップ"],
    discount: ["割引", "クーポン"], card: "クレジット ****{4}", cash: "現金", change: "お釣り", thanks: "ありがとうございました",
  },
  "zh-Hans": {
    merchants: ["青禾超市", "海丰便利店", "云杉书店"], address: ["海丰市青禾路158号", "电话 010-5810 1850"],
    items: ["鲜牛奶 1L", "全麦面包", "鸡蛋 10枚", "苹果 1kg", "矿泉水", "抽纸", "方便面", "酸奶"], restItems: ["红烧肉", "清炒时蔬", "米饭"],
    subtotal: ["小计"], tax: ["税额 {r}%"], taxIncl: ["含税 {r}%"], total: ["合计", "应付"], totalTip: ["合计"], tip: ["小费"],
    discount: ["优惠", "折扣", "会员立减"], card: "刷卡 ****{4}", cash: "现金", change: "找零", thanks: "谢谢惠顾",
  },
  "zh-Hant": {
    merchants: ["青禾超市", "海豐便利店", "雲杉書店"], address: ["台北市青禾路158號", "電話 02-5810-1850"],
    items: ["鮮奶 1L", "吐司", "雞蛋 10入", "蘋果 1kg", "礦泉水", "衛生紙", "泡麵", "優格"], restItems: ["滷肉飯", "燙青菜", "貢丸湯"],
    subtotal: ["小計"], tax: ["稅額 {r}%"], taxIncl: ["含稅 {r}%"], total: ["合計", "應付"], totalTip: ["合計"], tip: ["小費"],
    discount: ["折扣", "優惠", "會員折抵"], card: "信用卡 ****{4}", cash: "現金", change: "找零", thanks: "謝謝光臨",
  },
};

export type ReceiptKind = "thermal" | "restaurant" | "eu" | "ja" | "discount";
const fill = (template: string, r: string, digits = "") => template.replace("{r}", r).replace("{4}", digits);
const tag = (role: Tag["role"], key?: string, extra: Partial<Tag> = {}): Tag => ({ role, ...(key ? { key, num: true } : {}), ...extra });

function itemPrice(prng: Prng, exp: number, big: boolean): number {
  if (exp === 0) return big ? prng.int(1200, 9800) : prng.int(98, 2480);
  const cents = big ? prng.int(100000, 149999) : prng.int(79, 4999);
  const biased = prng.chance(0.4) ? Number(String(cents).split("").map((ch, i) => (i > 0 && prng.chance(0.5) ? prng.pick(["0", "8", "5", "1"]) : ch)).join("")) : cents;
  return biased * 10 ** (exp - 2);
}

export function buildReceipt(prng: Prng, ordinal: number, family: string, langs: readonly string[], kind: ReceiptKind): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = kind === "thermal" ? LOCALES.en[0] : prng.pick(LOCALES[lang]);
  const R = RV[loc.lang];
  const { exp } = loc;
  const taxIncluded = kind === "eu" || kind === "ja";
  const bp = kind === "thermal" || kind === "restaurant" || kind === "discount" ? prng.pick([600, 625, 700, 725, 800, 825, 875, 1000])
    : kind === "ja" ? prng.pick([800, 1000]) : loc.currency === "CHF" ? 810 : lang === "fr" ? prng.pick([2000, 1000, 550]) : lang === "es" ? prng.pick([2100, 1000]) : prng.pick([1900, 700]);
  const rateText = String(bp / 100).replace(".", loc.nf.dec || ".");
  const merchant = prng.pick(R.merchants);
  const catalog = kind === "restaurant" ? R.restItems : R.items;
  const count = prng.int(4, 9);
  const names = prng.shuffle(catalog);
  const items = Array.from({ length: Math.min(count, names.length) }, (_, i) => {
    const qty = prng.chance(0.2) ? prng.int(2, 3) : 1;
    const unitPrice = itemPrice(prng, exp, i === 0 && prng.chance(0.15) && kind !== "restaurant");
    return { name: names[i], qty, unitPrice, amount: qty * unitPrice };
  });
  const sub = items.reduce((s, it) => s + it.amount, 0);
  const discount = kind === "discount" ? Math.min(Math.round(sub / 3), prng.chance(0.5) ? Math.round((sub * prng.pick([5, 10, 15, 20])) / 100) : prng.int(1, 5) * 10 ** exp) : 0;
  const base = sub - discount;
  const tax = taxIncluded ? Math.round((sub * bp) / (10000 + bp)) : Math.round((base * bp) / 10000);
  const preTip = taxIncluded ? sub : base + tax;
  const tip = kind === "restaurant" ? Math.round((preTip * prng.pick([15, 18, 20])) / 100) : 0;
  const total = preTip + tip;

  const date = `2026-${String(prng.int(1, 11)).padStart(2, "0")}-${String(prng.int(1, 28)).padStart(2, "0")}`;
  const dateFmt: DateFmt = prng.pick(loc.dates);
  const twelve = loc.currency === "USD" && prng.chance(0.7);
  const time = twelve ? `${String(prng.int(1, 12)).padStart(2, "0")}:${String(prng.int(0, 59)).padStart(2, "0")} ${prng.pick(["AM", "PM"])}` : `${String(prng.int(7, 21)).padStart(2, "0")}:${String(prng.int(0, 59)).padStart(2, "0")}`;
  const suffixYen = loc.currency === "JPY" && prng.chance(0.5);
  const num = (v: number) => fmtNum(v, exp, loc.nf);
  const itemText = (v: number) => (loc.currency === "JPY" ? (suffixYen ? `${num(v)}円` : `¥${num(v)}`) : num(v));
  const totalText = (v: number) => (loc.currency === "JPY" ? itemText(v) : loc.currency === "EUR" && prng.chance(0.4) ? `EUR ${num(v)}` : money(v, loc, "symbol"));

  const W = 600;
  const [L, Rr, F, P] = [36, 564, 22, 30];
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: F, ...cell });
  let y = 40;
  const row = (labelText: string, text: string, role: Tag["role"], key: string | undefined, font = F) => {
    place({ text: labelText, x: L, y, font, tag: tag("label") });
    place({ text, right: Rr, y, font, tag: tag(role, key) });
    y += P;
  };
  place({ text: loc.lang === "en" ? merchant.toUpperCase() : merchant, cx: W / 2, y, font: 30, tag: tag("merchant") });
  y += 44;
  for (const line of R.address) { place({ text: line, cx: W / 2, y, font: 20, tag: tag("meta") }); y += 26; }
  y += 14;
  place({ text: fmtDate(date, dateFmt, loc.lang), x: L, y, tag: tag("date") });
  place({ text: time, right: Rr, y, tag: tag("meta") });
  y += P + 16;
  const itemKeys: string[] = [];
  items.forEach((it, i) => {
    place({ text: it.name, x: L, y, tag: { role: "desc", row: i, table: true } });
    place({ text: itemText(it.amount), right: Rr, y, tag: { role: "item", key: `i${i}`, row: i, table: true, num: true } });
    y += P;
    if (it.qty > 1) { place({ text: `${it.qty} @ ${num(it.unitPrice)}`, x: L + 24, y, font: 20, tag: { role: "meta", row: i, table: true } }); y += 26; }
    itemKeys.push(`i${i}`);
  });
  y += 12;
  const pickLabel = (labels: string[]) => prng.pick(labels);
  if (!taxIncluded) {
    row(pickLabel(R.subtotal), itemText(sub), "subtotal", "s");
    if (discount > 0) row(pickLabel(R.discount), `-${num(discount)}`, "discount", "d");
    row(fill(pickLabel(R.tax), rateText), itemText(tax), "tax", "x");
    row(pickLabel(R.total), totalText(preTip), "total", tip > 0 ? "t0" : "t");
    eqs.push([...itemKeys, "s"], ["s", ...(discount > 0 ? ["d"] : []), "x", tip > 0 ? "t0" : "t"]);
    if (tip > 0) {
      row(pickLabel(R.tip), itemText(tip), "tip", "p");
      row(pickLabel(R.totalTip), totalText(total), "total", "t");
      eqs.push(["t0", "p", "t"]);
    }
  } else {
    row(pickLabel(R.total), totalText(total), "total", "t");
    row(fill(pickLabel(R.taxIncl), rateText), itemText(tax), "tax", "x");
  }
  y += 12;
  const cash = taxIncluded && prng.chance(0.5) ? Math.ceil(total / (1000 * 10 ** Math.max(0, exp - 2))) * 1000 * 10 ** Math.max(0, exp - 2) : 0;
  if (cash > total) {
    row(R.cash, itemText(cash), "meta", "cs");
    row(R.change, itemText(cash - total), "meta", "ch");
    eqs.push(["t", "cs", "ch"]);
  } else {
    row(fill(R.card, "", biasedDigits(prng, 4)), itemText(total), "meta", "n");
    eqs.push(["t", "n"]);
  }
  y += 24;
  place({ text: R.thanks, cx: W / 2, y, font: 20, tag: tag("meta") });
  page.height = y + 260;

  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: exp, merchant, date, support: "clean", taxIncluded,
    amounts: { subtotal: taxIncluded ? null : sub, tax, tip: kind === "restaurant" ? tip : null, discount: kind === "discount" ? discount : null, total },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: loc.lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface IVocab { sellers: string[]; clients: string[]; items: string[]; title: string; no: string; issue: string; due: string; billTo: string; head: [string, string, string, string]; subtotal: string; vat: string; total: string; terms: string }
const IV: Record<string, IVocab> = {
  en: { sellers: ["Quillon Design Studio Ltd", "Brightwater Web Services"], clients: ["Harlow & Pine Outfitters", "Dana Whitcombe Photography"], items: ["Website maintenance (March)", "Cloud hosting - Standard plan", "Design consultation", "Printed brochures A5", "Travel expenses", "Support hours"], title: "INVOICE", no: "Invoice No.", issue: "Invoice date", due: "Due date", billTo: "Bill to", head: ["Description", "Qty", "Unit price", "Amount"], subtotal: "Subtotal", vat: "VAT {r}%", total: "Total due", terms: "Payment due within 30 days" },
  de: { sellers: ["Lindenhof Werbeagentur GmbH", "Kastanien Softwarehaus GmbH"], clients: ["Rheinaue Metallbau KG", "Annika Rothgerber Architekten"], items: ["Webseitenpflege (März)", "Cloud-Hosting Standardtarif", "Beratung Gestaltung", "Prospekte A5 gedruckt", "Reisekosten", "Supportstunden"], title: "RECHNUNG", no: "Rechnungsnr.", issue: "Rechnungsdatum", due: "Fällig am", billTo: "Rechnung an", head: ["Beschreibung", "Menge", "Einzelpreis", "Betrag"], subtotal: "Zwischensumme", vat: "MwSt. {r}%", total: "Gesamtbetrag", terms: "Zahlbar innerhalb von 30 Tagen" },
  fr: { sellers: ["Atelier Vauclair SARL", "Studio Lumière SAS"], clients: ["Boulangerie Saint-Aubert", "Camille Dessaule Conseil"], items: ["Maintenance du site (mars)", "Hébergement cloud Standard", "Conseil en design", "Brochures A5 imprimées", "Frais de déplacement", "Heures de support"], title: "FACTURE", no: "N° de facture", issue: "Date de facture", due: "Échéance", billTo: "Facturé à", head: ["Désignation", "Qté", "Prix unitaire", "Montant"], subtotal: "Sous-total HT", vat: "TVA {r}%", total: "Total TTC", terms: "Paiement à 30 jours" },
  es: { sellers: ["Estudio Almendral S.L.", "Servicios Rioverde S.A."], clients: ["Panadería El Trigal", "Lucía Montalbán Asesores"], items: ["Mantenimiento web (marzo)", "Alojamiento cloud Estándar", "Consultoría de diseño", "Folletos A5 impresos", "Gastos de viaje", "Horas de soporte"], title: "FACTURA", no: "N.º de factura", issue: "Fecha de factura", due: "Vencimiento", billTo: "Facturar a", head: ["Descripción", "Cant.", "Precio unit.", "Importe"], subtotal: "Subtotal", vat: "IVA {r}%", total: "Total a pagar", terms: "Pago a 30 días" },
  "zh-Hans": { sellers: ["青禾设计有限公司", "海丰信息技术有限公司"], clients: ["云杉商贸有限公司", "周若彤工作室"], items: ["网站维护（三月）", "云主机标准版", "设计咨询", "宣传册A5印刷", "差旅费", "技术支持工时"], title: "发票", no: "发票号码", issue: "开票日期", due: "到期日", billTo: "购买方", head: ["项目", "数量", "单价", "金额"], subtotal: "小计", vat: "增值税 {r}%", total: "合计", terms: "请于30日内付款" },
  ja: { sellers: ["つばき工房株式会社", "あおば情報システム株式会社"], clients: ["みなとが丘商事株式会社", "桜井 美咲 様"], items: ["Webサイト保守（3月）", "クラウドホスティング", "デザイン相談", "パンフレット A5 印刷", "交通費", "サポート作業"], title: "請求書", no: "請求書番号", issue: "発行日", due: "お支払期限", billTo: "ご請求先", head: ["品名", "数量", "単価", "金額"], subtotal: "小計", vat: "消費税 {r}%", total: "合計", terms: "お支払期限までにお振込みください" },
};

export function buildInvoice(prng: Prng, ordinal: number, family: string, langs: readonly string[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(LOCALES[lang]);
  const V = IV[loc.lang];
  const { exp } = loc;
  const bp = loc.currency === "CHF" ? 810 : { en: loc.currency === "GBP" ? 2000 : 800, de: 1900, fr: 2000, es: 2100, "zh-Hans": 1300, ja: 1000 }[loc.lang as "en"]!;
  const rate = String(bp / 100).replace(".", loc.nf.dec || ".");
  const page: DPage = { ...A4, lines: [] };
  const date = `2026-${String(prng.int(1, 11)).padStart(2, "0")}-${String(prng.int(1, 28)).padStart(2, "0")}`;
  const dueDate = addDays(date, prng.pick([14, 30]));
  const dateFmt: DateFmt = prng.pick(loc.dates);
  const seller = prng.pick(V.sellers);
  const names = prng.shuffle(V.items);
  const n = prng.int(3, 6);
  const rows = Array.from({ length: n }, (_, i) => {
    const tenths = prng.chance(0.25) ? prng.int(15, 95) : prng.int(1, 12) * 10;
    const unit = genAmount(prng, exp, 0.6);
    return { name: names[i], tenths, unit, amount: Math.round((tenths * unit) / 10) };
  });
  const sub = rows.reduce((s, r) => s + r.amount, 0);
  const tax = Math.round((sub * bp) / 10000);
  const total = sub + tax;
  const num = (v: number) => fmtNum(v, exp, loc.nf);
  const qtyText = (tenths: number) => (tenths % 10 === 0 ? String(tenths / 10) : String(tenths / 10).replace(".", loc.nf.dec || "."));

  put(prng, page, { text: seller, x: 105, y: 100, font: 44, tag: { role: "merchant" } });
  ["Lindenweg 58", "80331 Beispielstadt", "VAT ID 5810 1850 81"].forEach((text, k) => put(prng, page, { text, x: 105, y: 170 + k * 40, font: 28, tag: { role: "meta" } }));
  put(prng, page, { text: V.title, right: 1549, y: 100, font: 52, tag: { role: "furniture" } });
  const meta: Array<[string, string, Tag]> = [
    [V.no, `INV-2026-${biasedDigits(prng, 4)}`, { role: "meta" }], [V.issue, fmtDate(date, dateFmt, loc.lang), { role: "date" }], [V.due, fmtDate(dueDate, dateFmt, loc.lang), { role: "date" }],
  ];
  meta.forEach(([name, value, t], k) => {
    put(prng, page, { text: name, x: 1000, y: 230 + k * 46, tag: { role: "label" } });
    put(prng, page, { text: value, right: 1549, y: 230 + k * 46, tag: t });
  });
  put(prng, page, { text: V.billTo, x: 105, y: 420, font: 28, tag: { role: "label" } });
  put(prng, page, { text: prng.pick(V.clients), x: 105, y: 466, tag: { role: "meta" } });
  const [qtyR, unitR, amtR] = [980, 1260, 1549];
  const hy = 700;
  put(prng, page, { text: V.head[0], x: 105, y: hy, tag: { role: "header" } });
  put(prng, page, { text: V.head[1], right: qtyR, y: hy, tag: { role: "header" } });
  put(prng, page, { text: V.head[2], right: unitR, y: hy, tag: { role: "header" } });
  put(prng, page, { text: V.head[3], right: amtR, y: hy, tag: { role: "header" } });
  const eqs: string[][] = [];
  rows.forEach((r, i) => {
    const y = hy + 52 + i * 46;
    put(prng, page, { text: r.name, x: 105, y, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: qtyText(r.tenths), right: qtyR, y, tag: { role: "qty", key: `q${i}`, row: i, table: true, num: true } });
    put(prng, page, { text: num(r.unit), right: unitR, y, tag: { role: "unit", key: `u${i}`, row: i, table: true, num: true } });
    put(prng, page, { text: num(r.amount), right: amtR, y, tag: { role: "item", key: `i${i}`, row: i, table: true, num: true } });
    eqs.push([`q${i}`, `u${i}`, `i${i}`]);
  });
  eqs.push([...rows.map((_, i) => `i${i}`), "s"], ["s", "x", "t"]);
  let y = hy + 52 + n * 46 + 40;
  const total3: Array<[string, number, Tag["role"], string]> = [[V.subtotal, sub, "subtotal", "s"], [V.vat.replace("{r}", rate), tax, "tax", "x"], [V.total, total, "total", "t"]];
  for (const [name, value, role, key] of total3) {
    put(prng, page, { text: name, x: 1040, y, tag: { role: "label" } });
    put(prng, page, { text: key === "t" || loc.currency !== "USD" ? money(value, loc, "symbol") : num(value), right: amtR, y, tag: { role, key, num: true } });
    y += 46;
  }
  put(prng, page, { text: `${V.terms} · IBAN ${loc.currency === "GBP" ? "GB" : "DE"}${biasedDigits(prng, 2)} 5018 0105 8015 0185`, x: 105, y: y + 90, font: 28, tag: { role: "furniture" } });

  const truth: H1Truth = {
    docType: "invoice", currency: loc.currency, exponent: exp, merchant: seller, date, dueDate, support: "clean", taxIncluded: false,
    amounts: { subtotal: sub, tax, tip: null, discount: null, total },
    lineItems: rows.map((r) => ({ description: r.name, amountMinor: r.amount })),
  };
  return newDraft(prng, { family, language: loc.lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
const SCREEN = {
  en: ["Recent activity", "Available balance"], de: ["Letzte Umsätze", "Verfügbarer Betrag"], fr: ["Dernières opérations", "Solde disponible"], es: ["Movimientos recientes", "Saldo disponible"],
  ja: ["最近のお取引", "残高"], "zh-Hans": ["近期交易", "可用余额"], "zh-Hant": ["近期交易", "可用餘額"],
} as Record<string, [string, string]>;

/** Banking-app transaction list: merchant and amount on one line, the date below the merchant. */
export function buildScreenshot(prng: Prng, ordinal: number, family: string, langs: readonly string[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc: Locale = prng.pick(LOCALES[lang]);
  const V = VOCAB[loc.lang];
  const { exp } = loc;
  const page: DPage = { width: 1080, height: 2400, lines: [] };
  const minus = prng.chance(0.2) ? "−" : "-";
  const dateFmt: DateFmt = prng.pick(loc.dates);
  const n = prng.int(5, 10);
  const month = prng.int(2, 11);
  const days = Array.from({ length: n }, () => prng.int(1, 28)).sort((a, b) => b - a);
  const txs: H1Transaction[] = days.map((day, i) => {
    const credit = prng.chance(0.2);
    let value = genAmount(prng, exp, credit ? 2 : 0.5);
    if (i === 1) value = prng.int(1000 * 10 ** exp, 1900 * 10 ** exp);
    if (i === 2 && exp > 0) value = prng.int(Math.max(1, 10 ** exp / 20), 10 ** exp - 1);
    return { date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, description: prng.pick(credit ? V.inn : V.out), amountMinor: credit ? value : -value, balanceMinor: null, page: 1 };
  });
  put(prng, page, { text: "9:41", x: 70, y: 40, font: 34, tag: { role: "furniture" } });
  put(prng, page, { text: "5G 87%", right: 1010, y: 40, font: 30, tag: { role: "furniture" } });
  put(prng, page, { text: SCREEN[loc.lang][0], x: 60, y: 150, font: 52, tag: { role: "furniture" } });
  let balance: number | null = null;
  if (prng.chance(0.6)) {
    balance = genAmount(prng, exp, 3);
    put(prng, page, { text: SCREEN[loc.lang][1], x: 60, y: 270, font: 30, tag: { role: "label" } });
    put(prng, page, { text: money(balance, loc, "symbol"), x: 60, y: 320, font: 72, tag: { role: "closing", key: "c", num: true } });
  }
  txs.forEach((t, i) => {
    const y = 620 + i * 170;
    const abs = Math.abs(t.amountMinor);
    put(prng, page, { text: t.description, x: 60, y, font: 40, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: fmtDate(t.date, dateFmt, loc.lang), x: 60, y: y + 58, font: 30, tag: { role: "date", row: i, table: true } });
    put(prng, page, { text: `${t.amountMinor < 0 ? minus : "+"}${money(abs, loc, "symbol")}`, right: 1020, y, font: 40, tag: { role: "amount", key: `a${i}`, row: i, table: true, num: true } });
  });
  page.height = 620 + n * 170 + 300;
  const truth: H1Truth = {
    docType: "transaction_screenshot", currency: loc.currency, exponent: exp, support: "clean",
    statement: { openingMinor: null, closingMinor: balance, periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: loc.lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs: [], engine: pickEngine(prng) });
}
