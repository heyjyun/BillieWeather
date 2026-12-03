import { countsAsSpending, spendingByCategory, spendingByTag, sumReportCurrency } from "../../src/categories/model";
import type { TransactionRow } from "../../src/categories/model";

function row(overrides: Partial<TransactionRow>): TransactionRow {
  return {
    id: "1", description: "x", originalDescription: null, amount: "-10", currency: "USD", amountReportCurrency: "-10",
    bookedOn: "2026-01-01", category: "Shopping", tags: [], merchantName: null, projectName: null, accountId: null,
    accountName: null, kind: "expense", excluded: false, isTransfer: false, note: null, ...overrides,
  };
}

it("counts an expense or refund as spending, never a transfer or an excluded row", () => {
  expect(countsAsSpending(row({kind: "expense"}))).toBe(true);
  expect(countsAsSpending(row({kind: "refund"}))).toBe(true);
  expect(countsAsSpending(row({kind: "expense", isTransfer: true}))).toBe(false);
  expect(countsAsSpending(row({kind: "expense", excluded: true}))).toBe(false);
  expect(countsAsSpending(row({kind: "income"}))).toBe(false);
});

it("sums only amountReportCurrency, as an absolute value, and counts rows missing a valuation separately", () => {
  const rows = [row({amountReportCurrency: "-10"}), row({amountReportCurrency: "20"}), row({amountReportCurrency: null})];
  const result = sumReportCurrency(rows);
  expect(result.total).toBe(30);
  expect(result.missing).toBe(1);
});

it("spendingByCategory sums one slice per category, excludes transfers, and skips rows with no valuation (dedupe-safe)", () => {
  const rows = [
    row({category: "Groceries", amountReportCurrency: "-10"}),
    row({category: "Groceries", amountReportCurrency: "-5"}),
    row({category: "Transfers", isTransfer: true, amountReportCurrency: "-50"}),
    row({category: "Shopping", amountReportCurrency: null}), // missing valuation: left out, not guessed
    row({category: "Shopping", kind: "income", amountReportCurrency: "30"}), // income: not spending
  ];
  const slices = spendingByCategory(rows);
  expect(slices).toEqual([{category: "Groceries", amount: 15, count: 2}]);
});

it("spendingByTag gives each tag its own correct total, but never double-counts a multi-tagged transaction in the grand total", () => {
  const rows = [
    row({tags: ["Trip", "Food"], amountReportCurrency: "-40"}),
    row({tags: ["Trip"], amountReportCurrency: "-10"}),
    row({tags: [], amountReportCurrency: "-5"}),
  ];
  const {slices, totalSpend} = spendingByTag(rows);
  const byTag = Object.fromEntries(slices.map((s) => [s.tag, s.amount]));
  expect(byTag.Trip).toBe(50);
  expect(byTag.Food).toBe(40);
  // 40 + 10 + 5 = 55, counted once per transaction even though the first row has two tags.
  expect(totalSpend).toBe(55);
});
