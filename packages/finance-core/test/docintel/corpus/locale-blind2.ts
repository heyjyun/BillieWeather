// Locale data for the BLIND-2 split. Written independently of locale.ts, locale-heldout.ts and locale-blind.ts: new languages (fi, nb, ro, ru, el,
// th), new currencies (INR with lakh grouping, THB with Buddhist-era dates, KWD/BHD/TND with three decimals, CLP/XOF without decimals, NOK, RON,
// RUB, SGD, NZD, ZAR, HKD), new date shapes (Buddhist-era years, long month names, weekday headers). Every institution, person and merchant
// is invented and differs from every name in the other splits.
import { fmtNum, type NumFmt } from "./locale";
import type { Prng } from "./prng";

export const BLIND2_CORPUS_VERSION = "blind-2";

export type XLang = "en" | "de" | "fr" | "es" | "fi" | "nb" | "ro" | "ru" | "el" | "th";
export type Place = "pre" | "pre " | "post" | "postnb";
export interface XLoc { id: string; lang: XLang; currency: string; exp: number; nf: NumFmt; symbol: string; place: Place; lakh?: true }
const X = (id: string, lang: XLang, currency: string, exp: number, th: string, dec: string, symbol: string, place: Place, lakh?: true): XLoc => ({ id, lang, currency, exp, nf: { th, dec }, symbol, place, ...(lakh ? { lakh } : {}) });

export const XLOCS: Record<string, XLoc> = {
  "en-IN": X("en-IN", "en", "INR", 2, ",", ".", "₹", "pre", true),
  "en-SG": X("en-SG", "en", "SGD", 2, ",", ".", "S$", "pre"),
  "en-NZ": X("en-NZ", "en", "NZD", 2, ",", ".", "NZ$", "pre"),
  "en-ZA": X("en-ZA", "en", "ZAR", 2, " ", ",", "R", "pre "),
  "en-HK": X("en-HK", "en", "HKD", 2, ",", ".", "HK$", "pre"),
  "en-KW": X("en-KW", "en", "KWD", 3, ",", ".", "KD", "pre "),
  "en-BH": X("en-BH", "en", "BHD", 3, ",", ".", "BD", "pre "),
  "fr-TN": X("fr-TN", "fr", "TND", 3, " ", ",", "DT", "post"),
  "fr-SN": X("fr-SN", "fr", "XOF", 0, " ", "", "FCFA", "post"),
  "fr-CH": X("fr-CH", "fr", "CHF", 2, "'", ".", "CHF", "pre "),
  "de-CH": X("de-CH", "de", "CHF", 2, "'", ".", "CHF", "pre "),
  "es-CL": X("es-CL", "es", "CLP", 0, ".", "", "$", "pre"),
  "es-ES": X("es-ES", "es", "EUR", 2, ".", ",", "€", "post"),
  "fr-FR": X("fr-FR", "fr", "EUR", 2, " ", ",", "€", "post"),
  "de-DE": X("de-DE", "de", "EUR", 2, ".", ",", "€", "post"),
  "fi-FI": X("fi-FI", "fi", "EUR", 2, " ", ",", "€", "post"),
  "nb-NO": X("nb-NO", "nb", "NOK", 2, " ", ",", "kr", "post"),
  "ro-RO": X("ro-RO", "ro", "RON", 2, ".", ",", "lei", "post"),
  "ru-RU": X("ru-RU", "ru", "RUB", 2, " ", ",", "₽", "post"),
  "el-GR": X("el-GR", "el", "EUR", 2, ".", ",", "€", "post"),
  "th-TH": X("th-TH", "th", "THB", 2, ",", ".", "฿", "pre"),
};
export const NATIVE: Record<XLang, string> = { en: "en-SG", de: "de-DE", fr: "fr-FR", es: "es-ES", fi: "fi-FI", nb: "nb-NO", ro: "ro-RO", ru: "ru-RU", el: "el-GR", th: "th-TH" };
export const locOf = (lang: XLang, prng?: Prng): XLoc => XLOCS[NATIVE[lang]] ?? (prng ? prng.pick(Object.values(XLOCS)) : XLOCS["en-SG"]);

