// Locale data for the BLIND split. Written independently of locale.ts and locale-heldout.ts: it adds languages the other splits lack
// (pl, sv, da, cs, tr, vi), currencies they lack (PLN, SEK, DKK, CZK, TRY, VND, BRL, MXN, AUD, CAD), and date conventions they lack
// (Japanese Reiwa era years, Taiwanese Minguo years, two-digit years, "5. Mai", Czech "5. 3. 2026"). Every institution, person and
// merchant is invented.
import { fmtNum, type NumFmt } from "./locale";
import type { Prng } from "./prng";

export const BLIND_CORPUS_VERSION = "blind-1";

export type BLang = "en" | "de" | "fr" | "es" | "it" | "nl" | "pt" | "pl" | "sv" | "da" | "cs" | "tr" | "vi" | "ja" | "ko" | "zh-Hant";
export type Place = "pre" | "pre " | "post" | "postnb";
export interface BLoc { id: string; lang: BLang; currency: string; exp: number; nf: NumFmt; symbol: string; place: Place }
const B = (id: string, lang: BLang, currency: string, exp: number, th: string, dec: string, symbol: string, place: Place): BLoc => ({ id, lang, currency, exp, nf: { th, dec }, symbol, place });

export const BLOCS: Record<BLang, BLoc[]> = {
  en: [B("en-US", "en", "USD", 2, ",", ".", "$", "pre"), B("en-GB", "en", "GBP", 2, ",", ".", "£", "pre"), B("en-AU", "en", "AUD", 2, ",", ".", "$", "pre")],
  de: [B("de-DE", "de", "EUR", 2, ".", ",", "€", "post"), B("de-AT", "de", "EUR", 2, ".", ",", "€", "pre ")],
  fr: [B("fr-FR", "fr", "EUR", 2, " ", ",", "€", "post"), B("fr-CA", "fr", "CAD", 2, " ", ",", "$", "post")],
  es: [B("es-ES", "es", "EUR", 2, ".", ",", "€", "post"), B("es-MX", "es", "MXN", 2, ",", ".", "$", "pre")],
  it: [B("it-IT", "it", "EUR", 2, ".", ",", "€", "post")],
  nl: [B("nl-NL", "nl", "EUR", 2, ".", ",", "€", "pre ")],
  pt: [B("pt-BR", "pt", "BRL", 2, ".", ",", "R$", "pre "), B("pt-PT", "pt", "EUR", 2, " ", ",", "€", "post")],
  pl: [B("pl-PL", "pl", "PLN", 2, " ", ",", "zł", "post")],
  sv: [B("sv-SE", "sv", "SEK", 2, " ", ",", "kr", "post")],
  da: [B("da-DK", "da", "DKK", 2, ".", ",", "kr.", "post")],
  cs: [B("cs-CZ", "cs", "CZK", 2, " ", ",", "Kč", "post")],
  tr: [B("tr-TR", "tr", "TRY", 2, ".", ",", "₺", "pre")],
  vi: [B("vi-VN", "vi", "VND", 0, ".", ",", "₫", "post")],
  ja: [B("ja-JP", "ja", "JPY", 0, ",", "", "円", "postnb")],
  ko: [B("ko-KR", "ko", "KRW", 0, ",", "", "원", "postnb")],
  "zh-Hant": [B("zh-TW", "zh-Hant", "TWD", 2, ",", ".", "NT$", "pre")],
};
export const pickLoc = (prng: Prng, lang: BLang): BLoc => prng.pick(BLOCS[lang]);
export const numText = (minor: number, loc: BLoc) => fmtNum(minor, loc.exp, loc.nf);
/** Amount with the currency symbol in the locale's placement, or with the ISO code as a suffix. */
export function moneyText(minor: number, loc: BLoc, style: "symbol" | "code"): string {
  const num = numText(minor, loc);
  if (style === "code") return `${num} ${loc.currency}`;
  switch (loc.place) {
    case "pre": return `${loc.symbol}${num}`;
    case "pre ": return `${loc.symbol} ${num}`;
    case "post": return `${num} ${loc.symbol}`;
    case "postnb": return `${num}${loc.symbol}`;
  }
}

