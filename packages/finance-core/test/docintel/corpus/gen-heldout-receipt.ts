// HELD-OUT receipt, invoice, credit note and wallet-screenshot generators. New layouts (tax summary table, fuel line with litres x price,
// dated hotel folio with deposit, line-item invoice with several VAT rates, credit note with negative amounts, wallet app with day
// group headers) and new wording; merchants, hotels and people are invented.
import { addDays, biasedDigits, fmtNum, genAmount, type NumFmt } from "./locale";
import { A4 } from "./gen-statement";
import { signed, type NegStyle } from "./gen-heldout-statement";
import { HLOCALES, HV, hdate, hmoney, unitBig, type HDateFmt, type HLang, type HLocale } from "./locale-heldout";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft, type Tag } from "./render";
import type { H1Transaction, H1Truth } from "./types";

const p2 = (n: number) => String(n).padStart(2, "0");
const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
const rateText = (bp: number, loc: HLocale) => String(bp / 100).replace(".", loc.nf.dec || ".");
const plainNf = (loc: HLocale): NumFmt => (loc.exp === 0 ? { th: ",", dec: "." } : loc.nf);
const tagOf = (role: Tag["role"], key?: string, extra: Partial<Tag> = {}): Tag => ({ role, ...(key ? { key, num: true } : {}), ...extra });
const biasedPrice = (prng: Prng, exp: number): number => {
  if (exp === 0) return prng.int(10, 80) * 100;
  const cents = prng.int(59, 3999);
  return prng.chance(0.4) ? Number(String(cents).split("").map((ch, i) => (i > 0 && prng.chance(0.5) ? prng.pick(["0", "8", "5", "1"]) : ch)).join("")) : cents;
};
const randomDate = (prng: Prng, maxMonth = 11) => `2026-${p2(prng.int(1, maxMonth))}-${p2(prng.int(1, 25))}`;
/** Tax documents use a EUR / GBP / KRW locale: the per-language VAT rates below do not apply to USD or CHF. */
const taxLocale = (prng: Prng, lang: HLang): HLocale => prng.pick(HLOCALES[lang].filter((l) => l.currency !== "USD" && l.currency !== "CHF"));
const timeText = (prng: Prng) => `${p2(prng.int(7, 21))}:${p2(prng.int(0, 59))}`;

// ---------------------------------------------------------------------------------------------------------------------
interface GVocab {
  merchants: string[]; address: string[]; items: string[]; total: string; incl: string; head: [string, string, string, string]; taxTotal: string;
  card: string; cash: string; change: string; thanks: string; rates: number[]; std: number;
}
const GV: Record<HLang, GVocab> = {
  de: { merchants: ["Markthalle Birkenau", "Kaufhaus Lindner & Söhne", "Feinkost Rosenhof"], address: ["Wiesenweg 14", "50667 Beispielburg", "Tel. 0221 5550 0142"], items: ["Landbrot 750g", "Vollkornbrötchen", "Bergkäse 250g", "Freilandeier 10er", "Birnen 1kg", "Rapsöl 1L", "Haferflocken 500g", "Tee Pfefferminze", "Zeitschrift Garten", "Kerzen 6er", "Spülmittel", "Schokolade Zartbitter"], total: "SUMME", incl: "inkl. {r}% MwSt", head: ["Steuersatz", "Netto", "MwSt", "Brutto"], taxTotal: "Summe MwSt", card: "Kartenzahlung ****{4}", cash: "Bargeld", change: "Wechselgeld", thanks: "Danke und bis bald", rates: [700, 1900], std: 1900 },
  it: { merchants: ["Alimentari del Borgo", "Emporio Valdoro", "Panificio Cedro Verde"], address: ["Via dei Platani 22", "20121 Borgovalle (MI)", "Tel. 02 5550 0142"], items: ["Pane casereccio", "Pasta di semola 500g", "Pecorino 200g", "Uova fresche x6", "Pere 1kg", "Olio extravergine 1L", "Biscotti secchi", "Tè al limone", "Rivista cucina", "Candele 6pz", "Detersivo piatti", "Cioccolato fondente"], total: "TOTALE COMPLESSIVO", incl: "di cui IVA {r}%", head: ["Aliquota", "Imponibile", "IVA", "Totale"], taxTotal: "Totale IVA", card: "Pagamento elettronico ****{4}", cash: "Contanti", change: "Resto", thanks: "Grazie e arrivederci", rates: [400, 1000, 2200], std: 2200 },
  nl: { merchants: ["Versmarkt De Linde", "Warenhuis Noordkade", "Bakkerij Duinzicht"], address: ["Lindelaan 9", "1011 AB Noordkade", "Tel. 020 555 0142"], items: ["Volkorenbrood", "Halfvolle melk 1L", "Oude kaas 250g", "Scharreleieren 10st", "Peren 1kg", "Zonnebloemolie 1L", "Havermout 500g", "Pepermuntthee", "Tijdschrift tuin", "Kaarsen 6st", "Afwasmiddel", "Pure chocolade"], total: "TOTAAL", incl: "waarvan {r}% btw", head: ["Tarief", "Excl.", "BTW", "Incl."], taxTotal: "Totaal BTW", card: "Pinbetaling ****{4}", cash: "Contant", change: "Wisselgeld", thanks: "Bedankt en tot ziens", rates: [900, 2100], std: 2100 },
  pt: { merchants: ["Mercearia do Vale", "Armazém Ribeira Alta", "Padaria Cedro Azul"], address: ["Rua das Acácias 31", "1100-150 Vale Dourado", "Tel. 21 555 0142"], items: ["Pão alentejano", "Leite meio-gordo 1L", "Queijo da serra", "Ovos de campo x6", "Peras 1kg", "Azeite virgem 1L", "Flocos de aveia", "Chá de hortelã", "Revista jardim", "Velas 6un", "Detergente loiça", "Chocolate negro"], total: "TOTAL A PAGAR", incl: "IVA incluído {r}%", head: ["Taxa", "Base", "IVA", "Total"], taxTotal: "Total de IVA", card: "Multibanco ****{4}", cash: "Numerário", change: "Troco", thanks: "Obrigado pela preferência", rates: [600, 1300, 2300], std: 2300 },
  es: { merchants: ["Colmado Valle Claro", "Almacén Los Cedros", "Horno El Mirador"], address: ["Calle Acacias 18", "46001 Valleclaro", "Tel. 960 555 014"], items: ["Pan de hogaza", "Leche semidesnatada 1L", "Queso curado 250g", "Huevos camperos x6", "Peras 1kg", "Aceite de girasol 1L", "Copos de avena", "Infusión menta", "Revista jardín", "Velas 6u", "Lavavajillas", "Chocolate negro"], total: "TOTAL A PAGAR", incl: "IVA {r}% incluido", head: ["Tipo", "Base", "Cuota", "Total"], taxTotal: "Cuota total IVA", card: "Pago con tarjeta ****{4}", cash: "Metálico", change: "Devolución", thanks: "Gracias, vuelva pronto", rates: [400, 1000, 2100], std: 2100 },
  fr: { merchants: ["Comptoir des Platanes", "Halle Lamartine", "Boulangerie du Vallon"], address: ["8 impasse des Cèdres", "69002 Valmont", "Tél. 04 78 55 01 42"], items: ["Pain de campagne", "Lait entier 1L", "Comté 250g", "Oeufs plein air x6", "Poires 1kg", "Huile de colza 1L", "Flocons d'avoine", "Infusion menthe", "Magazine jardin", "Bougies x6", "Liquide vaisselle", "Chocolat noir"], total: "NET À PAYER", incl: "dont TVA {r}%", head: ["Taux", "HT", "TVA", "TTC"], taxTotal: "Total TVA", card: "Paiement carte ****{4}", cash: "Comptant", change: "Monnaie rendue", thanks: "À bientôt", rates: [550, 1000, 2000], std: 2000 },
  en: { merchants: ["Ashgrove Corner Stores", "Tidewater Provisions", "Larkin & Daughters"], address: ["27 Bramble Lane", "Fenwick FN4 2QR", "Tel 01632 960142"], items: ["Seeded loaf", "Semi-skimmed milk 2pt", "Mature cheddar 400g", "Free-range eggs x6", "Pears 1kg", "Rapeseed oil 1L", "Porridge oats 1kg", "Peppermint tea", "Garden magazine", "Candles x6", "Washing-up liquid", "Dark chocolate"], total: "TOTAL DUE", incl: "includes VAT {r}%", head: ["Rate", "Net", "VAT", "Gross"], taxTotal: "Total VAT", card: "Card payment ****{4}", cash: "Cash tendered", change: "Change due", thanks: "Thanks for shopping with us", rates: [500, 2000], std: 2000 },
  ko: { merchants: ["해든마트 본점", "푸른솔 슈퍼", "새벽 베이커리"], address: ["서울특별시 푸른구 솔길 14", "전화 02-555-0142"], items: ["식빵", "우유 1L", "체다 치즈 200g", "계란 10구", "배 1kg", "식용유 900ml", "오트밀 500g", "보리차", "원예 잡지", "양초 6입", "주방세제", "다크 초콜릿"], total: "합계", incl: "부가세 {r}% 포함", head: ["세율", "공급가", "부가세", "합계"], taxTotal: "부가세 합계", card: "카드결제 ****{4}", cash: "현금", change: "거스름돈", thanks: "이용해 주셔서 감사합니다", rates: [1000], std: 1000 },
};

