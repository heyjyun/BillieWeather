// BLIND-2 receipt and invoice generators. Truth conventions: minor units, ISO dates, `lineItems` are the printed item lines, and
//   items - discount + (tax unless included) + tip + serviceCharge + rounding = total
// where `total` is the amount finally payable. New optional truth fields used here: `serviceCharge`, `rounding`, `coveredByThirdParty`.
//   c2-receipt-cash-rounding-voucher   Swiss 5-rappen cash rounding on the cash part, partly paid with a gift voucher
//   c2-receipt-restaurant-per-guest    items grouped per guest with a subtotal each, a table subtotal and a service-charge line
//   c2-invoice-hotel-city-tax          nights x rate lines, breakfast per person and night, a per-person-per-night city tax outside VAT
//   c2-invoice-reverse-charge          B2B services invoice, VAT 0 % because of reverse charge
//   c2-receipt-pharmacy-copay          every item has an insurer share and a patient share; the patient pays only part
//   c2-ambiguous-two-totals            two total lines, nothing on the page says which one is the amount (inherently ambiguous)
import { FURN, PITCH, addDays, biasedDigits, fill, numTag, p2, plain, rowTag, t } from "./gen-blind2-common";
import { XLOCS, numX, xdate, moneyX, type XDateFmt, type XLang, type XLoc } from "./locale-blind2";
import type { Prng } from "./prng";
import { newDraft, pickEngine, put, type DPage, type Draft, type Tag } from "./render";
import type { H1Truth } from "./types";

const W = 600;
const [LEFT, RIGHT, FS, PS] = [36, 564, 22, 30];
const vatOf = (gross: number, ratePermille: number) => Math.round((gross * ratePermille) / (1000 + ratePermille));
const randomDate = (prng: Prng, maxMonth = 11) => `2026-${p2(prng.int(1, maxMonth))}-${p2(prng.int(1, 25))}`;
const timeText = (prng: Prng) => `${p2(prng.int(7, 21))}:${p2(prng.int(0, 59))}`;
function price(prng: Prng, lo = 59, hi = 3999): number {
  const cents = prng.int(lo, hi);
  return prng.chance(0.4) ? Number(String(cents).split("").map((ch, i) => (i > 0 && prng.chance(0.5) ? prng.pick(["0", "8", "5", "1"]) : ch)).join("")) : cents;
}
function recTop(prng: Prng, page: DPage, lang: XLang, merchant: string, address: string[], date: string, fmt: XDateFmt, width = W): number {
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  let y = 40;
  place({ text: merchant, cx: width / 2, y, font: 30, tag: t("merchant") });
  y += 44;
  for (const line of address) { place({ text: line, cx: width / 2, y, font: 20, tag: t("meta") }); y += 26; }
  y += 14;
  place({ text: xdate(date, fmt, lang), x: LEFT, y, tag: t("date") });
  place({ text: timeText(prng), right: width - 36, y, tag: t("meta") });
  return y + PS + 16;
}

export const ITEMS: Record<Exclude<XLang, "th" | "ru"> | "ru", string[]> = {
  en: ["Sourdough boule", "Oat milk 1L", "Farmhouse cheddar", "Free-range eggs x6", "Conference pears 1kg", "Cold-pressed rapeseed oil", "Muesli 750g", "Nettle tea", "Gardening quarterly", "Beeswax candles x4", "Dish soap", "Hazelnut chocolate"],
  de: ["Bauernbrot 750g", "Hafermilch 1L", "Bergkäse 250g", "Freilandeier 6er", "Birnen 1kg", "Rapsöl kaltgepresst", "Müsli 750g", "Brennesseltee", "Gartenheft", "Bienenwachskerzen 4er", "Spülmittel", "Haselnussschokolade"],
  fr: ["Pain au levain", "Lait d'avoine 1L", "Tomme 250g", "Oeufs fermiers x6", "Poires 1kg", "Huile de colza pressée", "Muesli 750g", "Tisane d'ortie", "Revue de jardinage", "Bougies cire d'abeille x4", "Liquide vaisselle", "Chocolat noisette"],
  es: ["Pan de masa madre", "Bebida de avena 1L", "Queso curado 250g", "Huevos de corral x6", "Peras 1kg", "Aceite de colza", "Muesli 750g", "Infusión de ortiga", "Revista de jardinería", "Velas de cera x4", "Lavavajillas", "Chocolate con avellanas"],
  fi: ["Hapanleipä", "Kaurajuoma 1L", "Aura-juusto 250g", "Luomumunat 6 kpl", "Päärynät 1kg", "Rypsiöljy kylmäpuristettu", "Mysli 750g", "Nokkosyrttitee", "Puutarhalehti", "Mehiläisvahakynttilät 4 kpl", "Astianpesuaine", "Hasselpähkinäsuklaa"],
  nb: ["Surdeigsbrød", "Havredrikk 1L", "Gamalost 250g", "Frittgående egg 6 stk", "Pærer 1kg", "Rapsolje kaldpresset", "Müsli 750g", "Brennesletee", "Hagemagasin", "Bivoksklys 4 stk", "Oppvaskmiddel", "Hasselnøttsjokolade"],
  ro: ["Pâine cu maia", "Lapte de ovăz 1L", "Telemea 300g", "Ouă de țară x6", "Pere 1kg", "Ulei de rapiță", "Musli 750g", "Ceai de urzică", "Revistă de grădinărit", "Lumânări din ceară x4", "Detergent vase", "Ciocolată cu alune"],
  ru: ["Хлеб на закваске", "Овсяное молоко 1л", "Сыр твёрдый 250г", "Яйца деревенские 6шт", "Груши 1кг", "Рапсовое масло", "Мюсли 750г", "Чай из крапивы", "Журнал о садоводстве", "Свечи восковые 4шт", "Средство для посуды", "Шоколад с фундуком"],
  el: ["Ψωμί προζυμένιο", "Γάλα βρώμης 1L", "Κεφαλογραβιέρα 250γρ", "Αυγά ελευθέρας x6", "Αχλάδια 1κ", "Κραμβέλαιο", "Μούσλι 750γρ", "Τσάι τσουκνίδας", "Περιοδικό κηπουρικής", "Κεριά κερήθρας x4", "Υγρό πιάτων", "Σοκολάτα φουντούκι"],
};

