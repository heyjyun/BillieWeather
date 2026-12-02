// The desktop side of the shared classification-precedence fixture (Rails runs the same cases): finance-core
// Categorizer#explain with server-approved knowledge rules as the synchronized snapshot delivers them.
import cases from "../fixtures/classification-precedence-cases.json";
import { Categorizer, CategoryTree, defaultCategoryName, flatDefaultCategories, type CategoryRow } from "../src";

const tree = new CategoryTree(flatDefaultCategories.map((category): CategoryRow => ({
  name: category.name, parent: category.parentKey ? defaultCategoryName(category.parentKey) : null, key: category.key, kind: category.kind,
  sortOrder: category.sortOrder, hidden: false, expanded: false,
})));
type Case = (typeof cases.cases)[number] & { merchant_rules?: Array<{ merchant_key: string; income: boolean; category: string }>; category?: string };

describe("classification precedence (shared fixture)", () => {
  for (const c of cases.cases as Case[]) {
    it(c.name, () => {
      const future = Math.floor(Date.now() / 1000) + 86_400;
      const knowledge = c.knowledge.map((rule: Record<string, unknown>) => ({
        merchant: String(rule.merchant), key: String(rule.key), expires: rule.expired ? 1 : future,
        ...(rule.source ? { source: rule.source as "personal" | "public" } : {}), ...(rule.override ? { override: true } : {}),
      }));
      const rules = (c.merchant_rules ?? []).map((r) => ({ merchantKey: r.merchant_key, income: r.income, category: r.category as never }));
      const result = new Categorizer(rules, { knowledge, tree }).explain(c.description, Math.round(c.amount * 100));
      if (c.category) expect(result.category).toBe(c.category);
      else expect(result.category).toBe(c.key ? tree.resolveKey(c.key) : "Uncategorized");
    });
  }
});
