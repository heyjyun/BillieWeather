// Budget scope and financial associations (Budget spec §8): compound include/exclude filters over the
// existing ledger dimensions, with spending attribution that never double counts. Pure and deterministic;
// mirrored by app/services/finance/budget_scopes.rb and checked against packages/finance-core/fixtures/budget-scopes.json.
//
// Matching semantics (shown to people in the scope editor, and the same on every platform):
// 1. Only counted spending is eligible: kind "expense" or "refund", not excluded, not deleted. Transfers,
//    card payments, adjustments and income never count as spending (§8 "credit card payments and internal
//    transfers must not be treated as new spending").
// 2. Within one dimension the selected values are alternatives (OR): categories [Dining, Groceries] means
//    either. A category always includes its descendants unless `includeDescendants` is false.
// 3. Across dimensions, `match: "all"` (default) requires every non-empty dimension to match (AND);
//    `match: "any"` requires at least one (OR). An include with no dimensions = all eligible spending.
// 4. Exclude filters remove an entry when ANY exclude dimension matches it.
// 5. Explicit per-transaction choices win: `excludeTransactions` > `includeTransactions` > filters. An
//    explicitly included transaction must still be eligible spending (rule 1).
// 6. Amounts: spending = −amount, so a refund (positive amount) nets against spending. Split entries are
//    matched and counted per split line, at the split line's amount.
// 7. Each (transaction, line) is counted at most once per budget, and consolidated totals across several
//    budgets count each line once no matter how many budgets it appears in.

export type ScopeId = string | number;

export interface ScopeFilter {
  categories?: string[];
  /** Default true: a category means itself and every descendant. */
  includeDescendants?: boolean;
  accounts?: ScopeId[];
  tags?: ScopeId[];
  projects?: ScopeId[];
  merchants?: ScopeId[];
  /** Personal or business activity (from the book the entry belongs to). */
  activity?: Array<"personal" | "business">;
}

export interface BudgetScope {
  match?: "all" | "any";
  include?: ScopeFilter;
  exclude?: ScopeFilter;
  includeTransactions?: ScopeId[];
  excludeTransactions?: ScopeId[];
}

export interface ScopeLine {
  category: string;
  amountMinor: number;
}

export interface ScopeTransaction {
  id: ScopeId;
  kind: string;
  /** Signed, account point of view, in the budget's planning currency (convert first; see fx.ts). */
  amountMinor: number;
  category: string;
  date: string;
  accountId?: ScopeId | null;
  projectId?: ScopeId | null;
  merchantId?: ScopeId | null;
  tagIds?: ScopeId[];
  activity?: "personal" | "business";
  excluded?: boolean;
  deleted?: boolean;
  /** Split lines; when present they replace (category, amountMinor) for matching and counting. */
  splits?: ScopeLine[];
}

/** `(category) => names that are it or its descendants` test; build from CategoryTree.subtreeMatcher. */
export type SubtreeMatcherFactory = (category: string) => (name: string) => boolean;

export interface ScopeContext {
  subtree?: SubtreeMatcherFactory;
}

export type ScopeProblem = "match_invalid" | "filter_value_invalid" | "transaction_both_included_and_excluded";

const SPENDING_KINDS = new Set(["expense", "refund"]);
const DIMENSIONS = ["categories", "accounts", "tags", "projects", "merchants", "activity"] as const;
type Dimension = (typeof DIMENSIONS)[number];

const key = (value: ScopeId | null | undefined) => (value === null || value === undefined ? null : String(value));
const lower = (name: string) => name.toLowerCase();

export function isEligibleSpending(txn: ScopeTransaction): boolean {
  return SPENDING_KINDS.has(txn.kind) && !txn.excluded && !txn.deleted;
}

export function scopeProblems(scope: BudgetScope): ScopeProblem[] {
  const problems: ScopeProblem[] = [];
  if (scope.match !== undefined && scope.match !== "all" && scope.match !== "any") problems.push("match_invalid");
  for (const filter of [scope.include, scope.exclude]) {
    if (!filter) continue;
    for (const dimension of DIMENSIONS) {
      const values = filter[dimension] as unknown;
      if (values === undefined) continue;
      if (!Array.isArray(values) || values.some((v) => (typeof v !== "string" && typeof v !== "number") || String(v).trim() === "")) problems.push("filter_value_invalid");
      if (dimension === "activity" && Array.isArray(values) && values.some((v) => v !== "personal" && v !== "business")) problems.push("filter_value_invalid");
    }
  }
  const included = new Set((scope.includeTransactions ?? []).map(String));
  if ((scope.excludeTransactions ?? []).some((id) => included.has(String(id)))) problems.push("transaction_both_included_and_excluded");
  return [...new Set(problems)];
}

