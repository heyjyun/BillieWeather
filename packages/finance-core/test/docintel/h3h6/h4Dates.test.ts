// H4: dates in regional calendars and dates printed as three two-digit groups; amounts with protective asterisks.
import { conventionDate, settleGroupOrder } from "../../../src/docintel/conventions";
import { analyze, assess, closing, codes, dateReasons, HEADER, ocr, opening, tablePage, text, tx, type Cell } from "./helpers";

describe("H4.6 conventionDate", () => {
  const cases: Array<[string, string, string, string]> = [
    ["令和8年5月6日", "2026-05-06", "japanese_era", "reiwa:8"],
    ["令和元年5月1日", "2019-05-01", "japanese_era", "reiwa:1"],
    ["R8.05.06", "2026-05-06", "japanese_era", "reiwa:8"],
    ["平成31年4月30日", "2019-04-30", "japanese_era", "heisei:31"],
    ["H31/4/30", "2019-04-30", "japanese_era", "heisei:31"],
    ["平成元年1月8日", "1989-01-08", "japanese_era", "heisei:1"],
    ["昭和64年1月7日", "1989-01-07", "japanese_era", "showa:64"],
    ["S64.1.7", "1989-01-07", "japanese_era", "showa:64"],
    ["民國115年5月6日", "2026-05-06", "minguo", "minguo:115"],
    ["中華民國115年05月06日", "2026-05-06", "minguo", "minguo:115"],
    ["115/05/06", "2026-05-06", "minguo", "minguo:115"],
    ["115.05.06", "2026-05-06", "minguo", "minguo:115"],
    ["06/05/2569", "2026-05-06", "buddhist_era", "be:2569"],
    ["6พ.ค.2569", "2026-05-06", "buddhist_era", "be:2569"],
    ["15ธ.ค.2568", "2025-12-15", "buddhist_era", "be:2568"],
    ["05FEB26", "2026-02-05", "compact_day_month_year", "FEB"],
    ["05FEB2026", "2026-02-05", "compact_day_month_year", "FEB"],
  ];
  test.each(cases)("%s reads as %s", (raw, iso, convention, detail) => {
    expect(conventionDate(raw)).toEqual({ iso, convention, detail });
  });

  test.each(["R8.13.40", "H32.01.01", "令和8年2月30日", "R100.1.1", "民國115年13月1日", "31FEB26", "32JAN26", "S65.1.1"])("stays cautious: the invalid date %s is null", (raw) => {
    expect(conventionDate(raw)).toBeNull();
  });

  test.each(["08-05-06", "26-06-07", "2026-05-06", "05/06/2026", "12.50", "R8", "令和"])("stays cautious: %s names no calendar and is null", (raw) => {
    expect(conventionDate(raw)).toBeNull();
  });

  function statement(dates: string[]): Cell[][] {
    const rows: Array<[string, string, string, string]> = [["Coffee", "12.50", "", "987.50"], ["Grocery", "40.00", "", "947.50"], ["Salary", "", "500.00", "1,447.50"], ["Rent", "700.00", "", "747.50"]];
    return [[text("Currency: USD")], HEADER, opening("1,000.00"), ...rows.map((row, index) => tx(dates[index], ...row)), closing("747.50")];
  }

  test("in a statement the date carries calendar:<convention>:<detail> evidence and the issue calendar_converted", () => {
    for (const [dates, evidence, iso] of [
      [["令和8年5月6日", "令和8年5月9日", "令和8年5月12日", "令和8年5月20日"], "calendar:japanese_era:reiwa:8", "2026-05-06"],
      [["R8.05.06", "R8.05.09", "R8.05.12", "R8.05.20"], "calendar:japanese_era:reiwa:8", "2026-05-06"],
      [["05FEB26", "09FEB26", "12FEB26", "20FEB26"], "calendar:compact_day_month_year:FEB", "2026-02-05"],
    ] as Array<[string[], string, string]>) {
      const document = analyze(ocr([tablePage(statement(dates))]));
      const first = document.statement!.transactions[0];
      expect(first.date.value).toBe(iso);
      expect(first.date.evidence.map((item) => item.code)).toContain(evidence);
      expect(codes(first.issues)).toContain("calendar_converted");
    }
  });
});