export const BMONTHS: Record<BLang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  de: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  it: ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"],
  nl: ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
  pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
  pl: ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"],
  sv: ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
  da: ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
  cs: ["led", "úno", "bře", "dub", "kvě", "čvn", "čvc", "srp", "zář", "říj", "lis", "pro"],
  tr: ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"],
  vi: ["thg 1", "thg 2", "thg 3", "thg 4", "thg 5", "thg 6", "thg 7", "thg 8", "thg 9", "thg 10", "thg 11", "thg 12"],
  ja: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
  ko: ["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"],
  "zh-Hant": ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
};

export type BDateFmt =
  | "iso" | "dmy." | "dmy/" | "dmy-" | "mdy/" | "dMonY" | "dMonYY" | "MonDY" | "dMon" | "MonD" | "dm." | "dm/" | "csY" | "csM" | "dDotMon"
  | "reiwa" | "minguo" | "yymmdd." | "yymmdd-" | "ddMONyy" | "mdKanji";
const p2 = (n: number) => String(n).padStart(2, "0");
const upperLatin = (s: string) => s.toUpperCase();
export function bdate(iso: string, fmt: BDateFmt, lang: BLang): string {
  const [y, m, d] = iso.split("-").map(Number);
  const mon = BMONTHS[lang][m - 1];
  switch (fmt) {
    case "iso": return iso;
    case "dmy.": return `${p2(d)}.${p2(m)}.${y}`;
    case "dmy/": return `${p2(d)}/${p2(m)}/${y}`;
    case "dmy-": return `${p2(d)}-${p2(m)}-${y}`;
    case "mdy/": return `${p2(m)}/${p2(d)}/${y}`;
    case "dMonY": return `${p2(d)} ${mon} ${y}`;
    case "dMonYY": return `${p2(d)} ${mon} ${String(y).slice(2)}`;
    case "MonDY": return `${mon} ${d}, ${y}`;
    case "dMon": return `${p2(d)} ${mon}`;
    case "MonD": return `${mon} ${d}`;
    case "dm.": return `${p2(d)}.${p2(m)}.`;
    case "dm/": return `${p2(d)}/${p2(m)}`;
    case "csY": return `${d}. ${m}. ${y}`;
    case "csM": return `${d}. ${m}.`;
    case "dDotMon": return `${d}. ${mon}`;
    case "reiwa": return `R${y - 2018}.${p2(m)}.${p2(d)}`;
    case "minguo": return `${y - 1911}/${p2(m)}/${p2(d)}`;
    case "yymmdd.": return `${String(y).slice(2)}.${p2(m)}.${p2(d)}`;
    case "yymmdd-": return `${String(y).slice(2)}-${p2(m)}-${p2(d)}`;
    case "ddMONyy": return `${p2(d)}${upperLatin(mon)}${String(y).slice(2)}`;
    case "mdKanji": return `${m}月${d}日`;
  }
}