// ---------------------------------------------------------------------------------------------------------------------
// 14. Swiss cash rounding. The items sum to T. Part of the bill is paid with a gift voucher (exact), the rest in cash, which is rounded to
// the nearest 0.05. Printed: sum T, a signed rounding line R, the amount payable P = T + R, VAT included (8.1 %), and the two payments
// (voucher + cash = P). Truth: subtotal = T, total = P, rounding = R (never zero), tax = the printed VAT (on T), taxIncluded.
interface Round { merchants: string[]; address: string[]; sum: string; rounding: string; payable: string; voucher: string; cash: string; vat: string; thanks: string }
const RD: Record<"de" | "fr", Round> = {
  de: { merchants: ["Dorfladen Stockerli", "Käserei Alpenblick", "Bäckerei Chäsgrind"], address: ["Bahnhofweg 3", "9999 Musterberg", "Tel. 071 555 01 42"], sum: "Summe", rounding: "Rundung auf 5 Rp.", payable: "Zu bezahlen", voucher: "Geschenkgutschein", cash: "Bar", vat: "inkl. MWST {r}%", thanks: "Besten Dank für Ihren Einkauf" },
  fr: { merchants: ["Épicerie du Petit-Lac", "Fromagerie Les Mélèzes", "Boulangerie Tour-de-Peilz"], address: ["Rue du Lac 3", "1999 Exempleville", "Tél. 021 555 01 42"], sum: "Somme", rounding: "Arrondi à 5 ct.", payable: "À payer", voucher: "Bon cadeau", cash: "Espèces", vat: "TVA {r}% incluse", thanks: "Merci de votre visite" },
};
export function buildCashRounding(prng: Prng, ordinal: number, family: string): Draft {
  const lang: "de" | "fr" = ordinal % 2 === 0 ? "de" : "fr";
  const loc = XLOCS[lang === "de" ? "de-CH" : "fr-CH"];
  const G = RD[lang];
  const n = (v: number) => numX(v, loc);
  const names = prng.shuffle(ITEMS[lang]);
  let items: Array<{ name: string; qty: number; unit: number; amount: number }> = [];
  let total = 0;
  let voucher = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    items = Array.from({ length: prng.int(4, 8) }, (_, i) => { const qty = prng.chance(0.25) ? prng.int(2, 3) : 1; const unit = price(prng); return { name: names[i], qty, unit, amount: qty * unit }; });
    total = items.reduce((s, it) => s + it.amount, 0);
    voucher = Math.max(500, Math.floor((total * prng.int(25, 60)) / 100 / 500) * 500);
    const rest = (total - voucher) % 5;
    if (total - voucher >= 300 && (ordinal % 4 < 2 ? rest >= 3 : rest === 1 || rest === 2)) break;
  }
  const cashExact = total - voucher;
  const rounding = Math.round(cashExact / 5) * 5 - cashExact;
  const payable = total + rounding;
  const vat = vatOf(total, 81);
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = recTop(prng, page, lang, merchant, G.address, date, "dmy.");
  items.forEach((it, i) => {
    place({ text: it.name, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: n(it.amount), right: RIGHT, y, tag: numTag("item", `i${i}`, i) });
    y += PS;
    if (it.qty > 1) { place({ text: `${it.qty} x ${n(it.unit)}`, x: LEFT + 24, y, font: 20, tag: t("meta", undefined, { row: i, table: true }) }); y += 26; }
  });
  eqs.push([...items.map((_, i) => `i${i}`), "s"]);
  y += 12;
  place({ text: G.sum, x: LEFT, y, tag: t("label") });
  place({ text: n(total), right: RIGHT, y, tag: t("subtotal", "s") });
  y += PS;
  place({ text: G.rounding, x: LEFT, y, tag: t("label") });
  place({ text: `${rounding < 0 ? "-" : "+"}${n(Math.abs(rounding))}`, right: RIGHT, y, tag: t("meta", "r") });
  y += PS + 6;
  place({ text: G.payable, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: `${loc.currency} ${n(payable)}`, right: RIGHT, y, font: 26, tag: t("total", "t") });
  eqs.push(["s", "r", "t"]);
  y += PS + 6;
  place({ text: fill(G.vat, { r: "8.1" }), x: LEFT, y, font: 20, tag: t("label") });
  place({ text: n(vat), right: RIGHT, y, font: 20, tag: t("tax", "x") });
  y += PS + 14;
  place({ text: G.voucher, x: LEFT, y, tag: t("label") });
  place({ text: n(voucher), right: RIGHT, y, tag: t("meta", "kv") });
  y += PS;
  place({ text: G.cash, x: LEFT, y, tag: t("label") });
  place({ text: n(payable - voucher), right: RIGHT, y, tag: t("meta", "kc") });
  eqs.push(["t", "kv", "kc"]);
  y += PS + 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: "CHF", exponent: 2, merchant, date, support: "clean", taxIncluded: true, rounding,
    amounts: { subtotal: total, tax: vat, tip: null, discount: null, total: payable },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: "CHF", nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 15. Restaurant bill by guest. "Guest 1" ... "Guest n" headers, each followed by its dishes and a subtotal line; then the table subtotal, a