const W = 600;
const [LEFT, RIGHT, FS, PS] = [36, 564, 22, 30];

function receiptTop(prng: Prng, page: DPage, loc: HLocale, merchant: string, address: string[], date: string, fmt: HDateFmt): number {
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  let y = 40;
  place({ text: merchant, cx: W / 2, y, font: 30, tag: tagOf("merchant") });
  y += 44;
  for (const line of address) { place({ text: line, cx: W / 2, y, font: 20, tag: tagOf("meta") }); y += 26; }
  y += 14;
  place({ text: hdate(date, fmt, loc.lang), x: LEFT, y, tag: tagOf("date") });
  place({ text: timeText(prng), right: RIGHT, y, tag: tagOf("meta") });
  return y + PS + 16;
}

function payment(prng: Prng, page: DPage, loc: HLocale, G: GVocab, total: number, y: number, eqs: string[][], allowCash: boolean): number {
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const step = 1000 * 10 ** Math.max(0, loc.exp - 2);
  const cash = allowCash && prng.chance(0.4) ? Math.ceil(total / step) * step : 0;
  const num = (v: number) => fmtNum(v, loc.exp, loc.nf);
  if (cash > total) {
    place({ text: G.cash, x: LEFT, y, tag: tagOf("label") }); place({ text: num(cash), right: RIGHT, y, tag: tagOf("meta", "cs") }); y += PS;
    place({ text: G.change, x: LEFT, y, tag: tagOf("label") }); place({ text: num(cash - total), right: RIGHT, y, tag: tagOf("meta", "ch") }); y += PS;
    eqs.push(["t", "cs", "ch"]);
  } else {
    place({ text: fill(G.card, { "4": biasedDigits(prng, 4) }), x: LEFT, y, tag: tagOf("label") });
    place({ text: num(total), right: RIGHT, y, tag: tagOf("meta", "n") });
    y += PS;
    eqs.push(["t", "n"]);
  }
  return y;
}

/**
 * Receipt with several tax rates: every item carries a rate letter, the printed prices include tax, and a tax summary table lists net,
 * tax and gross per rate followed by the total tax. Truth: tax = the sum of the per-rate taxes ("total VAT" line), taxIncluded, no subtotal.
 */
