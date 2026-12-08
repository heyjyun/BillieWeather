// Locale data for the HELD-OUT split: number/date/currency formatting and statement vocabulary.
// Everything here is new relative to locale.ts: languages dev lacks (it, nl, pt, ko), extra date shapes (textual yearless dates,
// "Mar 3, 2026", Korean "2026. 3. 3."), and label wording that avoids the dev vocabulary. Institutions, people and merchants are invented.
import { fmtNum, type NumFmt } from "./locale";

export type HLang = "en" | "de" | "fr" | "es" | "it" | "nl" | "pt" | "ko";
export type HDateFmt =
  | "iso" | "dmy/" | "dmy." | "dmy-" | "mdy/" | "ymd." | "kr" | "dMonY" | "MonDY"
  | "dMon" | "MonD" | "dm." | "dm/" | "dm-" | "md/" | "md." | "krmd" | "dMonL" | "MonthY";

export interface HLocale {
  id: string; lang: HLang; currency: string; exp: number; nf: NumFmt; dates: HDateFmt[]; yearless: HDateFmt[];
  symbol: string; place: "pre" | "pre " | "post" | "won";
}
const H = (id: string, lang: HLang, currency: string, exp: number, th: string, dec: string, dates: HDateFmt[], yearless: HDateFmt[], symbol: string, place: HLocale["place"]): HLocale =>
  ({ id, lang, currency, exp, nf: { th, dec }, dates, yearless, symbol, place });

export const HLOCALES: Record<HLang, HLocale[]> = {
  en: [H("en-US", "en", "USD", 2, ",", ".", ["MonDY", "mdy/"], ["MonD", "md/"], "$", "pre"), H("en-GB", "en", "GBP", 2, ",", ".", ["dMonY", "dmy-"], ["dMon", "dm/"], "£", "pre")],
  de: [H("de-DE", "de", "EUR", 2, ".", ",", ["dmy.", "iso", "dMonY"], ["dm."], "€", "post"), H("de-CH", "de", "CHF", 2, "'", ".", ["dmy.", "iso"], ["dm."], "CHF ", "pre")],
  fr: [H("fr-FR", "fr", "EUR", 2, " ", ",", ["dmy/", "dmy-"], ["dMon", "dm/"], "€", "post")],
  es: [H("es-ES", "es", "EUR", 2, ".", ",", ["dmy/", "dmy-"], ["dMon", "dm/"], "€", "post")],
  it: [H("it-IT", "it", "EUR", 2, ".", ",", ["dmy/", "dmy-", "dMonY"], ["dMon", "dm/"], "€", "pre ")],
  nl: [H("nl-NL", "nl", "EUR", 2, ".", ",", ["dmy-", "dMonY"], ["dMon", "dm-"], "€", "pre ")],
  pt: [H("pt-PT", "pt", "EUR", 2, " ", ",", ["dmy/", "iso", "dMonY"], ["dMon", "dm/"], "€", "post")],
  ko: [H("ko-KR", "ko", "KRW", 0, ",", "", ["ymd.", "kr", "iso"], ["krmd", "md."], "원", "won")],
};

export const HMONTHS: Record<HLang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  de: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  it: ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"],
  nl: ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
  pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
  ko: ["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"],
};
export const HMONTHS_LONG: Record<HLang, string[]> = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
  fr: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
  es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
  it: ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"],
  nl: ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"],
  pt: ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"],
  ko: ["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"],
};

const p2 = (n: number) => String(n).padStart(2, "0");
export function hdate(iso: string, fmt: HDateFmt, lang: HLang): string {
  const [y, m, d] = iso.split("-").map(Number);
  const mon = HMONTHS[lang][m - 1];
  const long = HMONTHS_LONG[lang][m - 1];
  switch (fmt) {
    case "iso": return iso;
    case "dmy/": return `${p2(d)}/${p2(m)}/${y}`;
    case "dmy.": return `${p2(d)}.${p2(m)}.${y}`;
    case "dmy-": return `${p2(d)}-${p2(m)}-${y}`;
    case "mdy/": return `${p2(m)}/${p2(d)}/${y}`;
    case "ymd.": return `${y}.${p2(m)}.${p2(d)}`;
    case "kr": return `${y}.${m}.${d}.`;
    case "dMonY": return `${p2(d)} ${mon} ${y}`;
    case "MonDY": return `${mon} ${d}, ${y}`;
    case "dMon": return `${p2(d)} ${mon}`;
    case "MonD": return `${mon} ${d}`;
    case "dm.": return `${p2(d)}.${p2(m)}.`;
    case "dm/": return `${p2(d)}/${p2(m)}`;
    case "dm-": return `${p2(d)}-${p2(m)}`;
    case "md/": return `${p2(m)}/${p2(d)}`;
    case "md.": return `${p2(m)}.${p2(d)}`;
    case "krmd": return `${m}월 ${d}일`;
    case "dMonL": return lang === "de" ? `${d}. ${long}` : lang === "pt" ? `${d} de ${long}` : lang === "ko" ? `${m}월 ${d}일` : `${d} ${long}`;
    case "MonthY": return lang === "ko" ? `${y}년 ${m}월` : lang === "pt" ? `${long} de ${y}` : `${long} ${y}`;
  }
}

