// H4: international semantics. For every added language, a small hand-built statement page whose column roles can only
// come from the header words (the arithmetic is the same everywhere), receipt labels, and the words left out on purpose.
// The vocabulary was written without a native reader: these tests pin what it is meant to do, they do not validate it.
import type { OcrLine, OcrPage, OcrResult } from "../../src/universal/ocr";
import { analyzeFinancialDocument } from "../../src/docintel";
import { roleOf } from "../../src/docintel/receipt";
import { assessFinancialDocument } from "../../src/docintel/safety";
import { INFLOW, OUTFLOW, VALIDATED_SCRIPT } from "../../src/docintel/safety/lexicon";
import { OMITTED, supplementaryHeaderField } from "../../src/docintel/terms";
import { fieldForHeader } from "../../src/universal/mapping";

const TODAY = "2026-12-08";
const CHAR = 6;

interface Cell { text: string; x?: number; right?: number }
const text = (value: string, x: number): Cell => ({ text: value, x });
const amount = (value: string, right: number): Cell => ({ text: value, right });

function line(cell: Cell, y: number): OcrLine {
  const width = Math.max(8, [...cell.text].length * CHAR);
  const x = cell.right !== undefined ? cell.right - width : cell.x ?? 20;
  return { text: cell.text, x, y, width, height: 12, confidence: 0.95, words: cell.text.split(/\s+/).filter(Boolean).map((word, index) => ({ text: word, x: x + index * (word.length + 1) * CHAR, y, width: word.length * CHAR, height: 12, confidence: 0.95 })) };
}

const page = (rows: Cell[][]): OcrPage => ({ page: 1, width: 600, height: 800, rotation: 0, lines: rows.flatMap((cells, row) => cells.map((cell) => line(cell, 60 + row * 22))) });
const ocr = (pages: OcrPage[]): OcrResult => ({ engine: { id: "synthetic", version: "0" }, languages: ["en-US"], pages, errors: [], unsupported: [] });
const analyze = (rows: Cell[][]) => analyzeFinancialDocument(ocr([page(rows)]), { today: TODAY, deviceCurrency: "USD" });

type Format = (minor: number) => string;
const group = (digits: string, mark: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, mark);
const money = (thousands: string, decimal: string): Format => (minor) => `${group(String(Math.floor(minor / 100)), thousands)}${decimal}${String(minor % 100).padStart(2, "0")}`;
const FORMATS: Record<string, Format> = { dotComma: money(".", ","), spaceComma: money(" ", ","), commaDot: money(",", ".") };

/** Opening 1,000.00; out 12.50, out 40.00, in 500.00, out 700.00; closing 747.50. */
const MOVES = [-1250, -4000, 50000, -70000];
const DATES = ["2026-03-02", "2026-03-05", "2026-03-09", "2026-03-12"];

interface StatementCase {
  language: string;
  format: keyof typeof FORMATS;
  header: [date: string, description: string, debit: string, credit: string, balance: string];
  opening: string;
  closing: string;
  /** Four descriptions: out, out, in, out. */
  rows: [string, string, string, string];
  /** Right-to-left layout: the date is the rightmost column and the balance the leftmost. */
  rtl?: boolean;
}

