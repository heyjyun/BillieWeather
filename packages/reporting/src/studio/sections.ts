// Reports 2.0 — the 13 standard report sections, built only from engine queries over Facts.
//
// A section whose data does not exist in the workspace returns `datasets: null` with a note (never invented
// figures). The definition's filters apply to every section. Comparison columns appear when the definition
// has a comparison (major_changes falls back to previous_period because it is a comparison by nature).
//
// Dataset keys and columns (UI workstream A and export workstream E render from this list).
// Column naming follows engine.ts: `<dim>` = label, `<dim>__key` = stable key; `<metric>`; with comparison
// `<metric>__comparison`, `<metric>__change`, `<metric>__change_pct`. "[cmp]" marks datasets that carry the
// comparison columns when the definition has a comparison.
//
// executive_summary
//   kpis                 no dimension, one row: total_income, total_spending, surplus, savings_rate
//                        (+ net_worth when facts have balances or accounts) [cmp]
// income_expense
//   totals               one row: total_income, total_spending, surplus, savings_rate [cmp]
//   monthly              date(month): total_income, total_spending, surplus [cmp, aligned by month position]
// income_sources        (null when the period has no income)
//   by_category          category(level 1): total_income — income entries only, top 12 + Other [cmp]
//   by_merchant          merchant: total_income — income entries only, top 10 + Other
// spending_composition  (null when the period has no spending)
//   by_category          category(level 1): total_spending — expense+refund entries, top 12 + Other [cmp]
//   monthly              date(month) × category(level 1): total_spending; categories outside the top 8 of the
//                        period fold into "__other__"
// cash_flow_history
//   monthly              date(month): cash_inflows, cash_outflows, net_cash_flow [cmp]
// net_worth_history     (null without balance history, or with no balance point in the period)
//   series               date(month): assets, liabilities, net_worth (point-in-time per month; null where
//                        no balance point exists)
// assets_liabilities    (null without account balances)
//   accounts             account, account__key, institution, type, side ("asset"|"liability"), balance (money,
//                        liabilities as the positive amount owed; null = unknown), original_currency
//   totals               one row: assets, liabilities, net_worth at the period end
// budget_vs_actual      (null without budgets, or with no budget period overlapping the report period)
//   lines                period_start, period_end, category, category__key, budget_amount, budget_actual,
//                        budget_variance (= budgeted − actual), utilization (ratio actual/budgeted)
// recurring_expenses    (null when there are neither recurring rules nor recurring-flagged entries)
//   items                name, category, cadence, monthly_amount (money), next_due — expense rules only
//                        (omitted when facts.recurring is null)
//   monthly              date(month): recurring_spending (entries flagged recurring)
// major_changes         (null for all-time reports: there is no comparison period)
//   changes              category, category__key, flow ("income"|"expense"), current, comparison, change,
//                        change_pct — level-1 categories whose total changed, largest absolute change first, top 10
// merchant_analysis     (null when the period has no spending)
//   by_merchant          merchant: total_spending, transaction_count, average_transaction — expense+refund
//                        entries, top 20 + Other [cmp]
// transaction_register
//   transactions         engine REGISTER_COLUMNS (date, description, merchant, category, account, transaction_type,
//                        tags, amount, original_amount, original_currency, id), newest first, ≤ 10 000 rows
// data_quality          (always present)
//   items                item (label = key), item__key, count (count|null), detail (string|null) for:
//                        missing_amounts, missing_rates, uncategorized, unknown_balances, truncated,
//                        earliest_data, balances, budgets, recurring
import type { Filter, MetricId, Query, SectionId } from "./definition";
import type { CellValue, Dataset, ResultColumn, SectionResult } from "./facts";
import { CATEGORY_SEPARATOR, OTHER_KEY, UNCATEGORIZED_KEY, matchesFilters, runQuery, transactionRegister, type Note, type RunContext } from "./engine";
import { comparisonPeriod, inPeriod } from "./period";
import { LIMITS } from "./validate";

export const SECTION_DATASETS: Record<SectionId, readonly string[]> = {
  executive_summary: ["kpis"],
  income_expense: ["totals", "monthly"],
  income_sources: ["by_category", "by_merchant"],
  spending_composition: ["by_category", "monthly"],
  cash_flow_history: ["monthly"],
  net_worth_history: ["series"],
  assets_liabilities: ["accounts", "totals"],
  budget_vs_actual: ["lines"],
  recurring_expenses: ["items", "monthly"],
  major_changes: ["changes"],
  merchant_analysis: ["by_merchant"],
  transaction_register: ["transactions"],
  data_quality: ["items"],
};

