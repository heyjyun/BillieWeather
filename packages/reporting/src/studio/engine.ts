// Reports 2.0 — the deterministic report engine (docs/architecture/reports-2.md §Calculation).
//
// Pure and deterministic: it only filters, groups, sums and compares Facts. It never reclassifies an entry,
// never converts currency and never reads the clock (`today`/`generatedAt` are inputs). Ruby never runs this
// code; parity is kept by running packages/reporting/fixtures/parity/*.json here and checking the Ruby fact
// provider against the same synthetic records (test/services/finance/reports/fact_provider_test.rb).
//
// Metric policy (registry/metrics.json):
// - total_income    = Σ amount of `income` entries.
// - total_spending  = Σ amount of `expense` entries; refunds are negative expense entries, so they net within
//                     whatever group they fall in (category, merchant, month…).
// - surplus         = total_income − total_spending.
// - cash_inflows    = income + refunds; cash_outflows = gross expenses (the positive expense amounts);
//                     net_cash_flow = inflows − outflows (= surplus). Transfers, card payments, opening balances,
//                     adjustments and excluded entries are NEVER cash flows here: they move money between the
//                     person's own accounts, and the Rails dashboard (Finance::Snapshot / LedgerReport#monthly)
//                     and the desktop `totals()` leave them out too, so Reports agrees with every other screen.
// - savings_rate    = surplus / total_income; null when income ≤ 0.
// - transaction_count = income + expense entries (including those whose amount is unknown).
// - average_transaction = (income + spending) / entries with a known amount (rounded to a minor unit).
// - recurring_spending = total_spending of entries flagged recurring.
// - project_revenue / project_expenses / project_profit = income / spending / surplus of entries with a project.
// - budget_amount / budget_actual / budget_variance (= budgeted − actual) come from facts.budgets lines
//   overlapping the period; only the date and category dimensions apply to them.
// - assets / liabilities / net_worth are POINT-IN-TIME, never summed over a period: the value at the period
//   end (facts.accounts when the period ends at the facts' coverage end, else the balance point in the period's
//   last month); by date, the point inside each bucket; by account/institution/currency, facts.accounts.
//   Liabilities are the positive amount owed (a credit limit is never a liability).
// - A null amount (no exchange rate) is never zero: it is left out of every sum, counted in a
//   `missing_amounts` note, and the dataset is `complete: false`. A value whose every input is unknown is null.
//
// Dataset shape (also see sections.ts):
// - per dimension two columns: `<dim>` (display label, null for "none"/"other") and `<dim>__key` (the stable key
//   filters and drill-down use: ids for accounts/projects/tags, names for categories, bucket keys for dates).
//   Keys "__none__" (no merchant/project/tag…) and "__other__" (the folded top-N remainder) are reserved.
// - per metric `<metric>`; with comparison also `<metric>__comparison`, `<metric>__change` (absolute) and
//   `<metric>__change_pct` (ratio, null when the comparison value is 0 or unknown).
// - date buckets: day YYYY-MM-DD, week = ISO Monday YYYY-MM-DD, month YYYY-MM, quarter YYYY-Qn, year YYYY.
// - category keys: level 1 = root name, level 2 = "Root › Child", leaf = the full path joined with " › ";
//   an empty path is "Uncategorized". A category filter value matches an entry when it is any name on its path.
// - totals are computed over the UNIQUE entries in scope (tags overlap: `overlapping: true`).
import { CALCULATION_VERSION, type Block, type ComparisonKind, type DimensionId, type DimensionRef, type Filter, type MetricId, type Query, type ReportDefinition, type ResolvedPeriod } from "./definition";
import type { CellValue, Dataset, FactAccountBalance, FactBalancePoint, FactBudgetLine, FactTransaction, ReportFacts, ReportResult, ResultColumn, SectionResult } from "./facts";
import { dimension as dimensionEntry, metric as metricEntry } from "./registry";
import { bucketKey, bucketKeys, comparisonPeriod, inPeriod, monthStart, resolvePeriod } from "./period";
import { factsDigest } from "./digest";
// sections.ts imports this module too; both only use each other's bindings inside functions, so the cycle is safe.
import { runSection } from "./sections";

export const NONE_KEY = "__none__";
export const OTHER_KEY = "__other__";
export const CATEGORY_SEPARATOR = " › ";
export const UNCATEGORIZED_KEY = "Uncategorized";
/** Contributing entry ids kept per row for drill-down. */
export const CONTRIBUTOR_CAP = 500;

export type Note = { key: string; params?: Record<string, string | number> };
export type Window = { start: string | null; end: string };

// ---------------------------------------------------------------------------------------------
// Keys

export type TransactionType = "income" | "expense" | "refund" | "transfer" | "excluded";
export function transactionType(t: FactTransaction): TransactionType {
  if (t.flow === "expense" && t.amount !== null && t.amount < 0) return "refund";
  return t.flow;
}