/** Amount with the currency: "symbol" in the locale's placement, "code" as a suffix, "plain" as digits only. */
export function hmoney(minor: number, loc: HLocale, style: "plain" | "symbol" | "code"): string {
  const num = fmtNum(minor, loc.exp, loc.nf);
  if (style === "plain") return num;
  if (style === "code") return `${num} ${loc.currency}`;
  switch (loc.place) {
    case "pre": return `${loc.symbol}${num}`;
    case "pre ": return `${loc.symbol} ${num}`;
    case "post": return `${num} ${loc.symbol}`;
    case "won": return `${num}${loc.symbol}`;
  }
}

/** The amount a locale treats as "one hundred" currency units, so the same generator code serves 2-decimal and 0-decimal currencies. */
export const unitBig = (loc: HLocale) => (loc.exp === 0 ? 100 : 10 ** loc.exp);

export interface HVocab {
  titles: string[]; institutions: string[]; holders: string[];
  date: string[]; value: string[]; desc: string[]; amount: string[]; balance: string[]; marker: string;
  opening: string[]; closing: string[]; bf: string; cf: string; dayTotal: string;
  period: string; /** "{p}" and "{t}" are replaced by page and page count. */ page: string; cont: string; account: string; currency: string;
  /** Debit marker, credit marker as printed in a DR/CR style column. */
  dc: [string, string];
  out: string[]; inn: string[]; refw: string[];
}

