// Dates printed without a year on OCR statements (Agent G, Stage F). Synthetic data only.
import type { IsoDate } from "@billie/shared-types";
import { Categorizer, detectHeaderRow, fieldForHeader, normalizeTable, readPreamble, StatementYearResolver, yearlessShape, type Conventions, type SourceTable } from "../src";
import { ocrStatementPeriod, periodReader, resolveYearless, yearlessOrder } from "../src/universal/period";

const conventions = (overrides: Partial<Conventions> = {}): Conventions =>
  ({ dateOrder: null, decimal: ",", amountSign: null, currency: "EUR", accountKind: "checking", ...overrides });

/** A statement as an OCR table: preamble lines, then Datum | Text | Betrag | Saldo rows. */
function table(preamble: string[], rows: Array<[string, string, string, string]>, format: SourceTable["format"] = "image"): SourceTable {
  const all = [...preamble.map((line) => [line]), ["Datum", "Text", "Betrag", "Saldo"], ...rows].map((cells) => cells.map((text) => ({ text, confidence: 0.99 })));
  return { format, rows: all, rowNumbers: all.map((_, index) => index + 1) };
}

function normalize(source: SourceTable, options: { conventions?: Partial<Conventions>; today?: IsoDate } = {}) {
  const headerRow = source.rows.findIndex((cells) => cells[0]?.text === "Datum");
  return normalizeTable({
    table: source, headerRow, headers: source.rows[headerRow].map((cell) => cell.text), mapping: { transactionDate: 0, description: 1, amount: 2, balance: 3 },
    mappingOk: true, conventions: conventions(options.conventions), preamble: readPreamble(source.rows.slice(0, headerRow).map((cells) => cells.map((cell) => cell.text))),
    context: { fileSha256: "0".repeat(64), filename: "statement.png", categorizer: new Categorizer([]), customCategories: [], today: options.today ?? "2026-12-31", edits: {} },
  });
}

const codes = (row: { issues: Array<{ code: string }> }) => row.issues.map((item) => item.code);

describe("yearlessShape", () => {
  it("reads day/month pairs, 月日/월일 and month names, and nothing with a year", () => {
    expect(yearlessShape("02.10.")).toEqual({ kind: "pair", a: 2, b: 10 });
    expect(yearlessShape("01/06")).toEqual({ kind: "pair", a: 1, b: 6 });
    expect(yearlessShape("03-01")).toEqual({ kind: "pair", a: 3, b: 1 });
    expect(yearlessShape("8月4日")).toEqual({ kind: "exact", month: 8, day: 4 });
    expect(yearlessShape("7월 1일")).toEqual({ kind: "exact", month: 7, day: 1 });
    expect(yearlessShape("4. Okt.")).toEqual({ kind: "exact", month: 10, day: 4 });
    expect(yearlessShape("Oct 4")).toEqual({ kind: "exact", month: 10, day: 4 });
    for (const value of ["02.10.2026", "2026-10-02", "1.856,15", "Gehalt", "", "123"]) expect(yearlessShape(value)).toBeNull();
  });
});

