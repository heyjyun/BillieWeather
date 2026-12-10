import { basisCents, basisCurrency, convertFx, buildSnapshot, isCounted, kindOf, newestFirst } from "@billie/finance-core";
import type { Transaction, Statement, Currency } from "@billie/shared-types";
import type { useFinance } from "../hooks/useFinance";
import type { Account, RecurringRule } from "../services/ledger";

const LIQUID = ["cash", "checking", "savings", "payment_app"];
import { project, position, recurringSteps, schedule, within, type ForecastRule, type Sources, type Scope, type Day, type Position } from "./model";

import { localCryptoValues } from "../services/localCryptoPortfolio";
import { FxCache } from "../services/fxCache";
import { decimalToStorageCents } from "../services/fxLedger";

export function currencyLookup(
  accounts: Pick<Account, "id" | "currency">[],
  statements: Pick<Statement, "id" | "currency">[],
  base: string,
) {
  const accountCodes = new Map(accounts.map((a) => [a.id, a.currency]));
  const statementCodes = new Map(statements.map((s) => [s.id, s.currency]));
  return (tx: Transaction) => tx.sourceCurrency === undefined
    ? statementCodes.get(tx.statementId) ?? accountCodes.get(tx.accountId ?? -1) ?? base
    : tx.sourceCurrency ?? "";
}

/**
 * The currency a row counts in for income/expense totals (finance-core spendingBasis; Rails OverviewData.in_currency):
 * the settled currency once the bank settled it, else the recorded currency (currencyLookup).
 */
export function countedCurrencyLookup(...args: Parameters<typeof currencyLookup>) {
  const recorded = currencyLookup(...args);
  return (tx: Transaction) => basisCurrency(tx, recorded(tx)) ?? "";
}

