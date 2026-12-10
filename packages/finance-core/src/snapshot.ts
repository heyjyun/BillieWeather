// Port of app/services/finance/snapshot.rb. Transfers and excluded rows never count
// toward income, spending, months, or categories.
import { defaultKindOfName } from "./taxonomy";
import type { Category, CategoryTotal, Currency, IsoDate, MonthlyTotal, Period, Snapshot, Statement, Transaction, TransactionKind } from "@billie/shared-types";

/** The stored kind, or the legacy rule for rows without one (financial-schema.json legacyKind). */
export const kindOf = (transaction: Transaction): TransactionKind =>
  transaction.kind ?? (defaultKindOfName(transaction.category) === "transfer" ? "transfer" : transaction.amountCents > 0 ? "income" : "expense");

/**
 * What a row contributes to income, expense and spending (docs/architecture/multi-currency-ledger.md §4; Rails
 * Finance::Amounts::Sql BASIS_AMOUNT and currency, Finance::Transaction.included): the bank's confirmed settlement
 * in its settled currency when there is one, else the recorded amount in the recorded currency. A cancelled row
 * never counts. FinanceLedger#ledgerEntries and the Transaction readers below both use this one definition.
 */
export function spendingBasis(facts: {
  amountMinor: number;
  currency: string | null;
  settledMinor?: number | null;
  settledCurrency?: string | null;
  postingStatus?: string | null;
}): { amountMinor: number; currency: string | null; cancelled: boolean } {
  const settled = facts.settledMinor ?? null;
  return {
    amountMinor: settled ?? facts.amountMinor,
    currency: settled === null ? facts.currency : facts.settledCurrency ?? null,
    cancelled: facts.postingStatus === "cancelled",
  };
}

const basisOf = (transaction: Transaction, currency: string | null = null) =>
  spendingBasis({ amountMinor: transaction.amountCents, currency, settledMinor: transaction.settledAmountCents,
    settledCurrency: transaction.settledCurrency, postingStatus: transaction.bankPostingStatus });

/** The amount a row counts at in totals (spendingBasis): the settled amount once settled, else the recorded one. */
export const basisCents = (transaction: Transaction): number => basisOf(transaction).amountMinor;

/** The currency of basisCents: the settled currency once settled, else `recorded` (the row's recorded currency). */
export const basisCurrency = (transaction: Transaction, recorded: string | null): string | null => basisOf(transaction, recorded).currency;

/** The bank cancelled the row: it never counts (Rails Finance::Transaction.included). */
export const isCancelled = (transaction: Transaction): boolean => basisOf(transaction).cancelled;

/** Counted in income/expense totals: only income, expense and refund kinds, never excluded or cancelled rows. */
export const isCounted = (transaction: Transaction) =>
  !transaction.excluded && !isCancelled(transaction) && ["income", "expense", "refund"].includes(kindOf(transaction));

export function inPeriod(transaction: Transaction, period: Pick<Period, "startDate" | "endDate">): boolean {
  return (!period.startDate || transaction.bookedOn >= period.startDate) && (!period.endDate || transaction.bookedOn <= period.endDate);
}

const newestFirst = (a: Transaction, b: Transaction) => (a.bookedOn === b.bookedOn ? b.id - a.id : a.bookedOn < b.bookedOn ? 1 : -1);

export function buildSnapshot(input: {
  transactions: readonly Transaction[];
  statements: readonly Statement[];
  period: Pick<Period, "startDate" | "endDate">;
  currency: Currency;
}): Snapshot {
  const filtered = Boolean(input.period.startDate || input.period.endDate);
  const all = input.transactions.filter((transaction) => inPeriod(transaction, input.period));
  const counted = all.filter(isCounted);

  let incomeCents = 0;
  let expensesCents = 0;
  let periodStart: IsoDate | null = null;
  let periodEnd: IsoDate | null = null;
  const months = new Map<IsoDate, MonthlyTotal>();
  const categories = new Map<Category, number>();
  const incomeCategories = new Map<Category, number>();
  for (const transaction of counted) {
    if (periodStart === null || transaction.bookedOn < periodStart) periodStart = transaction.bookedOn;
    if (periodEnd === null || transaction.bookedOn > periodEnd) periodEnd = transaction.bookedOn;
    const month = `${transaction.bookedOn.slice(0, 7)}-01`;
    const entry = months.get(month) ?? { month, incomeCents: 0, expensesCents: 0, netCents: 0 };
    // Income and expense come from the kind; a refund (money in) reduces spending in its category.
    const amountCents = basisCents(transaction);
    if (kindOf(transaction) === "income") {
      incomeCents += amountCents;
      entry.incomeCents += amountCents;
      incomeCategories.set(transaction.category, (incomeCategories.get(transaction.category) ?? 0) + amountCents);
    } else if (amountCents !== 0) {
      expensesCents -= amountCents;
      entry.expensesCents -= amountCents;
      categories.set(transaction.category, (categories.get(transaction.category) ?? 0) - amountCents);
    }
    entry.netCents = entry.incomeCents - entry.expensesCents;
    months.set(month, entry);
  }

  const categoryTotals: CategoryTotal[] = [...categories.entries()]
    .filter(([, amountCents]) => amountCents !== 0)
    .map(([name, amountCents]) => ({ name, amountCents, share: expensesCents > 0 ? amountCents / expensesCents : null }))
    .sort((a, b) => b.amountCents - a.amountCents || a.name.localeCompare(b.name));

  const latestBalance = [...input.statements]
    .filter((statement) => statement.closingBalanceCents !== null && statement.closingBalanceOn !== null)
    .sort((a, b) => (a.closingBalanceOn! < b.closingBalanceOn! ? 1 : a.closingBalanceOn! > b.closingBalanceOn! ? -1 : b.id - a.id))[0];

  return {
    currency: input.currency,
    incomeCents,
    expensesCents,
    netCents: incomeCents - expensesCents,
    transactionCount: all.length,
    statementCount: filtered ? new Set(all.map((transaction) => transaction.statementId)).size : input.statements.length,
    uncategorizedCount: counted.filter((transaction) => transaction.category === "Uncategorized").length,
    taxReviewCount: all.filter((transaction) => transaction.taxReview && !transaction.excluded).length,
    excludedCount: all.filter((transaction) => transaction.excluded).length,
    transferCount: all.filter((transaction) => ["transfer", "card_payment"].includes(kindOf(transaction)) && !transaction.excluded).length,
    periodStart,
    periodEnd,
    categories: categoryTotals,
    incomeCategories: [...incomeCategories.entries()].filter(([, amountCents]) => amountCents > 0)
      .map(([name, amountCents]) => ({ name, amountCents, share: incomeCents > 0 ? amountCents / incomeCents : null }))
      .sort((a, b) => b.amountCents - a.amountCents || a.name.localeCompare(b.name)),
    monthly: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    recentTransactions: [...all].sort(newestFirst).slice(0, 8),
    balanceCents: latestBalance?.closingBalanceCents ?? null,
    balanceOn: latestBalance?.closingBalanceOn ?? null,
  };
}

export { newestFirst };