describe("H4.7 dates as three two-digit groups", () => {
  test("a sequence that is valid, in order and short only under year-first settles on ymd", () => {
    expect(settleGroupOrder(["26-06-07", "26-06-10", "26-06-21", "26-07-09"], "2026-12-08", null)).toEqual({ order: "ymd", survivors: ["ymd"], basis: "sequence_and_span" });
  });

  test("stays cautious: two tokens valid in order and within a year under every reading settle nothing", () => {
    const verdict = settleGroupOrder(["05-06-07", "05-06-08"], "2026-12-08", null);
    expect(verdict.order).toBeNull();
    expect(verdict.basis).toBeNull();
    expect(verdict.survivors).toEqual(["ymd", "dmy", "mdy"]);
  });

  test("a printed period picks the one reading inside it", () => {
    expect(settleGroupOrder(["05-06-07", "05-06-08"], "2026-12-08", { start: "2007-06-01", end: "2008-06-30" })).toMatchObject({ order: "dmy", basis: "period" });
    expect(settleGroupOrder(["05-06-07", "05-06-08"], "2026-12-08", { start: "2005-06-01", end: "2005-06-30" })).toMatchObject({ order: "ymd", basis: "period" });
  });

  test("a period no reading fits does not settle", () => {
    expect(settleGroupOrder(["05-06-07", "05-06-08"], "2026-12-08", { start: "2015-01-01", end: "2015-01-31" }).order).toBeNull();
  });

  test("today excludes readings in the future", () => {
    expect(settleGroupOrder(["05-06-07", "05-06-08"], "2007-06-08", null)).toEqual({ order: "ymd", survivors: ["ymd"], basis: "sequence_and_span" });
    // With every reading in the future nothing survives.
    expect(settleGroupOrder(["26-06-07", "26-06-10", "26-06-21", "26-07-09"], "2026-06-30", null)).toEqual({ order: null, survivors: [], basis: null });
  });

  test("a token that is not three two-digit groups is ignored; no tokens, no verdict", () => {
    expect(settleGroupOrder(["2026-06-07", "7 June 2026"], "2026-12-08", null)).toEqual({ order: null, survivors: [], basis: null });
  });

  const statement = (dates: string[]): Cell[][] => [
    [text("Currency: USD")], HEADER, opening("1,000.00"),
    tx(dates[0], "Coffee", "12.50", "", "987.50"), tx(dates[1], "Grocery", "40.00", "", "947.50"),
    ...(dates.length > 2 ? [tx(dates[2], "Salary", "", "500.00", "1,447.50"), tx(dates[3], "Rent", "700.00", "", "747.50")] : []),
    closing(dates.length > 2 ? "747.50" : "947.50"),
  ];

  test("in a statement a settled sequence is read year-first and named in the evidence", () => {
    const document = analyze(ocr([tablePage(statement(["26-06-07", "26-06-10", "26-06-21", "26-07-09"]))]));
    const records = document.statement!.transactions;
    expect(records.map((record) => record.date.value)).toEqual(["2026-06-07", "2026-06-10", "2026-06-21", "2026-07-09"]);
    expect(records[0].date.evidence.map((item) => item.code)).toContain("calendar:two_digit_groups:ymd:sequence_and_span");
  });

  test("stays cautious: dates valid under several readings stay ambiguous and are never verified", () => {
    const document = analyze(ocr([tablePage(statement(["05-06-07", "05-06-08"]))]));
    const assessment = assess(document);
    for (const record of document.statement!.transactions) {
      expect(record.date.status).toBe("ambiguous");
      expect(record.date.evidence.map((item) => item.code)).toContain("calendar:two_digit_groups:ymd:unsettled");
      expect(record.date.alternatives.length).toBeGreaterThan(0);
      expect(codes(record.issues)).toContain("date_order_ambiguous");
    }
    expect(document.accept).toBe(false);
    assessment.transactions.forEach((item, index) => {
      expect(item.decision).not.toBe("verified_candidate");
      expect(dateReasons(assessment, index).some((reason) => reason === "year_position_not_proven" || reason === "day_month_order_not_proven")).toBe(true);
    });
  });
});

describe("H4.8 protective asterisks", () => {
  const rows = (debit: string, credit: string): Cell[][] => [
    [text("Currency: USD")], HEADER, opening("1,000.00"),
    tx("2026-03-02", "Coffee", debit, "", "987.50"), tx("2026-03-05", "Grocery", "40.00", "", "947.50"), tx("2026-03-09", "Salary", "", credit, "1,447.50"),
    closing("1,447.50"),
  ];

  test("****12.50 is the amount 12.50, proven by the running balance", () => {
    const document = analyze(ocr([tablePage(rows("****12.50", "****500.00"))]));
    const records = document.statement!.transactions;
    expect(records.map((record) => record.amount.value)).toEqual([-1250, -4000, 50000]);
    expect(records.map((record) => record.amount.status)).toEqual(["proven", "proven", "proven"]);
    expect(records[0].amount.provenance[0].text).toContain("*");
    expect(document.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(true);
  });

  test("stays cautious: an asterisk-protected amount that contradicts the balance is not proven", () => {
    const document = analyze(ocr([tablePage(rows("****13.50", "****500.00"))]));
    expect(document.statement!.transactions[0].amount.status).not.toBe("proven");
    expect(document.accept).toBe(false);
  });
});
