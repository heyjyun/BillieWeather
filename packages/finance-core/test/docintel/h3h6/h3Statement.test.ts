// H3: statement layouts the reader must handle, each with a case in which it has to stay cautious.
import { analyze, assess, closing, codes, dateReasons, fieldOf, HEADER, ocr, opening, read, text, amount, tablePage, tx, type Cell, type TxRow } from "./helpers";

const ROWS: TxRow[] = [
  ["2026-03-02", "Coffee shop", "12.50", "", "987.50"],
  ["2026-03-05", "Grocery", "40.00", "", "947.50"],
  ["2026-03-09", "Salary", "", "500.00", "1,447.50"],
  ["2026-03-12", "Rent", "700.00", "", "747.50"],
];
const CURRENCY = [text("Currency: USD")];

function normal(rows: TxRow[] = ROWS, bounds: [string, string] = ["1,000.00", "747.50"]): Cell[][] {
  return [CURRENCY, HEADER, opening(bounds[0]), ...rows.map((row) => tx(...row)), closing(bounds[1])];
}

/** Balance, credit and debit left of the date, the description last. */
function mirrored(rows: TxRow[] = ROWS, bounds: [string, string] = ["1,000.00", "747.50"]): Cell[][] {
  return [
    CURRENCY,
    [amount("Balance", 90), amount("Credit", 170), amount("Debit", 250), text("Date", 300), text("Description", 400)],
    [amount(bounds[0], 90), text("Opening balance", 400)],
    ...rows.map(([date, description, debit, credit, balance]) => [amount(balance, 90), ...(credit ? [amount(credit, 170)] : []), ...(debit ? [amount(debit, 250)] : []), text(date, 300), text(description, 400)]),
    [amount(bounds[1], 90), text("Closing balance", 400)],
  ];
}