const STATEMENTS: StatementCase[] = [
  { language: "nb", format: "spaceComma", header: ["Dato", "Forklaring", "Ut fra konto", "Inn på konto", "Saldo"], opening: "Inngående saldo", closing: "Utgående saldo", rows: ["Kortkjøp Kiwi Storo", "Rema 1000 Grefsen", "Lønn Nordlys AS", "Husleie mars"] },
  { language: "sv", format: "spaceComma", header: ["Datum", "Text", "Uttag", "Insättning", "Saldo"], opening: "Ingående saldo", closing: "Utgående saldo", rows: ["Kortköp ICA Maxi", "Coop Konsum Solna", "Lön Nordljus AB", "Hyra mars"] },
  { language: "da", format: "dotComma", header: ["Dato", "Tekst", "Hævet", "Indsat", "Saldo"], opening: "Primo saldo", closing: "Ultimo saldo", rows: ["Kortkøb Netto Vanløse", "Føtex Frederiksberg", "Løn Nordlys A/S", "Husleje marts"] },
  { language: "fi", format: "spaceComma", header: ["Päivämäärä", "Selitys", "Veloitus", "Hyvitys", "Saldo"], opening: "Alkusaldo", closing: "Loppusaldo", rows: ["Korttiosto K-Market", "Lidl Kallio", "Palkka Pohjola Oy", "Vuokra maaliskuu"] },
  { language: "pl", format: "spaceComma", header: ["Data operacji", "Opis operacji", "Obciążenia", "Uznania", "Saldo po operacji"], opening: "Saldo początkowe", closing: "Saldo końcowe", rows: ["Płatność kartą Biedronka", "Żabka Mokotów", "Wynagrodzenie Północ sp. z o.o.", "Czynsz marzec"] },
  { language: "cs", format: "spaceComma", header: ["Datum", "Popis transakce", "Výdaje", "Příjmy", "Zůstatek"], opening: "Počáteční zůstatek", closing: "Konečný zůstatek", rows: ["Platba kartou Albert", "Billa Vinohrady", "Mzda Sever s.r.o.", "Nájem březen"] },
  { language: "ro", format: "dotComma", header: ["Data", "Descriere", "Retrageri", "Depuneri", "Sold"], opening: "Sold inițial", closing: "Sold final", rows: ["Plata POS Mega Image", "Lidl Pipera", "Salariu Nord SRL", "Chirie martie"] },
  { language: "hu", format: "spaceComma", header: ["Dátum", "Közlemény", "Terhelés", "Jóváírás", "Egyenleg"], opening: "Nyitó egyenleg", closing: "Záró egyenleg", rows: ["Kártyavásárlás Spar", "Tesco Újpest", "Bér Észak Kft", "Lakbér március"] },
  { language: "el", format: "dotComma", header: ["Ημερομηνία", "Περιγραφή", "Χρέωση", "Πίστωση", "Υπόλοιπο"], opening: "Αρχικό υπόλοιπο", closing: "Τελικό υπόλοιπο", rows: ["Αγορά με κάρτα Σκλαβενίτης", "Μασούτης Γλυφάδα", "Μισθοδοσία Βορράς ΑΕ", "Ενοίκιο Μαρτίου"] },
  { language: "ru", format: "spaceComma", header: ["Дата операции", "Описание операции", "Списание", "Поступление", "Остаток"], opening: "Входящий остаток", closing: "Исходящий остаток", rows: ["Покупка Пятёрочка", "Магнит Коломенская", "Зарплата ООО Север", "Аренда март"] },
  { language: "uk", format: "spaceComma", header: ["Дата операції", "Опис операції", "Списання", "Надходження", "Залишок"], opening: "Вхідний залишок", closing: "Вихідний залишок", rows: ["Покупка Сільпо", "АТБ Оболонь", "Зарплата ТОВ Північ", "Оренда березень"] },
  { language: "tr", format: "dotComma", header: ["İşlem Tarihi", "Açıklama", "Borç", "Alacak", "Bakiye"], opening: "Devreden Bakiye", closing: "Kapanış Bakiyesi", rows: ["Alışveriş Migros", "BİM Kadıköy", "Maaş Kuzey AŞ", "Kira Mart"] },
  { language: "th", format: "commaDot", header: ["วันที่", "รายการ", "ถอน", "ฝาก", "ยอดคงเหลือ"], opening: "ยอดยกมา", closing: "ยอดคงเหลือสิ้นงวด", rows: ["ถอนเงิน ATM สีลม", "ซื้อสินค้า Tops", "เงินเดือน บริษัทเหนือ", "ค่าเช่า มีนาคม"] },
  { language: "vi", format: "dotComma", header: ["Ngày giao dịch", "Nội dung", "Ghi nợ", "Ghi có", "Số dư"], opening: "Số dư đầu kỳ", closing: "Số dư cuối kỳ", rows: ["Rút tiền ATM Quận 1", "Winmart Thủ Đức", "Lương Công ty Bắc", "Tiền thuê nhà tháng 3"] },
  { language: "id", format: "dotComma", header: ["Tanggal", "Keterangan", "Debet", "Kredit", "Saldo"], opening: "Saldo Awal", closing: "Saldo Akhir", rows: ["Pembelian Indomaret", "Alfamart Kemang", "Gaji PT Utara", "Sewa bulan Maret"] },
  { language: "hi", format: "commaDot", header: ["दिनांक", "विवरण", "निकासी", "जमा", "शेष"], opening: "प्रारंभिक शेष", closing: "अंतिम शेष", rows: ["एटीएम निकासी दिल्ली", "बिग बाज़ार रोहिणी", "वेतन उत्तर लिमिटेड", "किराया मार्च"] },
  { language: "ar", format: "commaDot", rtl: true, header: ["التاريخ", "البيان", "مدين", "دائن", "الرصيد"], opening: "الرصيد الافتتاحي", closing: "الرصيد الختامي", rows: ["سحب نقدي الرياض", "بنده العليا", "راتب شركة الشمال", "إيجار مارس"] },
  { language: "he", format: "commaDot", rtl: true, header: ["תאריך", "תיאור", "חובה", "זכות", "יתרה"], opening: "יתרת פתיחה", closing: "יתרת סגירה", rows: ["משיכת מזומן תל אביב", "שופרסל דיל", "משכורת חברת הצפון", "שכר דירה מרץ"] },
];

