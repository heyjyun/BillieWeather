// Supplementary multilingual vocabulary for the document engine (OCR Stage H4, international semantics).
//
// Nothing here is read on its own authority. A header word names a column only as a witness next to the arithmetic;
// a balance label only picks which printed figure is a candidate for the opening or closing balance; a receipt label
// only proposes a role that the receipt solver then has to prove. Every list is built from standard, unambiguous
// printed terms. Words that are also ordinary words, that name a direction on one document and the opposite on
// another, or that fold onto an unrelated word once accents are stripped, are left out (see OMITTED at the end).
//
// The vocabulary was written without a native reader. Treat every language as unverified by a native reader.
//
// Used by: statement.ts (header roles, opening/closing labels), receipt.ts (roles), safety/lexicon.ts (direction words,
// known terms). `universal/mapping.ts` is shared with CSV import and is not touched.
import { normalizeHeaderText, type MappedField } from "../universal/mapping";

// ------------------------------------------------------------------------------------------------ folding

/** Latin, Greek, Cyrillic, Hebrew, Arabic, Devanagari and Thai letters, as a class body usable without the `u` flag. */
const LETTERS = "A-Za-z\\u00C0-\\u024F\\u1E00-\\u1EFF\\u0370-\\u03FF\\u0400-\\u052F\\u0590-\\u05FF\\u0600-\\u06FF\\u0900-\\u097F\\u0E00-\\u0E7F";
const THAI = /[฀-๿]/;

