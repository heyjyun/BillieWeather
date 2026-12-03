import { indicatorClass, indicatorGlyph, isUnknownAmount, matchesExpenseGroup, scheduledDates } from "../../src/recurring/model";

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

it("projects beyond the three preview dates, respects installments, skips and month-end anchoring", () => {
  const schedule = { startOn: "2026-01-31", nextOn: "2026-01-31", endOn: null, paused: false, frequency: "monthly" as const,
    interval: 1, occurrencesLimit: null, occurrencesPosted: 0 };
  expect(scheduledDates(schedule, "2026-05-01", "2026-06-30")).toEqual(["2026-05-31", "2026-06-30"]);
  expect(scheduledDates({ ...schedule, nextOn: "2026-03-31", occurrencesLimit: 3, occurrencesPosted: 1 },
    "2026-04-01", "2026-06-30")).toEqual(["2026-04-30"]);
  expect(scheduledDates({ ...schedule, paused: true }, "2026-01-01", "2026-06-30")).toEqual([]);
});