/** Left to right: date, description, debit, credit, balance (right edges 340, 420, 520). Right to left: the mirror image. */
function layout(spec: StatementCase): Cell[][] {
  const format = FORMATS[spec.format];
  const rtl = spec.rtl === true;
  const [dateX, descriptionX, debitRight, creditRight, balanceRight] = rtl ? [500, 260, 250, 170, 90] : [20, 100, 340, 420, 520];
  const row = (date: string, description: string, debit: number | null, credit: number | null, balance: number): Cell[] => [
    text(date, dateX), text(description, descriptionX), ...(debit !== null ? [amount(format(debit), debitRight)] : []), ...(credit !== null ? [amount(format(credit), creditRight)] : []), amount(format(balance), balanceRight),
  ];
  const [date, description, debit, credit, balance] = spec.header;
  const rows: Cell[][] = [[text("Currency: USD", 20)], [text(date, dateX), text(description, descriptionX), amount(debit, debitRight), amount(credit, creditRight), amount(balance, balanceRight)]];
  rows.push([text(spec.opening, descriptionX), amount(format(100000), balanceRight)]);
  let running = 100000;
  MOVES.forEach((move, index) => {
    running += move;
    rows.push(row(DATES[index], spec.rows[index], move < 0 ? -move : null, move > 0 ? move : null, running));
  });
  rows.push([text(spec.closing, descriptionX), amount(format(running), balanceRight)]);
  return rows;
}

