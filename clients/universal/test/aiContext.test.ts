// The financial summary a device AI provider receives (services/ai/context.ts): deterministic aggregates,
// computed in code, with no account numbers, raw transactions, descriptions or merchants.
import type { Transaction } from "@billie/shared-types";
import { describe, expect, it } from "vitest";
import { buildFinancialSummary, formatMinor, redactLabel, summaryText } from "../src/services/ai/context";

let id = 0;
const tx = (bookedOn: string, amountCents: number, category: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: ++id, statementId: 1, bookedOn, amountCents, category, taxReview: false, excluded: false,
  description: "CARD 4111111111111111 SYNTHETIC MART #20931", originalDescription: "POS 4111-1111-1111-1111 ACCT 000123456789",
  merchant: "Synthetic Mart 20931", accountId: 7, ...extra,
});

const TRANSACTIONS: Transaction[] = [
  tx("2026-10-03", 500_000, "Salary", { kind: "income" }),
  tx("2026-10-05", -12_345, "Groceries", { kind: "expense" }),
  tx("2026-10-09", -250_000, "Rent", { kind: "expense" }),
  tx("2026-11-02", 520_000, "Salary", { kind: "income" }),
  tx("2026-11-04", -8_000, "Groceries", { kind: "expense" }),
  tx("2026-11-05", 2_000, "Groceries", { kind: "refund" }),
  tx("2026-11-06", -100_000, "Transfers", { kind: "transfer" }),
  tx("2026-11-07", -999_999, "Rent", { kind: "expense", excluded: true }),
  tx("2026-11-08", -4_200, "Card 1234-5678 fees acct 99887766", { kind: "expense" }),
  tx("2026-11-09", -7_700, "Dining", { kind: "expense", accountId: 8 }),
  tx("2026-11-20", -1_000, "Travel", { kind: "expense", statementId: 2 }),
  tx("2026-12-01", -50_000, "Future", { kind: "expense" }),
  tx("2025-01-01", -50_000, "Old", { kind: "expense" }),
];

const input = {
  transactions: TRANSACTIONS, currency: "USD", today: "2026-11-30", months: 3,
  currencyOf: (t: Transaction) => (t.statementId === 2 ? "EUR" : "USD"),
  budgets: [{ category: "Groceries", period: "monthly", limitMinor: 40_000, spentMinor: 6_000 }, { category: null, period: "monthly", limitMinor: 0, spentMinor: 1 }],
};

describe("financial summary", () => {
  it("computes monthly totals, top categories and budgets in code", () => {
    const summary = buildFinancialSummary(input);
    expect(summary.months).toEqual([
      { month: "2026-09", incomeMinor: 0, spendingMinor: 0, netMinor: 0 },
      { month: "2026-10", incomeMinor: 500_000, spendingMinor: 262_345, netMinor: 237_655 },
      { month: "2026-11", incomeMinor: 520_000, spendingMinor: 17_900, netMinor: 502_100 },
    ]);
    expect(summary.topCategories.map((row) => [row.name, row.spendingMinor])).toEqual([["Rent", 250_000], ["Groceries", 18_345], ["Dining", 7_700], ["Card - fees acct", 4_200]]);
    expect(summary.budgets).toEqual([{ name: "Groceries", period: "monthly", limitMinor: 40_000, spentMinor: 6_000, usedPercent: 15 }]);
    expect(summary.otherCurrencyEntries).toBe(1);
    expect(summary.countedEntries).toBe(8);
  });

  it("is deterministic and contains no account numbers, raw transactions or merchants", () => {
    const text = summaryText(buildFinancialSummary(input));
    expect(summaryText(buildFinancialSummary({ ...input, transactions: [...TRANSACTIONS].reverse() }))).toBe(text);
    expect(text).not.toMatch(/\d{5,}/);
    expect(text).not.toMatch(/4111|1234|5678|9988|20931|SYNTHETIC MART|Synthetic Mart|POS|CARD 4/i);
    expect(text).not.toContain("Transfers");
    expect(text).not.toContain("Future");
    expect(text).not.toContain("Old");
    expect(text).toContain("- 2026-10: income 5,000.00 USD, spending 2,623.45 USD, net 2,376.55 USD");
    expect(text).toContain("- Groceries (monthly): spent 60.00 USD of 400.00 USD (15%)");
    expect(text).toContain("Entries in other currencies are not included.");
    // One line per month or category: never one line per transaction.
    expect(text.split("\n").length).toBeLessThan(20);
  });

  it("redacts digits, e-mail addresses and links from category names", () => {
    expect(redactLabel("Card 1234-5678")).toBe("Card -");
    expect(redactLabel("Pay dev@example.com now")).toBe("Pay now");
    expect(redactLabel("see https://bank.example/acct/123")).toBe("see");
    expect(redactLabel("１２３４")).toBe("Other");
    expect(redactLabel("x".repeat(80))).toHaveLength(40);
    expect(formatMinor(123_456_789_01)).toBe("123,456,789.01");
    expect(formatMinor(-5)).toBe("-0.05");
  });
});