const MONTH = { id: "date" as const, granularity: "month" as const };
const CATEGORY = { id: "category" as const, level: 1 as const };
const INCOME_ONLY: Filter = { dimension: "transaction_type", op: "in", values: ["income"] };
const SPENDING_ONLY: Filter = { dimension: "transaction_type", op: "in", values: ["expense", "refund"] };

function unavailable(section: string, key: string, params?: Record<string, string | number>): SectionResult {
  return { section, datasets: null, notes: [params ? { key, params } : { key }] };
}

function query(ctx: RunContext, q: Omit<Query, "filters"> & { filters?: Filter[] }, comparison = true): Dataset {
  const withComparison = comparison && ctx.comparison !== null;
  return runQuery({ ...q, filters: [...ctx.filters, ...(q.filters ?? [])], comparison: withComparison }, ctx.facts, ctx.period, ctx.comparison);
}

function hasEntries(ctx: RunContext, extra: Filter): boolean {
  const filters = [...ctx.filters, extra];
  return ctx.facts.transactions.some((t) => inPeriod(t.date, ctx.period) && matchesFilters(t, filters));
}

function plain(columns: Array<[string, ResultColumn["kind"], string, ResultColumn["unit"]?]>): ResultColumn[] {
  return columns.map(([key, kind, ref, unit]) => (unit ? { key, kind, ref, unit } : { key, kind, ref }));
}

// ---------------------------------------------------------------------------------------------

function executiveSummary(ctx: RunContext): SectionResult {
  const metrics: MetricId[] = ["total_income", "total_spending", "surplus", "savings_rate"];
  if (ctx.facts.balances !== null || ctx.facts.accounts !== null) metrics.push("net_worth");
  const notes: Note[] = metrics.includes("net_worth") ? [] : [{ key: "balances_unavailable" }];
  return { section: "executive_summary", datasets: { kpis: query(ctx, { metrics, dimensions: [] }) }, notes };
}

function incomeExpense(ctx: RunContext): SectionResult {
  return {
    section: "income_expense",
    datasets: {
      totals: query(ctx, { metrics: ["total_income", "total_spending", "surplus", "savings_rate"], dimensions: [] }),
      monthly: query(ctx, { metrics: ["total_income", "total_spending", "surplus"], dimensions: [MONTH] }),
    },
    notes: [],
  };
}

function incomeSources(ctx: RunContext): SectionResult {
  if (!hasEntries(ctx, INCOME_ONLY)) return unavailable("income_sources", "no_income");
  return {
    section: "income_sources",
    datasets: {
      by_category: query(ctx, { metrics: ["total_income"], dimensions: [CATEGORY], filters: [INCOME_ONLY], top: { n: 12, other: true } }),
      by_merchant: query(ctx, { metrics: ["total_income"], dimensions: [{ id: "merchant" }], filters: [INCOME_ONLY], top: { n: 10, other: true } }, false),
    },
    notes: [],
  };
}

function spendingComposition(ctx: RunContext): SectionResult {
  if (!hasEntries(ctx, SPENDING_ONLY)) return unavailable("spending_composition", "no_spending");
  const byCategory = query(ctx, { metrics: ["total_spending"], dimensions: [CATEGORY], filters: [SPENDING_ONLY], top: { n: 12, other: true } });
  const ranked = runQuery({ metrics: ["total_spending"], dimensions: [CATEGORY], filters: [...ctx.filters, SPENDING_ONLY] }, ctx.facts, ctx.period, null);
  const top = new Set(ranked.rows.slice(0, 8).map((row) => row[1] as string));
  const monthly = query(ctx, { metrics: ["total_spending"], dimensions: [MONTH, CATEGORY], filters: [SPENDING_ONLY] }, false);
  // Fold categories outside the top 8 into one "Other" series per month (total_spending is additive and a
  // category is single-valued, so summing the folded rows is exact; unknown stays unknown).
  const folded = new Map<string, { row: CellValue[]; ids: string[] }>();
  const rows: CellValue[][] = [];
  const contributors: string[][] = [];
  monthly.rows.forEach((row, i) => {
    if (top.has(row[3] as string)) { rows.push(row); contributors.push(monthly.contributors?.[i] ?? []); return; }
    const month = row[1] as string;
    const entry = folded.get(month) ?? { row: [row[0], month, null, OTHER_KEY, null], ids: [] };
    const value = row[4] as number | null;
    if (value !== null) entry.row[4] = ((entry.row[4] as number | null) ?? 0) + value;
    entry.ids.push(...(monthly.contributors?.[i] ?? []));
    folded.set(month, entry);
  });
  for (const { row, ids } of folded.values()) { rows.push(row); contributors.push(ids.slice(0, 500)); }
  const paired = rows.map((row, i) => ({ row, ids: contributors[i] })).sort((a, b) => (a.row[1] as string).localeCompare(b.row[1] as string));
  return { section: "spending_composition", datasets: { by_category: byCategory, monthly: { ...monthly, rows: paired.map((p) => p.row), contributors: paired.map((p) => p.ids) } }, notes: [] };
}

