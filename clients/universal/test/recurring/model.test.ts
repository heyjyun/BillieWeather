import { indicatorClass, indicatorGlyph, isUnknownAmount, matchesExpenseGroup } from "../../src/recurring/model";

it("gives income/expense/transfer distinct, non-color-only glyphs", () => {
  expect(indicatorGlyph("income")).toBe("+");
  expect(indicatorGlyph("expense")).toBe("−");
  expect(indicatorGlyph("transfer")).toBe("↔");
  expect(new Set([indicatorClass("income"), indicatorClass("expense"), indicatorClass("transfer")]).size).toBe(3);
});

it("treats an unknown amount kind, or a null amount, as unknown — never as zero", () => {
  expect(isUnknownAmount("unknown", "0")).toBe(true);
  expect(isUnknownAmount("fixed", null)).toBe(true);
  expect(isUnknownAmount("fixed", "0")).toBe(false);
});

it("matches an expense sub-group by category keyword, and passes everything when no group is set", () => {
  expect(matchesExpenseGroup("Rent and housing", "bills")).toBe(true);
  expect(matchesExpenseGroup("Streaming subscriptions", "bills")).toBe(false);
  expect(matchesExpenseGroup("Streaming subscriptions", "subscriptions")).toBe(true);
  expect(matchesExpenseGroup(null, null)).toBe(true);
  expect(matchesExpenseGroup("anything", null)).toBe(true);
});