describe("statement period in several languages", () => {
  const period = (lines: string[], order: "dmy" | "mdy" | null = null) => {
    const found = ocrStatementPeriod(lines, "2026-12-31", order);
    return found && [found.startDate, found.endDate];
  };

  it("reads labelled periods, proving numeric order from the line itself", () => {
    expect(period(["Zeitraum: 01.10.2026 - 28.10.2026"])).toEqual(["2026-10-01", "2026-10-28"]);
    expect(period(["Período: 01/06/2026 - 28/06/2026"])).toEqual(["2026-06-01", "2026-06-28"]);
    expect(period(["Période : 01/05/2026 - 28/05/2026"])).toEqual(["2026-05-01", "2026-05-28"]);
    expect(period(["Statement Period: 06/01/2026 - 06/28/2026"])).toEqual(["2026-06-01", "2026-06-28"]);
    expect(period(["対象期間: 2026年8月1日 - 2026年8月28日"])).toEqual(["2026-08-01", "2026-08-28"]);
    expect(period(["账单周期: 2026年3月1日- 2026年3月28日"])).toEqual(["2026-03-01", "2026-03-28"]);
    expect(period(["帳單期間：2026年2月1日-2026年2月28日"])).toEqual(["2026-02-01", "2026-02-28"]);
    expect(period(["조회 기간: 2026.07.01 - 2026.07.28"])).toEqual(["2026-07-01", "2026-07-28"]);
    expect(period(["Période du 1er octobre 2026 au 28 octobre 2026"])).toEqual(["2026-10-01", "2026-10-28"]);
    expect(period(["Statement period: December 15, 2026 - January 14, 2027"])).toEqual(["2026-12-15", "2027-01-14"]);
  });

  it("finds no period without a label, and no numeric dates when their order is not proven", () => {
    expect(period(["Kontoauszug 01.10.2026 - 28.10.2026"])).toBeNull();
    expect(period(["Zeitraum: 01/02/2026 - 01/03/2026"])).toBeNull();
    expect(period(["Zeitraum: 01/02/2026 - 01/03/2026"], "dmy")).toEqual(["2026-02-01", "2026-03-01"]);
    expect(periodReader(null).datesIn("01/02/2026 - 01/03/2026")).toEqual([]);
  });

  it("keeps the English text-PDF resolver as it was", () => {
    const english = new StatementYearResolver("Statement period: Dec 1, 2025 - Jan 15, 2026", "2026-11-09");
    expect([english.confident, english.startDate, english.endDate, english.yearFor(12, 20)]).toEqual([true, "2025-12-01", "2026-01-15", 2025]);
    // Not English wording: the Rails port does not read it.
    expect(new StatementYearResolver("Zeitraum: 01.10.2026 - 28.10.2026", "2026-11-09").confident).toBe(false);
  });
});

describe("resolveYearless and yearlessOrder", () => {
  const winter = ocrStatementPeriod(["Zeitraum: 15.12.2026 - 14.01.2027"], "2027-01-31", null)!;

  it("assigns each row the year of the period it falls in, across the new year", () => {
    expect(resolveYearless("20.12.", "dmy", winter)).toEqual({ ok: true, iso: "2026-12-20" });
    expect(resolveYearless("05.01.", "dmy", winter)).toEqual({ ok: true, iso: "2027-01-05" });
    expect(resolveYearless("12月20日", null, winter)).toEqual({ ok: true, iso: "2026-12-20" });
  });

  it("refuses rather than guesses", () => {
    expect(resolveYearless("20.12.", "dmy", null)).toEqual({ ok: false, problem: "no_period" });
    expect(resolveYearless("05.06.", "dmy", winter)).toEqual({ ok: false, problem: "outside_period" });
    expect(resolveYearless("05.01.", null, winter)).toEqual({ ok: false, problem: "order_unknown" });
    const long = ocrStatementPeriod(["Zeitraum: 01.01.2025 - 31.03.2026"], "2026-12-31", null)!;
    expect(resolveYearless("15.02.", "dmy", long)).toEqual({ ok: false, problem: "year_ambiguous" });
    expect(resolveYearless("Gehalt", "dmy", winter)).toBeNull();
  });

  it("takes the day/month order only when the period proves it", () => {
    const october = ocrStatementPeriod(["Zeitraum: 01.10.2026 - 28.10.2026"], "2026-12-31", null)!;
    expect(yearlessOrder(["02.10.", "16.10.", "28.10."], october, null)).toEqual({ order: "dmy", ambiguous: false });
    const march = ocrStatementPeriod(["账单周期: 2026年3月1日 - 2026年3月28日"], "2026-12-31", null)!;
    // "03-04" also reads as 3 April, inside the slack after the period; every value fits month-first.
    expect(yearlessOrder(["03-01", "03-04", "03-12", "03-25"], march, null)).toEqual({ order: "mdy", ambiguous: false });
    const twoMonths = ocrStatementPeriod(["Zeitraum: 01.01.2026 - 28.02.2026"], "2026-12-31", null)!;
    expect(yearlessOrder(["01/02", "02/01", "05/02"], twoMonths, null)).toEqual({ order: null, ambiguous: true });
    expect(yearlessOrder(["01/02", "02/01"], twoMonths, "dmy")).toEqual({ order: "dmy", ambiguous: false });
    expect(yearlessOrder(["01/02"], null, null)).toEqual({ order: null, ambiguous: false });
  });
});