export function categoryKey(path: readonly string[], level: DimensionRef["level"] = 1): string {
  if (path.length === 0) return UNCATEGORIZED_KEY;
  if (level === "leaf") return path.join(CATEGORY_SEPARATOR);
  return path.slice(0, level === 2 ? 2 : 1).join(CATEGORY_SEPARATOR);
}

interface KeyLabel { key: string; label: string | null }
const none: KeyLabel = { key: NONE_KEY, label: null };

function transactionKeys(t: FactTransaction, ref: DimensionRef): KeyLabel[] {
  switch (ref.id) {
    case "date": { const key = bucketKey(t.date, ref.granularity ?? "month"); return [{ key, label: key }]; }
    case "category": { const key = categoryKey(t.category, ref.level ?? 1); return [{ key, label: key }]; }
    case "merchant": return [t.merchant ? { key: t.merchant, label: t.merchant } : none];
    case "account": return [t.account ? { key: t.account.id, label: t.account.name } : none];
    case "institution": return [t.account?.institution ? { key: t.account.institution, label: t.account.institution } : none];
    case "project": return [t.project ? { key: t.project.id, label: t.project.name } : none];
    case "tag": return t.tags.length ? t.tags.map((tag) => ({ key: tag.id, label: tag.name })) : [none];
    case "currency": return [{ key: t.originalCurrency, label: t.originalCurrency }];
    case "transaction_type": { const key = transactionType(t); return [{ key, label: key }]; }
    case "recurring": { const key = t.recurring ? "recurring" : "non_recurring"; return [{ key, label: key }]; }
    case "workspace": return [t.workspace ? { key: t.workspace, label: t.workspace } : none];
  }
}

function filterValues(t: FactTransaction, dimension: DimensionId): string[] {
  switch (dimension) {
    case "category": return t.category.length ? [...t.category] : [UNCATEGORIZED_KEY];
    case "date": return [t.date, t.date.slice(0, 7), t.date.slice(0, 4)];
    default: return transactionKeys(t, { id: dimension }).map((k) => k.key);
  }
}

export function matchesFilters(t: FactTransaction, filters: readonly Filter[]): boolean {
  for (const filter of filters) {
    const values = new Set(filter.values);
    const hit = filterValues(t, filter.dimension).some((value) => values.has(value));
    if (filter.op === "in" ? !hit : hit) return false;
  }
  return true;
}

const BUDGET_DIMS: ReadonlySet<DimensionId> = new Set(["date", "category"]);
const ACCOUNT_DIMS: ReadonlySet<DimensionId> = new Set(["account", "institution", "currency"]);

function budgetKeys(line: FactBudgetLine, ref: DimensionRef): KeyLabel[] {
  if (ref.id === "date") { const key = bucketKey(line.periodStart, ref.granularity ?? "month"); return [{ key, label: key }]; }
  const key = categoryKey(line.category, ref.level ?? 1);
  return [{ key, label: key }];
}
function budgetMatches(line: FactBudgetLine, filters: readonly Filter[]): boolean {
  return filters.every((filter) => {
    if (filter.dimension !== "category" && filter.dimension !== "date") return true;
    const values = new Set(filter.values);
    const own = filter.dimension === "category" ? (line.category.length ? line.category : [UNCATEGORIZED_KEY]) : [line.periodStart, line.periodStart.slice(0, 7), line.periodStart.slice(0, 4)];
    const hit = own.some((value) => values.has(value));
    return filter.op === "in" ? hit : !hit;
  });
}
function accountKeys(account: FactAccountBalance, ref: DimensionRef): KeyLabel[] {
  if (ref.id === "account") return [{ key: account.id, label: account.name }];
  if (ref.id === "institution") return [account.institution ? { key: account.institution, label: account.institution } : none];
  return [{ key: account.originalCurrency, label: account.originalCurrency }];
}
function accountMatches(account: FactAccountBalance, filters: readonly Filter[]): boolean {
  return filters.every((filter) => {
    if (!ACCOUNT_DIMS.has(filter.dimension)) return true;
    const hit = filter.values.includes(accountKeys(account, { id: filter.dimension })[0].key);
    return filter.op === "in" ? hit : !hit;
  });
}

// ---------------------------------------------------------------------------------------------
// Metric evaluation

interface Summary {
  income: number; incomeKnown: number; incomeMissing: number;
  spend: number; spendKnown: number; spendMissing: number;
  gross: number; refunds: number; count: number;
  recurring: number; recurringKnown: number; recurringMissing: number;
  projectIncome: number; projectIncomeKnown: number; projectIncomeMissing: number;
  projectSpend: number; projectSpendKnown: number; projectSpendMissing: number;
}

