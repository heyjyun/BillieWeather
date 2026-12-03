import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { BUDGET_TEMPLATES, searchTemplates, templateDraft } from "../../../packages/finance-core/src/budget/templates";
import {
  deletePersonalTemplate, duplicatePersonalTemplate, personalLibraryEntries, personalTemplates, reusablePlan, savePersonalTemplate, type BudgetDraft,
} from "../src/services/budgetTemplates";

const legacy: BudgetDraft = { period: "month", method: "envelope", scope: "", amount: "300.00", alert: "80" };

it("stores the full method/period/scope plan, searches it, reuses it for a new period and duplicates it", async () => {
  const { store } = await newStore();
  const plan = { ...templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "holiday_shopping")!, { today: "2026-12-03", currency: "USD" }),
    period: { kind: "custom_range" as const, startsOn: "2026-12-01", endsOn: "2026-12-31" } };
  await savePersonalTemplate(store, "Holiday gifts", legacy, undefined, { plan, description: "Every December", category: "shopping", keywords: ["presents"] });
  const [saved] = await personalTemplates(store);
  expect(saved.plan?.method).toBe("envelope");
  expect(saved.plan?.allocations.length).toBeGreaterThan(1);
  expect(reusablePlan(saved, "2027-12-01")?.period).toEqual({ kind: "custom_range", startsOn: "2027-12-01", endsOn: "2027-12-31" });
  const results = searchTemplates("presents", [...BUDGET_TEMPLATES, ...personalLibraryEntries([saved])]);
  expect(results.map((r) => r.template.name)).toEqual(["Holiday gifts"]);
  await duplicatePersonalTemplate(store, saved);
  const names = (await personalTemplates(store)).map((t) => t.name);
  expect(names).toEqual(["Holiday gifts", "Holiday gifts (copy)"]);
  await deletePersonalTemplate(store, saved);
  expect((await personalTemplates(store)).map((t) => t.name)).toEqual(["Holiday gifts (copy)"]);
});

it("rejects invalid plans and keeps version-1 templates searchable", async () => {
  const { store } = await newStore();
  const plan = templateDraft(BUDGET_TEMPLATES[0], { today: "2026-12-03" });
  await expect(savePersonalTemplate(store, "Bad", legacy, undefined, { plan: { ...plan, view: "radar" as never } })).rejects.toThrow("invalid");
  await expect(savePersonalTemplate(store, "Bad", legacy, undefined, { plan: { ...plan, period: { kind: "month", monthStartDay: 40 } } })).rejects.toThrow("invalid");
  await expect(savePersonalTemplate(store, "Bad", legacy, undefined, { keywords: [""] })).rejects.toThrow("invalid");
  await savePersonalTemplate(store, "Old style", legacy);
  const [old] = await personalTemplates(store);
  expect(reusablePlan(old, "2027-01-01")).toBeNull();
  expect(personalLibraryEntries([old])[0]).toMatchObject({ id: `personal:${old.id}`, recommendedMethod: "envelope", recommendedPeriod: "month", personal: true });
});