describe("normalizeTable with yearless OCR dates", () => {
  const rows: Array<[string, string, string, string]> = [["02.10.", "Gehalt", "1.856,15", "53.245,15"], ["04.10.", "Markt", "-358,77", "52.886,38"]];

  it("dates rows from the labelled period and says so", () => {
    const result = normalize(table(["Zeitraum: 01.10.2026 - 28.10.2026", "Anfangssaldo 51.389,00"], rows));
    expect(result.needs).toEqual([]);
    expect(result.rows.map((row) => row.transactionDate)).toEqual(["2026-10-02", "2026-10-04"]);
    expect(result.rows[0].issues).toContainEqual({ code: "date_year_inferred", severity: "info", field: "transactionDate", vars: { from: "2026-10-01", to: "2026-10-28" } });
    expect(result.rows.every((row) => row.status === "valid")).toBe(true);
  });

  it("without a period, rows are not dated and say why", () => {
    const result = normalize(table(["Kontoauszug"], rows));
    expect(result.rows.map((row) => row.transactionDate)).toEqual([null, null]);
    expect(result.rows.every((row) => row.status === "rejected" && codes(row).includes("date_year_missing"))).toBe(true);
  });

  it("a row outside the period is not given a year", () => {
    const result = normalize(table(["Zeitraum: 01.10.2026 - 28.10.2026"], [...rows, ["15.03.", "Alt", "-1,00", "52.885,38"]]));
    expect(result.rows[2].transactionDate).toBeNull();
    expect(codes(result.rows[2])).toContain("date_year_missing");
  });

  it("asks for the day/month order when both fit the period, then uses the answer", () => {
    const source = table(["Zeitraum: 01.01.2026 - 28.02.2026"], [["01/02", "A", "-1,00", "9,00"], ["02/01", "B", "-1,00", "8,00"], ["05/02", "C", "-1,00", "7,00"]]);
    const asked = normalize(source);
    expect(asked.needs).toContain("dateOrder");
    expect(asked.rows.every((row) => row.transactionDate === null && codes(row).includes("date_order_ambiguous"))).toBe(true);
    const answered = normalize(source, { conventions: { dateOrder: "mdy" } });
    expect(answered.needs).toEqual([]);
    expect(answered.rows.map((row) => row.transactionDate)).toEqual(["2026-01-02", "2026-02-01", "2026-05-02"].map((date, index) => (index === 2 ? null : date)));
  });

  it("crosses the new year row by row", () => {
    const result = normalize(table(["Zeitraum: 15.12.2026 - 14.01.2027"], [["20.12.", "A", "-1,00", "9,00"], ["05.01.", "B", "-1,00", "8,00"]]), { today: "2027-01-31" });
    expect(result.rows.map((row) => row.transactionDate)).toEqual(["2026-12-20", "2027-01-05"]);
  });

  it("leaves CSV and other non-OCR formats unchanged", () => {
    const result = normalize(table(["Zeitraum: 01.10.2026 - 28.10.2026"], rows, "csv"));
    expect(result.rows.map((row) => row.transactionDate)).toEqual([null, null]);
    expect(result.rows.every((row) => codes(row).includes("date_unreadable") && !codes(row).includes("date_year_missing"))).toBe(true);
  });
});

describe("Japanese and Korean statement headings", () => {
  it("recognises お支払い/お預かり and 날짜, and the 前月繰越 opening balance", () => {
    expect(fieldForHeader("お支払い")).toBe("debit");
    expect(fieldForHeader("お預かり")).toBe("credit");
    expect(fieldForHeader("날짜")).toBe("transactionDate");
    expect(detectHeaderRow([["日付", "摘要", "お支払い", "お預かり", "残高"]])).toBe(0);
    expect(detectHeaderRow([["날짜", "적요", "출금", "입금", "잔액"]])).toBe(0);
    expect(readPreamble([["前月繰越 3,994,800"]]).openingBalance).toBe("3,994,800");
    expect(readPreamble([["전월 이월 56,783,000"]]).openingBalance).toBe("56,783,000");
  });
});