/** Accents, case, final sigma, Arabic and Hebrew points and letter variants, and quote marks removed: one key per word. */
export function foldWord(value: string): string {
  return value.normalize("NFD")
    .replace(/[̀-ًͯ-ْـְ-ׇ]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ıİ]/g, "i").replace(/ς/g, "σ").replace(/ß/g, "ss").replace(/ø/g, "o").replace(/æ/g, "ae").replace(/œ/g, "oe").replace(/ł/g, "l").replace(/đ/g, "d")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(/["'״׳’`´]/g, "");
}

const headerKey = (text: string): string => foldWord(normalizeHeaderText(text)).replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------------------------------------ regex building

const escape = (char: string) => (/[.*+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char);

/** One printed term as a pattern: a dot is optional, a space is any whitespace, quote marks are optional, i/ı/İ are one letter. */
function termSource(term: string): string {
  const spaced = !THAI.test(term);
  let out = "";
  for (const char of term) {
    if (char === " ") out += spaced ? "\\s+" : "\\s*";
    else if (char === ".") out += "\\.?";
    else if (/["'״׳’]/.test(char)) out += "[\"'״׳’]?";
    else if (/[iİı]/.test(char)) out += "[iİı]";
    else out += escape(char);
  }
  return out;
}

/** The term as written and with its accents folded away (OCR often drops them). */
const variants = (term: string): string[] => [...new Set([term, foldWord(term)])];

/** Terms as one pattern fragment with letter boundaries (none for Thai, which has no spaces between words). */
function termsSource(terms: readonly string[]): string {
  const bare = terms.filter((term) => THAI.test(term));
  const spaced = terms.filter((term) => !THAI.test(term));
  const parts: string[] = [];
  if (spaced.length > 0) parts.push(`(?<![${LETTERS}])(?:${spaced.flatMap(variants).map(termSource).join("|")})(?![${LETTERS}])`);
  if (bare.length > 0) parts.push(bare.map(termSource).join("|"));
  return parts.join("|");
}

/** A pattern for a list of terms, without the `u` flag, so that it can be joined into the existing patterns. */
const patternOf = (terms: readonly string[]): RegExp => (terms.length === 0 ? /(?!)/i : new RegExp(termsSource(terms), "i"));

/** `base` or `extra`: the existing pattern is kept exactly as it is. */
export function widen(base: RegExp, extra: RegExp): RegExp {
  return new RegExp(`${base.source}|${extra.source}`, base.flags);
}

/** The lexicon's own word-edge syntax (`\b(...)\b`), rewritten there into letter lookarounds. Thai terms are bare substrings. */
function lexiconPart(terms: readonly string[]): string[] {
  const bare = terms.filter((term) => THAI.test(term));
  const spaced = terms.filter((term) => !THAI.test(term));
  const body = (list: readonly string[]) => list.flatMap(variants).map(termSource).join("|");
  return [...(spaced.length > 0 ? [`\\b(${body(spaced)})\\b`] : []), ...(bare.length > 0 ? [body(bare)] : [])];
}

// ------------------------------------------------------------------------------------------------ the vocabulary

type HeaderField = Extract<MappedField, "transactionDate" | "postingDate" | "description" | "description2" | "amount" | "debit" | "credit" | "balance">;

interface Language {
  /** Printed column headers. */
  headers?: Partial<Record<HeaderField, string[]>>;
  /** Printed labels of the opening and the closing balance (period-based, never a page carry-over). */
  opening?: string[];
  closing?: string[];
  /** Receipt labels. `total` are phrases that name what is to be paid; `totalWeak` are bare "total/sum" words. */
  total?: string[];
  totalWeak?: string[];
  subtotal?: string[];
  tax?: string[];
  tip?: string[];
  discount?: string[];
  change?: string[];
  tender?: string[];
  taxIncluded?: string[];
  invoice?: string[];
  due?: string[];
  /** Words in a description that say which way money moved. */
  inflow?: string[];
  outflow?: string[];
}

const LANGUAGES: Record<string, Language> = {
  // ---- Norwegian
  nb: {
    headers: {
      transactionDate: ["dato", "transaksjonsdato"], postingDate: ["bokføringsdato", "bokført", "valørdato", "rentedato"],
      description: ["beskrivelse", "forklaring", "tekst", "transaksjonstekst", "detaljer"], description2: ["mottaker", "avsender"],
      amount: ["beløp", "beløpet"], debit: ["debet", "uttak", "ut fra konto", "beløp ut"], credit: ["kredit", "innskudd", "inn på konto", "beløp inn"],
      balance: ["saldo", "saldo etter", "kontosaldo"],
    },
    opening: ["inngående saldo", "inngående balanse", "saldo forrige periode", "saldo fra forrige kontoutskrift"],
    closing: ["utgående saldo", "utgående balanse", "saldo ved periodens slutt", "ny saldo"],
    total: ["å betale", "til betaling", "sum å betale", "totalt å betale", "total å betale", "totalbeløp"], totalWeak: ["totalt", "sum"],
    subtotal: ["delsum", "sum før mva", "sum eks. mva", "sum ekskl. mva", "netto"], tax: ["mva", "m.v.a", "merverdiavgift"], tip: ["driks", "tips", "betjeningsavgift"],
    discount: ["rabatt", "avslag"], change: ["vekslepenger"], tender: ["kontant", "kontanter", "bankkort", "betalingskort", "kortbetaling"],
    taxIncluded: ["inkl", "inkludert", "herav", "hvorav", "derav"], invoice: ["faktura", "fakturanummer"], due: ["forfallsdato", "forfall", "betalingsfrist"],
    inflow: ["lønn", "innskudd", "refusjon", "overføring fra"], outflow: ["uttak", "kontantuttak", "kortkjøp", "varekjøp", "gebyr", "overføring til", "årsavgift"],
  },
  // ---- Swedish
  sv: {
    headers: {
      transactionDate: ["transaktionsdatum", "transaktionsdag", "datum"], postingDate: ["bokföringsdatum", "bokföringsdag", "valutadatum", "valutadag"],
      description: ["text", "beskrivning", "specifikation", "transaktion", "transaktionstext"], description2: ["mottagare", "avsändare"],
      amount: ["belopp"], debit: ["debet", "uttag", "utgift", "utgifter"], credit: ["kredit", "insättning", "insättningar", "inkomst"],
      balance: ["saldo", "behållning", "bokfört saldo", "kontobehållning"],
    },
    opening: ["ingående saldo", "ingående balans", "föregående saldo", "saldo från föregående"],
    closing: ["utgående saldo", "utgående balans", "slutsaldo", "nytt saldo"],
    total: ["att betala", "totalt att betala", "summa att betala", "totalbelopp", "belopp att betala"], totalWeak: ["totalt", "summa"],
    subtotal: ["delsumma", "summa exkl. moms", "exkl. moms", "netto"], tax: ["moms", "mervärdesskatt"], tip: ["dricks", "serviceavgift"],
    discount: ["rabatt", "avdrag"], change: ["växel"], tender: ["kontant", "kontanter", "bankkort", "betalkort", "kortbetalning"],
    taxIncluded: ["inkl", "inklusive", "varav", "ingår"], invoice: ["faktura", "fakturanummer"], due: ["förfallodatum", "förfallodag", "förfallodatum"],
    inflow: ["lön", "insättning", "utdelning", "överföring från"], outflow: ["uttag", "kontantuttag", "kortköp", "avgift", "årsavgift", "överföring till"],
  },
  // ---- Danish
  da: {
    headers: {
      transactionDate: ["dato", "transaktionsdato", "posteringsdato"], postingDate: ["bogføringsdato", "bogført", "valørdato", "rentedato"],
      description: ["tekst", "beskrivelse", "posteringstekst", "specifikation"], description2: ["modtager", "afsender"],
      amount: ["beløb"], debit: ["debet", "hævet", "udgift", "udgifter", "hævninger"], credit: ["kredit", "indsat", "indbetaling", "indbetalinger", "indtægt"],
      balance: ["saldo", "kontosaldo", "saldo efter"],
    },
    opening: ["primo saldo", "saldo primo", "startsaldo", "indgående saldo", "saldo fra sidste kontoudtog"],
    closing: ["ultimo saldo", "saldo ultimo", "slutsaldo", "udgående saldo"],
    total: ["at betale", "total at betale", "i alt at betale", "beløb at betale", "totalbeløb"], totalWeak: ["i alt", "total", "sum"],
    subtotal: ["subtotal", "nettobeløb", "i alt ekskl. moms", "ekskl. moms", "netto"], tax: ["moms"], tip: ["drikkepenge", "servicegebyr"],
    discount: ["rabat", "afslag"], change: ["byttepenge"], tender: ["kontant", "kontanter", "dankort", "betalingskort", "kortbetaling"],
    taxIncluded: ["inkl", "inklusive", "heraf", "hvoraf"], invoice: ["faktura", "fakturanummer"], due: ["forfaldsdato", "forfald", "betalingsfrist"],
    inflow: ["løn", "indbetaling", "indsat", "overførsel fra", "refusion"], outflow: ["hævning", "kontanthævning", "kortkøb", "gebyr", "overførsel til", "årsgebyr"],
  },
  // ---- Finnish
  fi: {
    headers: {
      transactionDate: ["päivämäärä", "pvm", "päivä", "tapahtumapäivä"], postingDate: ["kirjauspäivä", "arvopäivä", "kirjauspvm", "arvopvm"],
      description: ["selitys", "kuvaus", "tapahtuma", "tapahtuman kuvaus"], description2: ["saaja", "maksaja", "saaja maksaja"],
      amount: ["määrä", "summa", "euroa"], debit: ["veloitus", "debet", "nosto", "veloitukset"], credit: ["hyvitys", "kredit", "talletus", "hyvitykset"],
      balance: ["saldo", "tilin saldo", "tilinsaldo"],
    },
    opening: ["alkusaldo", "edellinen saldo", "edeltävä saldo", "saldo alussa"],
    closing: ["loppusaldo", "uusi saldo", "saldo lopussa"],
    total: ["maksettava", "maksettavaa", "loppusumma", "kokonaissumma", "yhteensä maksettava", "maksettava yhteensä"], totalWeak: ["yhteensä", "summa"],
    subtotal: ["välisumma", "veroton", "veroton hinta", "ilman alv"], tax: ["alv", "arvonlisävero"], tip: ["tippi", "palvelumaksu"],
    discount: ["alennus"], change: ["vaihtoraha"], tender: ["käteinen", "käteisellä", "pankkikortti", "luottokortti", "korttimaksu"],
    taxIncluded: ["sis", "sisältää", "sisältyy", "josta"], invoice: ["lasku", "laskunumero"], due: ["eräpäivä"],
    inflow: ["palkka", "talletus", "hyvitys"], outflow: ["nosto", "automaattinosto", "korttiosto", "palvelumaksu", "tilinhoitomaksu", "veloitus"],
  },
  // ---- Polish
  pl: {
    headers: {
      transactionDate: ["data", "data operacji", "data transakcji", "data zlecenia"], postingDate: ["data księgowania", "data zaksięgowania", "data waluty", "data rozliczenia"],
      description: ["opis", "opis operacji", "tytuł", "tytuł operacji", "tytułem", "szczegóły"], description2: ["kontrahent", "nazwa kontrahenta", "odbiorca", "nadawca"],
      amount: ["kwota", "kwota operacji", "kwota transakcji"], debit: ["obciążenia", "obciążenie", "winien", "wn", "wypłaty", "wypłata"],
      credit: ["uznania", "uznanie", "wpłaty", "wpłata", "wpływy", "wpływ"], balance: ["saldo", "saldo po operacji", "saldo po transakcji"],
    },
    opening: ["saldo początkowe", "saldo na początek", "saldo otwarcia", "poprzednie saldo", "saldo poprzednie"],
    closing: ["saldo końcowe", "saldo zamknięcia", "saldo na koniec", "nowe saldo"],
    total: ["do zapłaty", "razem do zapłaty", "suma do zapłaty", "należność", "do zapłaty brutto", "suma pln"], totalWeak: ["razem", "suma", "ogółem", "wartość brutto"],
    subtotal: ["suma częściowa", "wartość netto", "razem netto", "netto"], tax: ["ptu", "podatek vat", "podatek"], tip: ["napiwek", "opłata serwisowa"],
    discount: ["rabat", "zniżka", "upust"], change: ["reszta"], tender: ["gotówka", "gotówką", "karta płatnicza", "płatność kartą", "karta kredytowa"],
    taxIncluded: ["w tym", "zawiera", "brutto"], invoice: ["faktura", "faktura vat", "nr faktury"], due: ["termin płatności", "termin zapłaty", "zapłata do"],
    inflow: ["wynagrodzenie", "wpłata", "zwrot środków", "przelew przychodzący", "uznanie"], outflow: ["bankomat", "wypłata z bankomatu", "opłata", "prowizja", "płatność kartą", "przelew wychodzący", "zakup"],
  },
  // ---- Czech
  cs: {
    headers: {
      transactionDate: ["datum", "datum transakce", "datum provedení", "datum operace"], postingDate: ["datum zaúčtování", "datum valuty", "datum zúčtování"],
      description: ["popis", "popis transakce", "název transakce", "zpráva", "zpráva pro příjemce"], description2: ["protistrana", "název protistrany", "příjemce", "odesílatel"],
      amount: ["částka", "částka transakce"], debit: ["debet", "výdaj", "výdaje", "výběr", "má dáti", "odchozí"], credit: ["kredit", "příjem", "příjmy", "vklad", "příchozí"],
      balance: ["zůstatek", "zůstatek po transakci", "zůstatek po"],
    },
    opening: ["počáteční zůstatek", "předchozí zůstatek", "zůstatek na začátku", "zůstatek k počátku"],
    closing: ["konečný zůstatek", "koncový zůstatek", "zůstatek na konci", "nový zůstatek"],
    total: ["k úhradě", "celkem k úhradě", "celkem k zaplacení", "k zaplacení", "celková cena", "celková částka"], totalWeak: ["celkem", "součet", "suma"],
    subtotal: ["mezisoučet", "základ daně", "bez dph", "cena bez dph", "netto"], tax: ["dph", "daň z přidané hodnoty"], tip: ["spropitné"],
    discount: ["sleva", "rabat"], change: ["vráceno"], tender: ["hotovost", "hotově", "platební karta", "kartou", "platba kartou"],
    taxIncluded: ["včetně", "vč", "z toho", "obsahuje"], invoice: ["faktura", "daňový doklad", "číslo faktury"], due: ["datum splatnosti", "splatnost", "splatné do"],
    inflow: ["mzda", "plat", "vklad", "příchozí platba", "refundace"], outflow: ["výběr", "bankomat", "poplatek", "platba kartou", "odchozí platba", "nákup"],
  },
  // ---- Romanian
  ro: {
    headers: {
      transactionDate: ["data", "data tranzacției", "data tranzacției", "data operațiunii", "data procesării", "data tranzactiei", "data operatiunii"],
      postingDate: ["data înregistrării", "data contabilizării", "data valutei", "data valută", "data inregistrarii"],
      description: ["descriere", "detalii", "detalii tranzacție", "detalii tranzactie", "explicații", "explicatii"], description2: ["beneficiar", "ordonator"],
      amount: ["suma", "sumă", "valoare"], debit: ["debit", "retrageri", "retragere", "sume debitoare", "debitor"], credit: ["credit", "depuneri", "depunere", "sume creditoare", "creditor"],
      balance: ["sold", "sold după operațiune", "sold dupa operatiune", "sold cont"],
    },
    opening: ["sold inițial", "sold initial", "sold anterior", "sold precedent", "sold început", "sold la început"],
    closing: ["sold final", "sold la sfârșit", "sold la sfarsit", "sold sfârșit"],
    total: ["total de plată", "total de plata", "de plată", "de plata", "total plată", "total general", "total plata"], totalWeak: ["suma totală", "total"],
    subtotal: ["subtotal", "total fără tva", "total fara tva", "fără tva", "fara tva", "baza de impozitare"], tax: ["t.v.a", "taxă pe valoarea adăugată"],
    tip: ["bacșiș", "bacsis"], discount: ["reducere", "reduceri", "discount"], change: [],
    tender: ["numerar", "cash", "card bancar", "plată card", "plata card"], taxIncluded: ["inclus", "din care", "inclusiv"], invoice: ["factură", "factura", "seria și numărul"],
    due: ["scadență", "scadenta", "data scadenței", "data scadentei"],
    inflow: ["salariu", "depunere", "încasare", "incasare"], outflow: ["retragere", "retragere numerar", "comision", "plata pos", "plată pos", "cumpărare"],
  },
  // ---- Hungarian
  hu: {
    headers: {
      transactionDate: ["dátum", "tranzakció dátuma", "tranzakció időpontja", "teljesítés dátuma"], postingDate: ["könyvelés dátuma", "könyvelési dátum", "értéknap", "érték dátum"],
      description: ["megnevezés", "leírás", "közlemény", "tranzakció", "tranzakció megnevezése"], description2: ["partner neve", "partner", "kedvezményezett"],
      amount: ["összeg", "tranzakció összege"], debit: ["tartozik", "terhelés", "kiadás", "megterhelés", "terhelések"], credit: ["követel", "jóváírás", "bevétel", "jóváírások"],
      balance: ["egyenleg", "számlaegyenleg", "egyenleg a tranzakció után"],
    },
    opening: ["nyitó egyenleg", "nyitóegyenleg", "előző egyenleg", "nyitó összeg"],
    closing: ["záró egyenleg", "záróegyenleg", "új egyenleg", "zárási egyenleg"],
    total: ["fizetendő", "fizetendő összeg", "végösszeg", "fizetendő végösszeg", "összesen fizetendő"], totalWeak: ["összesen", "összeg", "bruttó összeg"],
    subtotal: ["részösszeg", "nettó összeg", "nettó", "áfa nélkül"], tax: ["áfa", "általános forgalmi adó"], tip: ["borravaló", "szervizdíj"],
    discount: ["kedvezmény", "engedmény"], change: ["visszajáró", "visszajáró összeg"], tender: ["készpénz", "készpénzzel", "bankkártya", "bankkártyával"],
    taxIncluded: ["ebből", "tartalmaz", "bruttó", "beleértve"], due: ["fizetési határidő", "esedékesség", "esedékes"],
    inflow: ["bér", "jóváírás", "beérkező", "visszatérítés"], outflow: ["készpénzfelvétel", "bankjegykiadó", "jutalék", "kártyavásárlás", "vásárlás", "terhelés"],
  },
  // ---- Greek
  el: {
    headers: {
      transactionDate: ["ημερομηνία", "ημ/νία", "ημερομηνία συναλλαγής", "ημερομηνία κίνησης", "ημ. συναλλαγής"],
      postingDate: ["ημερομηνία αξίας", "ημ. αξίας", "ημερομηνία καταχώρισης", "ημερομηνία καταχώρησης", "ημ/νία αξίας"],
      description: ["περιγραφή", "αιτιολογία", "λεπτομέρειες", "περιγραφή συναλλαγής", "αιτιολογία κίνησης"], description2: ["αντισυμβαλλόμενος", "δικαιούχος"],
      amount: ["ποσό", "ποσόν", "ποσό συναλλαγής"], debit: ["χρέωση", "χρεώσεις", "αναλήψεις", "ανάληψη", "χρεωστικό"], credit: ["πίστωση", "πιστώσεις", "κατάθεση", "καταθέσεις", "πιστωτικό"],
      balance: ["υπόλοιπο", "υπόλοιπο μετά", "τρέχον υπόλοιπο", "υπόλοιπο λογαριασμού"],
    },
    opening: ["αρχικό υπόλοιπο", "προηγούμενο υπόλοιπο", "υπόλοιπο έναρξης"],
    closing: ["τελικό υπόλοιπο", "νέο υπόλοιπο", "υπόλοιπο λήξης"],
    total: ["πληρωτέο", "πληρωτέο ποσό", "προς πληρωμή", "γενικό σύνολο", "σύνολο πληρωτέο", "συνολικό ποσό"], totalWeak: ["σύνολο", "συνολο"],
    subtotal: ["μερικό σύνολο", "καθαρή αξία", "σύνολο προ φπα", "προ φπα"], tax: ["φ.π.α", "φπα", "φόρος προστιθέμενης αξίας"],
    tip: ["φιλοδώρημα"], discount: ["έκπτωση", "εκπτώσεις"], change: ["ρέστα", "ρεστα"], tender: ["μετρητά", "μετρητα", "πιστωτική κάρτα", "χρεωστική κάρτα", "πληρωμή με κάρτα"],
    taxIncluded: ["συμπεριλαμβανομένου", "συμπ", "εκ των οποίων", "περιλαμβάνεται", "συμπεριλαμβάνεται"], invoice: ["τιμολόγιο"], due: ["προθεσμία πληρωμής", "ημερομηνία λήξης", "πληρωτέο έως"],
    inflow: ["μισθός", "μισθοδοσία", "κατάθεση", "πίστωση", "επιστροφή χρημάτων"], outflow: ["ανάληψη", "χρέωση", "προμήθεια", "αγορά με κάρτα"],
  },
  // ---- Russian
  ru: {
    headers: {
      transactionDate: ["дата", "дата операции", "дата транзакции", "дата совершения операции"], postingDate: ["дата проводки", "дата обработки", "дата отражения по счету", "дата списания", "дата зачисления"],
      description: ["описание", "описание операции", "назначение платежа", "назначение", "содержание операции", "детали", "детали операции", "наименование операции"],
      description2: ["контрагент", "получатель", "отправитель"], amount: ["сумма", "сумма операции", "сумма платежа"],
      debit: ["дебет", "расход", "расходы", "списание", "списания", "сумма списания", "сумма расхода"], credit: ["кредит", "приход", "приходы", "поступление", "поступления", "зачисление", "зачисления", "сумма зачисления", "сумма прихода"],
      balance: ["остаток", "остаток по счету", "остаток на счете", "баланс", "сальдо", "остаток после операции"],
    },
    opening: ["входящий остаток", "остаток на начало", "начальный остаток", "входящее сальдо", "сальдо на начало", "предыдущий остаток"],
    closing: ["исходящий остаток", "остаток на конец", "конечный остаток", "исходящее сальдо", "сальдо на конец", "новый остаток"],
    total: ["к оплате", "итого к оплате", "сумма к оплате", "всего к оплате", "итоговая сумма", "общая сумма"], totalWeak: ["итого", "итог", "всего"],
    subtotal: ["промежуточный итог", "подытог", "сумма без ндс", "без ндс", "итого без ндс", ], tax: ["ндс", "в т.ч. ндс", "налог на добавленную стоимость"],
    tip: ["чаевые", "сервисный сбор"], discount: ["скидка", "скидки"], change: ["сдача"], tender: ["наличные", "наличными", "картой", "банковская карта", "безналичными"],
    taxIncluded: ["в том числе", "включая", "в т.ч", "вкл"], invoice: ["счёт-фактура", "счет-фактура", "инвойс", "товарная накладная"], due: ["срок оплаты", "оплатить до", "срок платежа"],
    inflow: ["зарплата", "заработная плата", "пополнение", "зачисление", "поступление", "возврат средств", "возврат покупки", "кэшбэк", "кэшбек", "входящий перевод"],
    outflow: ["списание", "снятие наличных", "снятие", "выдача наличных", "комиссия", "покупка", "исходящий перевод", "банкомат", "плата за"],
  },
  // ---- Ukrainian
  uk: {
    headers: {
      transactionDate: ["дата", "дата операції", "дата транзакції", "дата здійснення операції"], postingDate: ["дата проведення", "дата обробки", "дата валютування", "дата проводки"],
      description: ["опис", "опис операції", "призначення платежу", "призначення", "деталі", "деталі операції", "найменування операції"], description2: ["контрагент", "отримувач", "відправник"],
      amount: ["сума", "сума операції", "сума платежу"], debit: ["дебет", "витрата", "витрати", "списання", "видаток", "видатки", "сума списання"],
      credit: ["кредит", "надходження", "зарахування", "прихід", "сума зарахування"], balance: ["залишок", "залишок на рахунку", "баланс", "сальдо", "залишок після операції"],
    },
    opening: ["вхідний залишок", "залишок на початок", "початковий залишок", "вхідне сальдо", "попередній залишок"],
    closing: ["вихідний залишок", "залишок на кінець", "кінцевий залишок", "вихідне сальдо", "новий залишок"],
    total: ["до сплати", "всього до сплати", "разом до сплати", "сума до сплати", "до оплати", "загальна сума"], totalWeak: ["разом", "всього", "підсумок"],
    subtotal: ["проміжний підсумок", "підсумок без пдв", "без пдв", "сума без пдв"], tax: ["пдв", "податок на додану вартість"], tip: ["чайові", "сервісний збір"],
    discount: ["знижка", "знижки"], change: ["решта", "здача"], tender: ["готівка", "готівкою", "карткою", "банківська картка", "безготівково"],
    taxIncluded: ["в тому числі", "у тому числі", "включно", "включаючи", "у т.ч", "в т.ч"], invoice: ["рахунок-фактура", "інвойс", "податкова накладна"], due: ["термін оплати", "сплатити до", "термін платежу"],
    inflow: ["зарплата", "заробітна плата", "поповнення", "зарахування", "надходження", "повернення коштів", "кешбек"],
    outflow: ["списання", "зняття готівки", "комісія", "покупка", "банкомат", "плата за", "переказ на"],
  },
  // ---- Turkish
  tr: {
    headers: {
      transactionDate: ["tarih", "işlem tarihi", "islem tarihi"], postingDate: ["valör tarihi", "muhasebe tarihi", "kayıt tarihi"],
      description: ["açıklama", "aciklama", "işlem açıklaması", "işlem aciklamasi", "işlem", "detay"], description2: ["karşı taraf", "alıcı", "gönderen"],
      amount: ["tutar", "işlem tutarı", "islem tutari", "miktar"], debit: ["borç", "borc", "para çıkışı", "çıkış", "harcama", "çekilen"], credit: ["alacak", "para girişi", "giriş", "yatırılan"],
      balance: ["bakiye", "kalan bakiye", "işlem sonrası bakiye", "hesap bakiyesi"],
    },
    opening: ["devreden bakiye", "açılış bakiyesi", "önceki bakiye", "dönem başı bakiye", "başlangıç bakiyesi", "acilis bakiyesi"],
    closing: ["kapanış bakiyesi", "dönem sonu bakiye", "son bakiye", "yeni bakiye", "kapanis bakiyesi"],
    total: ["ödenecek tutar", "ödenecek", "genel toplam", "toplam tutar", "odenecek tutar", "toplam ödenecek"], totalWeak: ["toplam"],
    subtotal: ["ara toplam", "kdv hariç", "kdv matrahı", "matrah"], tax: ["kdv", "k.d.v", "topkdv", "katma değer vergisi"], tip: ["bahşiş", "bahsis", "servis ücreti"],
    discount: ["indirim", "iskonto"], change: ["para üstü", "paraüstü", "para ustu"], tender: ["nakit", "kredi kartı", "banka kartı", "kredi karti"],
    taxIncluded: ["dahil", "kdv dahil", "içeren"], invoice: ["e-fatura", "e-arşiv fatura", "fatura no"], due: ["son ödeme tarihi", "vade tarihi", "son odeme tarihi"],
    inflow: ["maaş", "iade", "gelen havale", "gelen eft", "para yatırma"], outflow: ["para çekme", "atm", "komisyon", "masraf", "giden havale", "giden eft", "alışveriş", "harcama"],
  },
  // ---- Thai
  th: {
    headers: {
      transactionDate: ["วันที่", "วันที่ทำรายการ", "วันที่รายการ"], postingDate: ["วันที่มีผล", "วันที่บันทึกรายการ", "วันที่ลงบัญชี"],
      description: ["รายละเอียด", "รายการ", "คำอธิบาย", "รายละเอียดรายการ"], amount: ["จำนวนเงิน", "จำนวน"],
      debit: ["ถอน", "ถอนเงิน", "เดบิต", "จำนวนเงินถอน", "รายจ่าย", "ถอนเงิน/โอนออก"], credit: ["ฝาก", "ฝากเงิน", "เครดิต", "จำนวนเงินฝาก", "รายรับ", "ฝากเงิน/โอนเข้า"],
      balance: ["ยอดคงเหลือ", "คงเหลือ", "ยอดเงินคงเหลือ", "ยอดคงเหลือสุทธิ"],
    },
    opening: ["ยอดยกมา", "ยอดคงเหลือยกมา", "ยอดเงินคงเหลือยกมา", "ยอดคงเหลือต้นงวด"], closing: ["ยอดคงเหลือสิ้นงวด", "ยอดคงเหลือปลายงวด", "ยอดคงเหลือสุดท้าย"],
    total: ["รวมทั้งสิ้น", "รวมเงินทั้งสิ้น", "ยอดชำระ", "ยอดสุทธิ", "จำนวนเงินรวม", "ยอดที่ต้องชำระ", "ยอดรวมสุทธิ"], totalWeak: ["ยอดรวม"],
    subtotal: ["ราคาก่อนภาษี", "ยอดก่อนภาษี", "รวมก่อนภาษี", "ก่อนภาษีมูลค่าเพิ่ม", "ไม่รวมภาษี"], tax: ["ภาษีมูลค่าเพิ่ม", "ภาษีมูลค่าเพิ่ม 7%"], tip: ["ทิป", "ค่าบริการ"],
    discount: ["ส่วนลด"], change: ["เงินทอน"], tender: ["เงินสด", "บัตรเครดิต", "บัตรเดบิต"], taxIncluded: ["รวมภาษี", "รวมvat", "รวม vat", "รวมภาษีมูลค่าเพิ่ม"],
    invoice: ["ใบกำกับภาษี"], due: ["วันครบกำหนด", "กำหนดชำระ"],
    inflow: ["เงินเดือน", "ฝากเงิน", "เงินเข้า", "โอนเข้า", "คืนเงิน"], outflow: ["ถอนเงิน", "โอนออก", "เงินออก", "ค่าธรรมเนียม"],
  },
  // ---- Vietnamese
  vi: {
    headers: {
      transactionDate: ["ngày", "ngày giao dịch", "ngày gd"], postingDate: ["ngày hiệu lực", "ngày hạch toán", "ngày ghi sổ", "ngày hiệu lực"],
      description: ["nội dung", "diễn giải", "mô tả", "nội dung giao dịch", "chi tiết", "nội dung chi tiết"], description2: ["người thụ hưởng", "đối tác"],
      amount: ["số tiền", "số tiền giao dịch"], debit: ["ghi nợ", "số tiền ghi nợ", "tiền ra", "rút tiền", "số tiền rút"], credit: ["ghi có", "số tiền ghi có", "tiền vào", "gửi tiền", "số tiền gửi"],
      balance: ["số dư", "số dư sau giao dịch"],
    },
    opening: ["số dư đầu kỳ", "số dư đầu", "số dư ban đầu", "số dư kỳ trước"], closing: ["số dư cuối kỳ", "số dư cuối", "số dư kỳ này"],
    total: ["tổng thanh toán", "tổng cộng thanh toán", "cần thanh toán", "phải thanh toán", "tổng tiền thanh toán", "tổng tiền", "số tiền phải trả"], totalWeak: ["tổng cộng", "tổng"],
    subtotal: ["tạm tính", "tiền hàng", "cộng tiền hàng", "chưa vat", "chưa thuế", "trước thuế"], tax: ["thuế gtgt", "thuế giá trị gia tăng", "thuế vat", "vat"], tip: ["tiền boa", "phí phục vụ"],
    discount: ["giảm giá", "chiết khấu"], change: ["tiền thừa", "tiền thối", "tiền trả lại"], tender: ["tiền mặt", "thẻ tín dụng", "thẻ ghi nợ", "thẻ ngân hàng"],
    taxIncluded: ["đã bao gồm", "bao gồm", "đã gồm", "đã có vat"], invoice: ["hóa đơn gtgt", "hóa đơn giá trị gia tăng"], due: ["hạn thanh toán", "ngày đến hạn"],
    inflow: ["lương", "nộp tiền mặt", "hoàn tiền", "nhận tiền"], outflow: ["rút tiền", "phí dịch vụ", "phí thường niên", "phí quản lý"],
  },
  // ---- Indonesian and Malay
  id: {
    headers: {
      transactionDate: ["tanggal", "tgl", "tanggal transaksi", "tgl transaksi", "tarikh", "tarikh transaksi"], postingDate: ["tanggal valuta", "tanggal posting", "tarikh nilai", "tarikh pos", "tgl valuta"],
      description: ["keterangan", "uraian", "deskripsi", "rincian", "butiran", "keterangan transaksi", "uraian transaksi"], description2: ["penerima", "pengirim"],
      amount: ["jumlah", "nominal", "amaun", "jumlah transaksi"], debit: ["debet", "mutasi debet", "uang keluar", "dana keluar", "pengeluaran", "wang keluar"],
      credit: ["kredit", "mutasi kredit", "uang masuk", "dana masuk", "pemasukan", "setoran", "wang masuk"], balance: ["saldo", "baki", "baki akhir", "saldo akhir transaksi"],
    },
    opening: ["saldo awal", "baki awal", "baki permulaan", "baki terdahulu", "saldo sebelumnya"], closing: ["saldo akhir", "baki akhir", "baki penutup"],
    total: ["total bayar", "total pembayaran", "jumlah bayar", "total tagihan", "jumlah perlu dibayar", "jumlah bayaran", "total yang harus dibayar"], totalWeak: ["jumlah", "total"],
    subtotal: ["subtotal", "sub total", "jumlah sebelum pajak", "dpp", "jumlah kecil", "sebelum ppn"], tax: ["ppn", "pajak pertambahan nilai", "pb1", "pajak restoran", "pajak", "cukai", "sst", "cukai jualan", "cukai perkhidmatan"],
    tip: ["biaya layanan", "service charge", "caj perkhidmatan", "tip"], discount: ["diskon", "potongan", "potongan harga", "rebat"], change: ["kembalian"],
    tender: ["tunai", "kartu kredit", "kartu debit", "kad kredit", "kad debit"], taxIncluded: ["termasuk", "sudah termasuk", "inklusif"], invoice: ["faktur", "faktur pajak"],
    due: ["jatuh tempo", "tanggal jatuh tempo", "tarikh akhir bayaran"],
    inflow: ["gaji", "setoran tunai", "pengembalian dana", "transfer masuk"], outflow: ["penarikan", "tarik tunai", "biaya admin", "biaya administrasi", "transfer keluar", "pembelian", "caj perkhidmatan"],
  },
  // ---- Hindi (Devanagari) and Indian English wording
  hi: {
    headers: {
      transactionDate: ["दिनांक", "तारीख", "तिथि", "लेन-देन की तारीख", "लेन देन की तारीख"], postingDate: ["मूल्य तिथि", "वैल्यू डेट", "मूल्य दिनांक"],
      description: ["विवरण", "ब्यौरा", "लेन-देन विवरण", "लेन देन विवरण", "विवरण/नैरेशन"], amount: ["राशि", "रकम"],
      debit: ["डेबिट", "नामे", "निकासी", "आहरण", "नामे राशि", "निकासी राशि"], credit: ["क्रेडिट", "जमा", "जमा राशि", "जमा (cr)"], balance: ["शेष", "शेष राशि", "बैलेंस", "शेष धनराशि"],
    },
    opening: ["प्रारंभिक शेष", "आरंभिक शेष", "शुरुआती शेष", "पिछला शेष", "प्रारम्भिक शेष"], closing: ["अंतिम शेष", "समापन शेष", "अन्तिम शेष"],
    total: ["कुल राशि", "देय राशि", "कुल देय", "कुल योग", "भुगतान योग्य राशि"], totalWeak: ["कुल", "योग"], subtotal: ["उप योग", "उप-योग", "उप कुल"], tax: ["जीएसटी", "सीजीएसटी", "एसजीएसटी", "आईजीएसटी", "cgst", "sgst", "igst", "utgst"],
    tip: ["टिप", "बख्शीश"], discount: ["छूट", "डिस्काउंट"], change: ["छुट्टे पैसे", "बाकी पैसे"], tender: ["नकद", "कार्ड से"], taxIncluded: ["सहित", "शामिल"], invoice: ["कर चालान", "बिल संख्या"], due: ["देय तिथि", "भुगतान की अंतिम तिथि"],
    inflow: ["वेतन", "नकद जमा", "रिफंड"], outflow: ["निकासी", "नकद निकासी", "शुल्क", "एटीएम निकासी"],
  },
  // ---- Arabic
  ar: {
    headers: {
      transactionDate: ["التاريخ", "تاريخ", "تاريخ العملية", "تاريخ المعاملة"], postingDate: ["تاريخ القيمة", "تاريخ الترحيل", "تاريخ التسجيل"],
      description: ["البيان", "الوصف", "التفاصيل", "وصف العملية", "تفاصيل العملية", "شرح"], amount: ["المبلغ", "مبلغ", "مبلغ العملية"],
      debit: ["مدين", "المدين", "سحب", "المسحوبات", "المبلغ المدين", "مسحوبات"], credit: ["دائن", "الدائن", "إيداع", "الإيداعات", "ايداع", "المبلغ الدائن", "إيداعات"],
      balance: ["الرصيد", "رصيد", "الرصيد بعد العملية"],
    },
    opening: ["الرصيد الافتتاحي", "الرصيد السابق", "رصيد أول المدة", "رصيد بداية الفترة", "الرصيد الابتدائي"], closing: ["الرصيد الختامي", "رصيد آخر المدة", "الرصيد النهائي", "رصيد نهاية الفترة"],
    total: ["المبلغ المستحق", "الإجمالي المطلوب", "المجموع الكلي", "إجمالي المبلغ", "المبلغ المطلوب", "الإجمالي النهائي"], totalWeak: ["الإجمالي", "المجموع", "إجمالي"],
    subtotal: ["المجموع الفرعي", "الإجمالي قبل الضريبة", "المجموع قبل الضريبة", "المبلغ قبل الضريبة"], tax: ["ضريبة القيمة المضافة", "الضريبة", "ضريبة"], tip: ["إكرامية", "بقشيش", "رسوم الخدمة"],
    discount: ["خصم", "الخصم"], change: [], tender: ["نقدا", "نقداً", "بطاقة ائتمان", "بطاقة الائتمان", "بطاقة مدى"], taxIncluded: ["شامل", "متضمن", "شاملة"], invoice: ["فاتورة ضريبية"], due: ["تاريخ الاستحقاق"],
    inflow: ["راتب", "إيداع", "استرداد", "حوالة واردة", "تحويل وارد"], outflow: ["سحب نقدي", "رسوم", "عمولة", "حوالة صادرة", "تحويل صادر", "مشتريات"],
  },
  // ---- Hebrew
  he: {
    headers: {
      transactionDate: ["תאריך", "תאריך פעולה", "תאריך העסקה", "יום פעולה"], postingDate: ["תאריך ערך", "יום ערך", "תאריך חיוב"],
      description: ["תיאור", "תאור", "תיאור הפעולה", "פרטים", "הפעולה", "תיאור התנועה"], amount: ["סכום", "סכום הפעולה"], debit: ["חובה", "בחובה", "חיוב", "משיכה", "משיכות", "סכום חיוב"],
      credit: ["זכות", "בזכות", "זיכוי", "הפקדה", "הפקדות", "סכום זיכוי"], balance: ["יתרה", "יתרה בשקלים", "יתרה בש״ח", "יתרה בשח"],
    },
    opening: ["יתרת פתיחה", "יתרה קודמת", "יתרה פותחת", "יתרה מתחילת התקופה"], closing: ["יתרת סגירה", "יתרה סופית", "יתרה בסוף התקופה"],
    total: ["סה״כ לתשלום", "לתשלום", "סך הכל לתשלום", "סך לתשלום"], totalWeak: ["סה״כ", "סך הכל", "סהכ"],
    subtotal: ["סכום ביניים", "סה״כ לפני מע״מ", "לפני מע״מ", "סה״כ ללא מע״מ", "ללא מע״מ"], tax: ["מע״מ", "מעמ", "מס ערך מוסף"], tip: ["טיפ"], discount: ["הנחה"], change: ["עודף"],
    tender: ["מזומן", "כרטיס אשראי", "אשראי"], taxIncluded: ["כולל", "כולל מע״מ"], invoice: ["חשבונית מס"], due: ["תאריך לתשלום", "לתשלום עד", "מועד תשלום"],
    inflow: ["משכורת", "הפקדה", "זיכוי"], outflow: ["משיכה", "משיכת מזומן", "עמלה", "חיוב"],
  },
  // ---- gaps in languages the engine already covers
  nl: {
    headers: {
      transactionDate: ["datum", "transactiedatum", "boekdatum"], postingDate: ["valutadatum", "rentedatum", "boekingsdatum"], description: ["omschrijving", "naam omschrijving", "mededelingen", "naam / omschrijving"],
      amount: ["bedrag"], debit: ["debet", "afschrijving", "uitgaven", "afschrijvingen"], credit: ["credit", "bijschrijving", "inkomsten", "bijschrijvingen"], balance: ["saldo", "saldo na mutatie"],
    },
    opening: ["beginsaldo", "openingssaldo", "vorig saldo", "saldo vorig afschrift"], closing: ["eindsaldo", "nieuw saldo", "slotsaldo"],
    total: ["te betalen", "totaal te betalen", "totaalbedrag"], totalWeak: ["totaal"], subtotal: ["subtotaal", "totaal excl. btw", "excl. btw"], tax: ["btw", "b.t.w"], tip: ["fooi"], discount: ["korting"], change: ["wisselgeld"],
    tender: ["contant", "pinbetaling", "bankpas", "creditcard"], taxIncluded: ["incl", "inclusief", "waarvan"], invoice: ["factuur", "factuurnummer"], due: ["vervaldatum", "uiterlijk betalen"],
  },
  de: {
    headers: {
      transactionDate: ["buchung", "buchungsdatum", "belegdatum"], postingDate: ["wert", "wertstellung", "valutadatum"], description: ["buchungstext", "text", "umsatztext", "verwendungszweck"],
      amount: ["betrag", "umsatz", "betrag eur"], debit: ["soll", "belastung", "auszahlung", "ausgaben"], credit: ["haben", "gutschrift", "einzahlung", "einnahmen"], balance: ["saldo", "kontostand", "saldo nach buchung"],
    },
    opening: ["alter kontostand", "kontostand alt", "saldovortrag", "anfangsbestand", "kontostand zu beginn"], closing: ["neuer kontostand", "kontostand neu", "endbestand", "kontostand am ende"],
    total: ["zu zahlen", "zahlbetrag", "gesamtsumme", "summe brutto", "gesamtbetrag brutto"], totalWeak: [], subtotal: ["zwischensumme", "summe netto", "nettosumme", "gesamt netto"], tax: ["mwst", "mehrwertsteuer", "ust", "umsatzsteuer"],
    tip: ["trinkgeld"], discount: ["rabatt", "nachlass", "skonto"], change: ["rückgeld", "wechselgeld"], tender: ["barzahlung", "ec-karte", "girocard", "kartenzahlung"], taxIncluded: ["inkl", "enthalten", "davon"],
  },
  fr: {
    headers: {
      transactionDate: ["date", "date opération", "date de l'opération", "date comptable"], postingDate: ["date de valeur", "date valeur", "date de comptabilisation"], description: ["libellé", "détail", "détails", "opération", "nature de l'opération"],
      amount: ["montant", "montant eur"], debit: ["débit", "retrait", "retraits", "sorties", "montant débit"], credit: ["crédit", "dépôt", "dépôts", "entrées", "versement", "montant crédit"], balance: ["solde", "solde après opération"],
    },
    opening: ["solde au début", "solde début de période", "solde précédent", "ancien solde"], closing: ["solde fin de période", "solde en fin de période", "nouveau solde"],
    total: ["net à payer", "total ttc", "montant à payer", "total à payer"], totalWeak: [], subtotal: ["sous-total", "total ht", "montant ht", "hors taxes"], tax: ["tva", "t.v.a"], tip: ["pourboire"],
    discount: ["remise", "réduction", "rabais"], change: ["rendu", "monnaie", "rendu monnaie"], tender: ["espèces", "carte bancaire", "carte bleue"], taxIncluded: ["dont", "tva incluse", "ttc", "inclus"],
  },
  es: {
    headers: {
      transactionDate: ["fecha", "fecha contable", "fecha de operación", "fecha operación"], postingDate: ["fecha valor", "f valor", "fecha de valor"], description: ["concepto", "descripción", "movimiento", "detalle"],
      amount: ["importe", "monto", "importe eur"], debit: ["débito", "debito", "débitos", "retiro", "retiros", "cargo", "cargos", "egreso", "egresos", "salidas"], credit: ["crédito", "credito", "créditos", "ingreso", "ingresos", "depósito", "depósitos", "abono", "abonos", "entradas"],
      balance: ["saldo", "saldo disponible", "saldo tras movimiento"],
    },
    opening: ["saldo anterior", "saldo inicial", "saldo al inicio", "saldo apertura"], closing: ["saldo final", "nuevo saldo", "saldo al cierre", "saldo cierre"],
    total: ["total a pagar", "importe total", "total factura"], totalWeak: [], subtotal: ["subtotal", "base imponible", "importe neto", "total sin iva"], tax: ["iva", "i.v.a", "impuesto"], tip: ["propina"],
    discount: ["descuento", "rebaja"], change: ["cambio", "vuelto", "devuelto"], tender: ["efectivo", "tarjeta", "tarjeta de crédito", "tarjeta de débito"], taxIncluded: ["iva incluido", "incluido", "incluye"],
  },
  it: {
    headers: {
      transactionDate: ["data", "data operazione", "data contabile"], postingDate: ["data valuta", "valuta"], description: ["descrizione", "causale", "dettagli", "descrizione operazione"],
      amount: ["importo", "importo eur"], debit: ["dare", "addebiti", "addebito", "uscite", "uscita", "importo dare"], credit: ["avere", "accrediti", "accredito", "entrate", "entrata", "importo avere"], balance: ["saldo", "saldo contabile", "saldo dopo operazione"],
    },
    opening: ["saldo iniziale", "saldo precedente", "saldo contabile iniziale", "saldo apertura"], closing: ["saldo finale", "saldo contabile finale", "nuovo saldo"],
    total: ["totale da pagare", "totale complessivo", "importo da pagare"], totalWeak: [], subtotal: ["subtotale", "imponibile", "totale imponibile", "totale senza iva"], tax: ["iva", "i.v.a"], tip: ["mancia"],
    discount: ["sconto", "ribasso"], change: ["resto"], tender: ["contanti", "carta di credito", "carta di debito", "pagamento elettronico", "bancomat"], taxIncluded: ["iva inclusa", "di cui", "incluso", "inclusa"],
  },
  pt: {
    headers: {
      transactionDate: ["data", "data mov", "data do movimento", "data lançamento", "data de lançamento", "data operação"], postingDate: ["data valor", "data contabilística", "data contábil"], description: ["descrição", "descricao", "histórico", "historico", "lançamento", "movimento"],
      amount: ["valor", "montante", "valor eur"], debit: ["débito", "debito", "débitos", "saídas", "saidas", "retirada", "levantamento", "levantamentos"], credit: ["crédito", "credito", "créditos", "entradas", "depósito", "depósitos", "deposito"],
      balance: ["saldo", "saldo após movimento", "saldo contabilístico"],
    },
    opening: ["saldo inicial", "saldo anterior", "saldo do período anterior", "saldo no início"], closing: ["saldo final", "novo saldo", "saldo no fim", "saldo em fim de período"],
    total: ["total a pagar", "valor a pagar", "total geral", "montante a pagar"], totalWeak: [], subtotal: ["subtotal", "total sem iva", "base tributável", "base de incidência"], tax: ["iva", "i.v.a", "imposto"], tip: ["gorjeta"],
    discount: ["desconto", "abatimento"], change: ["troco", "troco devolvido"], tender: ["dinheiro", "numerário", "cartão de crédito", "cartão de débito", "multibanco"], taxIncluded: ["iva incluído", "incluído", "inclui", "incluso"],
  },
  en: {
    headers: {
      transactionDate: ["entry date", "date of entry", "processing date", "effective date", "date posted"], postingDate: ["value dt", "val date", "book date", "booked date"], description: ["narration", "transaction remarks", "remarks", "transaction particulars"],
      amount: ["amt", "txn amount"], debit: ["withdrawal amt", "withdrawal amount", "debit amt", "dr amount", "dr amt", "withdrawn", "payments out", "paid out amount", "money out amount"],
      credit: ["deposit amt", "deposit amount", "credit amt", "cr amount", "cr amt", "deposited", "payments in", "paid in amount", "money in amount"], balance: ["closing balance amt", "balance amt", "bal", "running bal"],
    },
    opening: ["opening bal", "beginning bal", "balance last statement", "previous statement balance", "balance from previous statement", "last statement balance", "balance at start"],
    closing: ["closing bal", "balance at end", "end of period balance", "statement closing balance"],
    total: ["total payable", "amount payable", "net payable", "payable amount", "total to be paid"], totalWeak: [], subtotal: ["sub total", "total before tax", "total excl. tax", "total ex. tax", "total ex. vat", "total excl. vat"], tax: ["service tax", "sst", "cgst", "sgst", "igst", "utgst"],
    tip: ["service charge"], discount: ["you save", "total savings"], change: [], tender: [], taxIncluded: ["tax included", "inclusive of", "of which", "incl. tax", "incl. vat", "incl. gst"], invoice: ["tax invoice"], due: ["payable by"],
  },
  zh: {
    headers: {
      transactionDate: ["记账日", "交易日期时间"], postingDate: ["记账时间", "記帳時間", "入账时间"], description: ["交易备注", "交易備註", "备注", "備註", "附言", "用途", "交易详情", "交易詳情"], amount: ["交易额", "交易額", "发生金额", "發生金額"],
      debit: ["付款金额", "付款金額", "支出额", "支出額", "转出", "轉出", "借方发生额", "借方發生額"], credit: ["收款金额", "收款金額", "收入额", "收入額", "转入", "轉入", "贷方发生额", "貸方發生額"], balance: ["账户余额", "帳戶餘額", "当前余额", "當前餘額", "可用余额", "可用餘額"],
    },
    opening: ["期初结余", "期初結餘", "上期結餘", "承前余额", "承前結餘", "承前餘額", "上月结余", "上月結餘", "上月余额", "上月餘額"], closing: ["期末结余", "期末結餘", "本期結餘", "期末金额"],
    total: ["应付金额", "應付金額", "实付金额", "實付金額", "应收金额", "應收金額", "应付总额", "應付總額"], totalWeak: [], subtotal: ["不含税合计", "不含稅合計", "未稅合計", "税前合计", "稅前合計"], tax: ["增值税额", "增值稅額"], tip: ["服务费", "服務費", "加收服务费"], discount: ["折让", "折讓", "满减", "滿減", "减免", "減免"], change: ["找零金额"], tender: [], taxIncluded: ["含稅", "含税价", "稅內", "税内"],
  },
};

// ------------------------------------------------------------------------------------------------ header roles

const HEADER_INDEX = new Map<string, MappedField>();
for (const language of Object.values(LANGUAGES)) {
  for (const [field, words] of Object.entries(language.headers ?? {}) as Array<[HeaderField, string[]]>) {
    for (const word of words) {
      const key = headerKey(word);
      if (key && !HEADER_INDEX.has(key)) HEADER_INDEX.set(key, field);
      // Thai and similar scripts put no reliable spaces between words: also known without any.
      const tight = key.replace(/\s+/g, "");
      if (THAI.test(word) && tight && !HEADER_INDEX.has(tight)) HEADER_INDEX.set(tight, field);
    }
  }
}

const TRAILING_CURRENCY = /\s(?:[a-z]{3}|kr|zl|kc|ft|rp|rm|lei|tl|[€$£¥₹฿₫₺₽₴])$/;

/**
 * The column role a header cell names in the languages added in H4. Whole-cell matches only, accents and case folded;
 * a trailing currency ("Beløb DKK") is allowed. Consulted after the shared table, never instead of it.
 */
export function supplementaryHeaderField(text: string): MappedField | null {
  const key = headerKey(text);
  if (!key) return null;
  const tight = key.replace(/\s+/g, "");
  const found = HEADER_INDEX.get(key) ?? (THAI.test(key) ? HEADER_INDEX.get(tight) : undefined);
  if (found) return found;
  const stripped = key.replace(TRAILING_CURRENCY, "");
  if (stripped !== key && stripped.length >= 2) return HEADER_INDEX.get(stripped) ?? null;
  return null;
}

// ------------------------------------------------------------------------------------------------ statement balance labels

const gather = (pick: (language: Language) => string[] | undefined): string[] => Object.values(LANGUAGES).flatMap((language) => pick(language) ?? []);

/** Labels of the opening and closing balance in the added languages; joined to the existing patterns in statement.ts. */
export const OPENING_EXTRA: RegExp = patternOf(gather((language) => language.opening));
export const CLOSING_EXTRA: RegExp = patternOf(gather((language) => language.closing));

// ------------------------------------------------------------------------------------------------ receipts

export type ExtraRole = "change" | "subtotal" | "tip" | "tax" | "discount" | "total" | "tender" | "total_weak";

export const RECEIPT_EXTRA: Record<ExtraRole, RegExp> = {
  change: patternOf(gather((language) => language.change)),
  subtotal: patternOf(gather((language) => language.subtotal)),
  tip: patternOf(gather((language) => language.tip)),
  tax: patternOf(gather((language) => language.tax)),
  discount: patternOf(gather((language) => language.discount)),
  total: patternOf(gather((language) => language.total)),
  tender: patternOf(gather((language) => language.tender)),
  total_weak: patternOf(gather((language) => language.totalWeak)),
};

/** "Total ..." followed by what is counted or taxed: not the amount to pay. */
export const NOT_TOTAL_EXTRA = new RegExp(`(?<![${LETTERS}])(?:totalt|total|summa|i alt|razem|celkem|összesen|σύνολο|итого|всього|разом|toplam|tổng|jumlah|ยอดรวม|المجموع|الإجمالي|סה״כ)\\s*(?:antall|antal|varer|varor|artikl\\w*|ilość|pozycji|položek|tétel|τεμάχια|позиций|товаров|позицій|adet|kalem|mục|barang|عدد|פריטים|moms|mva|alv|dph|áfa|ндс|пдв|kdv|ppn|ภาษี)(?![${LETTERS}])`, "i");

export const TAX_INCLUDED_EXTRA: RegExp = patternOf(gather((language) => language.taxIncluded));
export const INVOICE_EXTRA: RegExp = patternOf(gather((language) => language.invoice));
export const DUE_EXTRA: RegExp = patternOf(gather((language) => language.due));

const TOTAL_WORDS = ["totalt", "total", "i alt", "summa", "yhteensä", "razem", "celkem", "összesen", "σύνολο", "итого", "всего", "разом", "всього", "toplam", "tổng", "tổng cộng", "jumlah", "ยอดรวม", "รวม", "المجموع", "الإجمالي", "סה״כ", "sum"];
const INCLUSION_WORDS = ["inkl", "inklusive", "inkludert", "med", "ze", "z", "včetně", "cu", "beleértve", "με", "включая", "вкл", "включно", "dahil", "bao gồm", "termasuk", "รวม", "شامل", "כולל", "sis", "sisältää"];
const TAX_WORDS = ["mva", "moms", "alv", "ptu", "dph", "tva", "áfa", "afa", "φ.π.α", "ндс", "пдв", "kdv", "ppn", "gst", "vat", "ภาษีมูลค่าเพิ่ม", "מע״מ", "ضريبة"];
const INCLUSIVE_TOTAL = new RegExp(`(?:${termsSource(TOTAL_WORDS)})\\s*[:.(]?\\s*(?:${termsSource(INCLUSION_WORDS)})\\.?\\s*(?:${termsSource(TAX_WORDS)})`, "i");

/** "Totalt inkl. moms", "Razem z VAT": the total, even though a tax word is in the label. */
export const isTotalIncludingTax = (text: string): boolean => INCLUSIVE_TOTAL.test(text);

// ------------------------------------------------------------------------------------------------ safety lexicon

/** Direction words and known terms for safety/lexicon.ts, in that file's own `\b(...)\b` syntax. */
export const INFLOW_PARTS: string[] = Object.values(LANGUAGES).flatMap((language) => lexiconPart(language.inflow ?? []));
export const OUTFLOW_PARTS: string[] = Object.values(LANGUAGES).flatMap((language) => lexiconPart(language.outflow ?? []));

const knownTerms = (): string[] => {
  const words: string[] = [];
  for (const language of Object.values(LANGUAGES)) {
    for (const list of Object.values(language.headers ?? {})) words.push(...list);
    words.push(...(language.opening ?? []), ...(language.closing ?? []), ...(language.total ?? []), ...(language.totalWeak ?? []), ...(language.subtotal ?? []), ...(language.tax ?? []));
  }
  return [...new Set(words.filter((word) => (foldWord(word).length >= 3 || THAI.test(word)) && !["sold", "sum"].includes(foldWord(word))))];
};
export const KNOWN_PARTS: string[] = lexiconPart(knownTerms());

// ------------------------------------------------------------------------------------------------ omitted on purpose

/**
 * Words that look like they belong above and were left out, with the reason. Tests assert that none of them resolves
 * to a role. Nothing reads this table at run time.
 */
export const OMITTED: ReadonlyArray<{ word: string; scope: "header" | "outflow" | "inflow" | "receipt"; why: string }> = [
  { word: "balance b/f", scope: "header", why: "an existing test (H3.4) pins that b/f and c/f labels are not read as labels: the ends are then found by position and arithmetic" },
  { word: "no", scope: "header", why: "Vietnamese 'nợ' (debit) folds onto the English 'No.' of a row-number column" },
  { word: "co", scope: "header", why: "Vietnamese 'có' (credit) folds onto the unrelated word; only 'ghi có' is listed" },
  { word: "ma", scope: "header", why: "Polish 'Ma' (credit) is an ordinary word; only 'uznania' and 'wpłaty' are listed" },
  { word: "dal", scope: "header", why: "Czech 'Dal' (credit) is an ordinary word" },
  { word: "af", scope: "header", why: "Dutch 'Af/Bij' columns are a direction marker, not an amount column" },
  { word: "inn", scope: "header", why: "bare Norwegian 'inn' / 'ut' are not column headers on their own" },
  { word: "dr", scope: "header", why: "a bare Dr/Cr cell is as often a direction marker as a column" },
  { word: "betaling", scope: "outflow", why: "a payment is money in on a card statement" },
  { word: "платеж", scope: "outflow", why: "a payment is money in on a card statement" },
  { word: "оплата", scope: "outflow", why: "a payment is money in on a card statement" },
  { word: "płatność", scope: "outflow", why: "a payment is money in on a card statement" },
  { word: "ödeme", scope: "outflow", why: "a payment is money in on a card statement" },
  { word: "wypłata", scope: "outflow", why: "also a salary payout (money in); only 'wypłata z bankomatu' is listed" },
  { word: "überweisung", scope: "outflow", why: "a bare transfer is neither in nor out" },
  { word: "перевод", scope: "outflow", why: "a bare transfer is neither in nor out; only 'перевод на' and 'входящий перевод' are listed" },
  { word: "renter", scope: "inflow", why: "interest can be earned or charged" },
  { word: "возврат", scope: "inflow", why: "'возврат кредита' is a loan repayment (money out); only 'возврат средств' and 'возврат покупки' are listed" },
  { word: "återbetalning", scope: "inflow", why: "refund or loan repayment" },
  { word: "rambursare", scope: "inflow", why: "refund or loan repayment" },
  { word: "fizetés", scope: "inflow", why: "means both salary and payment" },
  { word: "befizetés", scope: "inflow", why: "deposit or a bill paid" },
  { word: "ücret", scope: "outflow", why: "means both fee and wage" },
  { word: "rest", scope: "receipt", why: "Romanian change, but also German 'Rest' (remainder) and English 'rest'" },
  { word: "الباقي", scope: "receipt", why: "Arabic 'remainder' is change on one receipt and the amount still owed on another" },
  { word: "карта", scope: "receipt", why: "also a loyalty card or a map; only 'картой' and 'банковская карта' are listed" },
  { word: "kort", scope: "receipt", why: "Scandinavian 'kort' is also the word 'short' in item names" },
  { word: "kart", scope: "receipt", why: "bare Turkish 'kart' is also a loyalty card" },
  { word: "hóa đơn", scope: "receipt", why: "means invoice and receipt; only the VAT invoice forms are listed" },
  { word: "számla", scope: "receipt", why: "Hungarian invoice and also 'account'" },
  { word: "счет", scope: "receipt", why: "Russian invoice and also 'account'" },
];