export function buildMultiTax(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = taxLocale(prng, lang);
  const G = GV[lang];
  const { exp } = loc;
  const names = prng.shuffle(G.items);
  const items = Array.from({ length: Math.min(prng.int(6, 10), names.length) }, (_, i) => {
    const qty = prng.chance(0.2) ? prng.int(2, 3) : 1;
    const unit = biasedPrice(prng, exp);
    return { name: names[i], qty, unit, amount: qty * unit, cls: prng.int(0, G.rates.length - 1) };
  });
  if (G.rates.length > 1 && items.every((it) => it.cls === items[0].cls)) items[1].cls = (items[0].cls + 1) % G.rates.length;
  const groups = G.rates.map((bp, c) => {
    const gross = items.filter((it) => it.cls === c).reduce((s, it) => s + it.amount, 0);
    const vat = Math.round((gross * bp) / (10_000 + bp));
    return { c, bp, gross, vat, net: gross - vat };
  }).filter((g) => g.gross > 0);
  const total = items.reduce((s, it) => s + it.amount, 0);
  const vatTotal = groups.reduce((s, g) => s + g.vat, 0);

  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const num = (v: number) => fmtNum(v, exp, loc.nf);
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = receiptTop(prng, page, loc, merchant, G.address, date, prng.pick(loc.dates));
  items.forEach((it, i) => {
    place({ text: it.name, x: LEFT, y, tag: { role: "desc", row: i, table: true } });
    place({ text: num(it.amount), right: 500, y, tag: { role: "item", key: `i${i}`, row: i, table: true, num: true } });
    place({ text: String.fromCharCode(65 + it.cls), right: RIGHT, y, tag: { role: "meta", row: i, table: true } });
    y += PS;
    if (it.qty > 1) { place({ text: `${it.qty} x ${num(it.unit)}`, x: LEFT + 24, y, font: 20, tag: { role: "meta", row: i, table: true } }); y += 26; }
  });
  y += 12;
  place({ text: G.total, x: LEFT, y, font: 26, tag: tagOf("label") });
  place({ text: hmoney(total, loc, "symbol"), right: RIGHT, y, font: 26, tag: tagOf("total", "t") });
  y += PS + 14;
  const cols = { net: 250, vat: 400, gross: RIGHT };
  place({ text: G.head[0], x: LEFT, y, font: 20, tag: tagOf("header") });
  place({ text: G.head[1], right: cols.net, y, font: 20, tag: tagOf("header") });
  place({ text: G.head[2], right: cols.vat, y, font: 20, tag: tagOf("header") });
  place({ text: G.head[3], right: cols.gross, y, font: 20, tag: tagOf("header") });
  y += 28;
  for (const g of groups) {
    place({ text: `${String.fromCharCode(65 + g.c)} ${rateText(g.bp, loc)}%`, x: LEFT, y, font: 20, tag: tagOf("label") });
    place({ text: num(g.net), right: cols.net, y, font: 20, tag: tagOf("summary", `n${g.c}`) });
    place({ text: num(g.vat), right: cols.vat, y, font: 20, tag: tagOf("tax", `v${g.c}`) });
    place({ text: num(g.gross), right: cols.gross, y, font: 20, tag: tagOf("summary", `g${g.c}`) });
    y += 28;
    eqs.push([`n${g.c}`, `v${g.c}`, `g${g.c}`], [`g${g.c}`, ...items.flatMap((it, i) => (it.cls === g.c ? [`i${i}`] : []))]);
  }
  place({ text: G.taxTotal, x: LEFT, y, font: 20, tag: tagOf("label") });
  place({ text: num(vatTotal), right: cols.vat, y, font: 20, tag: tagOf("tax", "x") });
  y += PS + 12;
  eqs.push(groups.map((g) => `g${g.c}`).concat("t"), groups.map((g) => `v${g.c}`).concat("x"));
  y = payment(prng, page, loc, G, total, y, eqs, true);
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: tagOf("meta") });
  page.height = y + 260;

  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: exp, merchant, date, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vatTotal, tip: null, discount: null, total },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface FVocab { stations: string[]; fuels: string[]; pump: string; head: [string, string, string] }
const FV: Partial<Record<HLang, FVocab>> = {
  de: { stations: ["Tankstelle Birkenau Süd", "Autohof Nordheide", "Raststätte Rosenhof"], fuels: ["Super E10", "Diesel", "Super Plus"], pump: "Zapfsäule", head: ["Menge L", "Preis/L", "Betrag"] },
  it: { stations: ["Stazione di Servizio Valdoro", "Area di Servizio Borgo Nord", "Carburanti Cedro Verde"], fuels: ["Benzina senza piombo", "Gasolio", "Benzina 98"], pump: "Erogatore", head: ["Litri", "Prezzo/L", "Importo"] },
  nl: { stations: ["Tankstation Noordkade", "Pompstation De Linde", "Brandstof Duinzicht"], fuels: ["Euro 95", "Diesel", "Euro 98"], pump: "Pomp", head: ["Liters", "Prijs/L", "Bedrag"] },
  pt: { stations: ["Posto de Abastecimento Vale", "Bomba Ribeira Alta", "Combustíveis Cedro Azul"], fuels: ["Gasolina 95", "Gasóleo", "Gasolina 98"], pump: "Bomba", head: ["Litros", "Preço/L", "Valor"] },
  ko: { stations: ["한울 주유소", "푸른솔 셀프주유소", "새벽 에너지"], fuels: ["휘발유", "경유", "고급휘발유"], pump: "주유기", head: ["주유량(L)", "단가", "금액"] },
  en: { stations: ["Fenwick Road Services", "Tidewater Forecourt", "Larkin Fuels"], fuels: ["Unleaded", "Diesel", "Super Unleaded"], pump: "Pump", head: ["Litres", "Price/L", "Amount"] },
};

/**
 * Fuel receipt: one line with litres, price per litre and amount (litres x price, rounded to the minor unit), optional shop items,
 * tax included, payment by card. Truth lineItems: the fuel (described by its name only) and the shop items.
 */
