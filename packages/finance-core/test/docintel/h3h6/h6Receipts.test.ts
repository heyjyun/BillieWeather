// H6: the structure of a sale document found by arithmetic, and the receipt date.
import { findSaleStructure } from "../../../src/docintel/receiptStructure";
import type { FinancialDocument } from "../../../src/docintel";
import { analyze, assess, codes, ocr, tablePage, text, amount, type Cell } from "./helpers";

const EDGE = 400;
const line = (label: string, value: string): Cell[] => [text(label, 30), amount(value, EDGE)];
const structureOf = (document: FinancialDocument) => findSaleStructure(document.pages.flatMap((page) => page.rows), { decimal: document.decimal, exponent: document.exponent });
const run = (rows: Cell[][], deviceCurrency: string) => analyze(ocr([tablePage(rows)]), { deviceCurrency });

describe("H6.9 a receipt in a language the labels do not know", () => {
  const polish = (): Cell[][] => [
    [text("SKLEP ABC", 30)], [text("PARAGON FISKALNY", 30)], [text("2026-09-04", 30)],
    line("Chleb", "45,90"), line("Mleko", "62,32"), line("Ser", "83,50"),
    line("DO ZAPŁATY", "191,72"), line("w tym VAT 23%", "35,85"),
    line("Karta", "94,00"), line("Gotówka", "100,00"), line("Reszta", "2,28"),
  ];

  test("findSaleStructure names items, included tax, tenders and change by their arithmetic", () => {
    const structure = structureOf(run(polish(), "PLN"))!;
    expect(structure).not.toBeNull();
    expect(structure.items.map((item) => item.minor)).toEqual([4590, 6232, 8350]);
    expect(structure.itemsSum.minor).toBe(19172);
    expect(structure.total.minor).toBe(19172);
    expect(structure.includedTaxes.map((item) => item.minor)).toEqual([3585]);
    expect(structure.includedTaxes[0].rate).toBe(23);
    expect(structure.tenders.map((item) => item.minor)).toEqual([9400, 10000]);
    expect(structure.change?.minor).toBe(228);
    expect(structure.unexplained).toEqual([]);
    expect(structure.unreadBelow).toBe(0);
    expect(structure.complete).toBe(true);
    expect(structure.identities).toEqual(expect.arrayContaining(["items=sum", "included_tax=rate", "tenders-change=payable"]));
  });

  test("analyzeFinancialDocument gives a receipt with the proven total 191,72, what was handed over and the change", () => {
    const document = run(polish(), "PLN");
    expect(document.docType).toBe("receipt");
    expect(document.receipt!.total.value).toBe(19172);
    expect(document.receipt!.total.status).toBe("proven");
    expect(document.receipt!.tendered?.value).toBe(19400);
    expect(document.receipt!.change?.value).toBe(228);
    expect([10000, 19400, 9400]).not.toContain(document.receipt!.total.value);
    expect(document.receipt!.date.value).toBe("2026-09-04");
  });

  test("stays cautious: when the payments do not match the figures, the structure is not complete", () => {
    // 94,00 + 100,00 = 194,00 and a change of 2,29 leaves 191,71, which is not the payable figure.
    const rows = polish().map((row) => (row[0].text === "Reszta" ? line("Reszta", "2,29") : row));
    const structure = structureOf(run(rows, "PLN"));
    expect(structure === null || structure.complete === false).toBe(true);
    if (structure) expect(structure.change).toBeNull();
  });
});

describe("H6.10 an advance payment deducted from an invoice", () => {
  const invoice = (): Cell[][] => [
    [text("Rechnung Nr 12", 30)], [text("Datum 2026-09-04", 30)],
    line("Beratung", "100,00"), line("Material", "200,00"),
    line("Nettosumme", "300,00"), line("zzgl. MwSt 19%", "57,00"), line("Bruttobetrag", "357,00"),
    line("Anzahlung", "-100,00"), line("Noch zu zahlen", "257,00"),
  ];

  test("the structure's total is the gross figure; the advance and the amount due are kept apart", () => {
    const structure = structureOf(run(invoice(), "EUR"))!;
    expect(structure.total.minor).toBe(35700);
    expect(structure.prepaid.map((item) => item.minor)).toEqual([-10000]);
    expect(structure.amountDue?.minor).toBe(25700);
    expect(structure.surcharges.map((item) => item.minor)).toEqual([5700]);
    expect(structure.complete).toBe(true);
    expect(structure.identities).toEqual(expect.arrayContaining(["sum+surcharges=total", "total-prepaid=due"]));
  });

  test("the document's total is 357,00, not the 257,00 still due, with prepaid and amountDue set", () => {
    const document = run(invoice(), "EUR");
    expect(document.docType).toBe("invoice");
    expect(document.receipt!.total.value).toBe(35700);
    expect(document.receipt!.total.status).toBe("proven");
    expect(document.receipt!.prepaid?.value).toBe(10000);
    expect(document.receipt!.amountDue?.value).toBe(25700);
  });

  test("stays cautious: a deduction that is not labelled as an advance is a discount and lowers the total", () => {
    const rows = invoice().map((row) => (row[0].text === "Anzahlung" ? line("Rabatt", "-100,00") : row));
    const structure = structureOf(run(rows, "EUR"));
    expect(structure?.prepaid ?? []).toEqual([]);
    expect(structure?.amountDue ?? null).toBeNull();
    expect(structure?.discounts.map((item) => item.minor) ?? []).toEqual([-10000]);
    expect(structure?.total.minor).toBe(25700);
  });
});