function cashFlowHistory(ctx: RunContext): SectionResult {
  return { section: "cash_flow_history", datasets: { monthly: query(ctx, { metrics: ["cash_inflows", "cash_outflows", "net_cash_flow"], dimensions: [MONTH] }) }, notes: [{ key: "cash_flow_excludes_transfers" }] };
}

function netWorthHistory(ctx: RunContext): SectionResult {
  const points = ctx.facts.balances;
  if (points === null) return unavailable("net_worth_history", "balance_history_unavailable");
  if (!points.some((p) => inPeriod(p.on, ctx.period))) return unavailable("net_worth_history", "no_balance_points");
  const series = runQuery({ metrics: ["assets", "liabilities", "net_worth"], dimensions: [MONTH] }, ctx.facts, ctx.period, null);
  return { section: "net_worth_history", datasets: { series }, notes: [] };
}

function assetsLiabilities(ctx: RunContext): SectionResult {
  const accounts = ctx.facts.accounts;
  if (accounts === null) return unavailable("assets_liabilities", "balances_unavailable");
  const columns = plain([
    ["account", "dimension", "account"], ["account__key", "dimension", "account"], ["institution", "dimension", "institution"],
    ["type", "dimension", "account_type"], ["side", "dimension", "side"], ["balance", "metric", "balance", "money"], ["original_currency", "dimension", "currency"],
  ]);
  const sorted = [...accounts].sort((a, b) => (a.side !== b.side ? (a.side === "asset" ? -1 : 1) : (b.balance ?? -Infinity) - (a.balance ?? -Infinity) || a.name.localeCompare(b.name, "en")));
  const unknown = accounts.filter((a) => a.balance === null).length;
  const notes: Note[] = [{ key: "balances_as_of", params: { on: ctx.facts.coverage.end } }, { key: "credit_limits_not_liabilities" }];
  if (unknown) notes.push({ key: "unknown_balances", params: { count: unknown } });
  const sum = (side: "asset" | "liability") => {
    const list = accounts.filter((a) => a.side === side);
    const values = list.filter((a) => a.balance !== null).map((a) => a.balance as number);
    return list.length && !values.length ? null : values.reduce((x, y) => x + y, 0);
  };
  const assets = sum("asset"), liabilities = sum("liability");
  const accountsDataset: Dataset = {
    columns,
    rows: sorted.map((a) => [a.name, a.id, a.institution, a.type, a.side, a.balance, a.originalCurrency]),
    totals: { assets, liabilities, net_worth: assets === null && liabilities === null ? null : (assets ?? 0) - (liabilities ?? 0) },
    overlapping: false, notes, complete: unknown === 0,
  };
  const totals = runQuery({ metrics: ["assets", "liabilities", "net_worth"], dimensions: [], filters: ctx.filters }, ctx.facts, ctx.period, null);
  return { section: "assets_liabilities", datasets: { accounts: accountsDataset, totals }, notes: [] };
}

