import fixture from "../fixtures/budget-category-rewrite.json";
import { archiveBudgetScope, rewriteCategoryList, rewriteLineCategories, rewritePlanCategory, rewriteScopeCategory } from "../src/budget/categoryRewrite";
import { isWholeBudgetScope, scopeSpending, type BudgetScope, type ScopeTransaction } from "../src/budget/scopes";

describe("budget category references follow rename, merge and remove (F4) — shared fixture", () => {
  for (const c of fixture.scopes) {
    it(`scope: ${c.name}`, () => {
      const before = JSON.stringify(c.scope);
      expect(rewriteScopeCategory(c.scope as BudgetScope, c.from, c.to, { rename: c.rename })).toEqual(c.expected);
      expect(JSON.stringify(c.scope)).toBe(before);
    });
  }
  for (const c of fixture.archives) {
    it(`archive: ${c.name}`, () => {
      expect(archiveBudgetScope(c.scope, c.from, c.to, c.rename)).toBe(c.expected);
    });
  }
  for (const c of fixture.lines) {
    it(`lines: ${c.name}`, () => {
      expect(rewriteLineCategories(c.lines, c.from, c.to)).toEqual(c.expected);
    });
  }
});

describe("budget category references — behaviour", () => {
  const txns: ScopeTransaction[] = [
    { id: 1, kind: "expense", amountMinor: -4000, category: "Dining", date: "2026-12-05" },
    { id: 2, kind: "expense", amountMinor: -1500, category: "Coffee", date: "2026-12-06" },
    { id: 3, kind: "expense", amountMinor: -20000, category: "Travel", date: "2026-12-07" },
  ];
  const recategorize = (rows: ScopeTransaction[], from: string, to: string) => rows.map((row) => (row.category === from ? { ...row, category: to } : row));

  it("a renamed scope counts exactly the spending it counted before", () => {
    const scope: BudgetScope = { include: { categories: ["Dining"] }, exclude: { categories: ["Coffee"] } };
    const before = scopeSpending(txns, scope).spentMinor;
    const after = scopeSpending(recategorize(txns, "Dining", "Restaurants"), rewriteScopeCategory(scope, "Dining", "Restaurants")).spentMinor;
    expect(before).toBe(4000);
    expect(after).toBe(before);
    // Without the rewrite (the defect) the budget would read zero.
    expect(scopeSpending(recategorize(txns, "Dining", "Restaurants"), scope).spentMinor).toBe(0);
  });

  it("a merge keeps counting the moved entries, once", () => {
    const scope: BudgetScope = { include: { categories: ["Coffee", "Travel"] } };
    const merged = rewriteScopeCategory(scope, "Coffee", "Travel");
    expect(merged.include?.categories).toEqual(["Travel"]);
    expect(scopeSpending(recategorize(txns, "Coffee", "Travel"), merged).spentMinor).toBe(scopeSpending(txns, scope).spentMinor);
  });

  it("a removed category never turns a category scope into a whole-budget scope", () => {
    const removed = rewriteScopeCategory({ include: { categories: ["Travel"] } }, "Travel", "Uncategorized");
    expect(isWholeBudgetScope(removed)).toBe(false);
    expect(scopeSpending(recategorize(txns, "Travel", "Uncategorized"), removed).spentMinor).toBe(20000);
  });

  it("removing an excluded subcategory never empties a budget on its parent", () => {
    const scope: BudgetScope = { include: { categories: ["Dining"] }, exclude: { categories: ["Coffee"] } };
    const ctx = { subtree: (category: string) => (name: string) => name === category || (category === "Dining" && name === "Coffee") };
    expect(scopeSpending(txns, scope, ctx).spentMinor).toBe(4000);
    const removed = rewriteScopeCategory(scope, "Coffee", "Dining", { rename: false });
    expect(scopeSpending(recategorize(txns, "Coffee", "Dining"), removed, ctx).spentMinor).toBe(5500);
  });

  it("returns the same object when nothing refers to the category", () => {
    const scope: BudgetScope = { include: { categories: ["Dining"] } };
    expect(rewriteScopeCategory(scope, "Travel", "Trips")).toBe(scope);
    const list = ["Dining"];
    expect(rewriteCategoryList(list, "Travel", "Trips")).toBe(list);
  });

  it("a device plan document: allocation lines and percentage shares follow, revisions stay as history", () => {
    const plan = {
      method: "category", allocations: [{ label: "Meals", amountCents: 10000, category: "Dining" }, { label: "Cafes", amountCents: 3000, category: "Coffee" }],
      percentages: [{ label: "Needs", basisPoints: 5000, category: "Coffee" }],
      revisions: [{ at: "2026-12-01", edit: { operation: "allocate", allocation: { label: "Cafes", amountCents: 3000, category: "Coffee" } } }],
    };
    const next = rewritePlanCategory(plan, "Coffee", "Dining");
    expect(next.allocations).toEqual([{ label: "Meals", amountCents: 10000, category: "Dining" }, { label: "Cafes", amountCents: 3000, category: null }]);
    expect(next.percentages).toEqual([{ label: "Needs", basisPoints: 5000, category: "Dining" }]);
    expect(next.revisions).toBe(plan.revisions);
    expect(rewritePlanCategory(plan, "Travel", "Trips")).toBe(plan);
  });
});