export const HV: Record<HLang, HVocab> = {
  en: {
    titles: ["Account Activity Report", "Current Account Summary"], institutions: ["Wexcombe & Alder Building Society", "Fairhaven Mutual Bank", "Kestrel Point Savings"], holders: ["Imogen Tarrant-Bell", "Rory Pellegrin", "Sunita Okonkwo-Reyes"],
    date: ["Posted", "Entry date"], value: ["Value date", "Effective"], desc: ["Narrative", "Particulars"], amount: ["Net amount", "Movement"], balance: ["Ledger balance", "Available"], marker: "Dr/Cr",
    opening: ["Opening position", "Starting position"], closing: ["Closing position", "End of period balance"], bf: "Brought forward from previous sheet", cf: "Carried forward to next sheet", dayTotal: "Day's net movement",
    period: "Covering", page: "Sheet {p} of {t}", cont: "Continued overleaf", account: "Acct no.", currency: "Account currency", dc: ["DR", "CR"],
    out: ["Linden Wholefoods 2210", "Tidewater Ferries", "Sparrowhawk Energy DD", "Bramble Cafe", "Ashgrove Chemist", "Cobbler's Yard Shoes", "Fenwick Rail Season", "Larkin Streaming", "Cash machine Westgate", "Quarry Hill Garden Centre", "Mossley Council Tax", "Halcyon Hotels Booking"],
    inn: ["Wages Tarrant Logistics", "Refund Meridian Tickets", "Standing order from 4471", "Credit interest"], refw: ["Mandate", "Voucher", "Contract no."],
  },
  de: {
    titles: ["Umsatzübersicht", "Kontobewegungen"], institutions: ["Birkenau Sparkasse eG", "Nordheide Volksbank", "Seeblick Privatbank"], holders: ["Mathilda Kronberger", "Felix Auerbacher", "Sabine Wolfsegg"],
    date: ["Buchung", "Verbucht am"], value: ["Wertstellungstag", "Valutadatum"], desc: ["Text", "Buchungsinformation"], amount: ["Zahlbetrag", "Bewegung"], balance: ["Zwischensaldo", "Tagessaldo"], marker: "S/H",
    opening: ["Saldovortrag", "Vortrag"], closing: ["Saldo neu", "Übertrag Ende"], bf: "Übertrag von Vorseite", cf: "Übertrag auf Folgeseite", dayTotal: "Tagesumsatz",
    period: "Berichtszeitraum", page: "Blatt {p} von {t}", cont: "Fortsetzung auf der nächsten Seite", account: "Kontonr.", currency: "Kontowährung", dc: ["S", "H"],
    out: ["Wochenmarkt Birkenau", "Parkscheinautomat 4471", "Elektrizitätswerk Nordheide", "Café Rosengarten", "Drogerie Lindner", "Schuhhaus Kranich", "Regio-Bahn Abo", "Streamingdienst Lumo", "Geldautomat Hauptstraße", "Gartencenter Birkholz", "Haftpflichtversicherung", "Pension Seeblick Buchung"],
    inn: ["Lohn Birkenau Logistik GmbH", "Erstattung Konzertkasse", "Dauerauftrag von 4471", "Habenzinsen"], refw: ["Kd.-Nr.", "Beleg", "Vertrag"],
  },
  fr: {
    titles: ["Historique des opérations", "Situation du compte"], institutions: ["Banque du Vallon", "Caisse des Platanes", "Crédit Lamartine"], holders: ["Élodie Marchetti", "Baptiste Vernhes", "Salomé Rivarol"],
    date: ["Date compt."], value: ["Valeur au"], desc: ["Nature"], amount: ["Montant net"], balance: ["Solde en compte"], marker: "D/C",
    opening: ["Solde reporté"], closing: ["Solde au terme"], bf: "Report de la page précédente", cf: "À reporter", dayTotal: "Total du jour",
    period: "Période couverte", page: "Feuillet {p}/{t}", cont: "Suite page suivante", account: "N° de compte", currency: "Monnaie", dc: ["D", "C"],
    out: ["Marché Bio des Halles", "Parking Gare Centrale", "Électricité du Vallon", "Café des Platanes", "Parapharmacie Renoir", "Chaussures Lamartine", "Abonnement TER Régional", "Streaming Lumo", "Retrait distributeur Mairie", "Jardinerie des Cèdres", "Assurance habitation", "Auberge du Lac Réservation"],
    inn: ["Paie Vallon Logistique", "Remboursement Billetterie", "Virement permanent de 4471", "Intérêts perçus"], refw: ["N° dossier", "Facture", "Mandat SEPA"],
  },
  es: {
    titles: ["Movimientos de la cuenta", "Resumen de posición"], institutions: ["Banco del Valle Claro", "Caja Los Cedros", "Banco Miralles"], holders: ["Alejandro Quiroga", "Marta Echeverría", "Pablo Santaolalla"],
    date: ["F. contable"], value: ["Valoración"], desc: ["Detalle"], amount: ["Impte."], balance: ["Saldo contable"], marker: "D/H",
    opening: ["Saldo arrastrado"], closing: ["Saldo a fin de periodo"], bf: "Suma anterior", cf: "Suma y sigue", dayTotal: "Total del día",
    period: "Periodo consultado", page: "Hoja {p} de {t}", cont: "Continúa en la hoja siguiente", account: "N.º cuenta", currency: "Divisa", dc: ["D", "H"],
    out: ["Mercado Central Puesto 12", "Parking Estación Norte", "Compañía Eléctrica del Valle", "Cafetería Las Acacias", "Parafarmacia Cervantes", "Zapatería Miralles", "Abono Cercanías", "Streaming Lumo", "Cajero Plaza Mayor", "Vivero Los Cedros", "Seguro de hogar", "Hostal Mirador Reserva"],
    inn: ["Nómina Valle Logística", "Reembolso Entradas", "Transferencia periódica de 4471", "Intereses a favor"], refw: ["N.º pedido", "Recibo", "Mandato"],
  },
  it: {
    titles: ["Estratto conto corrente", "Lista movimenti"], institutions: ["Banca del Borgo Antico", "Cassa Rurale Valdoro", "Banca Cedro Verde"], holders: ["Giulia Brambilla-Sacchi", "Matteo Ferrandini", "Chiara Lombardelli"],
    date: ["Data oper."], value: ["Data valuta"], desc: ["Descrizione operazione", "Causale"], amount: ["Importo"], balance: ["Saldo contabile"], marker: "D/A",
    opening: ["Saldo iniziale"], closing: ["Saldo finale"], bf: "Riporto dalla pagina precedente", cf: "Da riportare", dayTotal: "Totale giornata",
    period: "Periodo di riferimento", page: "Pagina {p} di {t}", cont: "Segue alla pagina successiva", account: "Conto n.", currency: "Divisa", dc: ["D", "A"],
    out: ["Mercato Rionale Stand 12", "Parcheggio Stazione Nord", "Energia Elettrica Valle", "Caffè dei Platani", "Parafarmacia Manzoni", "Calzature Bellini", "Abbonamento Treno Regionale", "Streaming Lumo", "Prelievo Bancomat Piazza", "Vivaio dei Cedri", "Assicurazione casa", "Pensione Belvedere Prenotazione"],
    inn: ["Stipendio Valle Logistica", "Rimborso Biglietteria", "Bonifico permanente da 4471", "Interessi attivi"], refw: ["Rif.", "Fattura", "Mandato"],
  },
  nl: {
    titles: ["Rekeningoverzicht", "Afschrift betaalrekening"], institutions: ["Noorderkade Bank", "Duinzicht Spaarbank", "Heuvelrug Coöperatie"], holders: ["Sanne Vermeulen-Bos", "Joris Brandsma", "Fenna de Wittekerke"],
    date: ["Boekdatum"], value: ["Valutadatum"], desc: ["Omschrijving", "Naam / omschrijving"], amount: ["Bedrag"], balance: ["Saldo na mutatie"], marker: "Af/Bij",
    opening: ["Beginsaldo"], closing: ["Eindsaldo"], bf: "Transport vorige pagina", cf: "Transport volgende pagina", dayTotal: "Dagtotaal",
    period: "Periode", page: "Pagina {p} van {t}", cont: "Vervolg op volgende pagina", account: "Rekeningnr.", currency: "Valuta", dc: ["Af", "Bij"],
    out: ["Weekmarkt Zuidwijk", "Parkeerautomaat 4471", "Energiebedrijf Noordkade", "Koffiehuis De Linde", "Drogisterij Vermeer", "Schoenhuis Brandsma", "Treinabonnement Regio", "Streamingdienst Lumo", "Geldautomaat Stationsplein", "Tuincentrum De Heuvel", "Zorgverzekering premie", "Pension Duinzicht boeking"],
    inn: ["Salaris Noordkade Logistiek", "Terugbetaling Kaartverkoop", "Periodieke overboeking van 4471", "Rente tegoed"], refw: ["Kenmerk", "Factuur", "Machtiging"],
  },
  pt: {
    titles: ["Extrato de conta", "Movimentos da conta"], institutions: ["Banco do Vale Dourado", "Caixa Ribeira Alta", "Banco Cedro Azul"], holders: ["Inês Albuquerque", "Tomás Figueiredo-Lage", "Beatriz Cavaleiro"],
    date: ["Data mov."], value: ["Data valor"], desc: ["Descrição", "Descritivo"], amount: ["Montante"], balance: ["Saldo atual"], marker: "D/C",
    opening: ["Saldo inicial"], closing: ["Saldo final"], bf: "Transporte da folha anterior", cf: "A transportar", dayTotal: "Total do dia",
    period: "Período", page: "Folha {p} de {t}", cont: "Continua na folha seguinte", account: "Conta n.º", currency: "Moeda", dc: ["D", "C"],
    out: ["Mercado Municipal Banca 12", "Parque Estação Norte", "Eletricidade do Vale", "Café das Acácias", "Parafarmácia Camões", "Sapataria Miranda", "Passe Comboio Regional", "Streaming Lumo", "Levantamento Multibanco Praça", "Viveiro dos Cedros", "Seguro multirriscos", "Pensão Miradouro Reserva"],
    inn: ["Vencimento Vale Logística", "Reembolso Bilheteira", "Transferência permanente de 4471", "Juros credores"], refw: ["Ref.ª", "Fatura", "Mandato"],
  },
  ko: {
    titles: ["거래내역 조회", "계좌 거래내역서"], institutions: ["한울은행", "새벽신용협동조합", "푸른솔저축은행"], holders: ["서지후", "한유나", "오태민"],
    date: ["거래일자", "거래일"], value: ["기준일"], desc: ["적요", "거래내용"], amount: ["거래금액", "금액"], balance: ["잔액"], marker: "구분",
    opening: ["전기이월", "기초잔액"], closing: ["차기이월", "기말잔액"], bf: "이월 금액", cf: "다음 쪽으로 이월", dayTotal: "일계",
    period: "조회기간", page: "{p}/{t}쪽", cont: "다음 쪽에 계속", account: "계좌번호", currency: "통화", dc: ["출금", "입금"],
    out: ["해든마트 본점", "청솔약국", "바람길 커피", "교통카드 충전", "온누리 통신요금", "ATM 출금 0185", "별빛시네마", "고래서점", "한결주유소 5810", "튼튼헬스"],
    inn: ["급여 다온소프트", "환불 구름여행", "이자 입금", "이체 입금 8510"], refw: ["참조번호", "주문번호"],
  },
};