export function summarize(entries: Iterable<FactTransaction>): Summary {
  const s: Summary = { income: 0, incomeKnown: 0, incomeMissing: 0, spend: 0, spendKnown: 0, spendMissing: 0, gross: 0, refunds: 0, count: 0,
    recurring: 0, recurringKnown: 0, recurringMissing: 0, projectIncome: 0, projectIncomeKnown: 0, projectIncomeMissing: 0, projectSpend: 0, projectSpendKnown: 0, projectSpendMissing: 0 };
  for (const t of entries) {
    const a = t.amount;
    if (t.flow === "income") {
      s.count += 1;
      if (a === null) { s.incomeMissing += 1; if (t.project) s.projectIncomeMissing += 1; continue; }
      s.income += a; s.incomeKnown += 1;
      if (t.project) { s.projectIncome += a; s.projectIncomeKnown += 1; }
    } else if (t.flow === "expense") {
      s.count += 1;
      if (a === null) {
        s.spendMissing += 1;
        if (t.recurring) s.recurringMissing += 1;
        if (t.project) s.projectSpendMissing += 1;
        continue;
      }
      s.spend += a; s.spendKnown += 1;
      if (a >= 0) s.gross += a; else s.refunds -= a;
      if (t.recurring) { s.recurring += a; s.recurringKnown += 1; }
      if (t.project) { s.projectSpend += a; s.projectSpendKnown += 1; }
    }
  }
  return s;
}

const known = (value: number, knownCount: number, missing: number) => (knownCount === 0 && missing > 0 ? null : value);

function transactionMetric(id: MetricId, s: Summary): number | null {
  const income = known(s.income, s.incomeKnown, s.incomeMissing);
  const spend = known(s.spend, s.spendKnown, s.spendMissing);
  const both = s.incomeKnown + s.spendKnown === 0 && s.incomeMissing + s.spendMissing > 0 ? null : s.income - s.spend;
  switch (id) {
    case "total_income": return income;
    case "total_spending": return spend;
    case "surplus": case "net_cash_flow": return both;
    case "cash_inflows": return known(s.income + s.refunds, s.incomeKnown + s.spendKnown, s.incomeMissing + s.spendMissing);
    case "cash_outflows": return known(s.gross, s.incomeKnown + s.spendKnown, s.incomeMissing + s.spendMissing);
    case "savings_rate": return s.income > 0 ? (s.income - s.spend) / s.income : null;
    case "transaction_count": return s.count;
    case "average_transaction": { const n = s.incomeKnown + s.spendKnown; return n ? Math.round((s.income + s.spend) / n) : null; }
    case "recurring_spending": return known(s.recurring, s.recurringKnown, s.recurringMissing);
    case "project_revenue": return known(s.projectIncome, s.projectIncomeKnown, s.projectIncomeMissing);
    case "project_expenses": return known(s.projectSpend, s.projectSpendKnown, s.projectSpendMissing);
    case "project_profit": {
      const k = s.projectIncomeKnown + s.projectSpendKnown, m = s.projectIncomeMissing + s.projectSpendMissing;
      return known(s.projectIncome - s.projectSpend, k, m);
    }
    default: return null;
  }
}

function missingFor(id: MetricId, s: Summary): number {
  switch (id) {
    case "total_income": return s.incomeMissing;
    case "total_spending": return s.spendMissing;
    case "transaction_count": return 0;
    case "recurring_spending": return s.recurringMissing;
    case "project_revenue": return s.projectIncomeMissing;
    case "project_expenses": return s.projectSpendMissing;
    case "project_profit": return s.projectIncomeMissing + s.projectSpendMissing;
    default: return s.incomeMissing + s.spendMissing;
  }
}

function sumKnown(values: Array<number | null>): { value: number | null; missing: number } {
  let total = 0, count = 0, missing = 0;
  for (const value of values) if (value === null) missing += 1; else { total += value; count += 1; }
  return { value: count === 0 && missing > 0 ? null : total, missing };
}

function budgetMetric(id: MetricId, lines: readonly FactBudgetLine[]): { value: number | null; missing: number } {
  const budgeted = sumKnown(lines.map((l) => l.budgeted));
  const actual = sumKnown(lines.map((l) => l.actual));
  if (id === "budget_amount") return budgeted;
  if (id === "budget_actual") return actual;
  return { value: budgeted.value === null || actual.value === null ? null : budgeted.value - actual.value, missing: budgeted.missing + actual.missing };
}

function accountsMetric(id: MetricId, accounts: readonly FactAccountBalance[]): { value: number | null; missing: number } {
  const assets = sumKnown(accounts.filter((a) => a.side === "asset").map((a) => a.balance));
  const liabilities = sumKnown(accounts.filter((a) => a.side === "liability").map((a) => a.balance));
  if (id === "assets") return assets;
  if (id === "liabilities") return liabilities;
  const missing = assets.missing + liabilities.missing;
  if (accounts.length > 0 && missing === accounts.length) return { value: null, missing };
  return { value: (assets.value ?? 0) - (liabilities.value ?? 0), missing };
}

function pointMetric(id: MetricId, point: FactBalancePoint | null): { value: number | null; missing: number } {
  if (!point) return { value: null, missing: 0 };
  const value = id === "assets" ? point.assets : id === "liabilities" ? point.liabilities : point.netWorth;
  return { value, missing: point.missing };
}

