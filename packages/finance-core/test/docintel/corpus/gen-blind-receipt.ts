// BLIND receipt, invoice and app-screenshot generators. Conventions as in the other splits: minor units, ISO dates, truth lineItems are the
// printed item lines (qty x unit lines are detail of the item above), items - discount + (tax unless included) + tip = total.
// New here: split tender with change, deposit (Pfand/pant) lines and deposit returns, a refund slip with negative lines, an invoice
// whose "amount due" is lower than its total because of an advance payment, a banking-app list with Pending and Posted sections.
import { A4 } from "./gen-statement";
import { FURN, PITCH, SCALE, numTag, p2, rowTag } from "./gen-blind-common";
import { addDays, biasedDigits, genAmount } from "./locale";
import { BC, BLOCS, bdate, moneyText, numText, pickLoc, type BDateFmt, type BLang, type BLoc } from "./locale-blind";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft, type Tag } from "./render";
import type { H1Transaction, H1Truth } from "./types";

const W = 600;
const [LEFT, RIGHT, FS, PS] = [36, 564, 22, 30];
const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
const num = (loc: BLoc) => (v: number) => numText(v, loc);
const vatOf = (gross: number, rate: number) => Math.round((gross * rate) / (100 + rate));
const randomDate = (prng: Prng, maxMonth = 11) => `2026-${p2(prng.int(1, maxMonth))}-${p2(prng.int(1, 25))}`;
const timeText = (prng: Prng) => `${p2(prng.int(7, 21))}:${p2(prng.int(0, 59))}`;
const t = (role: Tag["role"], key?: string, extra: Partial<Tag> = {}): Tag => ({ role, ...(key ? { key, num: true } : {}), ...extra });
function biasedPrice(prng: Prng, loc: BLoc): number {
  if (loc.exp === 0) return prng.int(5, 90) * 1000;
  const cents = prng.int(59, 3999);
  return prng.chance(0.4) ? Number(String(cents).split("").map((ch, i) => (i > 0 && prng.chance(0.5) ? prng.pick(["0", "8", "5", "1"]) : ch)).join("")) : cents;
}
function receiptTop(prng: Prng, page: DPage, lang: BLang, merchant: string, address: string[], date: string, fmt: BDateFmt): number {
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  let y = 40;
  place({ text: merchant, cx: W / 2, y, font: 30, tag: t("merchant") });
  y += 44;
  for (const line of address) { place({ text: line, cx: W / 2, y, font: 20, tag: t("meta") }); y += 26; }
  y += 14;
  place({ text: bdate(date, fmt, lang), x: LEFT, y, tag: t("date") });
  place({ text: timeText(prng), right: RIGHT, y, tag: t("meta") });
  return y + PS + 16;
}