export interface Common {
  banks: string[]; holders: string[];
  /** Outgoing descriptions (one line each), incoming descriptions and filler words for wrapped references. */
  out: string[]; inn: string[]; ref: string[];
}
export const BC: Record<BLang, Common> = {
  en: {
    banks: ["Cresthaven Savings Society", "Dunmore & Lyle Bank", "Quillfeather Credit Union"], holders: ["Harriet Voss-Calder", "Desmond Okafor-Lyle", "Tamsin Ridgeway"],
    out: ["Pemberton Fresh Market", "Wrenfield Rail Fares", "Copperkettle Cafe", "Ludgate Hardware", "Halberd Telecom Plan", "Marrow Street Bakery", "Tolliver Pet Supplies", "Fernside Opticians", "Gantry Fuel Stop 22", "Sable Cinemas", "Oxbow Bike Repair", "Marigold Takeaway"],
    inn: ["Wages Brightmoor Ltd", "Refund Carraway Tours", "Transfer from savings", "Interest paid"], ref: ["Ref", "Inv", "Order"],
  },
  de: {
    banks: ["Hohenlinde Bank eG", "Weidenau Sparkasse", "Kornblum Privatbank"], holders: ["Gerlinde Hartwig", "Ansgar Lüdemann", "Wiebke Tannhäuser"],
    out: ["Hofladen Lerchenfeld", "Bahnhofskiosk Neuwerk", "Bäckerei Kornblum", "Baumarkt Eichhorn", "Telefon Nordlicht", "Reinigung Sauber & Co", "Zoohandlung Flink", "Optiker Brillant", "Tankstelle Wendland 14", "Kino Capitol Süd", "Fahrradwerkstatt Speiche", "Imbiss Zum Anker"],
    inn: ["Gehalt Wendland Maschinen", "Erstattung Reiseportal", "Überweisung Sparkonto", "Zinsen"], ref: ["Beleg", "Auftrag", "Kd.-Nr."],
  },
  fr: {
    banks: ["Banque Sainte-Aurèle", "Caisse des Tilleuls", "Crédit Ravenelle"], holders: ["Margaux Delpierre", "Théo Castellane", "Océane Fabregat"],
    out: ["Épicerie Les Glycines", "Parking Place Neuve", "Boulangerie Fournil d'Or", "Quincaillerie Pradel", "Forfait Mobile Aurore", "Pressing Éclair", "Animalerie Ronron", "Opticien Lunetterie Sud", "Station Relais 14", "Cinéma Le Majestic", "Réparation Vélo Rayon", "Traiteur Chez Odile"],
    inn: ["Salaire Tilleuls Industrie", "Remboursement Voyage", "Virement épargne", "Intérêts versés"], ref: ["Réf.", "Pièce", "Dossier"],
  },
  es: {
    banks: ["Banco Montesol", "Caja Tierra Alta", "Banco Olivar del Sur"], holders: ["Rocío Valderrama", "Ignacio Bermúdez", "Nerea Quintanilla"],
    out: ["Mercado La Ceiba", "Metro Abono Mensual", "Café El Naranjo", "Ferretería Tornillo", "Telefonía Brisa", "Tintorería Lavandera", "Veterinaria Patitas", "Óptica Visión Clara", "Gasolinera Ruta 14", "Cine Plaza Norte", "Taller de Bicis Radio", "Taquería El Fogón"],
    inn: ["Nómina Tierra Alta SA", "Reembolso Aerolínea", "Traspaso de ahorro", "Abono de intereses"], ref: ["Ref.", "Folio", "Pedido"],
  },
  it: {
    banks: ["Banca Valle dei Mulini", "Cassa Rurale Pioppeto", "Banca Cipresso Chiaro"], holders: ["Elisabetta Roncalli", "Ludovico Paganelli", "Giada Montefusco"],
    out: ["Alimentari Il Girasole", "Biglietto Metro Mensile", "Bar Pasticceria Aurora", "Ferramenta Bullone", "Ricarica Telefonica Lume", "Lavanderia Candida", "Toelettatura Fido", "Ottica Vista Nuova", "Distributore Area 14", "Cinema Teatro Orfeo", "Officina Bici Raggio", "Trattoria Da Nino"],
    inn: ["Stipendio Pioppeto Srl", "Rimborso Viaggi", "Giroconto risparmio", "Interessi"], ref: ["Rif.", "Pratica", "Ordine"],
  },
  nl: {
    banks: ["Zuiderpolder Bank", "Spaarkas Wiedehop", "Hanzekade Coöperatie"], holders: ["Marloes Kuipers-Dam", "Thijs Valkenburg", "Roos Hendrikx"],
    out: ["Buurtsuper De Kievit", "OV-abonnement Maand", "Koffiebar Het Anker", "Bouwmarkt Hamer", "Mobiel Abonnement Vlam", "Stomerij Schoon", "Dierenwinkel Poes", "Opticien Zicht", "Tankstation Polder 14", "Bioscoop Rembrandt", "Fietsenmaker Spaak", "Snackbar De Haven"],
    inn: ["Salaris Zuiderpolder BV", "Terugbetaling Reisbureau", "Overboeking spaarrekening", "Rentevergoeding"], ref: ["Ref.", "Nota", "Order"],
  },
  pt: {
    banks: ["Banco Serra Verde", "Caixa Rio Manso", "Banco Alvorada"], holders: ["Letícia Nogueira", "Rodrigo Albuquerque-Faro", "Mariana Castelo"],
    out: ["Mercearia Flor do Campo", "Bilhete Metro Mensal", "Padaria Pão Quente", "Ferragens Parafuso", "Recarga Telemóvel Luz", "Lavandaria Limpa", "Pet Shop Bigodes", "Ótica Vista Clara", "Posto Combustível 14", "Cinema Palácio", "Oficina de Bicicletas", "Churrascaria Brasa"],
    inn: ["Salário Serra Verde Lda", "Reembolso Viagens", "Transferência poupança", "Juros"], ref: ["Ref.", "Doc.", "Pedido"],
  },
  pl: {
    banks: ["Bank Wiślane Zakole", "Kasa Oszczędności Lipowa", "Bank Dąbrowa Mała"], holders: ["Katarzyna Wrzosek", "Bartosz Zielonka", "Agnieszka Dobrowolska"],
    out: ["Sklep Pod Lipą", "Bilet Miesięczny MZK", "Kawiarnia Rogal", "Market Budowlany Młotek", "Abonament Komórkowy Iskra", "Pralnia Czysta", "Zoologiczny Kot i Pies", "Optyk Przejrzysty", "Stacja Paliw Zachód 14", "Kino Światowid", "Serwis Rowerowy Szprycha", "Bar Mleczny Łasuch"],
    inn: ["Wynagrodzenie Dąbrowa Sp. z o.o.", "Zwrot Biuro Podróży", "Przelew z konta oszczędn.", "Odsetki"], ref: ["Nr ref.", "Faktura", "Zam."],
  },
  sv: {
    banks: ["Björkvik Sparbank", "Nordvallen Bank", "Tallängen Folkbank"], holders: ["Linnea Åkerblom", "Gustav Sandelin", "Maja Hallgren-Ek"],
    out: ["Matbutiken Lingonet", "Månadsbiljett Pendeln", "Fika Kanelbullen", "Järnhandeln Skruven", "Mobilabonnemang Norrsken", "Kemtvätten Ren", "Djurbutiken Tassen", "Optiker Klarsyn", "Bensinmack Väst 14", "Biograf Röda Kvarn", "Cykelverkstan Ekern", "Pizzeria Solnedgång"],
    inn: ["Lön Björkvik Verkstad AB", "Återbetalning Resebyrå", "Överföring sparkonto", "Ränta"], ref: ["Ref", "Faktura", "Order"],
  },
  da: {
    banks: ["Egeskov Sparekasse", "Nørrebæk Bank", "Fyrtårn Andelskasse"], holders: ["Freja Lundgaard", "Mikkel Abildgaard", "Signe Rosenkrantz-Holm"],
    out: ["Brugsen Kornmarken", "Månedsbillet Metro", "Café Rugbrødet", "Byggemarked Hammer", "Mobilabonnement Nordlys", "Renseri Skær", "Dyrebutik Snuden", "Optiker Skarpsyn", "Tank Vest 14", "Biograf Palads Nord", "Cykelsmed Egeren", "Pølsevogn Ved Havnen"],
    inn: ["Løn Egeskov Værksted ApS", "Refusion Rejsebureau", "Overførsel fra opsparing", "Renter"], ref: ["Ref.", "Faktura", "Ordre"],
  },
  cs: {
    banks: ["Banka Zelený Pahorek", "Spořitelna Lipová", "Záložna Černý Les"], holders: ["Kateřina Vlčková", "Ondřej Šimáček", "Tereza Hájková-Novák"],
    out: ["Potraviny U Lípy", "Měsíční jízdenka MHD", "Kavárna Koláček", "Železářství Šroub", "Tarif Mobil Jiskra", "Čistírna Čistota", "Zverimex Tlapka", "Optika Jasný Pohled", "Čerpací stanice Západ 14", "Kino Svět", "Cykloservis Paprsek", "Bufet U Karla"],
    inn: ["Mzda Zelený Pahorek s.r.o.", "Vratka Cestovní kancelář", "Převod ze spořicího účtu", "Úrok"], ref: ["Ref.", "Faktura", "Obj."],
  },
  tr: {
    banks: ["Kızılırmak Bankası", "Çınar Tasarruf Bankası", "Dağ Çiçeği Katılım"], holders: ["Elif Yıldırımoğlu", "Berkay Aksoy-Tunç", "Zeynep Karaçay"],
    out: ["Yeşilova Market", "Aylık Ulaşım Kartı", "Kahve Durağı Fincan", "Nalbur Çivi", "Mobil Hat Yıldız", "Kuru Temizleme Pırıl", "Evcil Hayvan Pati", "Optik Berrak", "Petrol İstasyonu Batı 14", "Sinema Palas", "Bisiklet Servisi Pedal", "Lokanta Sofra"],
    inn: ["Maaş Kızılırmak Sanayi A.Ş.", "İade Seyahat Acentesi", "Birikim hesabından aktarım", "Faiz"], ref: ["Ref.", "Fatura", "Sipariş"],
  },
  vi: {
    banks: ["Ngân hàng Sông Hồng Xanh", "Quỹ Tín dụng Hoa Sen", "Ngân hàng Đồng Lúa"], holders: ["Nguyễn Thị Hồng Lam", "Trần Quốc Bảo", "Lê Minh Thư"],
    out: ["Siêu thị Hoa Mai", "Vé tháng xe buýt", "Cà phê Gió Núi", "Cửa hàng sắt Đinh Vít", "Gói cước Sao Mai", "Tiệm giặt ủi Sạch", "Cửa hàng thú cưng Mướp", "Mắt kính Trong Veo", "Cây xăng Phương Tây 14", "Rạp chiếu Bình Minh", "Sửa xe đạp Nan Hoa", "Quán cơm Bà Tư"],
    inn: ["Lương Công ty Sông Hồng", "Hoàn tiền Du lịch", "Chuyển từ tiết kiệm", "Lãi tiền gửi"], ref: ["Mã", "Hóa đơn", "Đơn"],
  },
  ja: {
    banks: ["みどり野銀行", "さくら坂信用金庫", "あかつき銀行"], holders: ["久保田 遥", "杉本 大地", "野村 結衣"],
    out: ["スーパー ひまわり", "月間定期券", "喫茶 こもれび", "ホームセンター くぎ", "携帯プラン そよかぜ", "クリーニング 白雪", "ペットショップ ぽち", "眼鏡店 まなざし", "給油所 西町 14", "映画館 ひかり座", "自転車店 スポーク", "食堂 たきや"],
    inn: ["給与 みどり野工業", "返金 旅行社", "貯蓄口座より振替", "普通預金利息"], ref: ["番号", "請求書", "注文"],
  },
  ko: {
    banks: ["가람은행", "솔바람신협", "푸른들저축은행"], holders: ["문서윤", "백도현", "강예린"],
    out: ["동네마트 누리", "월 정기권", "카페 모닥불", "철물점 못과나사", "통신요금 별빛", "세탁소 하얀", "펫샵 멍냥", "안경원 맑은눈", "주유소 서부 14", "영화관 달빛", "자전거수리 바퀴", "분식 소담"],
    inn: ["급여 가람산업", "환불 여행사", "적금 계좌 이체", "이자"], ref: ["번호", "청구서", "주문"],
  },
  "zh-Hant": {
    banks: ["青松商業銀行", "海岸信用合作社", "雲嶺銀行"], holders: ["吳佩珊", "蔡宗翰", "許雅婷"],
    out: ["好鄰居超市", "捷運月票", "咖啡館 拾光", "五金行 螺絲", "行動方案 晴空", "洗衣店 潔白", "寵物店 毛孩", "眼鏡行 明視", "加油站 西區 14", "戲院 星光", "單車維修 輪轉", "小吃店 阿珠"],
    inn: ["薪資 青松企業", "退款 旅行社", "儲蓄帳戶轉入", "存款利息"], ref: ["編號", "發票", "訂單"],
  },
};
export const BCJK: BLang[] = ["ja", "ko", "zh-Hant"];
export const colon = (lang: BLang) => (lang === "fr" ? " : " : BCJK.includes(lang) ? "：" : ": ");