function budgetVsActual(ctx: RunContext): SectionResult {
  const budgets = ctx.facts.budgets;
  if (budgets === null) return unavailable("budget_vs_actual", "budgets_unavailable");
  const categoryFilters = ctx.filters.filter((f) => f.dimension === "category");
  const lines = budgets.filter((line) => line.periodEnd >= (ctx.period.start ?? "") && line.periodStart <= ctx.period.end && categoryFilters.every((f) => {
    const hit = (line.category.length ? line.category : [UNCATEGORIZED_KEY]).some((name) => f.values.includes(name));
    return f.op === "in" ? hit : !hit;
  }));
  if (!lines.length) return unavailable("budget_vs_actual", "no_budgets_in_period");
  const sorted = [...lines].sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.category.join(CATEGORY_SEPARATOR).localeCompare(b.category.join(CATEGORY_SEPARATOR), "en"));
  const columns = plain([
    ["period_start", "dimension", "date"], ["period_end", "dimension", "date"], ["category", "dimension", "category"], ["category__key", "dimension", "category"],
    ["budget_amount", "metric", "budget_amount", "money"], ["budget_actual", "metric", "budget_actual", "money"], ["budget_variance", "metric", "budget_variance", "money"], ["utilization", "metric", "utilization", "ratio"],
  ]);
  let missing = 0;
  const rows = sorted.map((line): CellValue[] => {
    if (line.budgeted === null || line.actual === null) missing += 1;
    const key = line.category.length ? line.category.join(CATEGORY_SEPARATOR) : null;
    const variance = line.budgeted === null || line.actual === null ? null : line.budgeted - line.actual;
    return [line.periodStart, line.periodEnd, key, key ?? "__none__", line.budgeted, line.actual, variance, line.budgeted && line.actual !== null ? line.actual / line.budgeted : null];
  });
  const total = (pick: (l: typeof lines[number]) => number | null) => { const v = sorted.map(pick).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const budgeted = total((l) => l.budgeted), actual = total((l) => l.actual);
  const notes: Note[] = missing ? [{ key: "missing_amounts", params: { count: missing } }] : [];
  if (ctx.filters.some((f) => f.dimension !== "category")) notes.push({ key: "filter_not_applied", params: { source: "budgets" } });
  return {
    section: "budget_vs_actual",
    datasets: { lines: { columns, rows, totals: { budget_amount: budgeted, budget_actual: actual, budget_variance: budgeted === null || actual === null ? null : budgeted - actual }, overlapping: false, notes, complete: missing === 0 } },
    notes: [],
  };
}

function recurringExpenses(ctx: RunContext): SectionResult {
  const rules = ctx.facts.recurring;
  const flagged = ctx.facts.transactions.some((t) => t.recurring && t.flow === "expense" && inPeriod(t.date, ctx.period));
  if (rules === null && !flagged) return unavailable("recurring_expenses", "recurring_unavailable");
  const datasets: Record<string, Dataset> = {};
  const notes: Note[] = [];
  if (rules !== null) {
    const expenses = rules.filter((r) => r.kind === "expense").sort((a, b) => (b.monthlyAmount ?? -Infinity) - (a.monthlyAmount ?? -Infinity) || a.name.localeCompare(b.name, "en"));
    const unknown = expenses.filter((r) => r.monthlyAmount === null).length;
    const values = expenses.filter((r) => r.monthlyAmount !== null).map((r) => r.monthlyAmount as number);
    datasets.items = {
      columns: plain([["name", "dimension", "recurring"], ["category", "dimension", "category"], ["cadence", "dimension", "cadence"], ["monthly_amount", "metric", "recurring_spending", "money"], ["next_due", "dimension", "date"]]),
      rows: expenses.map((r) => [r.name, r.category.length ? r.category.join(CATEGORY_SEPARATOR) : UNCATEGORIZED_KEY, r.cadence, r.monthlyAmount, r.nextDue]),
      totals: { monthly_amount: expenses.length && !values.length ? null : values.reduce((a, b) => a + b, 0) },
      overlapping: false, notes: unknown ? [{ key: "unknown_amounts", params: { count: unknown } }] : [], complete: unknown === 0,
    };
  } else notes.push({ key: "recurring_rules_unavailable" });
  datasets.monthly = query(ctx, { metrics: ["recurring_spending"], dimensions: [MONTH] }, false);
  return { section: "recurring_expenses", datasets, notes };
}

