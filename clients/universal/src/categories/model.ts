// Shared types for the Categories page (website for now; a desktop implementation of CategoriesBackend
// could reuse these later, same split as clients/universal/src/recurring/model.ts).
export type Kind = "expense" | "income" | "transfer";
export type Direction = "all" | Kind;
export type TagMode = "any" | "all";
export type ViewStyle = "donut" | "bar" | "tags";
export const UNCATEGORIZED = "Uncategorized";

export interface CategoryNode {
  /** The Finance::Category row's id — null only for a node with no backing row yet (shouldn't happen
   * for anything CategoryTree hands back, but checked anyway before any id-based mutation). Needed
   * because rename/move/merge/delete routes are id-based (config/routes.rb's `resources :categories`),
   * while the name is what the person actually picks things by everywhere else on this page. */
  id: string | null;
  name: string;
  kind: Kind;
  depth: number;
  hidden: boolean;
  custom: boolean;
  count: number;
  /** Decimal strings, money out / money in for this category plus its descendants (roll-up). */
  spent: string;
  received: string;
  /** Share of all counted spending (0..1), or null when this category has no spending or is a transfer. */
  share: number | null;
  lastOn: string | null;
  children: CategoryNode[];
}

export interface CategoryRow {
  id: string | null;
  name: string;
  depth: number;
  custom: boolean;
  count: number;
  spent: string;
  received: string;
  share: number | null;
  lastOn: string | null;
}

export interface Proposal {
  id: string;
  parentName: string;
  name: string;
  count: number;
  examples: string[];
}

export interface TagRow {
  id: string;
  name: string;
  count: number;
}

export interface TransactionRow {
  id: string;
  description: string;
  originalDescription: string | null;
  /** Decimal string in the transaction's own account currency. Positive = money in. */
  amount: string;
  currency: string | null;
  /** Decimal string converted to the person's report currency, or null when a valuation is missing
   * (never guess: that transaction is left out of any sum across currencies). */
  amountReportCurrency: string | null;
  bookedOn: string | null;
  category: string;
  tags: string[];
  merchantName: string | null;
  projectName: string | null;
  accountId: string | null;
  accountName: string | null;
  kind: Kind | string;
  excluded: boolean;
  isTransfer: boolean;
  note: string | null;
}

export interface ReviewRow {
  id: string;
  description: string;
  originalDescription: string | null;
  amount: string;
  currency: string | null;
  bookedOn: string | null;
  direction: "in" | "out";
  accountName: string | null;
  note: string | null;
  kind: string;
  /** A live, deterministic (no AI call) re-run of the same rules/knowledge the importer used — null
   * unless something learned since import now has an answer. See ReviewPanel's "suggested" row. */
  suggestedCategory: string | null;
}

export interface SuggestionRow {
  /** The transaction ids this one suggestion covers (every transaction with the same cleaned merchant
   * text and direction gets the same category, same as AiCategorizer). */
  ids: string[];
  text: string;
  direction: "in" | "out";
  category: string;
}

export interface Filters {
  dateFrom: string | null;
  dateTo: string | null;
  accountIds: string[];
  type: Direction;
  category: string | null;
  tags: string[];
  tagMode: TagMode;
  merchantId: string | null;
  projectId: string | null;
  currency: string | null;
}

export const EMPTY_FILTERS: Filters = {
  dateFrom: null, dateTo: null, accountIds: [], type: "all", category: null, tags: [], tagMode: "any",
  merchantId: null, projectId: null, currency: null,
};

export interface AccountOption { id: string; name: string; currency: string }
export interface MerchantOption { id: string; name: string }
export interface ProjectOption { id: string; name: string }

/** A transaction counts toward spending totals when it is an expense or refund, not excluded, and not
 * a transfer (docs/architecture/category-hierarchy.md; same rule as Finance::SpendingBreakdown and
 * packages/finance-core's spending.ts). */
export function countsAsSpending(row: Pick<TransactionRow, "kind" | "excluded" | "isTransfer">): boolean {
  return !row.excluded && !row.isTransfer && (row.kind === "expense" || row.kind === "refund");
}

/** Sums `amountReportCurrency` only (never raw `amount`, which may mix currencies), skipping rows with
 * no known valuation — a transaction with a missing valuation is left out of the total, not guessed. */
export function sumReportCurrency(rows: readonly TransactionRow[]): { total: number; missing: number } {
  let total = 0;
  let missing = 0;
  for (const row of rows) {
    if (row.amountReportCurrency === null) { missing += 1; continue; }
    total += Math.abs(Number(row.amountReportCurrency));
  }
  return { total, missing };
}

/** One slice per category (by its top-level/root name) for the donut and bar views, dedupe-safe because
 * each transaction contributes to exactly one category slice. */
export function spendingByCategory(rows: readonly TransactionRow[]): Array<{ category: string; amount: number; count: number }> {
  const map = new Map<string, { amount: number; count: number }>();
  for (const row of rows) {
    if (!countsAsSpending(row) || row.amountReportCurrency === null) continue;
    const bucket = map.get(row.category) ?? { amount: 0, count: 0 };
    bucket.amount += Math.abs(Number(row.amountReportCurrency));
    bucket.count += 1;
    map.set(row.category, bucket);
  }
  return [...map.entries()].map(([category, bucket]) => ({ category, ...bucket })).sort((a, b) => b.amount - a.amount);
}

/**
 * One slice per tag for the Tags view. A transaction tagged with several tags contributes its amount to
 * each tag's slice (so a tag's own total is correct), but the view's grand total counts that transaction
 * once (`totalSpend`), so multi-tagged transactions are never double-counted in the overall total.
 */
export function spendingByTag(rows: readonly TransactionRow[]): { slices: Array<{ tag: string; amount: number; count: number }>; totalSpend: number } {
  const map = new Map<string, { amount: number; count: number }>();
  let totalSpend = 0;
  for (const row of rows) {
    if (!countsAsSpending(row) || row.amountReportCurrency === null) continue;
    const amount = Math.abs(Number(row.amountReportCurrency));
    totalSpend += amount;
    for (const tag of row.tags) {
      const bucket = map.get(tag) ?? { amount: 0, count: 0 };
      bucket.amount += amount;
      bucket.count += 1;
      map.set(tag, bucket);
    }
  }
  const slices = [...map.entries()].map(([tag, bucket]) => ({ tag, ...bucket })).sort((a, b) => b.amount - a.amount);
  return { slices, totalSpend };
}