/** Number text; Indian lakh grouping (1,23,456.78) when the locale asks for it. */
export function numX(minor: number, loc: XLoc): string {
  if (!loc.lakh) return fmtNum(minor, loc.exp, loc.nf);
  const abs = Math.abs(minor);
  const unit = 10 ** loc.exp;
  const whole = String(Math.floor(abs / unit));
  const grouped = whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${whole.slice(-3)}` : whole;
  return loc.exp > 0 ? `${grouped}${loc.nf.dec}${String(abs % unit).padStart(loc.exp, "0")}` : grouped;
}
export function moneyX(minor: number, loc: XLoc, style: "symbol" | "code" = "symbol"): string {
  const num = numX(minor, loc);
  if (style === "code") return `${num} ${loc.currency}`;
  switch (loc.place) {
    case "pre": return `${loc.symbol}${num}`;
    case "pre ": return `${loc.symbol} ${num}`;
    case "post": return `${num} ${loc.symbol}`;
    case "postnb": return `${num}${loc.symbol}`;
  }
}

export const XMON: Record<XLang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  de: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  fi: ["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"],
  nb: ["jan.", "feb.", "mars", "apr.", "mai", "juni", "juli", "aug.", "sep.", "okt.", "nov.", "des."],
  ro: ["ian.", "feb.", "mar.", "apr.", "mai", "iun.", "iul.", "aug.", "sept.", "oct.", "nov.", "dec."],
  ru: ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."],
  el: ["Ιαν", "Φεβ", "Μαρ", "Απρ", "Μάι", "Ιουν", "Ιουλ", "Αυγ", "Σεπ", "Οκτ", "Νοε", "Δεκ"],
  th: ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."],
};
export const XMONL: Record<XLang, string[]> = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
  fr: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
  es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
  fi: ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta", "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"],
  nb: ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"],
  ro: ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"],
  ru: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
  el: ["Ιανουαρίου", "Φεβρουαρίου", "Μαρτίου", "Απριλίου", "Μαΐου", "Ιουνίου", "Ιουλίου", "Αυγούστου", "Σεπτεμβρίου", "Οκτωβρίου", "Νοεμβρίου", "Δεκεμβρίου"],
  th: ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"],
};
/** Weekday abbreviations, Sunday first. */
export const XWD: Record<XLang, string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  de: ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"],
  fr: ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."],
  es: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"],
  fi: ["su", "ma", "ti", "ke", "to", "pe", "la"],
  nb: ["søn.", "man.", "tir.", "ons.", "tor.", "fre.", "lør."],
  ro: ["dum.", "lun.", "mar.", "mie.", "joi", "vin.", "sâm."],
  ru: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
  el: ["Κυρ", "Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ"],
  th: ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."],
};

export type XDateFmt =
  | "iso" | "dmy." | "dmy.np" | "dmy/" | "dmy-" | "dMonY" | "dMon" | "dMonL" | "dm." | "dm.np" | "dm/" | "dmon.np" | "beNum" | "beMon" | "wdDmy";
const p2 = (n: number) => String(n).padStart(2, "0");
export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
export function xdate(iso: string, fmt: XDateFmt, lang: XLang): string {
  const [y, m, d] = iso.split("-").map(Number);
  const mon = XMON[lang][m - 1];
  const long = XMONL[lang][m - 1];
  switch (fmt) {
    case "iso": return iso;
    case "dmy.": return `${p2(d)}.${p2(m)}.${y}`;
    case "dmy.np": return `${d}.${m}.${y}`;
    case "dmy/": return `${p2(d)}/${p2(m)}/${y}`;
    case "dmy-": return `${p2(d)}-${p2(m)}-${y}`;
    case "dMonY": return `${p2(d)} ${mon} ${y}`;
    case "dMon": return `${p2(d)} ${mon}`;
    case "dm.": return `${p2(d)}.${p2(m)}.`;
    case "dm.np": return `${d}.${m}.`;
    case "dm/": return `${p2(d)}/${p2(m)}`;
    case "dmon.np": return `${d} ${mon}`;
    case "dMonL":
      if (lang === "es") return `${d} de ${long} de ${y}`;
      if (lang === "fi" || lang === "nb" || lang === "de") return `${d}. ${long} ${y}`;
      return `${d} ${long} ${y}`;
    case "beNum": return `${p2(d)}/${p2(m)}/${y + 543}`;
    case "beMon": return `${d} ${mon} ${String(y + 543).slice(2)}`;
    case "wdDmy": return `${XWD[lang][weekday(iso)]} ${p2(d)}.${p2(m)}.${y}`;
  }
}
/** Every rendering of an ISO date the generators may print for a language (used by the tests to find a date on a page). */
export const ALL_DATE_FMTS: XDateFmt[] = ["iso", "dmy.", "dmy.np", "dmy/", "dmy-", "dMonY", "dMon", "dMonL", "dm.", "dm.np", "dm/", "dmon.np", "beNum", "beMon", "wdDmy"];

// ---------------------------------------------------------------------------------------------------------------------
export interface Pools { banks: string[]; holders: string[]; out: string[]; inn: string[]; ref: string[] }
export const XP: Record<XLang, Pools> = {
  en: {
    banks: ["Larkspur & Thorne Building Society", "Skerryvore Point Savings", "Wickham Reach Co-operative"], holders: ["Isolde Brackenridge", "Cormac Fenwick-Hale", "Wilhelmina Strand"],
    out: ["Dapplewick Greengrocer", "Tarn Hill Bus Pass", "Juniper & Rook Cafe", "Hobnail Hardware", "Skylark Mobile Plan", "Cobblestone Laundrette", "Whinchat Vets", "Ormerod Eyecare", "Brindle Fuel Court 31", "Reel & Sprocket Cinema", "Pennywhistle Books", "Saltmarsh Fishmonger"],
    inn: ["Payroll Ashcombe Dynamics", "Refund Mistral Holidays", "Savings top-up", "Dividend Larkhill Fund"], ref: ["Ref", "Order", "Receipt"],
  },
  de: {
    banks: ["Birkenhain Sparkasse", "Donauried Bank eG", "Fuchsberg Privatkasse"], holders: ["Ottilie Wachsmuth", "Friedhelm Dornbusch", "Kunigunde Haselhorst"],
    out: ["Wochenmarkt Quellental", "Bahncard Monatsabo", "Café Zimtstern", "Eisenwaren Kaltenbach", "Mobilfunk Nordstern", "Wäscherei Seifenblase", "Tierarzt Grünfeld", "Augenoptik Klarblick", "Autohof Tiefental 23", "Lichtspiele Metropol", "Antiquariat Federkiel", "Fischhandel Möwe"],
    inn: ["Lohn Sonnenfeld Verlag", "Rückzahlung Fernreisen", "Umbuchung Sparkonto", "Dividende Tiefental Fonds"], ref: ["Belegnr.", "Vorgang", "Kundennr."],
  },
  fr: {
    banks: ["Banque des Sablons", "Caisse Verte Ardennes", "Crédit Mont-Clair"], holders: ["Philomène Aubertin", "Gaspard Lemaréchal", "Clothilde Vasseur-Roy"],
    out: ["Primeur Les Coquelicots", "Navigo Abonnement", "Café Chez Bastien", "Droguerie Lacombe", "Forfait Mobile Éclipse", "Laverie Savonnette", "Vétérinaire Les Moineaux", "Optique Clairvoyance", "Station Total-Est 31", "Ciné Les Lumières", "Librairie Marque-Page", "Poissonnerie Marée Haute"],
    inn: ["Paie Atelier Rivière", "Remboursement Évasion", "Versement épargne", "Dividendes Fonds Aurore"], ref: ["N° pièce", "Dossier", "Réf."],
  },
  es: {
    banks: ["Caja Campos de Oro", "Banco Marisma", "Banco Ribera Alta"], holders: ["Esperanza Cárdenas", "Baltasar Echevarría", "Remedios Olmedo"],
    out: ["Frutería La Higuera", "Abono Autobús Mensual", "Café Las Palmas", "Ferretería Clavo y Tuerca", "Móvil Aurora Plus", "Lavandería Burbuja", "Clínica Veterinaria Huellas", "Óptica Mirada", "Estación de Servicio 31", "Cine Teatro Rialto Nuevo", "Librería Cuaderno", "Pescadería Marea"],
    inn: ["Nómina Astilleros Norte", "Devolución Viajes Sol", "Aportación ahorro", "Dividendo Fondo Pinar"], ref: ["Ref.", "Recibo", "Pedido"],
  },
  fi: {
    banks: ["Koivulahden Säästöpankki", "Nordlund Pankki", "Kuusamon Kansanpankki"], holders: ["Aino Hirvonen-Salo", "Veikko Mäntylä", "Siiri Kallioniemi"],
    out: ["Kauppahalli Pihlaja", "Kuukausilippu Seutu", "Kahvila Pulla ja Kahvi", "Rautakauppa Naula", "Liittymä Revontuli", "Pesula Puhdas", "Eläinlääkäri Tassu", "Optikko Kirkas Katse", "Huoltoasema Pohjola 31", "Elokuvateatteri Kuutamo", "Kirjakauppa Sivu", "Kalakauppa Ahven"],
    inn: ["Palkka Koivulahti Oy", "Hyvitys Matkatoimisto", "Siirto säästötililtä", "Osinko Metsäsijoitus"], ref: ["Viite", "Lasku", "Tilaus"],
  },
  nb: {
    banks: ["Fjordvik Sparebank", "Nordmarka Bank", "Lundsjø Landsbank"], holders: ["Ragnhild Solbakken", "Torbjørn Haugvik", "Synnøve Aasheim-Dahl"],
    out: ["Nærbutikken Bjørkelund", "Månedskort Kollektiv", "Kafé Kanelsnurr", "Jernvare Spiker", "Mobil Nordstjerne", "Renseri Rein", "Dyreklinikk Poteavtrykk", "Optiker Klarsyn Nord", "Bensinstasjon Fjord 31", "Kino Solsiden", "Bokhandel Ryggrad", "Fiskehandel Torsk"],
    inn: ["Lønn Fjordvik Mekaniske", "Refusjon Reisebyrå", "Overføring fra sparing", "Utbytte Fjellfond"], ref: ["Ref.", "Faktura", "Ordre"],
  },
  ro: {
    banks: ["Banca Valea Lină", "Casa de Economii Cornișor", "Banca Plaiurilor"], holders: ["Anișoara Dobrescu", "Costel Mărgărit", "Teodora Vlăduțescu"],
    out: ["Alimentara Floarea Soarelui", "Abonament Autobuz Lunar", "Cafenea Bobul de Cafea", "Fierărie Cuiul", "Abonament Mobil Aurora", "Spălătorie Curat", "Cabinet Veterinar Labuță", "Optică Privire", "Benzinărie Nord 31", "Cinema Dacia Nouă", "Librărie Pagina", "Pescărie Crap"],
    inn: ["Salariu Carpați Industrial", "Rambursare Agenție Turism", "Transfer din economii", "Dividende Fond Stejar"], ref: ["Ref.", "Factură", "Comanda"],
  },
  ru: {
    banks: ["Банк Белая Берёза", "Сберегательная касса Заря", "Банк Синий Утёс"], holders: ["Агафья Мирошниченко", "Тимофей Загорский", "Ульяна Калинкина"],
    out: ["Продукты Ромашка", "Проездной на месяц", "Кофейня Корица", "Хозтовары Гвоздь", "Тариф Мобильный Заря", "Прачечная Пена", "Ветклиника Лапка", "Оптика Ясный Взгляд", "АЗС Северная 31", "Кинотеатр Мираж", "Книжный Закладка", "Рыбная лавка Карась"],
    inn: ["Зарплата Уральский Станок", "Возврат Турагентство", "Перевод с накопительного", "Дивиденды Фонд Берёза"], ref: ["Ссылка", "Заказ", "Чек"],
  },
  el: {
    banks: ["Τράπεζα Αιγαίου Ανθού", "Συνεταιριστική Ελαιώνα", "Τράπεζα Γαλάζιου Κόλπου"], holders: ["Ευδοκία Παπαγεωργίου", "Θεμιστοκλής Βλαχογιάννης", "Αικατερίνη Σταματίου"],
    out: ["Μανάβικο Ο Κήπος", "Κάρτα Μηνιαία Συγκοινωνιών", "Καφενείο Το Πλατάνι", "Σιδηρικά Καρφί", "Κινητή Αιγαίο Plan", "Καθαριστήριο Φρέσκο", "Κτηνιατρείο Πατούσα", "Οπτικά Καθαρή Ματιά", "Βενζινάδικο Ανατολή 31", "Σινεμά Ζέφυρος", "Βιβλιοπωλείο Σελίδα", "Ιχθυοπωλείο Γαύρος"],
    inn: ["Μισθός Ελαιουργία Νότου", "Επιστροφή Ταξιδιωτικό", "Μεταφορά από αποταμίευση", "Μέρισμα Ταμείο Ελιά"], ref: ["Αρ.", "Τιμολόγιο", "Παραγγελία"],
  },
  th: {
    banks: ["ธนาคารลำน้ำใส", "สหกรณ์ออมทรัพย์ดอยฟ้า", "ธนาคารทุ่งรวงทอง"], holders: ["ธนพร วงศ์ไพศาล", "ปรีชา ศรีสุวรรณ", "นิภาพร แก้วกาญจนา"],
    out: ["ร้านข้าวแกงป้าแอ๋ว", "ตั๋วรถไฟฟ้ารายเดือน", "คาเฟ่ชานมไข่มุก", "ร้านของชำลุงชัย", "แพ็กเกจมือถือพลังใจ", "ร้านซักรีดสะอาด", "คลินิกสัตว์เหมียวบ๊อก", "ปั๊มน้ำมันทางหลวง 31", "ตลาดสดบ้านสวน", "โรงหนังดาวเหนือ"],
    inn: ["เงินเดือนบริษัทลำธาร", "คืนเงินบริษัททัวร์", "โอนจากบัญชีออมทรัพย์"], ref: ["เลขที่", "ใบแจ้งหนี้", "คำสั่งซื้อ"],
  },
};

// ---------------------------------------------------------------------------------------------------------------------
/** Statement labels per language (all different from the dev, held-out and blind wording). */
export interface XL {
  title: string; date: string; desc: string; amount: string; debit: string; credit: string; balance: string; opening: string; closing: string;
  holder: string; account: string; period: string; currency: string; page: string; carry: string; bring: string; dayTotal: string;
  booked: string; txDate: string; status: string; stBooked: string; stAuth: string; current: string; savings: string; chq: string; fees: [string, string];
}
export const XLAB: Record<Exclude<XLang, "th">, XL> = {
  en: { title: "Transaction History Report", date: "Day", desc: "Entry wording", amount: "Amount", debit: "Out", credit: "In", balance: "Position", opening: "Position at start", closing: "Position at end", holder: "Account holder", account: "Account", period: "Statement period", currency: "Currency", page: "Sheet", carry: "Carried forward", bring: "Brought forward", dayTotal: "Day total", booked: "Booked", txDate: "Transaction date", status: "Status", stBooked: "Booked", stAuth: "Authorised", current: "Current account", savings: "Savings account", chq: "Cheque no.", fees: ["Commission", "Bank charge"] },
  de: { title: "Kontobewegungen im Überblick", date: "Datum", desc: "Geschäftsvorfall", amount: "Betrag", debit: "Ausgang", credit: "Eingang", balance: "Saldo aktuell", opening: "Anfangsstand Periode", closing: "Saldo Periodenende", holder: "Kontoinhaber", account: "Konto", period: "Zeitraum", currency: "Währung", page: "Blatt", carry: "Übertrag auf nächste Seite", bring: "Übertrag von Vorseite", dayTotal: "Tagessumme", booked: "Verbucht", txDate: "Kaufdatum", status: "Status", stBooked: "Gebucht", stAuth: "Vorgemerkt", current: "Girokonto", savings: "Sparkonto", chq: "Scheck-Nr.", fees: ["Entgelt", "Auslandsentgelt"] },
  fr: { title: "Historique des mouvements", date: "Jour", desc: "Intitulé", amount: "Montant", debit: "Sortie", credit: "Entrée", balance: "Solde", opening: "Solde d'entrée", closing: "Solde arrêté", holder: "Titulaire", account: "Compte", period: "Période", currency: "Devise", page: "Feuillet", carry: "Report à la page suivante", bring: "Report de la page précédente", dayTotal: "Total du jour", booked: "Comptabilisé", txDate: "Date d'achat", status: "Statut", stBooked: "Comptabilisé", stAuth: "Autorisé", current: "Compte courant", savings: "Compte épargne", chq: "N° de chèque", fees: ["Commission", "Frais de virement"] },
  es: { title: "Registro de movimientos", date: "Fecha", desc: "Detalle", amount: "Importe", debit: "Salida", credit: "Entrada", balance: "Saldo", opening: "Saldo de apertura", closing: "Saldo de cierre", holder: "Titular", account: "Cuenta", period: "Periodo", currency: "Moneda", page: "Hoja", carry: "Suma y sigue", bring: "Suma anterior", dayTotal: "Total del día", booked: "Contabilizado", txDate: "Fecha de compra", status: "Estado", stBooked: "Contabilizado", stAuth: "Autorizado", current: "Cuenta corriente", savings: "Cuenta de ahorro", chq: "N.º de cheque", fees: ["Comisión", "Gasto de transferencia"] },
  fi: { title: "Tilitapahtumat", date: "Pvm", desc: "Selitys", amount: "Summa", debit: "Veloitus", credit: "Hyvitys", balance: "Saldo", opening: "Alkusaldo", closing: "Loppusaldo", holder: "Tilinomistaja", account: "Tili", period: "Jakso", currency: "Valuutta", page: "Sivu", carry: "Siirto seuraavalle sivulle", bring: "Siirto edelliseltä sivulta", dayTotal: "Päivän yhteensä", booked: "Kirjattu", txDate: "Tapahtumapäivä", status: "Tila", stBooked: "Kirjattu", stAuth: "Varattu", current: "Käyttötili", savings: "Säästötili", chq: "Shekki nro", fees: ["Palvelumaksu", "Siirtomaksu"] },
  nb: { title: "Kontobevegelser", date: "Dato", desc: "Tekst", amount: "Beløp", debit: "Ut", credit: "Inn", balance: "Saldo", opening: "Inngående saldo", closing: "Utgående saldo", holder: "Kontoeier", account: "Konto", period: "Periode", currency: "Valuta", page: "Side", carry: "Overført til neste side", bring: "Overført fra forrige side", dayTotal: "Sum for dagen", booked: "Bokført", txDate: "Transaksjonsdato", status: "Status", stBooked: "Bokført", stAuth: "Reservert", current: "Brukskonto", savings: "Sparekonto", chq: "Sjekk nr", fees: ["Gebyr", "Overføringsgebyr"] },
  ro: { title: "Extras de cont", date: "Data", desc: "Descriere", amount: "Suma", debit: "Debit", credit: "Credit", balance: "Sold", opening: "Sold inițial", closing: "Sold final", holder: "Titular", account: "Cont", period: "Perioada", currency: "Moneda", page: "Pagina", carry: "Report pe pagina următoare", bring: "Report de pe pagina anterioară", dayTotal: "Total zi", booked: "Înregistrat", txDate: "Data tranzacției", status: "Stare", stBooked: "Decontat", stAuth: "Autorizat", current: "Cont curent", savings: "Cont de economii", chq: "Nr. CEC", fees: ["Comision", "Comision transfer"] },
  ru: { title: "Выписка по счёту", date: "Дата", desc: "Описание", amount: "Сумма", debit: "Расход", credit: "Приход", balance: "Остаток", opening: "Входящий остаток", closing: "Исходящий остаток", holder: "Владелец счёта", account: "Счёт", period: "Период", currency: "Валюта", page: "Стр.", carry: "Перенос на следующую страницу", bring: "Перенос с предыдущей страницы", dayTotal: "Итого за день", booked: "Проведено", txDate: "Дата операции", status: "Статус", stBooked: "Проведено", stAuth: "Авторизовано", current: "Текущий счёт", savings: "Накопительный счёт", chq: "№ чека", fees: ["Комиссия", "Комиссия за перевод"] },
  el: { title: "Κίνηση λογαριασμού", date: "Ημερομηνία", desc: "Περιγραφή", amount: "Ποσό", debit: "Χρέωση", credit: "Πίστωση", balance: "Υπόλοιπο", opening: "Αρχικό υπόλοιπο", closing: "Τελικό υπόλοιπο", holder: "Δικαιούχος", account: "Λογαριασμός", period: "Περίοδος", currency: "Νόμισμα", page: "Σελίδα", carry: "Μεταφορά στην επόμενη σελίδα", bring: "Μεταφορά από την προηγούμενη σελίδα", dayTotal: "Σύνολο ημέρας", booked: "Καταχωρήθηκε", txDate: "Ημ/νία συναλλαγής", status: "Κατάσταση", stBooked: "Εκτελέσθηκε", stAuth: "Εκκρεμεί", current: "Τρεχούμενος", savings: "Αποταμίευσης", chq: "Αρ. επιταγής", fees: ["Προμήθεια", "Έξοδα μεταφοράς"] },
};
export const XCJK_COLON = (lang: XLang) => (lang === "fr" ? " : " : ": ");