export function localSources(
  finance: ReturnType<typeof useFinance>,
  scope: Scope,
  today: string,
  label: (name: string) => string,
): Sources {
  const { transactions, statements, accounts, currency, categoryTree, store } = finance;
  const code = countedCurrencyLookup(accounts, statements, currency ?? scope.currency);
  const recordedCode = currencyLookup(accounts, statements, currency ?? scope.currency);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const scoped = transactions.filter(
    (t) => (!scope.account || String(t.accountId) === scope.account) && code(t) === scope.currency,
  );
  const selected = scoped.filter((t) => within(t.bookedOn, scope.period));
  const snapshot = () =>
    buildSnapshot({
      transactions: selected,
      statements: [],
      currency: scope.currency as Currency,
      period: scope.period,
    });
  function aggregate(rows: Transaction[]): Day[] {
    const grouped = new Map<string, Day>();
    for (const tx of rows) {
      const day = grouped.get(tx.bookedOn) ?? { date: tx.bookedOn, income: 0, expenses: 0, counted: false };
      if (isCounted(tx)) {
        day.counted = true;
        if (kindOf(tx) === "income") day.income += basisCents(tx);
        else day.expenses -= basisCents(tx);
      }
      grouped.set(tx.bookedOn, day);
    }
    return [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  let days: Day[] | undefined;
  function flow() {
    return (days ??= aggregate(scoped));
  }
  // Rows posted from (or matched to) a recurring rule: real history, but CashFlowForecast keeps them
  // out of the average because the rule's own schedule projects them.
  //
  // Also, like Financing::LoanPayments#forecast_exclusion_ids: the entries a recorded repayment wrote
  // (interest / fees / escrow expenses, principal transfer) for a loan whose payments an active
  // repayment rule projects. The rule's step already carries the whole payment once.
  async function recurringPosted(rules: RecurringRule[]): Promise<Set<number>> {
    if (!store?.sql) return new Set(scoped.filter((t) => t.origin === "recurring").map((t) => t.id));
    const rows = await store.sql.select<{ id: number }>("SELECT id FROM transactions WHERE recurring_rule_id IS NOT NULL");
    const ids = new Set(rows.map((r) => Number(r.id)));
    const projected = new Set(rules.filter((rule) => !rule.paused && (rule.endOn == null || rule.endOn >= today)).flatMap((rule) => {
      const from = byId.get(rule.template.accountId), to = rule.template.toAccountId == null ? undefined : byId.get(rule.template.toAccountId);
      return rule.template.kind === "transfer" && from && LIQUID.includes(from.type) && to?.type === "loan" ? [to.id] : [];
    }));
    if (projected.size) {
      const written = await store.sql.select<{ id: number; loan: number }>(
        "SELECT t.id AS id, json_extract(s.value, '$.loanAccountId') AS loan FROM settings s, json_each(s.value, '$.created') c " +
          "JOIN transactions t ON t.uuid = c.value WHERE s.key LIKE 'loan_repayment:%'");
      for (const row of written) if (projected.has(Number(row.loan))) ids.add(Number(row.id));
    }
    return ids;
  }
  // The rules CashFlowForecast#recurring_projection counts, limited to this scope: income and expense
  // rules, plus a liquid-to-loan transfer (a repayment leaves the tracked cash). Other transfers stay
  // inside the balance; unknown amounts are left out rather than coerced to zero.
  function forecastRule(rule: RecurringRule): ForecastRule | null {
    const t = rule.template;
    const account = byId.get(t.accountId);
    if (rule.paused || !account || (account.currency ?? currency) !== scope.currency || (scope.account && String(account.id) !== scope.account)) return null;
    const to = t.toAccountId == null ? undefined : byId.get(t.toAccountId);
    const repayment = t.kind === "transfer" && LIQUID.includes(account.type) && to?.type === "loan";
    if (t.kind !== "income" && t.kind !== "expense" && !repayment) return null;
    const kind = t.amountKind ?? "fixed";
    if (kind === "unknown") return null;
    const amount = (kind === "variable" || kind === "estimated") && t.estimatedMinCents != null && t.estimatedMaxCents != null
      ? (t.estimatedMinCents + t.estimatedMaxCents) / 2
      : t.amountCents;
    if (!Number.isFinite(amount)) return null;
    const cents = t.kind === "income" ? Math.abs(amount) : -Math.abs(amount);
    return { startOn: rule.startOn, nextOn: rule.nextOn, endOn: rule.endOn, frequency: rule.frequency, interval: rule.interval, cents };
  }
  function holdings(): Position {
    const future = new Map<number, number>();
    const mixed = new Set<number>();
    for (const t of transactions) {
      if (t.accountId == null) continue;
      if (recordedCode(t) !== (byId.get(t.accountId)?.currency ?? currency)) mixed.add(t.accountId);
      if (t.bookedOn > today) future.set(t.accountId, (future.get(t.accountId) ?? 0) + t.amountCents);
    }
    return {
      extraCash: null,
      cashOverride: null,
      holdings: accounts
        .filter(
          (a) => (!scope.account || String(a.id) === scope.account) && (a.currency ?? currency) === scope.currency,
        )
        .map((a) => ({
          type: a.type,
          liability: a.accountClass === "liability",
          // Archiving only hides an account; inclusion follows "include in net worth" (same as Rails).
          included: a.includeInNetWorth,
          archived: a.archived,
          balance:
            a.unassigned ||
            mixed.has(a.id) ||
            a.openingBalanceSource === "unknown" ||
            (a.openingBalanceOn && a.openingBalanceOn > today)
              ? null
              : a.balanceCents - (future.get(a.id) ?? 0),
        })),
    };
  }
  return {
    flow: async () => flow(),
    position: async () => {
      const result = holdings();
      const selected = new Map(accounts.filter(account => account.cryptoKind && account.currency === scope.currency && (!scope.account || String(account.id) === scope.account)).map(account => [account.id, account]));
      if (!selected.size || !store?.sql) return result;
      const crypto = (await localCryptoValues(store.sql, today)).filter(holding => selected.has(holding.accountId));
      if (!crypto.length) return result;
      const sheet = scope.currency === "USD" ? null : await new FxCache(store.sql).asOf(today);
      for (const holding of crypto) {
        const converted = convertFx(holding.value, "USD", scope.currency, today, sheet).converted_amount;
        result.holdings.push({ type: "investment", liability: false, archived: selected.get(holding.accountId)!.archived, included: holding.included,
          balance: converted === null ? null : decimalToStorageCents(converted) });
      }
      return result;
    },
    spending: async () =>
      snapshot().categories.map((cat) => ({
        amount: cat.amountCents,
        path: [...categoryTree.ancestors(cat.name), cat.name].map((name) => ({ name, label: label(name) })),
      })),
    recent: async () =>
      [...selected]
        .sort(newestFirst)
        .slice(0, 6)
        .map((tx) => ({
          id: tx.id,
          date: tx.bookedOn,
          name: tx.description,
          category: label(tx.category),
          account: byId.get(tx.accountId ?? -1)?.name ?? null,
          amount: basisCents(tx),
        })),
    bills: async () =>
      (await store.ledger.recurringRules())
        .flatMap((rule) => {
          const account = byId.get(rule.template.accountId);
          if (
            rule.paused ||
            rule.template.kind !== "expense" ||
            !account ||
            account.currency !== scope.currency ||
            (scope.account && String(account.id) !== scope.account)
          )
            return [];
          return schedule(rule.startOn, rule.nextOn, rule.endOn, rule.frequency, rule.interval, today).map(
            (date) => ({ date, name: rule.name, amount: rule.template.amountCents, account: account.name }),
          );
        })
        .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)),
    budget: async () => {
      if (scope.account || scope.currency !== currency) return null;
      const budgets = (await store.ledger.budgets(today)).filter(
        (b) => b.period === "month" && !b.category && b.projectId === null,
      );
      if (budgets.length !== 1) return null;
      const b = budgets[0],
        spent = buildSnapshot({
          transactions: scoped,
          statements: [],
          currency,
          period: { startDate: b.from, endDate: b.to },
        }).expensesCents;
      return b.amountCents - spent;
    },
    forecastBasis: "device",
    forecast: async () => {
      const all = await store.ledger.recurringRules();
      const posted = await recurringPosted(all);
      const rules = all.flatMap((rule) => forecastRule(rule) ?? []);
      return project(flow(), position(holdings()).available, today, {
        baseline: aggregate(scoped.filter((t) => !posted.has(t.id))),
        recurring: recurringSteps(rules, today),
      });
    },
    insight: async () => null,
  };
}