export function buildFuel(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = taxLocale(prng, lang);
  const G = GV[lang];
  const F = FV[lang]!;
  const { exp } = loc;
  const q100 = prng.int(1500, 7500);
  const price = exp === 0 ? prng.int(1400, 2100) : prng.int(1450, 2150);
  const fuelAmount = exp === 0 ? Math.round((q100 * price) / 100) : Math.round((q100 * price) / 1000);
  const shopNames = prng.shuffle(G.items).slice(0, prng.int(0, 2));
  const shop = shopNames.map((name) => ({ name, amount: biasedPrice(prng, exp) }));
  const fuelName = prng.pick(F.fuels);
  const total = fuelAmount + shop.reduce((s, it) => s + it.amount, 0);
  const vat = Math.round((total * G.std) / (10_000 + G.std));

  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const num = (v: number) => fmtNum(v, exp, loc.nf);
  const station = prng.pick(F.stations);
  const date = randomDate(prng);
  let y = receiptTop(prng, page, loc, station, G.address.slice(0, 2), date, prng.pick(loc.dates));
  place({ text: `${F.pump} ${prng.int(1, 12)}`, x: LEFT, y, tag: tagOf("meta") });
  y += PS;
  place({ text: F.head[0], right: 300, y, font: 20, tag: tagOf("header") });
  place({ text: F.head[1], right: 430, y, font: 20, tag: tagOf("header") });
  place({ text: F.head[2], right: RIGHT, y, font: 20, tag: tagOf("header") });
  y += 28;
  place({ text: fuelName, x: LEFT, y, tag: { role: "desc", row: 0, table: true } });
  place({ text: fmtNum(q100, 2, plainNf(loc)), right: 300, y, tag: { role: "qty", key: "q", row: 0, table: true, num: true } });
  place({ text: exp === 0 ? fmtNum(price, 0, loc.nf) : fmtNum(price, 3, loc.nf), right: 430, y, tag: { role: "unit", key: "u", row: 0, table: true, num: true } });
  place({ text: num(fuelAmount), right: RIGHT, y, tag: { role: "item", key: "i0", row: 0, table: true, num: true } });
  y += PS;
  eqs.push(["q", "u", "i0"]);
  shop.forEach((it, k) => {
    place({ text: it.name, x: LEFT, y, tag: { role: "desc", row: k + 1, table: true } });
    place({ text: num(it.amount), right: RIGHT, y, tag: { role: "item", key: `i${k + 1}`, row: k + 1, table: true, num: true } });
    y += PS;
  });
  eqs.push([...Array.from({ length: shop.length + 1 }, (_, k) => `i${k}`), "t"]);
  y += 12;
  place({ text: G.total, x: LEFT, y, font: 26, tag: tagOf("label") });
  place({ text: hmoney(total, loc, "symbol"), right: RIGHT, y, font: 26, tag: tagOf("total", "t") });
  y += PS;
  place({ text: fill(G.incl, { r: rateText(G.std, loc) }), x: LEFT, y, font: 20, tag: tagOf("label") });
  place({ text: num(vat), right: RIGHT, y, font: 20, tag: tagOf("tax", "x") });
  y += PS + 12;
  y = payment(prng, page, loc, G, total, y, eqs, false);
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: tagOf("meta") });
  page.height = y + 260;

  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: exp, merchant: station, date, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vat, tip: null, discount: null, total },
    lineItems: [{ description: fuelName, amountMinor: fuelAmount }, ...shop.map((it) => ({ description: it.name, amountMinor: it.amount }))],
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface HotelVocab {
  hotels: string[]; title: string; room: string; guest: string; arrival: string; departure: string; folio: string; cols: [string, string, string];
  total: string; vat: string; deposit: string; due: string; bp: number;
  items: { room: string; bf: string; park: string; mini: string; spa: string; city: string; svc: string };
}
const HOT: Partial<Record<HLang, HotelVocab>> = {
  en: { hotels: ["Hotel Kestrel Point", "The Wexcombe Arms"], title: "Guest Folio", room: "Room", guest: "Guest", arrival: "Arrival", departure: "Departure", folio: "Folio date", cols: ["Date", "Charge", "Amount"], total: "Total charges", vat: "includes VAT {r}%", deposit: "Deposit received", due: "Balance to pay", bp: 2000, items: { room: "Room {n} - overnight stay", bf: "Breakfast buffet", park: "Car park", mini: "Minibar", spa: "Spa access", city: "Tourist levy", svc: "Service charge 10%" } },
  de: { hotels: ["Hotel Seeblick Birkenau", "Gasthof Rosenhof"], title: "Gästerechnung", room: "Zimmer", guest: "Gast", arrival: "Anreise", departure: "Abreise", folio: "Rechnungsdatum", cols: ["Datum", "Leistung", "Betrag"], total: "Gesamtbetrag", vat: "inkl. {r}% MwSt", deposit: "Anzahlung erhalten", due: "Restbetrag", bp: 700, items: { room: "Zimmer {n} - Übernachtung", bf: "Frühstücksbuffet", park: "Tiefgarage", mini: "Minibar", spa: "Wellnessbereich", city: "Kurtaxe", svc: "Servicegebühr 10%" } },
  it: { hotels: ["Albergo Borgo Antico", "Hotel Valdoro"], title: "Conto dell'ospite", room: "Camera", guest: "Ospite", arrival: "Arrivo", departure: "Partenza", folio: "Data conto", cols: ["Data", "Descrizione", "Importo"], total: "Totale addebiti", vat: "IVA {r}% inclusa", deposit: "Caparra versata", due: "Saldo da pagare", bp: 1000, items: { room: "Camera {n} - pernottamento", bf: "Colazione a buffet", park: "Parcheggio", mini: "Minibar", spa: "Accesso spa", city: "Imposta di soggiorno", svc: "Servizio 10%" } },
  es: { hotels: ["Hotel Valle Claro", "Hostal Los Cedros"], title: "Cuenta del huésped", room: "Habitación", guest: "Huésped", arrival: "Llegada", departure: "Salida", folio: "Fecha de cuenta", cols: ["Fecha", "Concepto", "Importe"], total: "Total cargos", vat: "IVA {r}% incluido", deposit: "Depósito recibido", due: "Pendiente de pago", bp: 1000, items: { room: "Habitación {n} - noche", bf: "Desayuno buffet", park: "Aparcamiento", mini: "Minibar", spa: "Acceso spa", city: "Tasa turística", svc: "Servicio 10%" } },
  fr: { hotels: ["Hôtel du Vallon", "Auberge des Platanes"], title: "Note de séjour", room: "Chambre", guest: "Client", arrival: "Arrivée", departure: "Départ", folio: "Date de la note", cols: ["Date", "Prestation", "Montant"], total: "Total des prestations", vat: "dont TVA {r}%", deposit: "Acompte versé", due: "Reste à payer", bp: 1000, items: { room: "Chambre {n} - nuitée", bf: "Petit-déjeuner buffet", park: "Parking", mini: "Minibar", spa: "Accès spa", city: "Taxe de séjour", svc: "Service 10%" } },
  nl: { hotels: ["Hotel Duinzicht", "Herberg De Linde"], title: "Gastenrekening", room: "Kamer", guest: "Gast", arrival: "Aankomst", departure: "Vertrek", folio: "Rekeningdatum", cols: ["Datum", "Omschrijving", "Bedrag"], total: "Totaal kosten", vat: "incl. {r}% btw", deposit: "Aanbetaling ontvangen", due: "Nog te betalen", bp: 900, items: { room: "Kamer {n} - overnachting", bf: "Ontbijtbuffet", park: "Parkeren", mini: "Minibar", spa: "Toegang wellness", city: "Toeristenbelasting", svc: "Bedieningsgeld 10%" } },
};

/**
 * Hotel guest folio: header block (room, guest, arrival, departure, folio date), dated charge lines (nights, breakfasts, extras, a
 * non-VAT tourist levy, on some seeds a 10% service charge line), total charges (VAT included), a deposit already paid and the
 * balance to pay. Truth: total = total charges BEFORE the deposit, date = folio date (= departure), service charge and levy are
 * ordinary line items, tax = the VAT included in the total.
 */