describe("H6.11 an incomplete structure proves nothing", () => {
  const base = (rest: Cell[][]): Cell[][] => [[text("Laden", 30)], [text("2026-09-04", 30)], line("A", "10,00"), line("B", "20,00"), line("C", "35,00"), line("Zwischensumme", "65,00"), ...rest];

  test("the same page with a clean tax line and grand total is complete and proven", () => {
    const document = run(base([line("MwSt 19%", "12,35"), line("Gesamt", "77,35")]), "EUR");
    expect(structureOf(document)!.complete).toBe(true);
    expect(document.receipt!.total.value).toBe(7735);
    expect(document.receipt!.total.status).toBe("proven");
  });

  test("lines after the items sum that nothing explains make the structure incomplete", () => {
    const document = run(base([line("Versand", "7,50"), line("Sonstiges", "3,10")]), "EUR");
    const structure = structureOf(document)!;
    expect(structure.complete).toBe(false);
    expect(structure.unexplained.map((item) => item.minor)).toEqual([750, 310]);
    expect(document.receipt?.total.status).not.toBe("proven");
    expect(document.accept).toBe(false);
  });

  test("an unreadable token in the price column below leaves the subtotal unproven as the total", () => {
    // The tax line is explained by nothing and the grand total is damaged ("7S,35" is not a price as printed).
    const document = run(base([line("MwSt 19%", "12,35"), line("Gesamt", "7S,35")]), "EUR");
    const structure = structureOf(document)!;
    expect(structure.complete).toBe(false);
    expect(structure.unreadBelow).toBeGreaterThanOrEqual(1);
    expect(document.receipt?.total.value).not.toBe(6500);
    expect(document.receipt?.total.status).not.toBe("proven");
    expect(document.accept).toBe(false);
    const assessment = assess(document);
    if (assessment.receipt) expect(assessment.receipt.decision).not.toBe("verified_candidate");
  });

  test("a subtotal followed by a tax line and no readable grand total is never the proven total", () => {
    const document = run(base([line("MwSt 19%", "12,35")]), "EUR");
    expect(structureOf(document)!.complete).toBe(false);
    expect(document.receipt?.total.status).not.toBe("proven");
    expect(document.accept).toBe(false);
  });
});

describe("H6.12 dated rows that add up are a statement's column total", () => {
  const amounts: Array<[string, string]> = [["2026-03-02", "10.00"], ["2026-03-03", "20.00"], ["2026-03-04", "5.00"]];

  test("with dates in the rows there is no sale structure", () => {
    const rows: Cell[][] = [...amounts.map(([date, value]) => line(date, value)), line("Total", "35.00")];
    expect(structureOf(run(rows, "USD"))).toBeNull();
  });

  test("stays cautious in the other direction: the same figures with item names are a sale structure", () => {
    const rows: Cell[][] = [[text("Shop", 30)], ...["Tea", "Cake", "Milk"].map((name, index) => line(name, amounts[index][1])), line("Total", "35.00")];
    const structure = structureOf(run(rows, "USD"));
    expect(structure).not.toBeNull();
    expect(structure!.itemsSum.minor).toBe(3500);
  });
});

describe("H6.13 the receipt date", () => {
  const page = (dateLines: string[]): Cell[][] => [[text("Laden", 30)], ...dateLines.map((value) => [text(value, 30)]), line("A", "10,00"), line("B", "20,00"), line("Gesamt", "30,00")];

  test("a due date that can only be day-first settles the order of the document date", () => {
    const document = run(page(["Rechnungsdatum 04.09.2026", "Fällig bis 27.09.2026"]), "EUR");
    expect(document.receipt!.date.value).toBe("2026-09-04");
    expect(document.receipt!.date.status).toBe("read");
    expect(codes(document.issues)).not.toContain("date_order_ambiguous");
    const assessment = assess(document);
    expect(assessment.receipt!.fields.find((field) => field.field === "date")!.reasons).not.toContain("day_month_order_not_proven");
  });

  test("stays cautious: with only 04.09.2026 on the page the date stays ambiguous and is not verified", () => {
    const document = run(page(["Datum 04.09.2026"]), "EUR");
    expect(document.receipt!.date.status).toBe("ambiguous");
    expect(codes(document.issues)).toContain("date_order_ambiguous");
    const assessment = assess(document);
    const date = assessment.receipt!.fields.find((field) => field.field === "date")!;
    expect(date.decision).not.toBe("verified_candidate");
    expect(date.reasons).toContain("day_month_order_not_proven");
  });

  test("a date taken from a line with two dates is one end of a printed period", () => {
    const document = run(page(["Zeitraum 01.04.2026 - 30.04.2026"]), "EUR");
    const assessment = assess(document);
    const date = assessment.receipt!.fields.find((field) => field.field === "date")!;
    expect(date.reasons).toContain("date_is_one_end_of_a_printed_period");
    expect(date.decision).not.toBe("verified_candidate");
  });

  test("a single date on its own line is not treated as a period", () => {
    const document = run(page(["Rechnungsdatum 04.09.2026", "Fällig bis 27.09.2026"]), "EUR");
    expect(assess(document).receipt!.fields.find((field) => field.field === "date")!.reasons).not.toContain("date_is_one_end_of_a_printed_period");
  });
});
