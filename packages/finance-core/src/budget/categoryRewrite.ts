// Category rename, merge and remove for budgets (NIGHTLY_REVIEW F4). Budgets refer to categories by name, the
// same identity transactions, rules and receipts use (docs/architecture/category-hierarchy.md), so when a name
// changes or a category goes away every budget reference follows the entries it counted:
//   rename A → B            every reference to A becomes B
//   merge A into B          every reference to A becomes B
//   remove A (entries → T)  every reference to A becomes T (T may be "Uncategorized")
// A scope's EXCLUDE list is the one difference: after a merge or a remove the entries of A cannot be told from the
// destination's, so A is dropped from the exclude list (excluding the whole destination would empty a budget that
// includes it). A rename replaces the name there too.
// Names compare ignoring letter case, as scope matching does (scopes.ts). Pure and deterministic; the Ruby twin
// is Finance::BudgetCategoryReferences, and both replay packages/finance-core/fixtures/budget-category-rewrite.json.

import { UNCATEGORIZED } from "../taxonomy";
import type { BudgetScope, ScopeFilter } from "./scopes";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The list with `from` replaced by `to`, each name once (the first spelling wins). Unchanged lists are returned as they are. */
export function rewriteCategoryList(categories: readonly string[], from: string, to: string): string[] {
  if (!categories.some((name) => typeof name === "string" && same(name, from))) return categories as string[];
  const out: string[] = [];
  for (const name of categories) {
    const next = typeof name === "string" && same(name, from) ? to : name;
    if (typeof next === "string" && out.some((kept) => typeof kept === "string" && same(kept, next))) continue;
    out.push(next);
  }
  return out;
}

function rewriteFilter<T extends ScopeFilter | undefined>(filter: T, from: string, to: string, drop = false): T {
  if (!filter || !Array.isArray(filter.categories)) return filter;
  const listed = filter.categories.some((name) => typeof name === "string" && same(name, from));
  const categories = !listed ? filter.categories
    : drop ? filter.categories.filter((name) => !(typeof name === "string" && same(name, from)))
    : rewriteCategoryList(filter.categories, from, to);
  return categories === filter.categories ? filter : { ...filter, categories };
}

/**
 * A scope document whose category lists follow the change. The include list never becomes empty, so a scope can
 * never widen to "all spending" as a side effect. `rename: false` (a merge or a remove) drops the name from the
 * exclude list instead of replacing it. Every other key is kept as stored.
 */
export function rewriteScopeCategory<T extends BudgetScope>(scope: T, from: string, to: string, options: { rename?: boolean } = {}): T {
  if (!scope || typeof scope !== "object") return scope;
  const include = rewriteFilter(scope.include, from, to);
  const exclude = rewriteFilter(scope.exclude, from, to, options.rename === false);
  if (include === scope.include && exclude === scope.exclude) return scope;
  return { ...scope, ...(scope.include === undefined ? {} : { include }), ...(scope.exclude === undefined ? {} : { exclude }) };
}

/** Keep the budget's original scope when the destination mixes in other spending. */
export function archiveBudgetScope(scope: BudgetScope, from: string, to: string, rename: boolean): boolean {
  return !rename && !!scope.include?.categories?.some((name) => same(name, from)) &&
    (same(to, UNCATEGORIZED) || !!scope.exclude?.categories?.some((name) => same(name, to)));
}

export interface CategoryLinkedLine {
  category?: string | null;
}

/**
 * Plan lines (allocations, envelopes, percentage shares) of ONE budget after the change. A line linked to
 * `from` links to `to`; when another line of the same budget already counts `to`, the moved line is unlinked
 * (category null) and keeps its label and amount, so nothing is deleted and no spending is counted twice.
 */
export function rewriteLineCategories<T extends CategoryLinkedLine>(lines: readonly T[], from: string, to: string | null): T[] {
  if (!lines.some((line) => typeof line.category === "string" && same(line.category, from))) return lines as T[];
  let taken = to === null || lines.some((line) => typeof line.category === "string" && same(line.category, to) && !same(line.category, from));
  return lines.map((line) => {
    if (typeof line.category !== "string" || !same(line.category, from)) return line;
    if (taken) return { ...line, category: null };
    taken = true;
    return { ...line, category: to };
  });
}

/** A device plan document (clients/universal budget_plans.document): allocation lines and percentage shares. */
export function rewritePlanCategory<T extends { allocations?: CategoryLinkedLine[]; percentages?: CategoryLinkedLine[] }>(plan: T, from: string, to: string | null): T {
  const allocations = plan.allocations && rewriteLineCategories(plan.allocations, from, to);
  const percentages = plan.percentages && rewriteLineCategories(plan.percentages, from, to);
  if (allocations === plan.allocations && percentages === plan.percentages) return plan;
  return { ...plan, ...(allocations ? { allocations } : {}), ...(percentages ? { percentages } : {}) };
}