const activeDimensions = (filter: ScopeFilter | undefined): Dimension[] =>
  filter ? DIMENSIONS.filter((dimension) => (filter[dimension]?.length ?? 0) > 0) : [];

function categoryTest(filter: ScopeFilter, ctx: ScopeContext): (name: string) => boolean {
  const selected = filter.categories ?? [];
  const descendants = filter.includeDescendants !== false && ctx.subtree;
  const matchers = selected.map((category) => (descendants ? ctx.subtree!(category) : (name: string) => lower(name) === lower(category)));
  return (name) => matchers.some((matcher) => matcher(name));
}

function dimensionMatches(dimension: Dimension, filter: ScopeFilter, txn: ScopeTransaction, category: string, ctx: ScopeContext): boolean {
  const ids = (values: ScopeId[] | undefined) => new Set((values ?? []).map(String));
  switch (dimension) {
    case "categories": return categoryTest(filter, ctx)(category);
    case "accounts": return ids(filter.accounts).has(key(txn.accountId) ?? "");
    case "projects": return ids(filter.projects).has(key(txn.projectId) ?? "");
    case "merchants": return ids(filter.merchants).has(key(txn.merchantId) ?? "");
    case "tags": { const selected = ids(filter.tags); return (txn.tagIds ?? []).some((tag) => selected.has(String(tag))); }
    case "activity": return (filter.activity ?? []).includes(txn.activity ?? "personal");
  }
}

function lineMatches(scope: BudgetScope, txn: ScopeTransaction, category: string, ctx: ScopeContext): boolean {
  const include = activeDimensions(scope.include);
  const tests = include.map((dimension) => dimensionMatches(dimension, scope.include!, txn, category, ctx));
  const included = include.length === 0 || ((scope.match ?? "all") === "any" ? tests.some(Boolean) : tests.every(Boolean));
  if (!included) return false;
  return !activeDimensions(scope.exclude).some((dimension) => dimensionMatches(dimension, scope.exclude!, txn, category, ctx));
}

export interface MatchedLine {
  transactionId: string;
  /** 0 for an unsplit entry, else the split index. */
  line: number;
  category: string;
  /** Positive = spending; negative = refund. */
  spendingMinor: number;
  date: string;
}

const linesOf = (txn: ScopeTransaction): ScopeLine[] =>
  txn.splits && txn.splits.length > 0 ? txn.splits : [{ category: txn.category, amountMinor: txn.amountMinor }];

/** Every eligible (transaction, line) in scope, each once. Optional [from, to] window on `date` (inclusive; to null = open). */
export function matchScope(transactions: readonly ScopeTransaction[], scope: BudgetScope, ctx: ScopeContext = {}, window?: { from: string; to: string | null }): MatchedLine[] {
  const forced = new Set((scope.includeTransactions ?? []).map(String));
  const blocked = new Set((scope.excludeTransactions ?? []).map(String));
  const seen = new Set<string>();
  const matched: MatchedLine[] = [];
  for (const txn of transactions) {
    const id = String(txn.id);
    if (!isEligibleSpending(txn) || blocked.has(id)) continue;
    if (window && (txn.date < window.from || (window.to !== null && txn.date > window.to))) continue;
    linesOf(txn).forEach((line, index) => {
      const lineKey = `${id}#${index}`;
      if (seen.has(lineKey)) return;
      if (!forced.has(id) && !lineMatches(scope, txn, line.category, ctx)) return;
      seen.add(lineKey);
      matched.push({ transactionId: id, line: index, category: line.category, spendingMinor: -line.amountMinor, date: txn.date });
    });
  }
  return matched;
}

export interface ScopeSpending {
  /** Net spending: purchases minus refunds. */
  spentMinor: number;
  grossSpendingMinor: number;
  refundsMinor: number;
  lineCount: number;
  transactionIds: string[];
}

export function summarize(lines: readonly MatchedLine[]): ScopeSpending {
  let gross = 0;
  let refunds = 0;
  for (const line of lines) {
    if (line.spendingMinor >= 0) gross += line.spendingMinor; else refunds += -line.spendingMinor;
  }
  return { spentMinor: gross - refunds, grossSpendingMinor: gross, refundsMinor: refunds, lineCount: lines.length, transactionIds: [...new Set(lines.map((l) => l.transactionId))] };
}

/** Spending attributed to one budget (independent budget monitoring). */
export function scopeSpending(transactions: readonly ScopeTransaction[], scope: BudgetScope, ctx: ScopeContext = {}, window?: { from: string; to: string | null }): ScopeSpending {
  return summarize(matchScope(transactions, scope, ctx, window));
}