export function buildFolio(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = taxLocale(prng, lang);
  const H = HOT[lang]!;
  const V = HV[lang];
  const { exp } = loc;
  const nights = prng.int(2, 4);
  const arrival = randomDate(prng);
  const departure = addDays(arrival, nights);
  const roomNo = String(prng.int(101, 640));
  const rate = prng.int(8000, 22_000);
  const lines: Array<{ date: string; desc: string; amount: number; levy: boolean }> = [];
  for (let k = 0; k < nights; k++) lines.push({ date: addDays(arrival, k), desc: fill(H.items.room, { n: roomNo }), amount: rate, levy: false });
  for (let k = 1; k <= nights; k++) if (prng.chance(0.7)) lines.push({ date: addDays(arrival, k), desc: H.items.bf, amount: prng.int(1200, 2200) * (prng.chance(0.4) ? 2 : 1), levy: false });
  if (prng.chance(0.5)) lines.push({ date: addDays(arrival, 0), desc: H.items.park, amount: prng.int(1500, 3200) * nights, levy: false });
  if (prng.chance(0.4)) lines.push({ date: addDays(arrival, 1), desc: H.items.mini, amount: prng.int(450, 2800), levy: false });
  if (prng.chance(0.3)) lines.push({ date: addDays(arrival, 1), desc: H.items.spa, amount: prng.int(1800, 4200), levy: false });
  const levy = prng.int(150, 450);
  for (let k = 0; k < nights; k++) lines.push({ date: addDays(arrival, k), desc: H.items.city, amount: levy, levy: true });
  lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (ordinal % 3 === 1) {
    const base = lines.filter((l) => !l.levy).reduce((s, l) => s + l.amount, 0);
    lines.push({ date: departure, desc: H.items.svc, amount: Math.round(base / 10), levy: false });
  }
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const taxable = lines.filter((l) => !l.levy).reduce((s, l) => s + l.amount, 0);
  const vat = Math.round((taxable * H.bp) / (10_000 + H.bp));
  const deposit = Math.min(Math.max(1000, Math.round((total * prng.pick([0.2, 0.3, 0.5])) / 1000) * 1000), Math.floor(total / 2 / 100) * 100);
  const due = total - deposit;

  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  const hotel = prng.pick(H.hotels);
  const fmt = prng.pick(loc.dates);
  const rowFmt = loc.yearless[0];
  const neg: NegStyle = ordinal % 2 === 0 ? "lead" : "paren";
  put(prng, page, { text: hotel, x: 105, y: 100, font: 44, tag: tagOf("merchant") });
  GV[lang].address.slice(0, 2).forEach((text, k) => put(prng, page, { text, x: 105, y: 170 + k * 40, font: 28, tag: tagOf("meta") }));
  put(prng, page, { text: H.title, right: 1549, y: 100, font: 52, tag: tagOf("furniture") });
  const info: Array<[string, string, Tag]> = [
    [H.room, roomNo, tagOf("meta")], [H.guest, prng.pick(V.holders), tagOf("meta")], [H.arrival, hdate(arrival, fmt, lang), tagOf("meta")], [H.departure, hdate(departure, fmt, lang), tagOf("meta")],
  ];
  info.forEach(([name, value, t], k) => {
    put(prng, page, { text: name, x: 105, y: 330 + k * 46, tag: tagOf("label") });
    put(prng, page, { text: value, x: 420, y: 330 + k * 46, tag: t });
  });
  put(prng, page, { text: H.folio, x: 1000, y: 330, tag: tagOf("label") });
  put(prng, page, { text: hdate(departure, fmt, lang), right: 1549, y: 376, tag: tagOf("date") });
  const hy = 620;
  put(prng, page, { text: H.cols[0], x: 105, y: hy, tag: tagOf("header") });
  put(prng, page, { text: H.cols[1], x: 360, y: hy, tag: tagOf("header") });
  put(prng, page, { text: H.cols[2], right: 1549, y: hy, tag: tagOf("header") });
  lines.forEach((l, i) => {
    const y = hy + 52 + i * 46;
    put(prng, page, { text: hdate(l.date, rowFmt, lang), x: 105, y, tag: { role: "meta", row: i, table: true } });
    put(prng, page, { text: l.desc, x: 360, y, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: fmtNum(l.amount, exp, loc.nf), right: 1549, y, tag: { role: "item", key: `i${i}`, row: i, table: true, num: true } });
  });
  let y = hy + 52 + lines.length * 46 + 40;
  const totals: Array<[string, string, Tag["role"], string]> = [
    [H.total, hmoney(total, loc, "symbol"), "total", "t"], [fill(H.vat, { r: rateText(H.bp, loc) }), fmtNum(vat, exp, loc.nf), "tax", "x"],
    [H.deposit, signed(-deposit, loc, neg), "summary", "d"], [H.due, hmoney(due, loc, "symbol"), "summary", "due"],
  ];
  for (const [name, text, role, key] of totals) {
    put(prng, page, { text: name, x: 900, y, tag: tagOf("label") });
    put(prng, page, { text, right: 1549, y, tag: tagOf(role, key) });
    y += 46;
  }
  eqs.push([...lines.map((_, i) => `i${i}`), "t"], ["t", "d", "due"]);

  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: exp, merchant: hotel, date: departure, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vat, tip: null, discount: null, total },
    lineItems: lines.map((l) => ({ description: l.desc, amountMinor: l.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface IVocab {
  sellers: string[]; clients: string[]; items: string[]; title: string; creditTitle: string; no: string; creditNo: string; issue: string; due: string; terms: string; billTo: string;
  head: [string, string, string, string, string, string, string]; unit: string; net: string; vatOn: string; totalVat: string; gross: string; creditGross: string;
  refers: string; reason: string[]; offset: string; rates: number[];
}
const IV: Partial<Record<HLang, IVocab>> = {
  de: { sellers: ["Rosenhof Mediendesign GmbH", "Birkenau Werkstätten KG"], clients: ["Seeblick Gastronomie GmbH", "Mathilda Kronberger Praxis"], items: ["Wartung Kassensystem", "Cloud-Speicher 100 GB", "Beratung Menüplanung", "Speisekarten gedruckt", "Anfahrt pauschal", "Schulung Personal", "Verbrauchsmaterial"], title: "Rechnung", creditTitle: "Gutschrift", no: "Beleg-Nr.", creditNo: "Gutschriftsnr.", issue: "Belegdatum", due: "Zahlbar bis", terms: "Zahlungsbedingung: netto {n} Tage", billTo: "Rechnungsempfänger", head: ["Pos.", "Bezeichnung", "Menge", "Einh.", "Preis", "USt.", "Gesamt netto"], unit: "Stk.", net: "Summe netto", vatOn: "USt. {r}% auf {b}", totalVat: "Summe USt.", gross: "Rechnungsbetrag brutto", creditGross: "Gutschrift brutto", refers: "Bezug: Rechnung {no} vom {d}", reason: ["Retoure beschädigte Ware", "Preiskorrektur", "Nachlass wegen Verzögerung"], offset: "Der Betrag wird mit Ihrer nächsten Rechnung verrechnet.", rates: [700, 1900] },
  it: { sellers: ["Studio Cedro Verde S.r.l.", "Officine Valdoro S.n.c."], clients: ["Trattoria del Borgo S.a.s.", "Giulia Brambilla Architetto"], items: ["Manutenzione sistema cassa", "Archiviazione cloud 100 GB", "Consulenza menù", "Menù stampati", "Trasferta forfettaria", "Formazione personale", "Materiale di consumo"], title: "Fattura", creditTitle: "Nota di credito", no: "Documento n.", creditNo: "Nota n.", issue: "Data documento", due: "Scadenza", terms: "Condizioni di pagamento: {n} gg data fattura", billTo: "Spett.le", head: ["N.", "Descrizione", "Q.tà", "U.M.", "Prezzo", "IVA", "Imponibile"], unit: "pz", net: "Totale imponibile", vatOn: "IVA {r}% su {b}", totalVat: "Totale IVA", gross: "Totale documento", creditGross: "Totale nota di credito", refers: "Rif. fattura {no} del {d}", reason: ["Reso merce danneggiata", "Correzione prezzo", "Sconto per ritardo"], offset: "L'importo sarà compensato con la prossima fattura.", rates: [1000, 2200] },
  nl: { sellers: ["Studio Duinzicht B.V.", "Werkplaats Noordkade B.V."], clients: ["Eetcafé De Linde B.V.", "Sanne Vermeulen Praktijk"], items: ["Onderhoud kassasysteem", "Cloudopslag 100 GB", "Advies menuplanning", "Menukaarten gedrukt", "Voorrijkosten", "Training personeel", "Verbruiksmateriaal"], title: "Factuur", creditTitle: "Creditnota", no: "Factuurnr.", creditNo: "Creditnotanr.", issue: "Factuurdatum", due: "Vervaldatum", terms: "Betalingsvoorwaarden: {n} dagen netto", billTo: "Factuuradres", head: ["Nr.", "Omschrijving", "Aantal", "Eenh.", "Prijs", "BTW", "Totaal excl."], unit: "st.", net: "Subtotaal excl. btw", vatOn: "BTW {r}% over {b}", totalVat: "Totaal BTW", gross: "Totaal incl. btw", creditGross: "Totaal creditnota", refers: "Betreft factuur {no} van {d}", reason: ["Retour beschadigde goederen", "Prijscorrectie", "Korting wegens vertraging"], offset: "Het bedrag wordt verrekend met uw volgende factuur.", rates: [900, 2100] },
  pt: { sellers: ["Estúdio Cedro Azul, Lda.", "Oficinas Ribeira Alta, S.A."], clients: ["Tasca do Vale, Lda.", "Inês Albuquerque - Consultório"], items: ["Manutenção do sistema de caixa", "Armazenamento cloud 100 GB", "Consultoria de ementas", "Ementas impressas", "Deslocação", "Formação de pessoal", "Material consumível"], title: "Fatura", creditTitle: "Nota de crédito", no: "Fatura n.º", creditNo: "Nota n.º", issue: "Data do documento", due: "Vencimento", terms: "Condições de pagamento: {n} dias", billTo: "Cliente", head: ["N.º", "Designação", "Qtd.", "Un.", "Preço", "IVA", "Valor líquido"], unit: "un.", net: "Total líquido", vatOn: "IVA {r}% sobre {b}", totalVat: "Total de IVA", gross: "Total a pagar", creditGross: "Total da nota de crédito", refers: "Ref. fatura {no} de {d}", reason: ["Devolução de mercadoria danificada", "Correção de preço", "Desconto por atraso"], offset: "O valor será abatido na próxima fatura.", rates: [1300, 2300] },
  es: { sellers: ["Estudio Los Cedros S.L.", "Talleres Valle Claro S.A."], clients: ["Mesón El Mirador S.L.", "Marta Echeverría Consulta"], items: ["Mantenimiento del TPV", "Almacenamiento cloud 100 GB", "Asesoría de carta", "Cartas impresas", "Desplazamiento", "Formación del personal", "Material fungible"], title: "Factura", creditTitle: "Factura rectificativa", no: "N.º documento", creditNo: "N.º rectificativa", issue: "Fecha del documento", due: "Fecha de vencimiento", terms: "Condiciones de pago: {n} días", billTo: "Cliente", head: ["N.º", "Concepto", "Uds.", "Medida", "Precio", "IVA", "Base"], unit: "ud.", net: "Base imponible", vatOn: "IVA {r}% sobre {b}", totalVat: "Total IVA", gross: "Total factura", creditGross: "Total rectificativa", refers: "Rectifica la factura {no} de {d}", reason: ["Devolución de mercancía dañada", "Corrección de precio", "Descuento por retraso"], offset: "El importe se descontará de su próxima factura.", rates: [1000, 2100] },
  en: { sellers: ["Fenwick Print & Signage Ltd", "Tidewater Systems Ltd"], clients: ["The Wexcombe Arms", "Imogen Tarrant-Bell Studio"], items: ["Till system maintenance", "Cloud storage 100 GB", "Menu planning advice", "Printed menus", "Call-out charge", "Staff training", "Consumables"], title: "Tax Invoice", creditTitle: "Credit Note", no: "Document no.", creditNo: "Credit note no.", issue: "Tax point", due: "Payment due", terms: "Terms: {n} days net", billTo: "Invoice to", head: ["No.", "Item", "Qty", "Unit", "Price", "VAT", "Net total"], unit: "ea", net: "Total net", vatOn: "VAT {r}% on {b}", totalVat: "Total VAT", gross: "Amount payable", creditGross: "Credit total", refers: "Against invoice {no} dated {d}", reason: ["Returned damaged goods", "Price correction", "Allowance for late delivery"], offset: "The credit will be applied to your next invoice.", rates: [500, 2000] },
  fr: { sellers: ["Atelier du Vallon SARL", "Établissements Lamartine SAS"], clients: ["Brasserie des Platanes SARL", "Élodie Marchetti Cabinet"], items: ["Maintenance du logiciel de caisse", "Stockage cloud 100 Go", "Conseil carte des menus", "Menus imprimés", "Frais de déplacement", "Formation du personnel", "Fournitures"], title: "Facture", creditTitle: "Avoir", no: "Pièce n°", creditNo: "Avoir n°", issue: "Date de pièce", due: "Échéance", terms: "Conditions : paiement à {n} jours", billTo: "Client", head: ["N°", "Libellé", "Qté", "Unité", "Prix HT", "TVA", "Montant HT"], unit: "u.", net: "Total HT", vatOn: "TVA {r}% sur {b}", totalVat: "Total TVA", gross: "Net à payer TTC", creditGross: "Total de l'avoir TTC", refers: "Se rapporte à la facture {no} du {d}", reason: ["Retour de marchandise abîmée", "Correction de prix", "Remise pour retard"], offset: "Le montant sera déduit de votre prochaine facture.", rates: [550, 2000] },
};

/**
 * Invoice with a line-item table (position, description, quantity, unit, unit price, VAT rate, net amount), VAT per rate, total VAT and
 * gross total, payment terms and (on two of three seeds) an explicit due date. With `credit` the document is a credit note: the same
 * layout, a reference to the original invoice, every amount printed negative (leading or trailing minus), no due date.
 * Truth: amounts are the printed magnitudes with their sign (a credit note is negative throughout), tax = the sum of the per-rate
 * VAT, dueDate = null when only the payment terms are printed.
 */
export function buildInvoiceH(prng: Prng, ordinal: number, family: string, langs: readonly HLang[], credit: boolean): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = taxLocale(prng, lang);
  const V = IV[lang]!;
  const { exp } = loc;
  const sign = credit ? -1 : 1;
  const neg: NegStyle = ordinal % 2 === 0 ? "lead" : "trail";
  const date = randomDate(prng);
  const termDays = prng.pick([14, 30]);
  const showDue = !credit && ordinal % 3 !== 2;
  const dueDate = showDue ? addDays(date, termDays) : null;
  const fmt: HDateFmt = prng.pick(loc.dates);
  const seller = prng.pick(V.sellers);
  const names = prng.shuffle(V.items);
  const rows = Array.from({ length: prng.int(3, 6) }, (_, i) => {
    const tenths = prng.chance(0.25) ? prng.int(15, 95) : prng.int(1, 12) * 10;
    const unit = genAmount(prng, exp, exp === 0 ? 4 : 0.6);
    return { name: names[i], tenths, unit, amount: Math.round((tenths * unit) / 10), cls: prng.int(0, V.rates.length - 1) };
  });
  if (V.rates.length > 1 && rows.every((r) => r.cls === rows[0].cls) && ordinal % 2 === 0) rows[1].cls = (rows[0].cls + 1) % V.rates.length;
  const groups = V.rates.map((bp, c) => {
    const net = rows.filter((r) => r.cls === c).reduce((s, r) => s + r.amount, 0);
    return { c, bp, net, vat: Math.round((net * bp) / 10_000) };
  }).filter((g) => g.net > 0);
  const sub = rows.reduce((s, r) => s + r.amount, 0);
  const tax = groups.reduce((s, g) => s + g.vat, 0);
  const total = sub + tax;
  const num = (v: number) => fmtNum(v, exp, loc.nf);
  const amt = (v: number, symbol = false) => signed(sign * v, loc, neg, { symbol: symbol ? loc : null });
  const qtyText = (tenths: number) => (tenths % 10 === 0 ? String(tenths / 10) : String(tenths / 10).replace(".", loc.nf.dec || "."));

  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  put(prng, page, { text: seller, x: 105, y: 100, font: 44, tag: tagOf("merchant") });
  put(prng, page, { text: credit ? V.creditTitle : V.title, right: 1549, y: 100, font: 52, tag: tagOf("furniture") });
  const docNo = `${credit ? "CN" : "RE"}-2026-${biasedDigits(prng, 4)}`;
  const meta: Array<[string, string, Tag]> = [[credit ? V.creditNo : V.no, docNo, tagOf("meta")], [V.issue, hdate(date, fmt, lang), tagOf("date")]];
  if (dueDate) meta.push([V.due, hdate(dueDate, fmt, lang), tagOf("date")]);
  if (credit) {
    const original = `RE-2026-${biasedDigits(prng, 4)}`;
    meta.push(["", fill(V.refers, { no: original, d: hdate(addDays(date, -prng.int(8, 40)), fmt, lang) }), tagOf("meta")]);
    meta.push(["", prng.pick(V.reason), tagOf("meta")]);
  }
  meta.forEach(([name, value, t], k) => {
    const y = 250 + k * 46;
    if (name) { put(prng, page, { text: name, x: 105, y, tag: tagOf("label") }); put(prng, page, { text: value, x: 520, y, tag: t }); } else put(prng, page, { text: value, x: 105, y, tag: t });
  });
  put(prng, page, { text: V.billTo, x: 1000, y: 250, font: 28, tag: tagOf("label") });
  put(prng, page, { text: prng.pick(V.clients), x: 1000, y: 296, tag: tagOf("meta") });
  const hy = 620;
  const [posR, descX, qtyR, unitX, priceR, vatR, amtR] = [150, 190, 860, 890, 1170, 1290, 1549];
  const head = V.head;
  put(prng, page, { text: head[0], right: posR, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[1], x: descX, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[2], right: qtyR, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[3], x: unitX, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[4], right: priceR, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[5], right: vatR, y: hy, tag: tagOf("header") });
  put(prng, page, { text: head[6], right: amtR, y: hy, tag: tagOf("header") });
  rows.forEach((r, i) => {
    const y = hy + 52 + i * 46;
    put(prng, page, { text: String(i + 1), right: posR, y, tag: { role: "meta", row: i, table: true } });
    put(prng, page, { text: r.name, x: descX, y, tag: { role: "desc", row: i, table: true } });
    put(prng, page, { text: qtyText(r.tenths), right: qtyR, y, tag: { role: "qty", key: `q${i}`, row: i, table: true, num: true } });
    put(prng, page, { text: V.unit, x: unitX, y, tag: { role: "meta", row: i, table: true } });
    put(prng, page, { text: num(r.unit), right: priceR, y, tag: { role: "unit", key: `u${i}`, row: i, table: true, num: true } });
    put(prng, page, { text: `${rateText(V.rates[r.cls], loc)}%`, right: vatR, y, tag: { role: "meta", row: i, table: true } });
    put(prng, page, { text: amt(r.amount), right: amtR, y, tag: { role: "item", key: `i${i}`, row: i, table: true, num: true } });
    eqs.push([`q${i}`, `u${i}`, `i${i}`]);
  });
  let y = hy + 52 + rows.length * 46 + 40;
  const totals: Array<[string, string, Tag["role"], string]> = [[V.net, amt(sub), "subtotal", "s"]];
  if (groups.length > 1) for (const g of groups) totals.push([fill(V.vatOn, { r: rateText(g.bp, loc), b: num(g.net) }), amt(g.vat), "tax", `v${g.c}`]);
  totals.push([V.totalVat, amt(tax), "tax", "x"], [credit ? V.creditGross : V.gross, amt(total, true), "total", "t"]);
  for (const [name, text, role, key] of totals) {
    put(prng, page, { text: name, x: 860, y, tag: tagOf("label") });
    put(prng, page, { text, right: amtR, y, tag: tagOf(role, key) });
    y += 46;
  }
  eqs.push([...rows.map((_, i) => `i${i}`), "s"], ["s", "x", "t"]);
  if (groups.length > 1) eqs.push([...groups.map((g) => `v${g.c}`), "x"]);
  const closing = credit ? V.offset : fill(V.terms, { n: String(termDays) });
  put(prng, page, { text: `${closing} · IBAN ${loc.currency === "GBP" ? "GB" : "NL"}${biasedDigits(prng, 2)} 5550 0142 ${biasedDigits(prng, 4)}`, x: 105, y: y + 90, font: 28, tag: tagOf("furniture") });

  const truth: H1Truth = {
    docType: "invoice", currency: loc.currency, exponent: exp, merchant: seller, date, dueDate, support: "clean", taxIncluded: false,
    amounts: { subtotal: sign * sub, tax: sign * tax, tip: null, discount: null, total: sign * total },
    lineItems: rows.map((r) => ({ description: r.name, amountMinor: sign * r.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
interface WVocab { title: string; balance: string; today: string; yesterday: string; spent: string; kinds: [string, string] }
const WAL: Partial<Record<HLang, WVocab>> = {
  en: { title: "Activity", balance: "Wallet balance", today: "Today", yesterday: "Yesterday", spent: "Spent this week", kinds: ["Card payment", "Money received"] },
  ko: { title: "활동", balance: "지갑 잔액", today: "오늘", yesterday: "어제", spent: "이번 주 지출", kinds: ["카드 결제", "입금 받음"] },
  nl: { title: "Activiteit", balance: "Saldo", today: "Vandaag", yesterday: "Gisteren", spent: "Deze week uitgegeven", kinds: ["Kaartbetaling", "Ontvangen"] },
  pt: { title: "Atividade", balance: "Saldo da carteira", today: "Hoje", yesterday: "Ontem", spent: "Gasto esta semana", kinds: ["Pagamento com cartão", "Recebido"] },
  it: { title: "Attività", balance: "Saldo portafoglio", today: "Oggi", yesterday: "Ieri", spent: "Spesa di questa settimana", kinds: ["Pagamento con carta", "Ricevuto"] },
  de: { title: "Aktivität", balance: "Guthaben", today: "Heute", yesterday: "Gestern", spent: "Diese Woche ausgegeben", kinds: ["Kartenzahlung", "Erhalten"] },
};
const TODAY_ISO = "2026-12-08";

/**
 * Payments / wallet app screenshot: day group headers ("Today", "Yesterday", "3 March", on some seeds a date with a year) and rows of
 * merchant, time and kind, amount with a leading "+" or minus sign and the currency symbol. The row's date is the group header's;
 * "Today" and "Yesterday" resolve against the case's `today` (2026-12-08). Truth transactions follow the displayed order (newest first).
 */
export function buildWallet(prng: Prng, ordinal: number, family: string, langs: readonly HLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = prng.pick(HLOCALES[lang]);
  const V = HV[lang];
  const W2 = WAL[lang]!;
  const { exp } = loc;
  const scale = exp === 0 ? 8 : 1;
  const u = unitBig(loc);
  const page: DPage = { width: 1080, height: 2400, lines: [] };
  const minus = prng.chance(0.5) ? "−" : "-";
  const groupDates: string[] = [];
  if (prng.chance(0.7)) groupDates.push(TODAY_ISO);
  if (prng.chance(0.8) || groupDates.length === 0) groupDates.push(addDays(TODAY_ISO, -1));
  const wantedGroups = prng.int(3, 4);
  const older = [...new Set(Array.from({ length: wantedGroups * 2 }, () => prng.int(2, 40)))].sort((a, b) => a - b);
  while (groupDates.length < wantedGroups && older.length > 0) groupDates.push(addDays(TODAY_ISO, -older.shift()!));
  if (ordinal % 3 === 1) groupDates[groupDates.length - 1] = `2025-12-${p2(prng.int(10, 28))}`;
  const total = prng.int(6, 10);
  const perGroup = groupDates.map(() => 1);
  for (let k = groupDates.length; k < total; k++) perGroup[prng.int(0, groupDates.length - 1)]++;
  const headerText = (iso: string): string => {
    if (iso === TODAY_ISO) return W2.today;
    if (iso === addDays(TODAY_ISO, -1)) return W2.yesterday;
    const [y, m, d] = iso.split("-").map(Number);
    const base = hdate(iso, "dMonL", lang);
    if (y === 2026) return base;
    return lang === "ko" ? `${y}년 ${m}월 ${d}일` : lang === "pt" ? `${base} de ${y}` : `${base} ${y}`;
  };

  put(prng, page, { text: "9:41", x: 70, y: 40, font: 34, tag: tagOf("furniture") });
  put(prng, page, { text: "5G 87%", right: 1010, y: 40, font: 30, tag: tagOf("furniture") });
  put(prng, page, { text: W2.title, x: 60, y: 150, font: 52, tag: tagOf("furniture") });
  let balance: number | null = null;
  if (prng.chance(0.6)) {
    balance = genAmount(prng, exp, 3 * scale);
    put(prng, page, { text: W2.balance, x: 60, y: 270, font: 30, tag: tagOf("label") });
    put(prng, page, { text: hmoney(balance, loc, "symbol"), x: 60, y: 320, font: 72, tag: tagOf("closing", "c") });
  }
  if (ordinal % 2 === 1) {
    put(prng, page, { text: W2.spent, x: 60, y: 450, font: 30, tag: tagOf("label") });
    put(prng, page, { text: hmoney(genAmount(prng, exp, 2 * scale), loc, "symbol"), right: 1020, y: 450, font: 40, tag: tagOf("meta") });
  }
  const txs: H1Transaction[] = [];
  let y = 580;
  let index = 0;
  groupDates.forEach((iso, g) => {
    put(prng, page, { text: headerText(iso), x: 60, y, font: 32, tag: tagOf("date") });
    y += 70;
    for (let k = 0; k < perGroup[g]; k++) {
      const credit = prng.chance(0.2);
      let value = genAmount(prng, exp, credit ? 2 * scale : 0.5 * scale);
      if (index === 1) value = prng.int(1000 * u, 1900 * u);
      if (index === 2 && exp > 0) value = prng.int(Math.max(1, u / 20), u - 1);
      const desc = prng.pick(credit ? V.inn : V.out);
      put(prng, page, { text: desc, x: 60, y, font: 40, tag: { role: "desc", row: index, table: true } });
      put(prng, page, { text: `${timeText(prng)} · ${W2.kinds[credit ? 1 : 0]}`, x: 60, y: y + 56, font: 28, tag: { role: "meta", row: index, table: true } });
      put(prng, page, { text: `${credit ? "+" : minus}${hmoney(value, loc, "symbol")}`, right: 1020, y, font: 40, tag: { role: "amount", key: `a${index}`, row: index, table: true, num: true } });
      txs.push({ date: iso, description: desc, amountMinor: credit ? value : -value, balanceMinor: null, page: 1 });
      y += 140;
      index++;
    }
    y += 20;
  });
  page.height = y + 300;
  const truth: H1Truth = {
    docType: "transaction_screenshot", currency: loc.currency, exponent: exp, support: "clean",
    statement: { openingMinor: null, closingMinor: balance, periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs: [], engine: pickEngine(prng) });
}
