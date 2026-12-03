import fixture from "../fixtures/budget-scopes.json";
import {
  consolidatedSpending, hierarchyCycles, isWholeBudgetScope, matchScope, overlappingLines, rollupSpending, scopeFromLegacy, scopeProblems,
  scopeSpending, wouldCreateCycle, type BudgetScope, type ScopeContext, type ScopeTransaction,
} from "../src/budget/scopes";

const tree = fixture.tree as Record<string, string>;
const ancestors = (name: string) => { const out = [name.toLowerCase()]; let c = name; while (tree[c]) { c = tree[c]; out.push(c.toLowerCase()); } return out; };
const ctx: ScopeContext = { subtree: (category) => (name) => ancestors(name).includes(category.toLowerCase()) };
const txns = fixture.transactions as ScopeTransaction[];

describe("compound budget scopes (§8) — shared fixture", () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const result = scopeSpending(txns, c.scope as BudgetScope, ctx, fixture.window);
      expect(result.spentMinor).toBe(c.spentMinor);
      expect(result.refundsMinor).toBe(c.refundsMinor);
      expect(result.transactionIds.sort((a, b) => Number(a) - Number(b))).toEqual(c.transactionIds);
    });
  }

  it(fixture.consolidated.name, () => {
    const scopes = fixture.consolidated.scopes as BudgetScope[];
    const independent = scopes.reduce((total, scope) => total + scopeSpending(txns, scope, ctx, fixture.window).spentMinor, 0);
    expect(independent).toBe(fixture.consolidated.sumOfIndependentMinor);
    expect(consolidatedSpending(txns, scopes, ctx, fixture.window).spentMinor).toBe(fixture.consolidated.spentMinor);
    expect(overlappingLines(txns, scopes, ctx, fixture.window).size).toBeGreaterThan(0);
  });
});

describe("scope semantics", () => {
  it("windows bound attribution to the period", () => {
    expect(scopeSpending(txns, { include: {} }, ctx, { from: "2027-01-01", to: "2027-01-31" }).spentMinor).toBe(1200);
    expect(scopeSpending(txns, { include: {} }, ctx, { from: "2026-12-01", to: null }).spentMinor).toBe(21700);
  });

  it("a transaction listed twice in the input still counts once", () => {
    expect(scopeSpending([...txns, ...txns], { include: {} }, ctx, fixture.window).spentMinor).toBe(20500);
  });

  it("without a tree, category matching is exact (case-insensitive)", () => {
    expect(matchScope(txns, { include: { categories: ["groceries"] } }, {}, fixture.window).map((l) => l.transactionId)).toEqual(["1", "3", "9"]);
  });

  it("legacy scopes map to compound scopes", () => {
    expect(scopeFromLegacy({ category: "Food & dining" })).toEqual({ match: "all", include: { categories: ["Food & dining"], includeDescendants: true } });
    expect(scopeFromLegacy({ projectId: 50 })).toEqual({ match: "all", include: { projects: [50] } });
    expect(isWholeBudgetScope(scopeFromLegacy({}))).toBe(true);
    expect(scopeSpending(txns, scopeFromLegacy({ category: "Food & dining" }), ctx, fixture.window).spentMinor).toBe(10000);
  });

  it("validates scope structure", () => {
    expect(scopeProblems({ match: "all", include: { tags: [1] } })).toEqual([]);
    expect(scopeProblems({ match: "some" as never })).toEqual(["match_invalid"]);
    expect(scopeProblems({ include: { categories: [""] } })).toEqual(["filter_value_invalid"]);
    expect(scopeProblems({ include: { activity: ["hobby" as never] } })).toEqual(["filter_value_invalid"]);
    expect(scopeProblems({ includeTransactions: [1], excludeTransactions: ["1"] })).toEqual(["transaction_both_included_and_excluded"]);
  });
});

describe("parent-child budgets", () => {
  const budgets = [
    { id: 1, parentId: null, scope: { include: { categories: ["Groceries"] } } as BudgetScope },
    { id: 2, parentId: 1, scope: { include: { categories: ["Food & dining"] } } as BudgetScope },
    { id: 3, parentId: 1, scope: { include: { tags: [101] } } as BudgetScope },
  ];

  it("a parent's actuals are the union of its subtree, not the sum of children", () => {
    const sum = budgets.reduce((t, b) => t + scopeSpending(txns, b.scope, ctx, fixture.window).spentMinor, 0);
    const rolled = rollupSpending(txns, 1, budgets, ctx, fixture.window);
    expect(sum).toBe(7500 + 10000 + 16500);
    expect(rolled.spentMinor).toBe(20500); // lines 1,2,3,6,9#0,9#1 once each
  });

  it("detects and prevents cycles", () => {
    expect(hierarchyCycles(budgets)).toEqual([]);
    expect(wouldCreateCycle(budgets, 1, 3)).toBe(true);
    expect(wouldCreateCycle(budgets, 1, 1)).toBe(true);
    expect(wouldCreateCycle(budgets, 3, 2)).toBe(false);
    expect(hierarchyCycles([{ id: "a", parentId: "b" }, { id: "b", parentId: "a" }, { id: "c", parentId: "a" }])).toEqual(["a", "b"]);
    expect(() => rollupSpending(txns, 1, [{ id: 1, parentId: 2, scope: {} }, { id: 2, parentId: 1, scope: {} }], ctx)).toThrow("budget_hierarchy_cycle");
  });
});