// ---------------------------------------------------------------------------------------------------------------------
// 9. Split tender. The total is paid partly by card and partly in cash; the cash line shows the banknote handed over and the change
// goes back from the cash only: card + cash handed over - change = total. Tax is included and printed as one "of which VAT" line.
// Truth: tax = that line, taxIncluded, subtotal/tip/discount null; the tender lines are not part of the truth.
interface Split {
  merchants: string[]; address: string[]; items: string[]; total: string; vat: string; card: string; cash: string; change: string; thanks: string; rate: number; step: number;
}
const SP: Partial<Record<BLang, Split>> = {
  pl: { merchants: ["Delikatesy Pod Dębem", "Sklep Dobromir", "Piekarnia Złoty Kłos"], address: ["ul. Lipowa 12", "00-950 Wzorowo", "tel. 22 555 01 42"], items: ["Chleb żytni", "Mleko 2% 1L", "Ser żółty 250g", "Jaja 10 szt.", "Gruszki 1kg", "Olej rzepakowy", "Płatki owsiane", "Herbata miętowa", "Czasopismo ogrodnicze", "Świece 6 szt.", "Płyn do naczyń", "Czekolada gorzka"], total: "DO ZAPŁATY", vat: "w tym VAT {r}%", card: "Płatność kartą ****{4}", cash: "Gotówka przyjęta", change: "Reszta", thanks: "Dziękujemy za zakupy", rate: 23, step: 1000 },
  sv: { merchants: ["Matvaruhuset Granen", "Byhandeln Sjöboda", "Bageri Kanelstången"], address: ["Storgatan 21", "123 45 Exempelby", "Tel 08-555 01 42"], items: ["Surdegsbröd", "Mellanmjölk 1L", "Lagrad ost 400g", "Ägg 10-pack", "Päron 1kg", "Rapsolja 1L", "Havregryn 1kg", "Pepparmyntste", "Trädgårdstidning", "Ljus 6-pack", "Diskmedel", "Mörk choklad"], total: "ATT BETALA", vat: "varav moms {r}%", card: "Kortbetalning ****{4}", cash: "Kontant mottaget", change: "Växel tillbaka", thanks: "Välkommen åter", rate: 25, step: 5000 },
  cs: { merchants: ["Smíšené zboží U Lípy", "Potraviny Zelený Háj", "Pekárna Zlatý Klas"], address: ["Lipová 12", "110 00 Příkladov", "tel. 224 555 142"], items: ["Žitný chléb", "Mléko polotučné 1L", "Eidam 30% 300g", "Vejce 10 ks", "Hrušky 1kg", "Řepkový olej 1L", "Ovesné vločky", "Mátový čaj", "Zahradnický časopis", "Svíčky 6 ks", "Mycí prostředek", "Hořká čokoláda"], total: "K ÚHRADĚ", vat: "z toho DPH {r}%", card: "Platba kartou ****{4}", cash: "Hotovost přijato", change: "Vráceno", thanks: "Děkujeme za nákup", rate: 21, step: 10000 },
  tr: { merchants: ["Bakkal Yeşilvadi", "Çarşı Market Kardeşler", "Fırın Altın Başak"], address: ["Çınar Sok. No: 14", "34000 Örnekköy", "Tel 0212 555 01 42"], items: ["Çavdar ekmeği", "Süt 1L", "Kaşar peyniri 400g", "Yumurta 10'lu", "Armut 1kg", "Ayçiçek yağı 1L", "Yulaf ezmesi", "Nane çayı", "Bahçe dergisi", "Mum 6'lı", "Bulaşık deterjanı", "Bitter çikolata"], total: "ÖDENECEK TUTAR", vat: "KDV %{r} dahil", card: "Kart ile ödeme ****{4}", cash: "Nakit alınan", change: "Para üstü", thanks: "Yine bekleriz", rate: 20, step: 5000 },
  vi: { merchants: ["Tạp hóa Hoa Sen", "Cửa hàng Tiện lợi Sao Mai", "Tiệm bánh Lúa Vàng"], address: ["12 đường Lê Lợi", "Quận Ví Dụ", "ĐT 028 5550 142"], items: ["Bánh mì ngũ cốc", "Sữa tươi 1L", "Phô mai 200g", "Trứng gà 10 quả", "Lê 1kg", "Dầu ăn 1L", "Yến mạch 500g", "Trà bạc hà", "Tạp chí vườn", "Nến 6 cây", "Nước rửa chén", "Sô cô la đen"], total: "TỔNG THANH TOÁN", vat: "đã gồm VAT {r}%", card: "Thanh toán thẻ ****{4}", cash: "Tiền mặt nhận", change: "Tiền thừa", thanks: "Cảm ơn quý khách", rate: 8, step: 100000 },
  da: { merchants: ["Købmanden Kornmarken", "Brugsen Egeskov", "Bageriet Rugbrødet"], address: ["Torvegade 21", "8000 Eksempelby", "Tlf. 33 55 01 42"], items: ["Rugbrød", "Letmælk 1L", "Lagret ost 400g", "Æg 10 stk.", "Pærer 1kg", "Rapsolie 1L", "Havregryn 1kg", "Pebermyntete", "Havemagasin", "Lys 6 stk.", "Opvaskemiddel", "Mørk chokolade"], total: "AT BETALE", vat: "heraf moms {r}%", card: "Kortbetaling ****{4}", cash: "Kontant modtaget", change: "Byttepenge", thanks: "På gensyn", rate: 25, step: 5000 },
};
const SP_DATE: Partial<Record<BLang, BDateFmt>> = { pl: "dmy.", sv: "iso", cs: "csY", tr: "dmy.", vi: "dmy/", da: "dmy-" };