/**
 * Consolidated spending across several budgets (consolidated financial reporting): the union of their
 * matched lines, so a dinner in both "December personal" and "Japan trip" counts once.
 */
export function consolidatedSpending(transactions: readonly ScopeTransaction[], scopes: readonly BudgetScope[], ctx: ScopeContext = {}, window?: { from: string; to: string | null }): ScopeSpending {
  const union = new Map<string, MatchedLine>();
  for (const scope of scopes) {
    for (const line of matchScope(transactions, scope, ctx, window)) union.set(`${line.transactionId}#${line.line}`, line);
  }
  return summarize([...union.values()]);
}

/** Lines matched by more than one of the given budgets (shown as "also counted in …", never summed twice). */
export function overlappingLines(transactions: readonly ScopeTransaction[], scopes: readonly BudgetScope[], ctx: ScopeContext = {}, window?: { from: string; to: string | null }): Map<string, number[]> {
  const owners = new Map<string, number[]>();
  scopes.forEach((scope, index) => {
    for (const line of matchScope(transactions, scope, ctx, window)) {
      const lineKey = `${line.transactionId}#${line.line}`;
      owners.set(lineKey, [...(owners.get(lineKey) ?? []), index]);
    }
  });
  for (const [lineKey, indexes] of owners) if (indexes.length < 2) owners.delete(lineKey);
  return owners;
}

/** The legacy single scope (one category with its children, or one project, or everything). */
export function scopeFromLegacy(input: { category?: string | null; projectId?: ScopeId | null }): BudgetScope {
  if (input.projectId !== null && input.projectId !== undefined) return { match: "all", include: { projects: [input.projectId] } };
  if (input.category) return { match: "all", include: { categories: [input.category], includeDescendants: true } };
  return { match: "all", include: {} };
}

/** True when the scope selects all eligible spending. */
export const isWholeBudgetScope = (scope: BudgetScope): boolean =>
  activeDimensions(scope.include).length === 0 && activeDimensions(scope.exclude).length === 0 && !(scope.includeTransactions?.length) && !(scope.excludeTransactions?.length);

// --- Parent-child budgets (§8 "prevent circular references and duplicate aggregation") ----------------

export interface BudgetNode {
  id: ScopeId;
  parentId?: ScopeId | null;
}

/** Ids that sit on a parent cycle (empty = acyclic). */
export function hierarchyCycles(nodes: readonly BudgetNode[]): string[] {
  const parent = new Map(nodes.map((node) => [String(node.id), key(node.parentId)]));
  const cyclic = new Set<string>();
  for (const start of parent.keys()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | null = start;
    while (current !== null && parent.has(current) && !onPath.has(current)) {
      onPath.add(current);
      path.push(current);
      current = parent.get(current) ?? null;
    }
    if (current !== null && onPath.has(current)) path.slice(path.indexOf(current)).forEach((id) => cyclic.add(id));
  }
  return [...cyclic].sort();
}

/** Would setting `childId`'s parent to `parentId` create a cycle? */
export function wouldCreateCycle(nodes: readonly BudgetNode[], childId: ScopeId, parentId: ScopeId | null): boolean {
  if (parentId === null) return false;
  const updated = nodes.map((node) => (String(node.id) === String(childId) ? { ...node, parentId } : node));
  if (!updated.some((node) => String(node.id) === String(childId))) updated.push({ id: childId, parentId });
  return hierarchyCycles(updated).includes(String(childId));
}

/**
 * A parent budget's actuals = the union of its own scope and every descendant's scope (each line once),
 * not the sum of the children's totals — so overlapping children never inflate the parent.
 */
export function rollupSpending(transactions: readonly ScopeTransaction[], rootId: ScopeId, budgets: ReadonlyArray<BudgetNode & { scope: BudgetScope }>, ctx: ScopeContext = {}, window?: { from: string; to: string | null }): ScopeSpending {
  if (hierarchyCycles(budgets).length > 0) throw new Error("budget_hierarchy_cycle");
  const children = new Map<string, string[]>();
  for (const budget of budgets) {
    const parentKey = key(budget.parentId);
    if (parentKey !== null) children.set(parentKey, [...(children.get(parentKey) ?? []), String(budget.id)]);
  }
  const ids: string[] = [];
  const stack = [String(rootId)];
  while (stack.length) {
    const id = stack.pop()!;
    ids.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  const byId = new Map(budgets.map((budget) => [String(budget.id), budget.scope]));
  return consolidatedSpending(transactions, ids.map((id) => byId.get(id)).filter((scope): scope is BudgetScope => Boolean(scope)), ctx, window);
}