describe("H4 statements: column roles and balance labels come from the header words", () => {
  for (const spec of STATEMENTS) {
    test(`${spec.language}: header found, debit/credit columns named, signs and ends read`, () => {
      const document = analyze(layout(spec));
      const statement = document.statement;
      expect(statement, "a statement table").not.toBeNull();
      expect(document.docType).toBe("bank_statement");
      expect(statement!.header).toBe("found");
      expect(statement!.sign).toBe("debit_credit_columns");
      expect(statement!.transactions.map((record) => record.amount.value)).toEqual(MOVES);
      expect(statement!.transactions.map((record) => record.date.value)).toEqual(DATES);
      // The columns were named by their headers, not guessed from content.
      const named = statement!.columns.filter((column) => column.evidence.some((item) => item.kind === "header")).map((column) => column.role).sort();
      expect(named).toEqual(["balance", "credit", "debit"]);
      expect(statement!.opening.value).toBe(100000);
      expect(statement!.closing.value).toBe(74750);
      expect(document.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(true);
    });
  }

  test("header words resolve to the intended role in every language, and the shared table keeps its own answers", () => {
    for (const spec of STATEMENTS) {
      const [, , debit, credit] = spec.header;
      const field = (word: string) => fieldForHeader(word) ?? supplementaryHeaderField(word);
      expect(field(debit), `${spec.language} debit "${debit}"`).toBe("debit");
      expect(field(credit), `${spec.language} credit "${credit}"`).toBe("credit");
    }
    // The shared table's exact answers are never overridden.
    expect(fieldForHeader("Debit") ?? supplementaryHeaderField("Debit")).toBe("debit");
    expect(fieldForHeader("Soll") ?? supplementaryHeaderField("Soll")).toBe("debit");
    // A near miss in the shared table's tolerant matching must not win over an exact supplementary word.
    expect(supplementaryHeaderField("Sold")).toBe("balance");
    expect(supplementaryHeaderField("Beløb (DKK)")).toBe("amount");
    expect(supplementaryHeaderField("ΧΡΕΩΣΗ")).toBe("debit");
    expect(supplementaryHeaderField("İŞLEM TARİHİ")).toBe("transactionDate");
    expect(supplementaryHeaderField("วัน ที่")).toBe("transactionDate");
    expect(supplementaryHeaderField("Số du")).toBe("balance");
  });
});

describe("H4 statements: a script with vocabulary but no checked reading is read, and nothing in it is verified", () => {
  const SCRIPTS: Array<[script: string, languages: string[]]> = [["Cyrillic", ["ru", "uk"]], ["Greek", ["el"]], ["Thai", ["th"]], ["Devanagari", ["hi"]], ["Arabic", ["ar"]], ["Hebrew", ["he"]]];
  for (const [script, languages] of SCRIPTS) {
    test(`${script}: transactions are found, the script stays unvalidated, no row is verified`, () => {
      // The vocabulary in terms.ts was not checked by a native reader; the safety layer keeps its script gate.
      expect(VALIDATED_SCRIPT.test(sample(script))).toBe(false);
      for (const language of languages) {
        const spec = STATEMENTS.find((item) => item.language === language)!;
        const document = analyze(layout(spec));
        const assessment = assessFinancialDocument(document, { today: TODAY });
        expect(document.statement?.transactions.length ?? 0).toBeGreaterThan(0);
        expect(assessment.distribution.map((flag) => flag.code)).toContain("script_not_validated");
        expect(assessment.transactions.some((item) => item.decision === "verified_candidate")).toBe(false);
      }
    });
  }
});

function sample(script: string): string {
  return { Cyrillic: "Д", Greek: "Α", Thai: "ก", Devanagari: "द", Arabic: "ب", Hebrew: "א" }[script] ?? "";
}

describe("H4 statements: stays cautious", () => {
  /** Every verified row must carry the amount the page really has; returns which rows were verified. */
  const verifiedRows = (spec: StatementCase, edit: (rows: Cell[][]) => void = () => undefined): boolean[] => {
    const rows = layout(spec);
    edit(rows);
    const document = analyze(rows);
    const assessment = assessFinancialDocument(document, { today: TODAY });
    return assessment.transactions.map((item, index) => {
      const verified = item.decision === "verified_candidate";
      if (verified) expect(document.statement!.transactions[index].amount.value, `${spec.language} row ${index}`).toBe(MOVES[index]);
      return verified;
    });
  };
  const ENGLISH: StatementCase = { language: "en", format: "commaDot", header: ["Date", "Description", "Debit", "Credit", "Balance"], opening: "Opening balance", closing: "Closing balance", rows: ["Card purchase Tesco", "Aldi", "Salary North Ltd", "Rent March"] };

  test("a misread amount is never verified, in any language (the third transaction's credit is off by one cent)", () => {
    const damage = (rows: Cell[][]) => { rows[5] = rows[5].map((cell, index) => (index === 2 ? { ...cell, text: cell.text.replace(/0(?=\D*$)/, "1") } : cell)); };
    for (const spec of [ENGLISH, ...STATEMENTS]) expect(verifiedRows(spec, damage)[2], spec.language).toBe(false);
  });

  test("swapped debit and credit words never verify a wrong sign", () => {
    for (const spec of [ENGLISH, ...STATEMENTS]) {
      const swapped: StatementCase = { ...spec, header: [spec.header[0], spec.header[1], spec.header[3], spec.header[2], spec.header[4]] };
      verifiedRows(swapped);
    }
  });
});

describe("H4 receipt labels", () => {
  const RECEIPTS: Array<[language: string, labels: Array<[label: string, role: string | null]>]> = [
    ["nb", [["Å betale 250,00", "total"], ["Sum eks. mva 200,00", "subtotal"], ["MVA 25% 50,00", "tax"], ["Driks 20,00", "tip"], ["Rabatt 10,00", "discount"], ["Vekslepenger 5,00", "change"], ["Kontant 300,00", "tender"], ["Totalt inkl. mva 250,00", "total"]]],
    ["sv", [["Att betala 250,00", "total"], ["Summa exkl. moms 200,00", "subtotal"], ["Moms 25% 50,00", "tax"], ["Dricks 20,00", "tip"], ["Rabatt 10,00", "discount"], ["Växel 5,00", "change"], ["Kontant 300,00", "tender"], ["Totalt inkl. moms 250,00", "total"]]],
    ["da", [["At betale 250,00", "total"], ["I alt ekskl. moms 200,00", "subtotal"], ["Moms 25% 50,00", "tax"], ["Drikkepenge 20,00", "tip"], ["Rabat 10,00", "discount"], ["Byttepenge 5,00", "change"], ["Dankort 250,00", "tender"]]],
    ["fi", [["Maksettava 250,00", "total"], ["Veroton hinta 200,00", "subtotal"], ["ALV 24% 48,00", "tax"], ["Tippi 20,00", "tip"], ["Alennus 10,00", "discount"], ["Vaihtoraha 5,00", "change"], ["Käteinen 300,00", "tender"]]],
    ["pl", [["Do zapłaty 250,00", "total"], ["Wartość netto 200,00", "subtotal"], ["PTU A 23% 46,00", "tax"], ["Napiwek 20,00", "tip"], ["Rabat 10,00", "discount"], ["Reszta 5,00", "change"], ["Gotówka 300,00", "tender"], ["Razem z VAT 250,00", "total"]]],
    ["cs", [["K úhradě 250,00", "total"], ["Základ daně 200,00", "subtotal"], ["DPH 21% 42,00", "tax"], ["Spropitné 20,00", "tip"], ["Sleva 10,00", "discount"], ["Vráceno 5,00", "change"], ["Hotovost 300,00", "tender"]]],
    ["ro", [["Total de plată 250,00", "total"], ["Total fără TVA 200,00", "subtotal"], ["TVA 19% 38,00", "tax"], ["Bacșiș 20,00", "tip"], ["Reducere 10,00", "discount"], ["Numerar 300,00", "tender"]]],
    ["hu", [["Fizetendő 250,00", "total"], ["Nettó összeg 200,00", "subtotal"], ["ÁFA 27% 54,00", "tax"], ["Borravaló 20,00", "tip"], ["Kedvezmény 10,00", "discount"], ["Visszajáró 5,00", "change"], ["Készpénz 300,00", "tender"]]],
    ["el", [["Πληρωτέο 250,00", "total"], ["Καθαρή αξία 200,00", "subtotal"], ["ΦΠΑ 24% 48,00", "tax"], ["Φ.Π.Α. 24% 48,00", "tax"], ["Φιλοδώρημα 20,00", "tip"], ["Έκπτωση 10,00", "discount"], ["Ρέστα 5,00", "change"], ["Μετρητά 300,00", "tender"]]],
    ["ru", [["К оплате 250,00", "total"], ["Сумма без НДС 200,00", "subtotal"], ["НДС 20% 40,00", "tax"], ["Чаевые 20,00", "tip"], ["Скидка 10,00", "discount"], ["Сдача 5,00", "change"], ["Наличные 300,00", "tender"], ["Итого 250,00", "total_weak"]]],
    ["uk", [["До сплати 250,00", "total"], ["Сума без ПДВ 200,00", "subtotal"], ["ПДВ 20% 40,00", "tax"], ["Чайові 20,00", "tip"], ["Знижка 10,00", "discount"], ["Решта 5,00", "change"], ["Готівка 300,00", "tender"]]],
    ["tr", [["Ödenecek Tutar 250,00", "total"], ["Ara Toplam 200,00", "subtotal"], ["TOPKDV 50,00", "tax"], ["KDV %20 50,00", "tax"], ["Bahşiş 20,00", "tip"], ["İndirim 10,00", "discount"], ["Para Üstü 5,00", "change"], ["Nakit 300,00", "tender"]]],
    ["th", [["รวมทั้งสิ้น 250.00", "total"], ["ราคาก่อนภาษี 233.64", "subtotal"], ["ภาษีมูลค่าเพิ่ม 7% 16.36", "tax"], ["ทิป 20.00", "tip"], ["ส่วนลด 10.00", "discount"], ["เงินทอน 5.00", "change"], ["เงินสด 300.00", "tender"]]],
    ["vi", [["Tổng thanh toán 250.000", "total"], ["Tạm tính 231.000", "subtotal"], ["Thuế GTGT 8% 19.000", "tax"], ["Tiền boa 20.000", "tip"], ["Giảm giá 10.000", "discount"], ["Tiền thừa 5.000", "change"], ["Tiền mặt 300.000", "tender"]]],
    ["id", [["Total Bayar 250.000", "total"], ["Jumlah sebelum pajak 225.000", "subtotal"], ["PPN 11% 25.000", "tax"], ["Biaya layanan 20.000", "tip"], ["Diskon 10.000", "discount"], ["Kembalian 5.000", "change"], ["Tunai 300.000", "tender"]]],
    ["hi", [["कुल देय 250.00", "total"], ["उप योग 212.00", "subtotal"], ["जीएसटी 18% 38.00", "tax"], ["टिप 20.00", "tip"], ["छूट 10.00", "discount"], ["छुट्टे पैसे 5.00", "change"], ["नकद 300.00", "tender"]]],
    ["ar", [["المبلغ المستحق 250.00", "total"], ["المجموع الفرعي 217.39", "subtotal"], ["ضريبة القيمة المضافة 15% 32.61", "tax"], ["إكرامية 20.00", "tip"], ["خصم 10.00", "discount"], ["نقدا 300.00", "tender"]]],
    ["he", [["סה״כ לתשלום 250.00", "total"], ["סכום ביניים 213.68", "subtotal"], ["מע״מ 17% 36.32", "tax"], ["טיפ 20.00", "tip"], ["הנחה 10.00", "discount"], ["עודף 5.00", "change"], ["מזומן 300.00", "tender"], ["סה\"כ לתשלום 250.00", "total"]]],
  ];
  for (const [language, labels] of RECEIPTS) {
    test(`${language}: labels name their role`, () => {
      for (const [label, role] of labels) expect(roleOf(label), `${language}: ${label}`).toBe(role);
    });
  }

  test("a count or a tax line is never the total", () => {
    expect(roleOf("Totalt antall varer 4")).not.toBe("total");
    expect(roleOf("Totalt antall varer 4")).not.toBe("total_weak");
    expect(roleOf("Moms totalt 50,00")).toBe("tax");
    expect(roleOf("Razem netto 200,00")).toBe("subtotal");
    expect(roleOf("Toplam adet 4")).not.toBe("total_weak");
    expect(roleOf("Jumlah barang 4")).not.toBe("total_weak");
  });

  test("labels that existed before keep their roles", () => {
    expect(roleOf("Total 12.00")).toBe("total_weak");
    expect(roleOf("Total due 12.00")).toBe("total");
    expect(roleOf("Subtotal 10.00")).toBe("subtotal");
    expect(roleOf("VAT 2.00")).toBe("tax");
    expect(roleOf("Rückgeld 1.00")).toBe("change");
    expect(roleOf("小计 10.00")).toBe("subtotal");
  });
});

describe("H4 direction words", () => {
  test("clear salary, deposit and withdrawal wording says which way money moved", () => {
    const inflow = ["Lønn Nordlys AS", "Lön Nordljus AB", "Palkka Pohjola Oy", "Wynagrodzenie za marzec", "Mzda za březen", "Salariu martie", "Зарплата за март", "Μισθοδοσία Μαρτίου", "Maaş Mart", "เงินเดือน มีนาคม", "Gaji PT Utara", "वेतन मार्च", "راتب مارس", "משכורת מרץ", "Lương tháng 3", "Kontant innskudd"];
    const outflow = ["Kortkjøp Kiwi", "Kortköp ICA", "Kortkøb Netto", "Korttiosto Lidl", "Płatność kartą Żabka", "Platba kartou Albert", "Retragere numerar", "Снятие наличных", "Ανάληψη ΑΤΜ", "Para çekme ATM", "ถอนเงิน ATM", "Penarikan tunai", "एटीएम निकासी", "سحب نقدي", "משיכת מזומן", "Rút tiền ATM"];
    for (const description of inflow) expect(INFLOW.test(description) && !OUTFLOW.test(description), description).toBe(true);
    for (const description of outflow) expect(OUTFLOW.test(description) && !INFLOW.test(description), description).toBe(true);
  });

  test("ambiguous words say nothing", () => {
    for (const description of ["Betaling faktura 123", "Оплата услуг", "Płatność BLIK", "Ödeme", "Wypłata premii", "Fizetés", "Renter", "Возврат кредита", "Återbetalning", "Rambursare credit", "Overføring", "Перевод", "Ücret"]) {
      expect(INFLOW.test(description) || OUTFLOW.test(description), description).toBe(false);
    }
  });
});

describe("H4 words left out on purpose", () => {
  test("none of the omitted header words names a column", () => {
    for (const item of OMITTED.filter((entry) => entry.scope === "header")) expect(fieldForHeader(item.word) ?? supplementaryHeaderField(item.word), item.word).toBeNull();
  });

  test("none of the omitted receipt words names a role on its own", () => {
    for (const item of OMITTED.filter((entry) => entry.scope === "receipt")) expect(roleOf(item.word), item.word).toBeNull();
  });

  test("none of the omitted direction words is a direction on its own", () => {
    for (const item of OMITTED.filter((entry) => entry.scope === "outflow" || entry.scope === "inflow")) expect(INFLOW.test(item.word) || OUTFLOW.test(item.word), item.word).toBe(false);
  });
});