export function buildSplitTender(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const G = SP[lang]!;
  const { exp } = loc;
  const n = num(loc);
  const names = prng.shuffle(G.items);
  const items = Array.from({ length: prng.int(4, 9) }, (_, i) => {
    const qty = prng.chance(0.25) ? prng.int(2, 3) : 1;
    const unit = biasedPrice(prng, loc);
    return { name: names[i], qty, unit, amount: qty * unit };
  });
  const total = items.reduce((s, it) => s + it.amount, 0);
  const vat = vatOf(total, G.rate);
  const cardPart = Math.max(G.step / 10, Math.round((total * prng.int(30, 70)) / 100 / (G.step / 10)) * (G.step / 10));
  const cashDue = total - cardPart;
  let handed = Math.ceil(cashDue / G.step) * G.step;
  if (handed <= cashDue) handed += G.step;
  const change = handed - cashDue;
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = receiptTop(prng, page, lang, merchant, G.address, date, SP_DATE[lang]!);
  items.forEach((it, i) => {
    place({ text: it.name, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: n(it.amount), right: RIGHT, y, tag: numTag("item", `i${i}`, i) });
    y += PS;
    if (it.qty > 1) { place({ text: `${it.qty} x ${n(it.unit)}`, x: LEFT + 24, y, font: 20, tag: t("meta", undefined, { row: i, table: true }) }); y += 26; }
  });
  eqs.push([...items.map((_, i) => `i${i}`), "t"]);
  y += 12;
  place({ text: G.total, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: moneyText(total, loc, "code"), right: RIGHT, y, font: 26, tag: t("total", "t") });
  y += PS + 6;
  place({ text: fill(G.vat, { r: String(G.rate) }), x: LEFT, y, font: 20, tag: t("label") });
  place({ text: n(vat), right: RIGHT, y, font: 20, tag: t("tax", "x") });
  y += PS + 18;
  place({ text: fill(G.card, { "4": biasedDigits(prng, 4) }), x: LEFT, y, tag: t("label") });
  place({ text: n(cardPart), right: RIGHT, y, tag: t("meta", "kc") });
  y += PS;
  place({ text: G.cash, x: LEFT, y, tag: t("label") });
  place({ text: n(handed), right: RIGHT, y, tag: t("meta", "kh") });
  y += PS;
  place({ text: G.change, x: LEFT, y, tag: t("label") });
  place({ text: n(change), right: RIGHT, y, tag: t("meta", "kg") });
  y += PS;
  eqs.push(["t", "kc", "kh", "kg"]);
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: exp, merchant, date, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vat, tip: null, discount: null, total },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 10. Deposit receipt (Pfand / pant / statiegeld). Bottled goods are followed by a deposit line (count x unit deposit); a "deposit
// returned" line at the end is NEGATIVE and reduces the total. The tax line covers the GOODS only: deposits are not taxed and neither
// is the return. Truth: lineItems contain goods, deposit lines (positive) and the return line (negative), each with its printed
// description; tax = the printed tax; taxIncluded; discount null (the return is a negative line item, not a discount).
interface Dep {
  merchants: string[]; address: string[]; goods: string[]; bottled: string[]; deposit: string; ret: string; total: string; vat: string; pay: string; thanks: string; rate: number; unit: number[];
}
const DEP: Partial<Record<BLang, Dep>> = {
  sv: { merchants: ["Närbutiken Granen", "Saluhallen Östra", "Livs Solvändan"], address: ["Kyrkvägen 4", "412 55 Exempelby"], goods: ["Pasta", "Tomater 500g", "Kaffe 500g", "Smör", "Filmjölk", "Kex", "Bananer", "Ost 700g"], bottled: ["Läsk 1,5L", "Mineralvatten 0,5L", "Öl 33cl", "Äppeljuice 1L"], deposit: "Pant", ret: "Pantretur", total: "SUMMA", vat: "varav moms {r}%", pay: "Kort", thanks: "Tack för besöket", rate: 25, unit: [100, 200] },
  da: { merchants: ["Dagligvaren Slotsgade", "Købmand Fyrtårn", "Superbrugsen Mark"], address: ["Slotsgade 8", "5000 Eksempelby"], goods: ["Pasta", "Tomater 500g", "Kaffe 500g", "Smør", "Tykmælk", "Kiks", "Bananer", "Ost 700g"], bottled: ["Cola 1,5L", "Danskvand 0,5L", "Øl 33cl", "Æblejuice 1L"], deposit: "Pant", ret: "Pant retur", total: "TOTAL", vat: "heraf moms {r}%", pay: "Dankort", thanks: "Tak for besøget", rate: 25, unit: [100, 150, 300] },
  de: { merchants: ["Getränke Hofmarkt", "Nahkauf Brunnenstraße", "Lebensmittel Weidenau"], address: ["Brunnenstraße 15", "30159 Beispielstadt"], goods: ["Nudeln", "Tomaten 500g", "Kaffee 500g", "Butter", "Buttermilch", "Kekse", "Bananen", "Käse 700g"], bottled: ["Limonade 1,5L", "Mineralwasser 1,0L", "Bier 0,5L", "Apfelsaft 1L"], deposit: "Pfand", ret: "Leergutrückgabe", total: "GESAMT", vat: "enth. MwSt {r}%", pay: "Girocard", thanks: "Vielen Dank", rate: 19, unit: [25] },
  nl: { merchants: ["Buurtwinkel De Kievit", "Supermarkt Hanzekade", "Dagwinkel Wiedehop"], address: ["Kerkstraat 9", "3511 AB Voorbeeldstad"], goods: ["Pasta", "Tomaten 500g", "Koffie 500g", "Boter", "Karnemelk", "Koekjes", "Bananen", "Kaas 700g"], bottled: ["Cola 1,5L", "Bronwater 0,5L", "Bier 33cl", "Appelsap 1L"], deposit: "Statiegeld", ret: "Statiegeld retour", total: "TOTAAL", vat: "waarvan btw {r}%", pay: "Pinnen", thanks: "Bedankt en tot ziens", rate: 21, unit: [15, 25] },
};
const DEP_DATE: Partial<Record<BLang, BDateFmt>> = { sv: "iso", da: "dmy-", de: "dmy.", nl: "dmy-" };

