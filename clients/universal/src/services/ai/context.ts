// The financial context a device AI provider may receive (docs/architecture/ai-architecture-v2.md §7.4):
// a deterministic, minimized, redacted summary computed here from data the app already holds. Numbers
// are computed in code; the model only interprets them. Aggregates only: monthly income and spending,
// the top spending categories and budget use. Never account names or numbers, raw transactions,
// descriptions or merchants. Category names are user text, so digit runs, e-mail addresses and URLs
// are removed from them.
import { basisCents, isCounted, kindOf } from "@billie/finance-core";
import type { Transaction } from "@billie/shared-types";

export interface BudgetUse { category: string | null; period: string; limitMinor: number; spentMinor: number }

export interface SummaryInput {
  transactions: readonly Transaction[];
  /** The summary's currency; other currencies are left out (counted in `otherCurrencyEntries`). */
  currency: string;
  /** YYYY-MM-DD; the last month of the summary. */
  today: string;
  months?: number;
  /** Which currency an entry is in (defaults to `currency`). */
  currencyOf?: (transaction: Transaction) => string;
  /** How a category name is shown (e.g. translated defaults). */
  label?: (category: string) => string;
  budgets?: readonly BudgetUse[];
}

export interface FinancialSummary {
  currency: string;
  months: { month: string; incomeMinor: number; spendingMinor: number; netMinor: number }[];
  topCategories: { name: string; spendingMinor: number; sharePercent: number }[];
  otherCategoriesMinor: number;
  budgets: { name: string; period: string; limitMinor: number; spentMinor: number; usedPercent: number }[];
  countedEntries: number;
  otherCurrencyEntries: number;
}

const TOP = 5;
const MAX_LABEL = 40;

/** A category name with anything that could identify an account or a person removed. */
export function redactLabel(name: string): string {
  const cleaned = name
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, " ")
    .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
    .replace(/[0-9０-９]+/g, " ")
    .replace(/[#*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LABEL)
    .trim();
  return cleaned || "Other";
}

const monthOf = (day: string) => day.slice(0, 7);

function monthsUpTo(today: string, count: number): string[] {
  const [year, month] = today.split("-").map(Number);
  const list: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const index = year * 12 + (month - 1) - i;
    list.push(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`);
  }
  return list;
}

export function buildFinancialSummary(input: SummaryInput): FinancialSummary {
  const count = Math.max(1, Math.min(input.months ?? 6, 24));
  const months = monthsUpTo(input.today, count);
  const inRange = new Set(months);
  const currencyOf = input.currencyOf ?? (() => input.currency);
  const label = input.label ?? ((name: string) => name);
  const rows = new Map(months.map((month) => [month, { incomeMinor: 0, spendingMinor: 0 }]));
  const categories = new Map<string, number>();
  let counted = 0;
  let otherCurrency = 0;
  for (const transaction of input.transactions) {
    const month = monthOf(transaction.bookedOn);
    if (!inRange.has(month) || transaction.bookedOn > input.today || !isCounted(transaction)) continue;
    if (currencyOf(transaction) !== input.currency) { otherCurrency += 1; continue; }
    counted += 1;
    const row = rows.get(month)!;
    // Counted at the spending basis (settled amount once settled), like the dashboard and Reports.
    const amount = basisCents(transaction);
    if (kindOf(transaction) === "income") row.incomeMinor += amount;
    else {
      // Expenses are negative and refunds positive: both move spending the same way as on the dashboard.
      row.spendingMinor -= amount;
      const name = redactLabel(label(transaction.category));
      categories.set(name, (categories.get(name) ?? 0) - amount);
    }
  }
  const totalSpending = [...categories.values()].reduce((sum, value) => sum + Math.max(0, value), 0);
  const ranked = [...categories.entries()].filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const topCategories = ranked.slice(0, TOP).map(([name, spendingMinor]) => ({
    name, spendingMinor, sharePercent: totalSpending > 0 ? Math.round((spendingMinor / totalSpending) * 100) : 0,
  }));
  const otherCategoriesMinor = ranked.slice(TOP).reduce((sum, [, value]) => sum + value, 0);
  const budgets = (input.budgets ?? []).filter((budget) => budget.limitMinor > 0).slice(0, 10).map((budget) => ({
    name: budget.category ? redactLabel(label(budget.category)) : "All spending",
    period: budget.period,
    limitMinor: budget.limitMinor,
    spentMinor: budget.spentMinor,
    usedPercent: Math.round((budget.spentMinor / budget.limitMinor) * 100),
  }));
  return {
    currency: input.currency,
    months: months.map((month) => { const row = rows.get(month)!; return { month, ...row, netMinor: row.incomeMinor - row.spendingMinor }; }),
    topCategories, otherCategoriesMinor, budgets, countedEntries: counted, otherCurrencyEntries: otherCurrency,
  };
}

/** Minor units as "1,234.56", with group separators so no long digit run appears. */
export function formatMinor(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const absolute = Math.abs(Math.round(minor));
  const whole = Math.floor(absolute / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${whole}.${String(absolute % 100).padStart(2, "0")}`;
}

/** The summary as plain text: exactly what is sent, and what the preview shows. Deterministic. */
export function summaryText(summary: FinancialSummary): string {
  const money = (minor: number) => `${formatMinor(minor)} ${summary.currency}`;
  const lines = [`Financial summary computed by BillieWeather (currency ${summary.currency}).`, "Monthly totals:"];
  for (const row of summary.months) lines.push(`- ${row.month}: income ${money(row.incomeMinor)}, spending ${money(row.spendingMinor)}, net ${money(row.netMinor)}`);
  if (summary.topCategories.length) {
    lines.push("Top spending categories over these months:");
    for (const row of summary.topCategories) lines.push(`- ${row.name}: ${money(row.spendingMinor)} (${row.sharePercent}%)`);
    if (summary.otherCategoriesMinor > 0) lines.push(`- Other categories: ${money(summary.otherCategoriesMinor)}`);
  }
  if (summary.budgets.length) {
    lines.push("Budgets (current period):");
    for (const row of summary.budgets) lines.push(`- ${row.name} (${row.period}): spent ${money(row.spentMinor)} of ${money(row.limitMinor)} (${row.usedPercent}%)`);
  }
  if (summary.otherCurrencyEntries > 0) lines.push(`Entries in other currencies are not included.`);
  return lines.join("\n");
}