// service-charge line (percentage of the table subtotal) and the total. Singapore (en): GST is ADDED on top of subtotal + service, so
// taxIncluded = false and total = subtotal + service + GST. Greek and Romanian: the VAT line is "included", taxIncluded = true.
interface Rest { guest: string; psub: string; tsub: string; service: string; gst: string; vat: string; total: string; thanks: string; dishes: string[]; merchants: string[]; address: string[] }
const RR: Partial<Record<XLang, Rest>> = {
  en: { guest: "Guest {n}", psub: "Subtotal", tsub: "Table subtotal", service: "Service charge {r}%", gst: "GST {r}%", vat: "", total: "TOTAL", thanks: "Thank you, please come again", dishes: ["Laksa bowl", "Hainan chicken rice", "Satay set 10pc", "Chilli crab half", "Kopi peng", "Teh tarik", "Kangkong belacan", "Rojak", "Fish head curry", "Ice kachang", "Soya bean milk", "Mee goreng"], merchants: ["Lion Gate Hawker Kitchen", "Merlion Steps Eating House", "Orchid Lane Kopitiam"], address: ["12 Orchid Lane", "Singapore 000000", "Tel 6555 0142"] },
  el: { guest: "Πελάτης {n}", psub: "Μερικό σύνολο", tsub: "Σύνολο τραπεζιού", service: "Υπηρεσία {r}%", gst: "", vat: "ΦΠΑ {r}% συμπεριλαμβάνεται", total: "ΣΥΝΟΛΟ", thanks: "Ευχαριστούμε για την επίσκεψη", dishes: ["Μουσακάς", "Σουβλάκι χοιρινό", "Χωριάτικη σαλάτα", "Γύρος πίτα", "Ταραμοσαλάτα", "Μπακαλιάρος σκορδαλιά", "Κεφτέδες", "Φάβα Σαντορίνης", "Γαλακτομπούρεκο", "Φρέντο εσπρέσο", "Μπύρα φυσική", "Κρασί λευκό 500ml"], merchants: ["Ταβέρνα Το Κύμα", "Ψαροταβέρνα Η Αλμυρίδα", "Εστιατόριο Αμπελώνας"], address: ["Οδός Ελιάς 14", "100 00 Παράδειγμα", "Τηλ. 210 555 0142"] },
  ro: { guest: "Persoana {n}", psub: "Subtotal", tsub: "Subtotal masă", service: "Taxă servire {r}%", gst: "", vat: "TVA {r}% inclus", total: "TOTAL DE PLATĂ", thanks: "Vă mulțumim și vă mai așteptăm", dishes: ["Ciorbă de burtă", "Mici cu muștar", "Sarmale cu mămăligă", "Papanași", "Salată de vinete", "Tochitură", "Plăcintă cu brânză", "Limonadă", "Bere la halbă", "Ceai de tei", "Cafea espresso", "Tocăniță de pui"], merchants: ["Restaurant Hanul Cuibului", "Crama Dealul Verde", "Bistro Sub Nuc"], address: ["Str. Teilor 14", "010000 Exemplu", "Tel. 021 555 0142"] },
};
const RR_LANGS: XLang[] = ["en", "el", "ro", "en", "el", "en"];
export function buildRestaurantGuests(prng: Prng, ordinal: number, family: string): Draft {
  const lang = RR_LANGS[ordinal % RR_LANGS.length];
  const loc = XLOCS[lang === "en" ? "en-SG" : lang === "el" ? "el-GR" : "ro-RO"];
  const G = RR[lang]!;
  const n = (v: number) => numX(v, loc);
  const guests = prng.int(2, 4);
  const dishes = prng.shuffle(G.dishes);
  let d = 0;
  const people = Array.from({ length: guests }, () => Array.from({ length: prng.int(2, 3) }, () => ({ name: dishes[d++ % dishes.length], amount: lang === "ro" ? prng.int(1500, 6500) : price(prng, 450, 3800) })));
  const all = people.flat();
  const tableSub = all.reduce((s, it) => s + it.amount, 0);
  const rate = prng.pick([1000, 1250, 1500]);
  const service = Math.round((tableSub * rate) / 10000);
  const addOn = lang === "en";
  const taxRate = lang === "en" ? 90 : lang === "el" ? 130 : 110; // permille
  const tax = addOn ? Math.round(((tableSub + service) * taxRate) / 1000) : vatOf(tableSub + service, taxRate);
  const total = tableSub + service + (addOn ? tax : 0);
  const rateText = String(rate / 100).replace(".", loc.nf.dec || ".");
  const taxText = String(taxRate / 10).replace(".", loc.nf.dec || ".");
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = recTop(prng, page, lang, merchant, G.address, date, lang === "en" ? "dMonY" : "dmy.");
  let row = 0;
  people.forEach((list, g) => {
    place({ text: fill(G.guest, { n: String(g + 1) }), x: LEFT, y, font: 20, tag: t("label") });
    y += PS - 4;
    const keys: string[] = [];
    list.forEach((it) => {
      place({ text: it.name, x: LEFT + 16, y, tag: rowTag("desc", row) });
      place({ text: n(it.amount), right: RIGHT, y, tag: numTag("item", `i${row}`, row) });
      keys.push(`i${row}`);
      row++;
      y += PS;
    });
    place({ text: G.psub, x: LEFT + 16, y, font: 20, tag: t("label") });
    place({ text: n(list.reduce((s, it) => s + it.amount, 0)), right: RIGHT, y, font: 20, tag: t("meta", `p${g}`) });
    eqs.push([`p${g}`, ...keys]);
    y += PS + 12;
  });
  eqs.push(["s", ...people.map((_, g) => `p${g}`)]);
  place({ text: G.tsub, x: LEFT, y, tag: t("label") });
  place({ text: n(tableSub), right: RIGHT, y, tag: t("subtotal", "s") });
  y += PS;
  place({ text: fill(G.service, { r: rateText }), x: LEFT, y, tag: t("label") });
  place({ text: n(service), right: RIGHT, y, tag: t("meta", "v") });
  y += PS;
  if (addOn) {
    place({ text: fill(G.gst, { r: taxText }), x: LEFT, y, tag: t("label") });
    place({ text: n(tax), right: RIGHT, y, tag: t("tax", "x") });
    y += PS;
  }
  y += 8;
  place({ text: G.total, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: moneyX(total, loc, "code"), right: RIGHT, y, font: 26, tag: t("total", "t") });
  eqs.push(addOn ? ["s", "v", "x", "t"] : ["s", "v", "t"]);
  y += PS + 6;
  if (!addOn) {
    place({ text: fill(G.vat, { r: taxText }), x: LEFT, y, font: 20, tag: t("label") });
    place({ text: n(tax), right: RIGHT, y, font: 20, tag: t("tax", "x") });
    y += PS;
  }
  y += 24;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: 2, merchant, date, support: "clean", taxIncluded: !addOn, serviceCharge: service,
    amounts: { subtotal: tableSub, tax, tip: null, discount: null, total },
    lineItems: all.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 16. Hotel invoice. Lines [description][quantity][unit price][amount]: the room (quantity = nights), breakfast (persons x nights) and a city
// tax (persons x nights x a small amount) that is NOT subject to VAT. Prices of room and breakfast include VAT; the VAT line is the VAT
// contained in room + breakfast only. Truth: lineItems are the three printed lines (description exactly as printed), tax = that VAT line,
// taxIncluded, total = sum of the three lines.
interface Hotel { title: string; no: string; guest: string; arrive: string; depart: string; cols: [string, string, string, string]; room: string; breakfast: string; city: string; per: string; total: string; vat: string; note: string; hotels: string[]; people: string[]; fmt: XDateFmt; rate: [number, number]; bf: [number, number]; ct: [number, number]; vatPm: number }
const HT: Partial<Record<XLang, Hotel>> = {
  fr: { title: "Facture d'hébergement", no: "Facture n°", guest: "Client", arrive: "Arrivée", depart: "Départ", cols: ["Désignation", "Qté", "Prix unit.", "Montant"], room: "Chambre Confort", breakfast: "Petit-déjeuner", city: "Taxe de séjour", per: "{p} pers. x {n} nuits", total: "Total TTC", vat: "dont TVA {r}%", note: "La taxe de séjour n'est pas soumise à la TVA", hotels: ["Hôtel des Tilleuls Bleus", "Maison Ravelin", "Hôtel Clair de Rive"], people: ["Aurélien Montcalm", "Solène Barthélemy", "Mathis Castaing"], fmt: "dmy/", rate: [8500, 21000], bf: [900, 1800], ct: [100, 350], vatPm: 100 },
  es: { title: "Factura de alojamiento", no: "Factura n.º", guest: "Huésped", arrive: "Llegada", depart: "Salida", cols: ["Concepto", "Cant.", "Precio", "Importe"], room: "Habitación doble confort", breakfast: "Desayuno", city: "Tasa turística", per: "{p} pers. x {n} noches", total: "Total factura", vat: "IVA {r}% incluido", note: "La tasa turística no incluye IVA", hotels: ["Hotel Casa del Almendro", "Hostal Mirador Alto", "Hotel Patio de Luna"], people: ["Casimiro Urrutia", "Azucena Peñalver", "Bernabé Quirós"], fmt: "dmy/", rate: [7500, 19000], bf: [800, 1700], ct: [100, 400], vatPm: 100 },
  de: { title: "Hotelrechnung", no: "Rechnungsnr.", guest: "Gast", arrive: "Anreise", depart: "Abreise", cols: ["Leistung", "Anz.", "Einzelpreis", "Betrag"], room: "Doppelzimmer Komfort", breakfast: "Frühstück", city: "Übernachtungssteuer", per: "{p} Pers. x {n} Nächte", total: "Gesamtbetrag", vat: "darin MwSt {r}%", note: "Übernachtungssteuer ohne MwSt", hotels: ["Hotel Zum Silberreiher", "Gasthaus Lindenblick", "Hotel Am Fährhaus"], people: ["Hannelore Krüger-Ahlers", "Swantje Brockmann", "Arnulf Dierks"], fmt: "dmy.", rate: [8000, 20000], bf: [1000, 1900], ct: [150, 500], vatPm: 70 },
  ro: { title: "Factură cazare", no: "Factura nr.", guest: "Oaspete", arrive: "Sosire", depart: "Plecare", cols: ["Descriere", "Cant.", "Preț unitar", "Valoare"], room: "Cameră dublă confort", breakfast: "Mic dejun", city: "Taxă de sejur", per: "{p} pers. x {n} nopți", total: "Total de plată", vat: "din care TVA {r}%", note: "Taxa de sejur nu include TVA", hotels: ["Hotel Poiana Soarelui", "Pensiunea Fagul Argintiu", "Hotel Vatra Veche"], people: ["Ilinca Pătrașcu", "Mihăiță Ștefănescu", "Cosmina Tudorache"], fmt: "dmy.", rate: [28000, 70000], bf: [3500, 6500], ct: [500, 1200], vatPm: 90 },
};
const HT_LANGS: XLang[] = ["fr", "es", "de", "ro", "fr", "de"];
export function buildHotelCityTax(prng: Prng, ordinal: number, family: string): Draft {
  const lang = HT_LANGS[ordinal % HT_LANGS.length];
  const loc = XLOCS[lang === "ro" ? "ro-RO" : lang === "fr" ? "fr-FR" : lang === "es" ? "es-ES" : "de-DE"];
  const H = HT[lang]!;
  const n = (v: number) => numX(v, loc);
  const nights = prng.int(2, 6);
  const persons = prng.int(1, 3);
  const rate = Math.round(prng.int(H.rate[0], H.rate[1]) / 100) * 100;
  const bf = Math.round(prng.int(H.bf[0], H.bf[1]) / 50) * 50;
  const ct = Math.round(prng.int(H.ct[0], H.ct[1]) / 10) * 10;
  const lines = [
    { desc: `${H.room}, ${nights} ${H.per.split(" x ")[1].replace("{n} ", "")}`, qty: nights, unit: rate },
    { desc: `${H.breakfast} (${fill(H.per, { p: String(persons), n: String(nights) })})`, qty: persons * nights, unit: bf },
    { desc: `${H.city} (${fill(H.per, { p: String(persons), n: String(nights) })})`, qty: persons * nights, unit: ct },
  ].map((l) => ({ ...l, amount: l.qty * l.unit }));
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const vat = vatOf(lines[0].amount + lines[1].amount, H.vatPm);
  const depart = randomDate(prng, 11);
  const arrive = addDays(depart, -nights);
  const page: DPage = { width: 1654, height: 2338, lines: [] };
  const eqs: string[][] = [];
  const [QTY, UNIT, AMT] = [1040, 1290, 1549];
  const hotel = prng.pick(H.hotels);
  put(prng, page, { text: hotel, x: 105, y: 88, font: 40, tag: t("merchant") });
  put(prng, page, { text: H.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${H.no} ${biasedDigits(prng, 7)}`, x: 105, y: 240, tag: plain("meta") });
  put(prng, page, { text: `${xdate(depart, H.fmt, lang)}`, right: 1549, y: 240, tag: t("date") });
  put(prng, page, { text: `${H.guest}: ${prng.pick(H.people)}`, x: 105, y: 290, tag: plain("meta") });
  put(prng, page, { text: `${H.arrive}: ${xdate(arrive, H.fmt, lang)}`, x: 105, y: 336, tag: plain("meta") });
  put(prng, page, { text: `${H.depart}: ${xdate(depart, H.fmt, lang)}`, x: 700, y: 336, tag: plain("meta") });
  const hy = 440;
  put(prng, page, { text: H.cols[0], x: 105, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: H.cols[1], right: QTY, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: H.cols[2], right: UNIT, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: H.cols[3], right: AMT, y: hy, font: 28, tag: plain("header") });
  let y = hy + 56;
  lines.forEach((l, i) => {
    put(prng, page, { text: l.desc, x: 105, y, tag: rowTag("desc", i) });
    put(prng, page, { text: String(l.qty), right: QTY, y, tag: { role: "qty", key: `q${i}`, num: true, row: i, table: true } });
    put(prng, page, { text: n(l.unit), right: UNIT, y, tag: numTag("unit", `u${i}`, i) });
    put(prng, page, { text: n(l.amount), right: AMT, y, tag: numTag("item", `i${i}`, i) });
    eqs.push([`q${i}`, `u${i}`, `i${i}`]);
    y += PITCH + 4;
  });
  eqs.push([...lines.map((_, i) => `i${i}`), "t"]);
  y += 40;
  put(prng, page, { text: H.total, x: 700, y, font: 38, tag: t("label") });
  put(prng, page, { text: moneyX(total, loc, "code"), right: AMT, y, font: 38, tag: t("total", "t") });
  y += 62;
  put(prng, page, { text: fill(H.vat, { r: String(H.vatPm / 10).replace(".", loc.nf.dec || ".") }), x: 700, y, font: 28, tag: t("label") });
  put(prng, page, { text: n(vat), right: AMT, y, font: 28, tag: t("tax", "x") });
  y += 56;
  put(prng, page, { text: H.note, x: 105, y, font: 26, tag: plain("meta") });
  const truth: H1Truth = {
    docType: "invoice", currency: loc.currency, exponent: 2, merchant: hotel, date: depart, support: "clean", taxIncluded: true,
    amounts: { subtotal: null, tax: vat, tip: null, discount: null, total },
    lineItems: lines.map((l) => ({ description: l.desc, amountMinor: l.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 17. B2B services invoice under the reverse-charge mechanism: lines [description][quantity][unit price][amount], a net total, a "VAT 0 %" line
// that prints 0 and the payable total (= net). Truth: subtotal = total = net, tax = 0 (printed), taxIncluded false, due date 30 days after the date.
interface Rev { title: string; no: string; date: string; due: string; buyer: string; cols: [string, string, string, string]; net: string; vat: string; total: string; note: string; services: string[]; suppliers: string[]; buyers: string[]; fmt: XDateFmt }
const RV: Partial<Record<XLang, Rev>> = {
  fi: { title: "Lasku", no: "Laskun numero", date: "Laskun päivämäärä", due: "Eräpäivä", buyer: "Ostaja", cols: ["Kuvaus", "Määrä", "Yksikköhinta", "Yhteensä"], net: "Veroton yhteensä", vat: "ALV 0 %", total: "Maksettava yhteensä", note: "Käännetty verovelvollisuus: ostaja suorittaa arvonlisäveron.", services: ["Ohjelmistokehitys, tuntia", "Palvelinylläpito, kuukausi", "Käyttöliittymäsuunnittelu, tuntia", "Tekninen dokumentaatio, sivua"], suppliers: ["Kuusikko Digital Oy", "Pohjantähti Koodi Oy", "Revontuli Systems Oy"], buyers: ["Vaaleanpunainen Kettu GmbH", "Mistral Logistics SL", "Nordhavn Retail AS"], fmt: "dmy.np" },
  ro: { title: "Factură", no: "Număr factură", date: "Data facturii", due: "Scadență", buyer: "Client", cols: ["Denumire", "Cant.", "Preț unitar", "Valoare"], net: "Total fără TVA", vat: "TVA 0%", total: "Total de plată", note: "Taxare inversă: TVA se datorează de beneficiar.", services: ["Dezvoltare software, ore", "Mentenanță servere, lună", "Design interfață, ore", "Documentație tehnică, pagini"], suppliers: ["Carpați Soft SRL", "Dealul Codului SRL", "Stejarul Digital SRL"], buyers: ["Albatros Handel GmbH", "Fjordline Tjenester AS", "Brisa Marina SL"], fmt: "dmy." },
  el: { title: "Τιμολόγιο", no: "Αριθμός", date: "Ημερομηνία", due: "Λήξη", buyer: "Πελάτης", cols: ["Περιγραφή", "Ποσ.", "Τιμή μονάδας", "Αξία"], net: "Καθαρή αξία", vat: "ΦΠΑ 0%", total: "Πληρωτέο", note: "Αντίστροφη χρέωση: ο ΦΠΑ οφείλεται από τον αποδέκτη.", services: ["Ανάπτυξη λογισμικού, ώρες", "Συντήρηση διακομιστών, μήνας", "Σχεδιασμός διεπαφής, ώρες", "Τεχνική τεκμηρίωση, σελίδες"], suppliers: ["Αιγαίο Λογισμικό ΙΚΕ", "Ζέφυρος Ψηφιακά ΙΚΕ", "Κύμα Τεχνολογίες ΕΠΕ"], buyers: ["Rotterdam Haven BV", "Silberhorn Technik GmbH", "Vento Norte Lda"], fmt: "dmy/" },
  de: { title: "Rechnung", no: "Rechnungsnummer", date: "Rechnungsdatum", due: "Zahlbar bis", buyer: "Kunde", cols: ["Leistung", "Menge", "Einzelpreis", "Betrag"], net: "Nettobetrag", vat: "MwSt 0 %", total: "Rechnungsbetrag", note: "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).", services: ["Softwareentwicklung, Stunden", "Serverwartung, Monat", "Oberflächengestaltung, Stunden", "Technische Dokumentation, Seiten"], suppliers: ["Quellcode Manufaktur GmbH", "Elbtal Digital GmbH", "Nordwerk Informatik GmbH"], buyers: ["Kettunen Group Oy", "Brasov Industrial SRL", "Lumière Conseil SAS"], fmt: "dmy." },
};
const RV_LANGS: XLang[] = ["fi", "ro", "el", "de", "fi", "ro"];
export function buildReverseCharge(prng: Prng, ordinal: number, family: string): Draft {
  const lang = RV_LANGS[ordinal % RV_LANGS.length];
  const loc = XLOCS[lang === "fi" ? "fi-FI" : lang === "ro" ? "ro-RO" : lang === "el" ? "el-GR" : "de-DE"];
  const R = RV[lang]!;
  const n = (v: number) => numX(v, loc);
  const names = prng.shuffle(R.services);
  const items = Array.from({ length: prng.int(2, 4) }, (_, i) => {
    const qty = prng.pick([1, 1, 8, 12, 16, 24, 40, 60]);
    const unit = Math.round(prng.int(lang === "ro" ? 15000 : 3500, lang === "ro" ? 52000 : 12500) / 50) * 50;
    return { name: names[i], qty, unit, amount: qty * unit };
  });
  const net = items.reduce((s, it) => s + it.amount, 0);
  const date = randomDate(prng, 10);
  const dueIso = addDays(date, 30);
  const page: DPage = { width: 1654, height: 2338, lines: [] };
  const eqs: string[][] = [];
  const [QTY, UNIT, AMT] = [1040, 1290, 1549];
  const supplier = prng.pick(R.suppliers);
  put(prng, page, { text: supplier, x: 105, y: 88, font: 40, tag: t("merchant") });
  put(prng, page, { text: R.title, x: 102, y: 168, font: 38, tag: FURN });
  put(prng, page, { text: `${R.no}: ${biasedDigits(prng, 7)}`, x: 105, y: 240, tag: plain("meta") });
  put(prng, page, { text: `${R.date}: ${xdate(date, R.fmt, lang)}`, x: 105, y: 286, tag: t("date") });
  put(prng, page, { text: `${R.due}: ${xdate(dueIso, R.fmt, lang)}`, x: 105, y: 332, tag: plain("meta") });
  put(prng, page, { text: `${R.buyer}: ${prng.pick(R.buyers)}`, right: 1549, y: 286, tag: plain("meta") });
  const hy = 440;
  put(prng, page, { text: R.cols[0], x: 105, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: R.cols[1], right: QTY, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: R.cols[2], right: UNIT, y: hy, font: 28, tag: plain("header") });
  put(prng, page, { text: R.cols[3], right: AMT, y: hy, font: 28, tag: plain("header") });
  let y = hy + 56;
  items.forEach((it, i) => {
    put(prng, page, { text: it.name, x: 105, y, tag: rowTag("desc", i) });
    put(prng, page, { text: String(it.qty), right: QTY, y, tag: { role: "qty", key: `q${i}`, num: true, row: i, table: true } });
    put(prng, page, { text: n(it.unit), right: UNIT, y, tag: numTag("unit", `u${i}`, i) });
    put(prng, page, { text: n(it.amount), right: AMT, y, tag: numTag("item", `i${i}`, i) });
    eqs.push([`q${i}`, `u${i}`, `i${i}`]);
    y += PITCH + 4;
  });
  y += 40;
  const block = (label: string, text: string, key: string, role: Tag["role"], font = 34) => {
    put(prng, page, { text: label, x: 700, y, font, tag: t("label") });
    put(prng, page, { text, right: AMT, y, font, tag: t(role, key) });
    y += PITCH + 4;
  };
  block(R.net, n(net), "s", "subtotal");
  block(R.vat, n(0), "x", "tax");
  block(R.total, moneyX(net, loc, "code"), "t", "total", 38);
  eqs.push([...items.map((_, i) => `i${i}`), "s"], ["s", "x", "t"]);
  y += 20;
  put(prng, page, { text: R.note, x: 105, y, font: 26, tag: plain("meta") });
  const truth: H1Truth = {
    docType: "invoice", currency: loc.currency, exponent: 2, merchant: supplier, date, dueDate: dueIso, support: "clean", taxIncluded: false,
    amounts: { subtotal: net, tax: 0, tip: null, discount: null, total: net },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// 18. Pharmacy receipt with an insurer share. Columns [item][price][insurer share][patient share] (price = share_insurer + share_patient on
// every row); a totals row; a final line with the amount the patient pays. Truth: lineItems carry the full price, total = sum of prices,
// coveredByThirdParty = insurer total, amountDue = what the patient pays (total - coveredByThirdParty); tax is not printed (null).
interface Pharm { head: string[]; cols: [string, string, string]; total: string; pay: string; meds: string[]; pharmacies: string[]; address: string[]; fmt: XDateFmt }
const PH: Partial<Record<XLang, Pharm>> = {
  fi: { head: ["Apteekki"], cols: ["Hinta", "Korvaus", "Omavastuu"], total: "Yhteensä", pay: "Asiakkaan maksettava", meds: ["Parasetamoli 500mg 20 kpl", "Nenäsumute 10ml", "Verenpainelääke 28 kpl", "Silmätipat 5ml", "C-vitamiini 100 kpl", "Astmasuihke", "Antibioottikuuri 10 kpl", "Haavalaastari"], pharmacies: ["Mäntykallion Apteekki", "Vuokko Apteekki", "Satamakadun Apteekki"], address: ["Mäntykatu 4", "00999 Esimerkki"], fmt: "dmy.np" },
  nb: { head: ["Apotek"], cols: ["Pris", "Refusjon", "Egenandel"], total: "Sum", pay: "Du betaler", meds: ["Paracetamol 500mg 20 stk", "Nesespray 10ml", "Blodtrykksmedisin 28 stk", "Øyedråper 5ml", "C-vitamin 100 stk", "Astmainhalator", "Antibiotikakur 10 stk", "Plaster"], pharmacies: ["Fjellbekken Apotek", "Hjertelig Apotek", "Brygga Apotek"], address: ["Bryggegata 4", "0999 Eksempelby"], fmt: "dmy." },
  fr: { head: ["Pharmacie"], cols: ["Prix", "Remb. mutuelle", "Reste à charge"], total: "Total", pay: "À régler", meds: ["Paracétamol 500 mg x20", "Spray nasal 10 ml", "Antihypertenseur x28", "Collyre 5 ml", "Vitamine C x100", "Inhalateur asthme", "Cure d'antibiotiques x10", "Pansements"], pharmacies: ["Pharmacie des Glycines", "Pharmacie du Vieux Pont", "Grande Pharmacie Mistral"], address: ["4 rue des Glycines", "99999 Exempleville"], fmt: "dmy/" },
  ro: { head: ["Farmacia"], cols: ["Preț", "Compensat", "Plata pacient"], total: "Total", pay: "De plată", meds: ["Paracetamol 500mg 20 cp", "Spray nazal 10ml", "Medicament hipertensiune 28 cp", "Picături ochi 5ml", "Vitamina C 100 cp", "Inhalator astm", "Cură antibiotice 10 cp", "Plasturi"], pharmacies: ["Farmacia Izvorul", "Farmacia Mărțișor", "Farmacia Crinul"], address: ["Str. Izvorului 4", "010999 Exemplu"], fmt: "dmy." },
};
const PH_LANGS: XLang[] = ["fi", "nb", "fr", "ro", "fi", "nb"];
export function buildPharmacy(prng: Prng, ordinal: number, family: string): Draft {
  const lang = PH_LANGS[ordinal % PH_LANGS.length];
  const loc = XLOCS[lang === "fi" ? "fi-FI" : lang === "nb" ? "nb-NO" : lang === "fr" ? "fr-FR" : "ro-RO"];
  const P = PH[lang]!;
  const n = (v: number) => numX(v, loc);
  const names = prng.shuffle(P.meds);
  const rates = [0, 50, 65, 90, 100];
  const items = Array.from({ length: prng.int(3, 6) }, (_, i) => {
    const amount = price(prng, 390, 5900) * (lang === "ro" ? 2 : 1);
    const pct = i === 0 ? 0 : i === 1 ? 65 : prng.pick(rates);
    const covered = Math.round((amount * pct) / 100);
    return { name: names[i], amount, covered, patient: amount - covered };
  });
  const total = items.reduce((s, it) => s + it.amount, 0);
  const covered = items.reduce((s, it) => s + it.covered, 0);
  const patient = total - covered;
  const pw = 940;
  const page: DPage = { width: pw, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(P.pharmacies);
  const date = randomDate(prng);
  let y = recTop(prng, page, lang, merchant, P.address, date, P.fmt, pw);
  const [C1, C2, C3] = [540, 720, 900];
  place({ text: P.cols[0], right: C1, y, font: 20, tag: plain("header") });
  place({ text: P.cols[1], right: C2, y, font: 20, tag: plain("header") });
  place({ text: P.cols[2], right: C3, y, font: 20, tag: plain("header") });
  y += PS;
  items.forEach((it, i) => {
    place({ text: it.name, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: n(it.amount), right: C1, y, tag: numTag("item", `i${i}`, i) });
    place({ text: n(it.covered), right: C2, y, tag: { role: "meta", key: `c${i}`, num: true, row: i, table: true } });
    place({ text: n(it.patient), right: C3, y, tag: { role: "meta", key: `p${i}`, num: true, row: i, table: true } });
    eqs.push([`i${i}`, `c${i}`, `p${i}`]);
    y += PS;
  });
  eqs.push([...items.map((_, i) => `i${i}`), "t"], [...items.map((_, i) => `c${i}`), "tc"], [...items.map((_, i) => `p${i}`), "tp"], ["t", "tc", "tp"]);
  y += 12;
  place({ text: P.total, x: LEFT, y, tag: t("label") });
  place({ text: n(total), right: C1, y, tag: t("total", "t") });
  place({ text: n(covered), right: C2, y, tag: t("meta", "tc") });
  place({ text: n(patient), right: C3, y, tag: t("meta", "tp") });
  y += PS + 14;
  place({ text: P.pay, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: moneyX(patient, loc, "code"), right: C3, y, font: 26, tag: t("meta", "d") });
  eqs.push(["tp", "d"]);
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: 2, merchant, date, support: "clean",
    amounts: { subtotal: null, tax: null, tip: null, discount: null, total },
    amountDue: patient, coveredByThirdParty: covered,
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}

// ---------------------------------------------------------------------------------------------------------------------
// A2. AMBIGUOUS BY CONSTRUCTION. The items sum to S. The page prints one total line equal to S and, right under it, a second line with a
// different total-like label showing S + E, where E is a surcharge the page never explains: no tax line, no tip line, no payment line, and E
// is not any common tax, service or tip percentage of S (checked). Both lines are totals the page itself offers. Truth: even ordinals read the
// second line as the total, odd ordinals the first; `alternativeTotal` holds the other. `ambiguity` = ["total"].
interface TwoTot { first: string; second: string; thanks: string; merchants: string[]; address: string[] }
const TT: Partial<Record<XLang, TwoTot>> = {
  en: { first: "TOTAL", second: "TOTAL DUE", thanks: "Thank you for shopping with us", merchants: ["Hollowbrook Pantry", "Cinder & Fern Provisions", "Pelican Row Grocer"], address: ["9 Pelican Row", "Marlow MR1 0AA", "Tel 01632 960143"] },
  de: { first: "SUMME", second: "ENDBETRAG", thanks: "Vielen Dank für Ihren Einkauf", merchants: ["Hofladen Eulenbach", "Feinkost Rabenstein", "Markthalle Pappelallee"], address: ["Pappelallee 9", "09999 Beispielheim", "Tel. 0351 5550 0143"] },
  fi: { first: "YHTEENSÄ", second: "MAKSETTAVA", thanks: "Kiitos käynnistä", merchants: ["Kyläkauppa Kuusela", "Torin Herkku", "Lehmuskadun Ruokakauppa"], address: ["Lehmuskatu 9", "00999 Esimerkki", "Puh. 09 555 0143"] },
  ro: { first: "TOTAL", second: "TOTAL DE PLATĂ", thanks: "Vă mulțumim pentru cumpărături", merchants: ["Magazin Sătesc Prisaca", "Alimentara Pomul Verde", "Piața Mică Delicatese"], address: ["Str. Pomilor 9", "010999 Exemplu", "Tel. 021 555 0143"] },
  el: { first: "ΣΥΝΟΛΟ", second: "ΠΛΗΡΩΤΕΟ", thanks: "Ευχαριστούμε για την προτίμηση", merchants: ["Μπακάλικο Ο Πλάτανος", "Παντοπωλείο Η Ελιά", "Delicatessen Κύμα"], address: ["Οδός Πλατάνου 9", "100 00 Παράδειγμα", "Τηλ. 210 555 0143"] },
  nb: { first: "SUM", second: "Å BETALE", thanks: "Takk for besøket", merchants: ["Landhandelen Bjerkeli", "Bakgårdsbutikken", "Torgveien Matbod"], address: ["Torgveien 9", "0999 Eksempelby", "Tlf. 22 55 01 43"] },
};
const TT_LANGS: XLang[] = ["en", "de", "fi", "ro", "el", "nb"];
const TT_LOC: Record<string, string> = { en: "en-NZ", de: "de-DE", fi: "fi-FI", ro: "ro-RO", el: "el-GR", nb: "nb-NO" };
const COMMON_PCT = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];
export function buildTwoTotals(prng: Prng, ordinal: number, family: string): Draft {
  const lang = TT_LANGS[ordinal % TT_LANGS.length];
  const loc: XLoc = XLOCS[TT_LOC[lang]];
  const G = TT[lang]!;
  const n = (v: number) => numX(v, loc);
  const names = prng.shuffle(ITEMS[lang as Exclude<XLang, "th">]);
  const items = Array.from({ length: prng.int(4, 8) }, (_, i) => ({ name: names[i], amount: price(prng, 150, 2999) }));
  const sum = items.reduce((s, it) => s + it.amount, 0);
  let extra = 0;
  for (let attempt = 0; attempt < 200; attempt++) {
    extra = Math.round((sum * prng.int(215, 330)) / 1000) + prng.int(0, 9);
    const tol = Math.max(4, Math.ceil(sum * 0.004));
    const clash = COMMON_PCT.some((p) => Math.abs(extra - Math.round((sum * p) / 100)) <= tol || Math.abs(extra - vatOf(sum + extra, p * 10)) <= tol);
    if (!clash && extra % 5 !== 0) break;
  }
  const second = sum + extra;
  const readSecond = ordinal % 2 === 0;
  const page: DPage = { width: W, height: 0, lines: [] };
  const eqs: string[][] = [];
  const place = (cell: Parameters<typeof put>[2]) => put(prng, page, { font: FS, ...cell });
  const merchant = prng.pick(G.merchants);
  const date = randomDate(prng);
  let y = recTop(prng, page, lang, merchant, G.address, date, lang === "en" ? "dMonY" : "dmy.");
  items.forEach((it, i) => {
    place({ text: it.name, x: LEFT, y, tag: rowTag("desc", i) });
    place({ text: n(it.amount), right: RIGHT, y, tag: numTag("item", `i${i}`, i) });
    y += PS;
  });
  eqs.push([...items.map((_, i) => `i${i}`), "t"]);
  y += 14;
  place({ text: G.first, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: n(sum), right: RIGHT, y, font: 26, tag: t("total", "t") });
  y += PS + 8;
  place({ text: G.second, x: LEFT, y, font: 26, tag: t("label") });
  place({ text: moneyX(second, loc, "code"), right: RIGHT, y, font: 26, tag: t("total", "t2") });
  y += PS + 28;
  place({ text: G.thanks, cx: W / 2, y, font: 20, tag: t("meta") });
  page.height = y + 260;
  const truth: H1Truth = {
    docType: "receipt", currency: loc.currency, exponent: 2, merchant, date, support: "ambiguous", taxIncluded: false,
    inherentlyAmbiguous: true, ambiguity: ["total"], alternativeTotal: readSecond ? sum : second,
    amounts: { subtotal: null, tax: null, tip: null, discount: null, total: readSecond ? second : sum },
    lineItems: items.map((it) => ({ description: it.name, amountMinor: it.amount })),
  };
  return newDraft(prng, { family, language: lang, truth, deviceCurrency: loc.currency, nf: loc.nf, pages: [page], eqs, engine: pickEngine(prng) });
}