export function buildDepositReturn(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const G = DEP[lang]!;
  const n = num(loc);
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = receiptTop(prng, page, lang, merchant, G.address, date, DEP_DATE[lang]!);
  const lines: Array<{ text: string; amount: number; goods: boolean }> = [];
  const goodsNames = prng.shuffle(G.goods).slice(0, prng.int(2, 4));
  const bottles = prng.shuffle(G.bottled).slice(0, prng.int(1, 3));
  const unitDeposit = prng.pick(G.unit);
  for (const g of goodsNames) lines.push({ text: g, amount: biasedPrice(prng, loc), goods: true });
  for (const b of bottles) {
    const count = prng.int(1, 6);
    lines.push({ text: b, amount: biasedPrice(prng, loc), goods: true });
    lines.push({ text: `${G.deposit} ${count} x ${n(unitDeposit)}`, amount: count * unitDeposit, goods: false });
  }
  const before = lines.reduce((s, l) => s + l.amount, 0);
  const goods = lines.filter((l) => l.goods).reduce((s, l) => s + l.amount, 0);
  const back = prng.chance(0.85) ? Math.min(prng.int(4, 14), Math.floor((before - 100) / unitDeposit)) : 0;
  if (back >= 1) lines.push({ text: `${G.ret} ${back} x ${n(unitDeposit)}`, amount: -back * unitDeposit, goods: false });
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const vat = vatOf(goods, G.rate);
  lines.forEach((l, i) => {
    place({ text: l.text, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: l.amount < 0 ? `-${n(-l.amount)}` : n(l.amount), right: RIGHT, y, tag: numTag("item", `i${i}`, i) });
    y += PS;
  });
  eqs.push([...lines.map((_, i) => `i${i}`), "t"]);
  y += 12;
  place({ text: G.total, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: moneyText(total, loc, "code"), right: RIGHT, y, font: 26, tag: t("total", "t") });
  y += PS + 6;
  place({ text: fill(G.vat, { r: String(G.rate) }), x: LEFT, y, font: 20, tag: t("label") });
  place({ text: n(vat), right: RIGHT, y, font: 20, tag: t("tax", "x") });
  y += PS + 18;
  place({ text: `${G.pay} ****${biasedDigits(prng, 4)}`, x: LEFT, y, tag: t("label") });
  place({ text: n(total), right: RIGHT, y, tag: t("meta", "kp") });
  y += PS;
  eqs.push(["t", "kp"]);
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: loc.exp, merchant, date, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vat, tip: null, discount: null, total },
    lineItems: lines.map((l) => ({ description: l.text, amountMinor: l.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 11. Refund slip. Returned items are printed as negative amounts, an optional return fee is a positive line, and the total is
// negative (money going back to the customer). Tax is either added (en: subtotal, sales tax, total, all negative) or included
// ("of which VAT", negative). Truth: every amount keeps its sign: lineItems negative (the fee positive), tax negative, total negative.
interface Refund {
  merchants: string[]; address: string[]; items: string[]; title: string; orig: string; fee: string; sub: string; tax: string; total: string; method: string; thanks: string; rate: number; added: boolean;
}
const RF: Partial<Record<BLang, Refund>> = {
  en: { merchants: ["Larkspur Outfitters", "Quill & Thistle Home", "Brightwater Electronics"], address: ["27 Bramble Lane", "Fenwick FN4 2QR"], items: ["Wool scarf", "Ceramic mug set", "USB-C charger", "Desk lamp", "Canvas tote", "Rain jacket", "Notebook 3-pack", "Bluetooth speaker", "Candle trio", "Kettle 1.7L", "Yoga mat", "Backpack"], title: "REFUND RECEIPT", orig: "Original receipt", fee: "Restocking fee", sub: "Refund subtotal", tax: "Sales tax refunded", total: "TOTAL REFUND", method: "Refunded to card ****{4}", thanks: "Keep this slip as proof of return", rate: 8, added: true },
  fr: { merchants: ["Maison Bellevue Déco", "Électro Marguerite", "Mode Les Glycines"], address: ["8 impasse des Cèdres", "69002 Valmont"], items: ["Écharpe en laine", "Service à café", "Chargeur USB-C", "Lampe de bureau", "Sac en toile", "Veste de pluie", "Lot de 3 carnets", "Enceinte Bluetooth", "Trio de bougies", "Bouilloire 1,7L", "Tapis de yoga", "Sac à dos"], title: "TICKET DE REMBOURSEMENT", orig: "Ticket d'origine", fee: "Frais de retour", sub: "", tax: "dont TVA {r}%", total: "TOTAL REMBOURSÉ", method: "Remboursé sur carte ****{4}", thanks: "Conservez ce ticket comme preuve", rate: 20, added: false },
  es: { merchants: ["Bazar Montesol", "Electrodomésticos Olivar", "Moda La Ceiba"], address: ["Calle Acacias 18", "46001 Valleclaro"], items: ["Bufanda de lana", "Juego de tazas", "Cargador USB-C", "Lámpara de escritorio", "Bolsa de lona", "Chubasquero", "Pack 3 cuadernos", "Altavoz Bluetooth", "Trío de velas", "Hervidor 1,7L", "Esterilla de yoga", "Mochila"], title: "COMPROBANTE DE DEVOLUCIÓN", orig: "Ticket original", fee: "Gastos de devolución", sub: "", tax: "IVA incluido {r}%", total: "TOTAL DEVUELTO", method: "Devuelto a tarjeta ****{4}", thanks: "Conserve este comprobante", rate: 21, added: false },
  it: { merchants: ["Casa Cipresso", "Elettronica Pioppeto", "Moda Il Girasole"], address: ["Via dei Platani 22", "20121 Borgovalle (MI)"], items: ["Sciarpa di lana", "Set di tazze", "Caricatore USB-C", "Lampada da scrivania", "Borsa di tela", "Impermeabile", "Set 3 quaderni", "Altoparlante Bluetooth", "Trio di candele", "Bollitore 1,7L", "Tappetino yoga", "Zaino"], title: "SCONTRINO DI RESO", orig: "Scontrino originale", fee: "Spese di restituzione", sub: "", tax: "di cui IVA {r}%", total: "TOTALE RIMBORSATO", method: "Rimborsato su carta ****{4}", thanks: "Conservi questo scontrino", rate: 22, added: false },
  pt: { merchants: ["Casa Serra Verde", "Eletrónica Rio Manso", "Moda Alvorada"], address: ["Rua das Acácias 31", "1100-150 Vale Dourado"], items: ["Cachecol de lã", "Conjunto de canecas", "Carregador USB-C", "Candeeiro de secretária", "Saco de lona", "Impermeável", "Pack 3 cadernos", "Coluna Bluetooth", "Trio de velas", "Chaleira 1,7L", "Tapete de yoga", "Mochila"], title: "TALÃO DE DEVOLUÇÃO", orig: "Talão original", fee: "Taxa de devolução", sub: "", tax: "IVA incluído {r}%", total: "TOTAL REEMBOLSADO", method: "Reembolsado no cartão ****{4}", thanks: "Guarde este talão", rate: 23, added: false },
  nl: { merchants: ["Huis & Haard Zuiderpolder", "Elektro Wiedehop", "Mode Hanzekade"], address: ["Lindelaan 9", "1011 AB Noordkade"], items: ["Wollen sjaal", "Mokkenset", "USB-C oplader", "Bureaulamp", "Canvas tas", "Regenjas", "Notitieboekjes 3 stuks", "Bluetooth speaker", "Kaarsen trio", "Waterkoker 1,7L", "Yogamat", "Rugzak"], title: "RETOURBON", orig: "Originele bon", fee: "Retourkosten", sub: "", tax: "incl. btw {r}%", total: "TOTAAL TERUGBETAALD", method: "Teruggestort op pas ****{4}", thanks: "Bewaar deze bon", rate: 21, added: false },
};
const RF_DATE: Partial<Record<BLang, BDateFmt>> = { en: "MonDY", fr: "dmy/", es: "dmy/", it: "dmy/", pt: "dmy/", nl: "dmy-" };

export function buildRefund(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc: BLoc = lang === "en" ? BLOCS.en[0] : lang === "pt" ? BLOCS.pt[1] : pickLoc(prng, lang);
  const G = RF[lang]!;
  const n = num(loc);
  const minus = prng.chance(0.2) ? "−" : "-";
  const names = prng.shuffle(G.items);
  const items = Array.from({ length: prng.int(1, 4) }, (_, i) => ({ name: names[i], amount: -biasedPrice(prng, loc) }));
  const itemSum = items.reduce((s, it) => s + it.amount, 0);
  const feeAmount = prng.chance(0.4) ? Math.round((-itemSum * prng.int(5, 15)) / 100 / 10) * 10 || 100 : 0;
  const lineSum = itemSum + feeAmount;
  const tax = G.added ? -Math.round((-lineSum * G.rate) / 100) : -vatOf(-lineSum, G.rate);
  const total = G.added ? lineSum + tax : lineSum;
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = receiptTop(prng, page, lang, merchant, G.address, date, RF_DATE[lang]!);
  place({ text: G.title, cx: W / 2, y, font: 26, tag: t("meta") });
  y += PS + 4;
  place({ text: `${G.orig} ${biasedDigits(prng, 6)}`, x: LEFT, y, font: 20, tag: t("meta") });
  y += PS + 6;
  const rows = [...items.map((it) => ({ text: it.name, amount: it.amount })), ...(feeAmount > 0 ? [{ text: G.fee, amount: feeAmount }] : [])];
  rows.forEach((r, i) => {
    place({ text: r.text, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: r.amount < 0 ? `${minus}${n(-r.amount)}` : n(r.amount), right: RIGHT, y, tag: numTag("item", `i${i}`, i) });
    y += PS;
  });
  y += 12;
  const eqSub = rows.map((_, i) => `i${i}`);
  if (G.added) {
    place({ text: G.sub, x: LEFT, y, tag: t("label") });
    place({ text: `${minus}${n(-lineSum)}`, right: RIGHT, y, tag: t("subtotal", "s") });
    y += PS;
    place({ text: G.tax, x: LEFT, y, tag: t("label") });
    place({ text: `${minus}${n(-tax)}`, right: RIGHT, y, tag: t("tax", "x") });
    y += PS + 6;
    eqs.push([...eqSub, "s"], ["s", "x", "t"]);
  } else eqs.push([...eqSub, "t"]);
  place({ text: G.total, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: `${minus}${moneyText(-total, loc, "symbol")}`, right: RIGHT, y, font: 26, tag: t("total", "t") });
  y += PS + 6;
  if (!G.added) {
    place({ text: fill(G.tax, { r: String(G.rate) }), x: LEFT, y, font: 20, tag: t("label") });
    place({ text: `${minus}${n(-tax)}`, right: RIGHT, y, font: 20, tag: t("tax", "x") });
    y += PS + 6;
  }
  place({ text: fill(G.method, { "4": biasedDigits(prng, 4) }), x: LEFT, y, tag: t("label") });
  place({ text: `${minus}${n(-total)}`, right: RIGHT, y, tag: t("meta", "kr") });
  y += PS;
  eqs.push(["t", "kr"]);
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: loc.exp, merchant, date, support: "clean", taxIncluded: !G.added,
    amounts: { subtotal: G.added ? lineSum : null, tax, tip: null, discount: null, total },
    lineItems: rows.map((r) => ({ description: r.text, amountMinor: r.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 12. Invoice with an advance payment already deducted. Totals block: net total, VAT, INVOICE TOTAL (gross), advance payment
// (printed with a minus), AMOUNT DUE (= total - advance). Truth: amounts.total = the invoice total, `prepayment` = the advance,
// `amountDue` = what is still to pay. Half of the documents are pro forma invoices (docType stays "invoice").
interface Inv {
  supplier: string; address: string[]; title: string; pro: string; no: string; date: string; due: string; cols: [string, string, string, string, string]; net: string; vat: string; total: string; advance: string; amountDue: string;
  items: string[]; rate: number;
}
const INVV: Partial<Record<BLang, Inv>> = {
  de: { supplier: "Heizungsbau Lindenhof GmbH", address: ["Ringstraße 7", "70173 Beispielstadt"], title: "Rechnung", pro: "Proforma-Rechnung", no: "Rechnungs-Nr.", date: "Datum", due: "Fällig am", cols: ["Pos.", "Bezeichnung", "Menge", "Einzelpreis", "Betrag"], net: "Zwischensumme netto", vat: "zzgl. {r} % USt.", total: "Rechnungsbetrag brutto", advance: "abzgl. geleistete Anzahlung", amountDue: "Noch zu zahlen", items: ["Wartungsvertrag Heizung", "Ersatzteil Umwälzpumpe", "Arbeitsstunden Monteur", "Anfahrtspauschale", "Filtersatz", "Dichtungsset"], rate: 19 },
  pl: { supplier: "Instalacje Wiślane Sp. z o.o.", address: ["ul. Kominiarska 7", "00-950 Wzorowo"], title: "Faktura", pro: "Faktura proforma", no: "Nr", date: "Data wystawienia", due: "Termin płatności", cols: ["Lp.", "Nazwa towaru lub usługi", "Ilość", "Cena jedn.", "Wartość"], net: "Razem netto", vat: "VAT {r}%", total: "Wartość brutto faktury", advance: "Zaliczka wpłacona", amountDue: "Pozostało do zapłaty", items: ["Przegląd kotła", "Pompa obiegowa", "Roboczogodziny montera", "Dojazd", "Zestaw filtrów", "Zestaw uszczelek"], rate: 23 },
  sv: { supplier: "Värmeteknik Björkvik AB", address: ["Verkstadsgatan 7", "412 55 Exempelby"], title: "Faktura", pro: "Proformafaktura", no: "Fakturanr", date: "Fakturadatum", due: "Förfallodatum", cols: ["Rad", "Benämning", "Antal", "À-pris", "Summa"], net: "Summa exkl. moms", vat: "Moms {r} %", total: "Fakturabelopp", advance: "Erhållet förskott", amountDue: "Att betala", items: ["Serviceavtal värme", "Reservdel cirkulationspump", "Arbetstimmar montör", "Resekostnad", "Filterkit", "Packningssats"], rate: 25 },
  it: { supplier: "Termoidraulica Cipresso S.r.l.", address: ["Via dei Mulini 7", "20121 Borgovalle (MI)"], title: "Fattura", pro: "Fattura proforma", no: "N.", date: "Data", due: "Scadenza", cols: ["N.", "Descrizione", "Q.tà", "Prezzo unit.", "Importo"], net: "Imponibile", vat: "IVA {r}%", total: "Totale fattura", advance: "Acconto già versato", amountDue: "Residuo da pagare", items: ["Contratto manutenzione caldaia", "Pompa di circolazione", "Ore di manodopera", "Diritto di chiamata", "Kit filtri", "Set guarnizioni"], rate: 22 },
  es: { supplier: "Climatización Olivar S.L.", address: ["Calle del Horno 7", "46001 Valleclaro"], title: "Factura", pro: "Factura proforma", no: "N.º", date: "Fecha", due: "Vencimiento", cols: ["N.º", "Concepto", "Cant.", "Precio ud.", "Importe"], net: "Base imponible", vat: "IVA {r} %", total: "Total factura", advance: "Anticipo recibido", amountDue: "Pendiente de pago", items: ["Contrato mantenimiento caldera", "Bomba circuladora", "Horas de montador", "Desplazamiento", "Juego de filtros", "Juego de juntas"], rate: 21 },
  nl: { supplier: "Installatie Zuiderpolder B.V.", address: ["Havenstraat 7", "1011 AB Noordkade"], title: "Factuur", pro: "Pro-formafactuur", no: "Factuurnr.", date: "Datum", due: "Vervaldatum", cols: ["Nr.", "Artikel of dienst", "Aantal", "Stukprijs", "Bedrag"], net: "Totaal excl. btw", vat: "Btw {r}%", total: "Totaal factuur", advance: "Reeds betaalde aanbetaling", amountDue: "Nog te betalen", items: ["Onderhoudscontract cv-ketel", "Circulatiepomp", "Uren monteur", "Voorrijkosten", "Filterset", "Pakkingset"], rate: 21 },
};
const INV_DATE: Partial<Record<BLang, BDateFmt>> = { de: "dmy.", pl: "dmy.", sv: "iso", it: "dmy/", es: "dmy/", nl: "dmy-" };

export function buildInvoicePrepaid(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const G = INVV[lang]!;
  const n = num(loc);
  const pro = ordinal % 2 === 1;
  const names = prng.shuffle(G.items).slice(0, prng.int(3, 5));
  const items = names.map((name) => {
    const qty = prng.chance(0.5) ? 1 : prng.int(2, 12);
    const unit = Math.round(genAmount(prng, loc.exp, 0.6) / 100) * 100 || 1500;
    return { name, qty, unit, amount: qty * unit };
  });
  const net = items.reduce((s, it) => s + it.amount, 0);
  const tax = Math.round((net * G.rate) / 100);
  const total = net + tax;
  const prepayment = Math.max(100, Math.round((total * prng.int(20, 60)) / 100 / 100) * 100);
  const amountDue = total - prepayment;
  const date = randomDate(prng, 10);
  const dueIso = addDays(date, prng.int(14, 30));
  const fmt = INV_DATE[lang]!;
  const page: DPage = { ...A4, lines: [] };
  const eqs: string[][] = [];
  put(prng, page, { text: G.supplier, x: 105, y: 88, font: 40, tag: t("merchant") });
  G.address.forEach((line, k) => put(prng, page, { text: line, x: 105, y: 146 + k * 34, font: 28, tag: t("meta") }));
  put(prng, page, { text: pro ? G.pro : G.title, right: 1549, y: 168, font: 44, tag: FURN });
  put(prng, page, { text: `${G.no} ${p2(26)}-${biasedDigits(prng, 5)}`, x: 105, y: 290, tag: t("meta") });
  put(prng, page, { text: `${G.date}: ${bdate(date, fmt, lang)}`, x: 105, y: 336, tag: t("date") });
  put(prng, page, { text: `${G.due}: ${bdate(dueIso, fmt, lang)}`, x: 105, y: 382, tag: t("meta") });
  put(prng, page, { text: prng.pick(BC[lang].holders), x: 1000, y: 290, tag: t("meta") });
  const [c0, c1, c2, c3, c4] = G.cols;
  const hy = 500;
  const [POS_X, DESC_X, QTY, UNIT, AMT] = [105, 190, 1010, 1280, 1549];
  put(prng, page, { text: c0, x: POS_X, y: hy, font: 28, tag: t("header") });
  put(prng, page, { text: c1, x: DESC_X, y: hy, font: 28, tag: t("header") });
  put(prng, page, { text: c2, right: QTY, y: hy, font: 28, tag: t("header") });
  put(prng, page, { text: c3, right: UNIT, y: hy, font: 28, tag: t("header") });
  put(prng, page, { text: c4, right: AMT, y: hy, font: 28, tag: t("header") });
  let y = hy + 56;
  items.forEach((it, i) => {
    put(prng, page, { text: String(i + 1), x: POS_X, y, tag: rowTag("meta", i) });
    put(prng, page, { text: it.name, x: DESC_X, y, tag: rowTag("desc", i) });
    put(prng, page, { text: String(it.qty), right: QTY, y, tag: numTag("qty", `q${i}`, i) });
    put(prng, page, { text: n(it.unit), right: UNIT, y, tag: numTag("unit", `u${i}`, i) });
    put(prng, page, { text: n(it.amount), right: AMT, y, tag: numTag("item", `i${i}`, i) });
    eqs.push([`q${i}`, `u${i}`, `i${i}`]);
    y += PITCH;
  });
  y += 40;
  const block = (label: string, text: string, key: string, role: Tag["role"], font = 34) => {
    put(prng, page, { text: label, x: 700, y, font, tag: t("label") });
    put(prng, page, { text, right: AMT, y, font, tag: t(role, key) });
    y += PITCH + 4;
  };
  block(G.net, n(net), "s", "subtotal");
  block(fill(G.vat, { r: String(G.rate) }), n(tax), "x", "tax");
  block(G.total, moneyText(total, loc, "symbol"), "t", "total");
  block(G.advance, `-${n(prepayment)}`, "p", "meta");
  block(G.amountDue, moneyText(amountDue, loc, "symbol"), "d", "total", 38);
  eqs.push([...items.map((_, i) => `i${i}`), "s"], ["s", "x", "t"], ["t", "p", "d"]);
  const truth: H1Truth = {
    docType: "invoice", currency: loc.currency, exponent: loc.exp, merchant: G.supplier, date, dueDate: dueIso, support: "clean", taxIncluded: false,
    amounts: { subtotal: net, tax, tip: null, discount: null, total }, amountDue, prepayment,
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 13. Banking-app screenshot with two sections: PENDING (newest, not yet posted) and POSTED. The header shows an available balance and
// a posted balance; available = posted + the pending amounts (all negative). Truth: every listed row is a transaction, pending rows
// carry `pending: true`; spending is negative, a refund positive; dates descend over the whole list (pending first). Row dates are
// printed without a year; the year is 2026 (today is 2026-12-08). Balances are not part of the truth (opening/closing null).
interface Shot { title: string; avail: string; posted: string; pend: string; postedSec: string; fmt: BDateFmt }
const SH: Partial<Record<BLang, Shot>> = {
  en: { title: "Accounts", avail: "Available to spend", posted: "Posted balance", pend: "Pending", postedSec: "Posted", fmt: "MonD" },
  sv: { title: "Konton", avail: "Tillgängligt belopp", posted: "Bokfört saldo", pend: "Reserverat", postedSec: "Bokfört", fmt: "dMon" },
  pl: { title: "Rachunki", avail: "Dostępne środki", posted: "Saldo zaksięgowane", pend: "Oczekujące", postedSec: "Zaksięgowane", fmt: "dMon" },
  tr: { title: "Hesaplarım", avail: "Kullanılabilir bakiye", posted: "İşlenen bakiye", pend: "Bekleyen", postedSec: "İşlenen", fmt: "dMon" },
  vi: { title: "Tài khoản", avail: "Số dư khả dụng", posted: "Số dư đã ghi sổ", pend: "Đang chờ xử lý", postedSec: "Đã ghi sổ", fmt: "dMon" },
  de: { title: "Konten", avail: "Verfügbarer Betrag", posted: "Gebuchter Saldo", pend: "Vorgemerkt", postedSec: "Gebucht", fmt: "dm." },
};
export function buildPendingPosted(prng: Prng, ordinal: number, family: string, langs: readonly BLang[]): Draft {
  const lang = langs[ordinal % langs.length];
  const loc = pickLoc(prng, lang);
  const L = SH[lang]!;
  const C = BC[lang];
  const { exp } = loc;
  const scale = exp === 0 ? SCALE[loc.currency] ?? 1 : 1;
  const unit = exp === 0 ? 100 * scale : 10 ** exp;
  const pendingCount = prng.int(2, 4);
  const postedCount = prng.int(4, 7);
  const pendDays = Array.from({ length: pendingCount }, () => prng.int(5, 8)).sort((a, b) => b - a);
  const postDays = Array.from({ length: postedCount }, () => prng.int(0, 50)).sort((a, b) => a - b);
  const pendIso = pendDays.map((d) => `2026-12-${p2(d)}`);
  const postIso = postDays.map((o) => new Date(Date.UTC(2026, 11, 4) - o * 86_400_000).toISOString().slice(0, 10));
  const pendAmts = pendIso.map(() => -genAmount(prng, exp, scale));
  const postAmts = postIso.map(() => (prng.chance(0.18) ? genAmount(prng, exp, 1.5 * scale) : -genAmount(prng, exp, scale)));
  const posted = prng.int(300 * unit, 9000 * unit);
  const pendingSum = pendAmts.reduce((s, a) => s + a, 0);
  const available = posted + pendingSum;
  const page: DPage = { width: 1170, height: 2532, lines: [] };
  const eqs: string[][] = [];
  put(prng, page, { text: L.title, cx: 585, y: 120, font: 48, tag: FURN });
  put(prng, page, { text: L.avail, x: 60, y: 250, font: 34, tag: t("label") });
  put(prng, page, { text: moneyText(available, loc, "symbol"), x: 60, y: 304, font: 72, tag: t("meta", "av") });
  put(prng, page, { text: L.posted, x: 60, y: 440, font: 32, tag: t("label") });
  put(prng, page, { text: moneyText(posted, loc, "symbol"), right: 1110, y: 440, font: 36, tag: t("meta", "cu") });
  eqs.push(["av", "cu", ...pendAmts.map((_, i) => `p${i}`)]);
  let y = 590;
  const txs: H1Transaction[] = [];
  const row = (desc: string, iso: string, amount: number, key: string, subtitle: string, index: number, pending: boolean) => {
    put(prng, page, { text: desc, x: 60, y, font: 40, tag: rowTag("desc", index) });
    put(prng, page, { text: `${amount < 0 ? "-" : "+"}${numText(Math.abs(amount), loc)}`, right: 1110, y, font: 40, tag: numTag("amount", key, index) });
    put(prng, page, { text: subtitle, x: 60, y: y + 56, font: 30, tag: rowTag("date", index) });
    txs.push({ date: iso, description: desc, amountMinor: amount, balanceMinor: null, page: 1, ...(pending ? { pending: true as const } : {}) });
    y += 132;
  };
  put(prng, page, { text: L.pend, x: 60, y, font: 36, tag: t("label") });
  put(prng, page, { text: `-${numText(Math.abs(pendingSum), loc)}`, right: 1110, y, font: 36, tag: t("summary", "pt") });
  eqs.push(["pt", ...pendAmts.map((_, i) => `p${i}`)]);
  y += 80;
  pendIso.forEach((iso, i) => row(prng.pick(C.out), iso, pendAmts[i], `p${i}`, `${L.pend} · ${bdate(iso, L.fmt, lang)}`, i, true));
  y += 30;
  put(prng, page, { text: L.postedSec, x: 60, y, font: 36, tag: t("label") });
  y += 80;
  postIso.forEach((iso, i) => row(prng.pick(postAmts[i] > 0 ? C.inn : C.out), iso, postAmts[i], `a${i}`, bdate(iso, L.fmt, lang), pendingCount + i, false));
  const truth: H1Truth = {
    docType: "transaction_screenshot", currency: loc.currency, exponent: exp, support: "clean",
    statement: { openingMinor: null, closingMinor: null, periodStart: null, periodEnd: null, transactions: txs },
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