describe("H3.1 amounts and balance left of the date", () => {
  test("the mirrored layout gives the same transactions, balances and ends as the usual one", () => {
    const usual = analyze(ocr([tablePage(normal())]));
    const flipped = analyze(ocr([tablePage(mirrored())]));
    expect(usual.docType).toBe("bank_statement");
    expect(flipped.docType).toBe("bank_statement");
    expect(read(usual)).toEqual([["2026-03-02", -1250, 98750], ["2026-03-05", -4000, 94750], ["2026-03-09", 50000, 144750], ["2026-03-12", -70000, 74750]]);
    expect(read(flipped)).toEqual(read(usual));
    expect(flipped.statement!.opening.value).toBe(100000);
    expect(flipped.statement!.closing.value).toBe(74750);
    expect(flipped.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(true);
  });

  test("stays cautious: a misread amount in the mirrored layout is not verified and breaks the chain", () => {
    const damaged: TxRow[] = ROWS.map((row, index) => (index === 1 ? ["2026-03-05", "Grocery", "41.00", "", "947.50"] : row));
    const document = analyze(ocr([tablePage(mirrored(damaged))]));
    const assessment = assess(document);
    expect(document.accept).toBe(false);
    expect(document.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(false);
    expect(codes(document.issues)).toContain("balance_chain_break");
    const failing = assessment.transactions.map((_, index) => index).filter((index) => fieldOf(assessment, index, "amount").reasons.includes("identity_fails"));
    expect(failing.length).toBeGreaterThan(0);
    for (const index of failing) expect(assessment.transactions[index].decision).toBe("conflicting_evidence");
  });
});

describe("H3.2 totals row", () => {
  const withTotals = (debit: string, credit: string): Cell[][] => {
    const rows: TxRow[] = [...ROWS.slice(0, 3), ["2026-03-10", "Refund", "", "20.00", "1,467.50"], ["2026-03-12", "Rent", "700.00", "", "767.50"]];
    return [CURRENCY, HEADER, opening("1,000.00"), ...rows.map((row) => tx(...row)), [text("Page sum", 100), amount(debit, 340), amount(credit, 420)], closing("767.50")];
  };

  test("an undated row equal to the column sums is no transaction and is a held column_totals constraint", () => {
    const document = analyze(ocr([tablePage(withTotals("752.50", "520.00"))]));
    expect(document.statement!.transactions).toHaveLength(5);
    const totals = document.constraints.filter((item) => item.code === "column_totals");
    expect(totals).toHaveLength(1);
    expect(totals[0].holds).toBe(true);
    expect(totals[0].tested).toBe(2);
    expect(totals[0].held).toBe(2);
    expect(read(document).map((entry) => entry[1])).toEqual([-1250, -4000, 50000, 2000, -70000]);
  });

  test("stays cautious: a row that only looks like totals (one figure off) is not accepted as column_totals", () => {
    const document = analyze(ocr([tablePage(withTotals("752.51", "520.00"))]));
    expect(document.constraints.some((item) => item.code === "column_totals" && item.holds)).toBe(false);
    expect(document.accept).toBe(false);
  });
});

describe("H3.3 dates printed once per group", () => {
  const grouped: Cell[][] = [
    CURRENCY, HEADER, opening("1,000.00"),
    tx("2026-03-02", "Coffee", "12.50", "", "987.50"), tx("", "Bagel", "4.00", "", "983.50"),
    tx("2026-03-05", "Grocery", "40.00", "", "943.50"), tx("", "Fuel", "30.00", "", "913.50"),
    tx("2026-03-09", "Salary", "", "500.00", "1,413.50"),
    closing("1,413.50"),
  ];

  test("undated rows take the date above with evidence date_inherited_from_group and the issue date_inherited", () => {
    const document = analyze(ocr([tablePage(grouped)]));
    const records = document.statement!.transactions;
    expect(records.map((record) => record.date.value)).toEqual(["2026-03-02", "2026-03-02", "2026-03-05", "2026-03-05", "2026-03-09"]);
    for (const index of [1, 3]) {
      expect(records[index].date.evidence.map((item) => item.code)).toContain("date_inherited_from_group");
      expect(codes(records[index].issues)).toContain("date_inherited");
    }
    for (const index of [0, 2, 4]) {
      expect(records[index].date.evidence.map((item) => item.code)).not.toContain("date_inherited_from_group");
      expect(codes(records[index].issues)).not.toContain("date_inherited");
    }
  });

  test("the safety layer never verifies a row whose date was inherited", () => {
    const assessment = assess(analyze(ocr([tablePage(grouped)])));
    for (const index of [1, 3]) {
      expect(assessment.transactions[index].decision).not.toBe("verified_candidate");
      expect(dateReasons(assessment, index)).toContain("date_taken_from_another_row");
    }
  });

  test("an inherited date does not pin the date of its source row", () => {
    const assessment = assess(analyze(ocr([tablePage(grouped)])));
    // Row 2 (2026-03-05) sits between the own dates 2026-03-02 and 2026-03-09: seven days of slack. Were the inherited
    // copies (03-02 before it, 03-05 after it) counted as neighbours, the interval would shrink to three days.
    expect(dateReasons(assessment, 2)).toContain("slack_days:7");
    expect(dateReasons(assessment, 2)).not.toContain("pinned_between_equal_neighbours");
  });

  test("stays cautious: a single undated row is not a group habit; its date stays unread", () => {
    const one: Cell[][] = [CURRENCY, HEADER, opening("1,000.00"), tx("2026-03-02", "Coffee", "12.50", "", "987.50"), tx("", "Bagel", "4.00", "", "983.50"), tx("2026-03-05", "Grocery", "40.00", "", "943.50"), tx("2026-03-06", "Fuel", "30.00", "", "913.50"), tx("2026-03-09", "Salary", "", "500.00", "1,413.50"), closing("1,413.50")];
    const document = analyze(ocr([tablePage(one)]));
    const assessment = assess(document);
    const records = document.statement!.transactions;
    expect(records.some((record) => record.date.evidence.some((item) => item.code === "date_inherited_from_group"))).toBe(false);
    expect(records.some((record) => codes(record.issues).includes("date_inherited"))).toBe(false);
    const undated = records.findIndex((record) => record.date.value === null);
    expect(undated).toBeGreaterThanOrEqual(0);
    expect(assessment.transactions[undated].decision).not.toBe("verified_candidate");
  });
});

describe("H3.4 balances without a label", () => {
  const unlabeled = (open: string, close: string): Cell[][] => [
    CURRENCY, HEADER,
    [text("Balance b/f", 100), amount(open, 520)],
    ...ROWS.slice(0, 3).map((row) => tx(...row)),
    [text("Balance c/f", 100), amount(close, 520)],
  ];

  test("positions above the first and below the last row are used when the arithmetic confirms them", () => {
    const document = analyze(ocr([tablePage(unlabeled("1,000.00", "1,447.50"))]));
    const { opening: first, closing: last } = document.statement!;
    expect(first.value).toBe(100000);
    expect(last.value).toBe(144750);
    expect(first.evidence.map((item) => item.code)).toContain("opening_by_position");
    expect(last.evidence.map((item) => item.code)).toContain("closing_by_position");
  });

  test("stays cautious: unlabeled figures that contradict the rows are not taken as the ends", () => {
    const document = analyze(ocr([tablePage(unlabeled("1,001.00", "1,447.50"))]));
    const first = document.statement!.opening;
    expect(first.evidence.map((item) => item.code)).not.toContain("opening_by_position");
    expect(first.value).not.toBe(100100);
    expect(document.accept).toBe(false);
  });
});

describe("H3.5 sections", () => {
  const section = (title: string, open: string, rows: TxRow[], close: string): Cell[][] => [[text("Account statement")], HEADER, [text(title)], opening(open), ...rows.map((row) => tx(...row)), closing(close)];
  const USD: TxRow[] = [["2026-03-02", "Coffee", "12.50", "", "987.50"], ["2026-03-05", "Grocery", "40.00", "", "947.50"], ["2026-03-09", "Salary", "", "500.00", "1,447.50"]];
  const GBP: TxRow[] = [["2026-03-03", "Tube", "3.00", "", "197.00"], ["2026-03-06", "Cafe", "7.00", "", "190.00"], ["2026-03-10", "Gift", "", "50.00", "240.00"]];
  const twoSections = (usd: TxRow[] = USD) => [...section("USD sub-account", "1,000.00", usd, "1,447.50"), ...section("GBP sub-account", "200.00", GBP, "240.00")];

  test("two tables under one header line become two sections with their own currency, ends and transactions", () => {
    const document = analyze(ocr([tablePage(twoSections())]));
    const statement = document.statement!;
    expect(statement.sections).toHaveLength(2);
    expect(statement.sections!.map((item) => item.currency.value)).toEqual(["USD", "GBP"]);
    expect(statement.sections!.map((item) => [item.opening.value, item.closing.value])).toEqual([[100000, 144750], [20000, 24000]]);
    expect(statement.sections!.map((item) => [item.first, item.count])).toEqual([[0, 3], [3, 3]]);
    expect(statement.opening.value).toBeNull();
    expect(statement.closing.value).toBeNull();
    expect(statement.transactions.map((record) => record.section)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(statement.transactions.map((record) => record.currency?.value)).toEqual(["USD", "USD", "USD", "GBP", "GBP", "GBP"]);
  });

  test("the safety layer takes each transaction's currency from its section", () => {
    const assessment = assess(analyze(ocr([tablePage(twoSections())])));
    assessment.transactions.forEach((_, index) => {
      const currency = fieldOf(assessment, index, "currency");
      const dimension = currency.dimensions.find((item) => item.dimension === "currency")!;
      expect(dimension.grade).toBe("established");
      expect(dimension.reasons).toContain("named_on_section");
    });
  });

  test("a wrong amount in section 1 breaks only section 1's chain", () => {
    const wrong: TxRow[] = [USD[0], ["2026-03-05", "Grocery", "41.00", "", "947.50"], USD[2]];
    const assessment = assess(analyze(ocr([tablePage(twoSections(wrong))])));
    const failing = (index: number) => fieldOf(assessment, index, "amount").reasons.includes("identity_fails");
    const first = [0, 1, 2].filter(failing);
    expect(first.length).toBeGreaterThan(0);
    for (const index of first) expect(assessment.transactions[index].decision).not.toBe("verified_candidate");
    for (const index of [3, 4, 5]) {
      expect(failing(index)).toBe(false);
      expect(fieldOf(assessment, index, "amount").reasons).toContain("individual_balance_link");
      expect(fieldOf(assessment, index, "amount").decision).toBe("verified_candidate");
    }
  });

  test("stays cautious: one table whose header repeats after a page break is not split into sections", () => {
    const rows: TxRow[] = [...ROWS];
    const onePage = analyze(ocr([tablePage([CURRENCY, HEADER, opening("1,000.00"), ...rows.map((row) => tx(...row)), closing("747.50")])]));
    const twoPages = analyze(ocr([
      tablePage([CURRENCY, HEADER, opening("1,000.00"), tx(...rows[0]), tx(...rows[1])], 1),
      tablePage([HEADER, tx(...rows[2]), tx(...rows[3]), closing("747.50")], 2),
    ]));
    expect(twoPages.statement!.transactions).toHaveLength(onePage.statement!.transactions.length);
    expect(read(twoPages)).toEqual(read(onePage));
    expect(twoPages.statement!.sections ?? []).toHaveLength(0);
    expect(twoPages.statement!.repeatedHeaders).toBeGreaterThanOrEqual(1);
    expect(twoPages.statement!.opening.value).toBe(100000);
    expect(twoPages.statement!.closing.value).toBe(74750);
  });
});