/** Whether an entry contributes to a transaction metric (a group only exists where some metric has entries). */
function relevant(id: MetricId, t: FactTransaction): boolean {
  if (t.flow !== "income" && t.flow !== "expense") return false;
  switch (id) {
    case "total_income": return t.flow === "income";
    case "total_spending": return t.flow === "expense";
    case "recurring_spending": return t.flow === "expense" && t.recurring;
    case "project_revenue": return t.flow === "income" && t.project !== null;
    case "project_expenses": return t.flow === "expense" && t.project !== null;
    case "project_profit": return t.project !== null;
    default: return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Grouping

interface Group {
  keys: string[];
  labels: Array<string | null>;
  entries: Map<string, FactTransaction>;
  lines: FactBudgetLine[];
  accounts: FactAccountBalance[];
  point: FactBalancePoint | null;
}
const tupleKey = (keys: readonly string[]) => keys.join("\u0000");

function product(lists: KeyLabel[][]): KeyLabel[][] {
  return lists.reduce<KeyLabel[][]>((acc, list) => acc.flatMap((prefix) => list.map((item) => [...prefix, item])), [[]]);
}

type Source = "transactions" | "budgets" | "balances";
function sourceOf(id: MetricId): Source {
  return (metricEntry(id)?.source ?? "transactions") as Source;
}

interface Scope {
  facts: ReportFacts;
  window: Window;
  /** First day used when filling date buckets for an open (all-time) window. */
  earliest: string;
}

interface Evaluated {
  groups: Map<string, Group>;
  total: Group;
  notes: Note[];
  unsupported: Set<MetricId>;
}

function newGroup(keys: string[], labels: Array<string | null>): Group {
  return { keys, labels, entries: new Map(), lines: [], accounts: [], point: null };
}

/** The balance point that values `window`: the last point inside [max(start, first day of end's month), end]. */
function pointAt(points: readonly FactBalancePoint[], from: string, end: string): FactBalancePoint | null {
  let best: FactBalancePoint | null = null;
  for (const p of points) if (p.on >= from && p.on <= end && (!best || p.on > best.on)) best = p;
  return best;
}

function useAccounts(scope: Scope): boolean {
  return scope.facts.accounts !== null && scope.window.end >= scope.facts.coverage.end;
}

function evaluate(query: Query, scope: Scope): Evaluated {
  const { facts, window } = scope;
  const dims = query.dimensions;
  const filters = query.filters ?? [];
  const notes: Note[] = [];
  const unsupported = new Set<MetricId>();
  const groups = new Map<string, Group>();
  const total = newGroup([], []);
  const sources = new Set(query.metrics.map(sourceOf));
  const at = (keys: KeyLabel[]) => {
    if (keys.length === 0) return newGroup([], []); // no dimension: only the total exists
    const id = tupleKey(keys.map((k) => k.key));
    let group = groups.get(id);
    if (!group) { group = newGroup(keys.map((k) => k.key), keys.map((k) => k.label)); groups.set(id, group); }
    return group;
  };

  if (sources.has("transactions")) {
    const txnMetrics = query.metrics.filter((m) => sourceOf(m) === "transactions");
    for (const t of facts.transactions) {
      if (!inPeriod(t.date, window) || !matchesFilters(t, filters)) continue;
      total.entries.set(t.id, t);
      if (!txnMetrics.some((m) => relevant(m, t))) continue;
      for (const keys of product(dims.map((ref) => transactionKeys(t, ref)))) at(keys).entries.set(t.id, t);
    }
  }

  if (sources.has("budgets")) {
    const ids = query.metrics.filter((m) => sourceOf(m) === "budgets");
    if (facts.budgets === null) { ids.forEach((m) => unsupported.add(m)); notes.push({ key: "budgets_unavailable" }); }
    else if (dims.some((ref) => !BUDGET_DIMS.has(ref.id))) { ids.forEach((m) => unsupported.add(m)); notes.push({ key: "metric_dimension_unsupported", params: { source: "budgets" } }); }
    else {
      if (filters.some((f) => !BUDGET_DIMS.has(f.dimension))) notes.push({ key: "filter_not_applied", params: { source: "budgets" } });
      for (const line of facts.budgets) {
        if (line.periodEnd < (window.start ?? "") || line.periodStart > window.end || !budgetMatches(line, filters)) continue;
        total.lines.push(line);
        for (const keys of product(dims.map((ref) => budgetKeys(line, ref)))) at(keys).lines.push(line);
      }
    }
  }

  if (sources.has("balances")) {
    const ids = query.metrics.filter((m) => sourceOf(m) === "balances");
    const accountsUsable = useAccounts(scope);
    // Totals: point-in-time at the period end.
    if (accountsUsable) {
      total.accounts = facts.accounts!.filter((a) => accountMatches(a, filters));
      notes.push({ key: "balances_as_of", params: { on: facts.coverage.end } });
    } else if (facts.balances) {
      total.point = pointAt(facts.balances, [window.start ?? "", monthStart(window.end)].sort()[1], window.end);
      if (total.point) notes.push({ key: "balances_as_of", params: { on: total.point.on } });
      else notes.push({ key: "no_balance_at_period_end", params: { on: window.end } });
    } else {
      notes.push({ key: "balances_unavailable" });
    }
    if (filters.some((f) => !(accountsUsable && ACCOUNT_DIMS.has(f.dimension)))) notes.push({ key: "filter_not_applied", params: { source: "balances" } });

    if (dims.length === 1 && dims[0].id === "date") {
      if (!facts.balances) { ids.forEach((m) => unsupported.add(m)); notes.push({ key: "balance_history_unavailable" }); }
      else {
        const g = dims[0].granularity ?? "month";
        for (const p of facts.balances) {
          if (!inPeriod(p.on, window)) continue;
          const key = bucketKey(p.on, g);
          const group = at([{ key, label: key }]);
          if (!group.point || p.on > group.point.on) group.point = p;
        }
      }
    } else if (dims.length === 1 && ACCOUNT_DIMS.has(dims[0].id)) {
      if (!accountsUsable) { ids.forEach((m) => unsupported.add(m)); notes.push({ key: facts.accounts === null ? "balances_unavailable" : "account_balances_current_only" }); }
      else for (const account of total.accounts) for (const keys of product([accountKeys(account, dims[0])])) at(keys).accounts.push(account);
    } else if (dims.length > 0) {
      ids.forEach((m) => unsupported.add(m));
      notes.push({ key: "metric_dimension_unsupported", params: { source: "balances" } });
    }
  }

  // A continuous time axis: every bucket of the window, also the empty ones (one date dimension only).
  if (dims.length === 1 && dims[0].id === "date") {
    const g = dims[0].granularity ?? "month";
    for (const key of bucketKeys(window.start ?? scope.earliest, window.end, g)) at([{ key, label: key }]);
  }
  return { groups, total, notes, unsupported };
}

function valueOf(id: MetricId, group: Group, scope: Scope, unsupported: Set<MetricId>, isTotal: boolean): { value: number | null; missing: number } {
  if (unsupported.has(id) && !isTotal) return { value: null, missing: 0 };
  const source = sourceOf(id);
  if (source === "budgets") return scope.facts.budgets === null ? { value: null, missing: 0 } : budgetMetric(id, group.lines);
  if (source === "balances") {
    if (isTotal) return useAccounts(scope) ? accountsMetric(id, group.accounts) : pointMetric(id, group.point);
    if (group.point) return pointMetric(id, group.point);
    if (group.accounts.length) return accountsMetric(id, group.accounts);
    return { value: null, missing: 0 };
  }
  const s = summarize(group.entries.values());
  return { value: transactionMetric(id, s), missing: missingFor(id, s) };
}

// ---------------------------------------------------------------------------------------------
// Query

function unitOf(id: MetricId): ResultColumn["unit"] {
  return metricEntry(id)?.unit as ResultColumn["unit"];
}

export function columnsFor(query: Query, withComparison: boolean): ResultColumn[] {
  const columns: ResultColumn[] = [];
  const used = new Set<string>();
  for (const ref of query.dimensions) {
    let key: string = ref.id;
    while (used.has(key)) key = `${key}_2`;
    used.add(key);
    columns.push({ key, kind: "dimension", ref: ref.id }, { key: `${key}__key`, kind: "dimension", ref: ref.id });
  }
  for (const id of query.metrics) {
    columns.push({ key: id, kind: "metric", ref: id, unit: unitOf(id) });
    if (withComparison) columns.push(
      { key: `${id}__comparison`, kind: "comparison", ref: id, unit: unitOf(id) },
      { key: `${id}__change`, kind: "change", ref: id, unit: unitOf(id) },
      { key: `${id}__change_pct`, kind: "change", ref: id, unit: "ratio" },
    );
  }
  return columns;
}

export function change(current: number | null, previous: number | null): { change: number | null; pct: number | null } {
  if (current === null || previous === null) return { change: null, pct: null };
  return { change: current - previous, pct: previous === 0 ? null : (current - previous) / Math.abs(previous) };
}

function mergeGroups(keys: string[], labels: Array<string | null>, list: Group[]): Group {
  const merged = newGroup(keys, labels);
  for (const g of list) {
    for (const [id, t] of g.entries) merged.entries.set(id, t);
    merged.lines.push(...g.lines);
    merged.accounts.push(...g.accounts);
  }
  return merged;
}

function earliestOf(facts: ReportFacts, fallback: string): string {
  let earliest = facts.quality.earliestData ?? null;
  for (const t of facts.transactions) if (!earliest || t.date < earliest) earliest = t.date;
  return earliest ?? fallback;
}

function dedupe(notes: Note[]): Note[] {
  const seen = new Set<string>();
  return notes.filter((note) => { const id = JSON.stringify(note); if (seen.has(id)) return false; seen.add(id); return true; });
}

const compareLabels = (a: string | null, b: string | null) => (a ?? "￿").localeCompare(b ?? "￿", "en");

/**
 * Runs one query over `period` (and `comparison` when the query asks for it and one exists).
 * Filters run before grouping; definition-level filters are expected to be merged into `query.filters`.
 */
export function runQuery(query: Query, facts: ReportFacts, period: Window, comparison: Window | null): Dataset {
  const earliest = earliestOf(facts, period.end);
  const scope: Scope = { facts, window: period, earliest };
  const current = evaluate(query, scope);
  const withComparison = !!query.comparison && comparison !== null;
  const compScope: Scope | null = withComparison ? { facts, window: comparison!, earliest } : null;
  const previous = compScope ? evaluate(query, compScope) : null;
  const notes: Note[] = [...current.notes, ...(previous?.notes.filter((n) => n.key !== "balances_as_of") ?? [])];
  const dims = query.dimensions;
  const overlapping = dims.some((ref) => dimensionEntry(ref.id)?.multiValued);

  // Align comparison rows: date keys by bucket position, other keys by identity.
  const dateIndex = dims.findIndex((ref) => ref.id === "date");
  const translate = new Map<string, string>();
  if (previous && dateIndex >= 0) {
    const g = dims[dateIndex].granularity ?? "month";
    const now = bucketKeys(period.start ?? earliest, period.end, g);
    const before = bucketKeys(comparison!.start ?? earliest, comparison!.end, g);
    before.forEach((key, i) => { if (i < now.length) translate.set(key, now[i]); });
  }
  const groups = new Map(current.groups);
  const prevByKey = new Map<string, Group>();
  if (previous) {
    for (const group of previous.groups.values()) {
      const keys = group.keys.map((key, i) => (i === dateIndex ? translate.get(key) : key));
      if (keys.some((key) => key === undefined)) continue;
      const id = tupleKey(keys as string[]);
      prevByKey.set(id, group);
      if (!groups.has(id)) groups.set(id, newGroup(keys as string[], group.labels.map((label, i) => (i === dateIndex ? keys[i] as string : label))));
    }
  }

  // Order: time ascending on a date primary; otherwise by the sort metric (desc by default), then label.
  const sortMetric = query.sort?.metric ?? query.metrics[0];
  const direction = query.sort?.direction === "asc" ? 1 : -1;
  const primaryValue = new Map<string, number | null>();
  if (dims.length && sortMetric) {
    const byPrimary = new Map<string, Group[]>();
    for (const group of groups.values()) { const list = byPrimary.get(group.keys[0]) ?? []; list.push(group); byPrimary.set(group.keys[0], list); }
    for (const [key, list] of byPrimary) primaryValue.set(key, valueOf(sortMetric, mergeGroups([key], [null], list), scope, current.unsupported, false).value);
  }
  const primaryLabel = new Map<string, string | null>();
  for (const group of groups.values()) primaryLabel.set(group.keys[0], group.labels[0]);
  const byLabel = query.sort?.by === "label" || (!query.sort && dims[0]?.id === "date");
  const primaryOrder = [...primaryLabel.keys()].sort((a, b) => {
    if (byLabel) {
      const cmp = dims[0]?.id === "date" ? a.localeCompare(b) : compareLabels(primaryLabel.get(a) ?? null, primaryLabel.get(b) ?? null);
      return (query.sort?.direction === "desc" ? -1 : 1) * cmp;
    }
    const va = primaryValue.get(a) ?? null, vb = primaryValue.get(b) ?? null;
    if (va === null || vb === null) return va === vb ? compareLabels(primaryLabel.get(a) ?? null, primaryLabel.get(b) ?? null) : va === null ? 1 : -1;
    return va !== vb ? direction * (va - vb) : compareLabels(primaryLabel.get(a) ?? null, primaryLabel.get(b) ?? null);
  });

  // Top N on the primary dimension; the remainder folds into one "Other" row per secondary key.
  let kept = primaryOrder;
  let folded: string[] = [];
  if (query.top && primaryOrder.length > query.top.n) {
    kept = primaryOrder.slice(0, query.top.n);
    folded = primaryOrder.slice(query.top.n);
    notes.push({ key: "top_n_applied", params: { n: query.top.n, folded: folded.length } });
  }
  const rank = new Map(kept.map((key, i) => [key, i]));
  const ordered: Array<{ current: Group; previous: Group | null }> = [];
  const secondaryOrder = (list: Group[]) => list.sort((a, b) => {
    if (dims[1]?.id === "date") return a.keys[1].localeCompare(b.keys[1]);
    const va = valueOf(sortMetric, a, scope, current.unsupported, false).value, vb = valueOf(sortMetric, b, scope, current.unsupported, false).value;
    if (va !== vb && va !== null && vb !== null) return vb - va;
    return compareLabels(a.labels[1], b.labels[1]);
  });
  const keptGroups = [...groups.values()].filter((g) => rank.has(g.keys[0]));
  const byPrimary = new Map<string, Group[]>();
  for (const g of keptGroups) { const list = byPrimary.get(g.keys[0]) ?? []; list.push(g); byPrimary.set(g.keys[0], list); }
  if (dims.length === 0) ordered.push({ current: current.total, previous: previous?.total ?? null });
  for (const key of kept) for (const g of secondaryOrder(byPrimary.get(key) ?? [])) ordered.push({ current: g, previous: prevByKey.get(tupleKey(g.keys)) ?? null });
  if (folded.length && query.top?.other) {
    const foldedSet = new Set(folded);
    const bySecondary = new Map<string, { cur: Group[]; prev: Group[]; label: string | null }>();
    for (const g of groups.values()) {
      if (!foldedSet.has(g.keys[0])) continue;
      const sk = g.keys[1] ?? "";
      const bucket = bySecondary.get(sk) ?? { cur: [], prev: [], label: g.labels[1] ?? null };
      bucket.cur.push(g);
      const p = prevByKey.get(tupleKey(g.keys));
      if (p) bucket.prev.push(p);
      bySecondary.set(sk, bucket);
    }
    for (const [sk, bucket] of bySecondary) {
      const keys = dims.length > 1 ? [OTHER_KEY, sk] : [OTHER_KEY];
      const labels = dims.length > 1 ? [null, bucket.label] : [null];
      ordered.push({ current: mergeGroups(keys, labels, bucket.cur), previous: previous ? mergeGroups(keys, labels, bucket.prev) : null });
    }
  }

  // Rows.
  let missing = 0;
  const rows: CellValue[][] = [];
  const contributors: string[][] = [];
  const hasTransactions = query.metrics.some((m) => sourceOf(m) === "transactions");
  let capped = false;
  const empty = newGroup([], []);
  const single = dims.length === 0;
  for (const { current: group, previous: prev } of ordered) {
    const row: CellValue[] = [];
    group.keys.forEach((key, i) => row.push(group.labels[i], key));
    for (const id of query.metrics) {
      const now = valueOf(id, group, scope, current.unsupported, single);
      row.push(now.value);
      if (withComparison) {
        const before = valueOf(id, prev ?? empty, compScope!, previous!.unsupported, single);
        const delta = change(now.value, before.value);
        row.push(before.value, delta.change, delta.pct);
      }
    }
    rows.push(row);
    if (hasTransactions) {
      // Drill-down lists exactly the entries a row's metrics are computed from (the total row of a metric block
      // also holds entries no metric uses, e.g. expenses under a total_income KPI).
      const ids = [...group.entries.values()].filter((t) => query.metrics.some((m) => sourceOf(m) === "transactions" && relevant(m, t))).map((t) => t.id);
      if (ids.length > CONTRIBUTOR_CAP) capped = true;
      contributors.push(ids.slice(0, CONTRIBUTOR_CAP));
    }
  }
  if (capped) notes.push({ key: "contributors_capped", params: { count: CONTRIBUTOR_CAP } });

  // Totals over unique entries (and point-in-time balances at the period end).
  const totals: Record<string, number | null> = {};
  for (const id of query.metrics) {
    const now = valueOf(id, current.total, scope, current.unsupported, true);
    totals[id] = now.value;
    missing = Math.max(missing, now.missing);
    if (withComparison) {
      const before = valueOf(id, previous!.total, compScope!, previous!.unsupported, true);
      const delta = change(now.value, before.value);
      totals[`${id}__comparison`] = before.value;
      totals[`${id}__change`] = delta.change;
      totals[`${id}__change_pct`] = delta.pct;
      if (before.missing) notes.push({ key: "missing_amounts_comparison", params: { count: before.missing } });
    }
  }
  if (missing) notes.push({ key: query.metrics.some((m) => sourceOf(m) === "balances") && !hasTransactions ? "missing_balances" : "missing_amounts", params: { count: missing } });
  if (facts.quality.truncated) notes.push({ key: "facts_truncated" });
  const anyUnsupported = current.unsupported.size > 0;
  const balanceGap = query.metrics.some((m) => sourceOf(m) === "balances") && totals[query.metrics.find((m) => sourceOf(m) === "balances")!] === null;
  const notesOut = dedupe(notes);
  const complete = missing === 0 && !notesOut.some((n) => n.key === "missing_amounts_comparison") && !facts.quality.truncated && !anyUnsupported && !balanceGap;
  return { columns: columnsFor(query, withComparison), rows, totals, overlapping, ...(hasTransactions ? { contributors } : {}), notes: notesOut, complete };
}

// ---------------------------------------------------------------------------------------------
// Transaction register

export const REGISTER_COLUMNS: ResultColumn[] = [
  { key: "date", kind: "dimension", ref: "date" },
  { key: "description", kind: "dimension", ref: "description" },
  { key: "merchant", kind: "dimension", ref: "merchant" },
  { key: "category", kind: "dimension", ref: "category" },
  { key: "account", kind: "dimension", ref: "account" },
  { key: "transaction_type", kind: "dimension", ref: "transaction_type" },
  { key: "tags", kind: "dimension", ref: "tag" },
  { key: "amount", kind: "metric", ref: "amount", unit: "money" },
  { key: "original_amount", kind: "metric", ref: "original_amount" },
  { key: "original_currency", kind: "dimension", ref: "currency" },
  { key: "id", kind: "dimension", ref: "id" },
];

/** Entries in the window matching the filters, newest first, at most `limit` rows (all flows, so transfers show too). */
export function transactionRegister(facts: ReportFacts, window: Window, filters: readonly Filter[], limit: number): Dataset {
  const scoped = facts.transactions.filter((t) => inPeriod(t.date, window) && matchesFilters(t, filters))
    .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const rows = scoped.slice(0, limit).map((t): CellValue[] => [
    t.date, t.description, t.merchant, t.category.length ? t.category.join(CATEGORY_SEPARATOR) : UNCATEGORIZED_KEY, t.account?.name ?? null,
    transactionType(t), t.tags.map((tag) => tag.name).join(", "), t.amount, t.originalAmount, t.originalCurrency, t.id,
  ]);
  const s = summarize(scoped);
  const notes: Note[] = [];
  if (scoped.length > limit) notes.push({ key: "rows_limited", params: { shown: limit, total: scoped.length } });
  const missing = scoped.filter((t) => t.amount === null).length;
  if (missing) notes.push({ key: "missing_amounts", params: { count: missing } });
  if (facts.quality.truncated) notes.push({ key: "facts_truncated" });
  return {
    columns: REGISTER_COLUMNS, rows,
    totals: { total_income: transactionMetric("total_income", s), total_spending: transactionMetric("total_spending", s), transaction_count: scoped.length },
    overlapping: false, notes, complete: missing === 0 && !facts.quality.truncated,
  };
}

// ---------------------------------------------------------------------------------------------
// Report

export interface RunContext {
  definition: ReportDefinition;
  facts: ReportFacts;
  period: ResolvedPeriod;
  comparison: ResolvedPeriod | null;
  comparisonKind: ComparisonKind;
  filters: Filter[];
  today: string;
}

function runBlock(block: Block, ctx: RunContext): Dataset | SectionResult | null {
  const merge = (filters?: Filter[]) => [...ctx.filters, ...(filters ?? [])];
  switch (block.type) {
    case "metric": return runQuery({ metrics: block.metrics, dimensions: [], filters: ctx.filters, comparison: block.comparison ?? ctx.comparisonKind !== "none" }, ctx.facts, ctx.period, ctx.comparison);
    case "chart": case "table": case "pivot": return runQuery({ ...block.query, filters: merge(block.query.filters) }, ctx.facts, ctx.period, ctx.comparison);
    case "transactions": return transactionRegister(ctx.facts, ctx.period, merge(block.filters), block.limit);
    case "section": return runSection(block.section, ctx);
    default: return null;
  }
}

/**
 * Historical vs current exchange rates (spec §19). Entries are converted at their own date's rate by the fact
 * provider; balances are valued at the as-of date's rate; facts.exchangeRates lists the rates on coverage.end
 * only. A report with foreign-currency data says which applies, so a listed rate is never read as the rate every
 * figure used.
 */
export function fxDisclosure(facts: ReportFacts, period: Window): string[] {
  const out: string[] = [];
  if (facts.transactions.some((t) => t.flow !== "excluded" && t.originalCurrency !== facts.currency && inPeriod(t.date, period))) out.push("fx_entries_at_entry_date");
  if ((facts.accounts ?? []).some((a) => a.originalCurrency !== facts.currency)) out.push("fx_balances_at_as_of_date");
  if (facts.exchangeRates.length) out.push("fx_rates_listed_as_of_end");
  return out;
}

export interface RunOptions { today: string; generatedAt?: string }

export async function runReport(definition: ReportDefinition, facts: ReportFacts, options: RunOptions): Promise<ReportResult> {
  const period = resolvePeriod(definition.period, options.today);
  const comparison = comparisonPeriod(period, definition.comparison);
  const ctx: RunContext = { definition, facts, period, comparison, comparisonKind: definition.comparison, filters: definition.filters ?? [], today: options.today };
  const blocks: Record<string, Dataset | SectionResult> = {};
  for (const block of definition.blocks) {
    const result = runBlock(block, ctx);
    if (result) blocks[block.id] = result;
  }
  const notes = [...facts.quality.notes];
  if (definition.currency !== "base" && definition.currency !== facts.currency) notes.push("currency_mismatch");
  if (definition.dataQuality?.requireCompleteFx && facts.quality.missingRates > 0) notes.push("fx_incomplete");
  if (period.start && facts.quality.earliestData && period.start < facts.quality.earliestData) notes.push("period_before_earliest_data");
  notes.push(...fxDisclosure(facts, period));
  return {
    schema: "billie-report-result/1",
    calculationVersion: CALCULATION_VERSION,
    policyVersion: facts.policyVersion,
    provider: facts.provider,
    generatedAt: options.generatedAt ?? facts.generatedAt,
    currency: facts.currency,
    exponent: facts.exponent,
    period: { start: period.start, end: period.end },
    comparisonPeriod: comparison ? { start: comparison.start, end: comparison.end } : null,
    blocks,
    quality: { ...facts.quality, notes },
    exchangeRates: facts.exchangeRates,
    factsDigest: await factsDigest(facts),
  };
}