function majorChanges(ctx: RunContext): SectionResult {
  const comparison = ctx.comparison ?? comparisonPeriod(ctx.period, "previous_period");
  if (!comparison) return unavailable("major_changes", "no_comparison_period");
  const columns = plain([
    ["category", "dimension", "category"], ["category__key", "dimension", "category"], ["flow", "dimension", "transaction_type"],
    ["current", "metric", "amount", "money"], ["comparison", "comparison", "amount", "money"], ["change", "change", "amount", "money"], ["change_pct", "change", "amount", "ratio"],
  ]);
  const rows: CellValue[][] = [];
  const contributors: string[][] = [];
  const notes: Note[] = [{ key: "comparison_period", params: { start: comparison.start ?? "", end: comparison.end } }];
  let complete = true;
  for (const [flow, metric, filter] of [["expense", "total_spending", SPENDING_ONLY], ["income", "total_income", INCOME_ONLY]] as const) {
    const data = runQuery({ metrics: [metric], dimensions: [CATEGORY], filters: [...ctx.filters, filter], comparison: true }, ctx.facts, ctx.period, comparison);
    complete &&= data.complete;
    data.rows.forEach((row, i) => {
      const delta = row[4] as number | null;
      if (delta === null || delta === 0) return;
      rows.push([row[0], row[1], flow, row[2], row[3], delta, row[5]]);
      contributors.push(data.contributors?.[i] ?? []);
    });
    for (const note of data.notes) if (note.key.startsWith("missing")) notes.push(note);
  }
  const order = rows.map((row, i) => ({ row, ids: contributors[i] })).sort((a, b) => Math.abs(b.row[5] as number) - Math.abs(a.row[5] as number) || String(a.row[1]).localeCompare(String(b.row[1]), "en")).slice(0, 10);
  return {
    section: "major_changes",
    datasets: { changes: { columns, rows: order.map((o) => o.row), totals: {}, overlapping: false, contributors: order.map((o) => o.ids), notes, complete } },
    notes: [],
  };
}

function merchantAnalysis(ctx: RunContext): SectionResult {
  if (!hasEntries(ctx, SPENDING_ONLY)) return unavailable("merchant_analysis", "no_spending");
  return {
    section: "merchant_analysis",
    datasets: { by_merchant: query(ctx, { metrics: ["total_spending", "transaction_count", "average_transaction"], dimensions: [{ id: "merchant" }], filters: [SPENDING_ONLY], top: { n: 20, other: true } }) },
    notes: [],
  };
}

function dataQuality(ctx: RunContext): SectionResult {
  const { facts, period } = ctx;
  const scoped = facts.transactions.filter((t) => inPeriod(t.date, period) && matchesFilters(t, ctx.filters));
  const counted = scoped.filter((t) => t.flow === "income" || t.flow === "expense");
  const item = (key: string, count: number | null, detail: string | null): CellValue[] => [key, key, count, detail];
  const rows: CellValue[][] = [
    item("missing_amounts", scoped.filter((t) => t.amount === null).length, null),
    item("missing_rates", facts.quality.missingRates, null),
    item("uncategorized", counted.filter((t) => t.category.length === 0).length, null),
    item("unknown_balances", facts.accounts === null ? null : facts.accounts.filter((a) => a.balance === null).length, null),
    item("truncated", facts.quality.truncated ? 1 : 0, null),
    item("earliest_data", null, facts.quality.earliestData),
    item("balances", null, facts.balances === null ? "unavailable" : "available"),
    item("budgets", null, facts.budgets === null ? "unavailable" : "available"),
    item("recurring", null, facts.recurring === null ? "unavailable" : "available"),
  ];
  const notes: Note[] = facts.quality.notes.map((key) => ({ key }));
  if (period.start && facts.quality.earliestData && period.start < facts.quality.earliestData) notes.push({ key: "period_before_earliest_data", params: { earliest: facts.quality.earliestData } });
  return {
    section: "data_quality",
    datasets: { items: { columns: plain([["item", "dimension", "quality_item"], ["item__key", "dimension", "quality_item"], ["count", "metric", "count", "count"], ["detail", "dimension", "detail"]]), rows, totals: {}, overlapping: false, notes, complete: true } },
    notes: [],
  };
}

const RUNNERS: Record<SectionId, (ctx: RunContext) => SectionResult> = {
  executive_summary: executiveSummary,
  income_expense: incomeExpense,
  income_sources: incomeSources,
  spending_composition: spendingComposition,
  cash_flow_history: cashFlowHistory,
  net_worth_history: netWorthHistory,
  assets_liabilities: assetsLiabilities,
  budget_vs_actual: budgetVsActual,
  recurring_expenses: recurringExpenses,
  major_changes: majorChanges,
  merchant_analysis: merchantAnalysis,
  transaction_register: (ctx) => ({ section: "transaction_register", datasets: { transactions: transactionRegister(ctx.facts, ctx.period, ctx.filters, LIMITS.transactionRows) }, notes: [] }),
  data_quality: dataQuality,
};

export function runSection(section: string, ctx: RunContext): SectionResult {
  const runner = RUNNERS[section as SectionId];
  return runner ? runner(ctx) : unavailable(section, "unknown_section");
}
