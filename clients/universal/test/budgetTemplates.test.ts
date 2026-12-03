import { expect, it } from "vitest";
import { newStore } from "./helpers";
import { deletePersonalTemplate, personalTemplates, savePersonalTemplate, type BudgetDraft } from "../src/services/budgetTemplates";

it("reuses personal budget drafts, detects stale changes, and restores a deleted template through history", async () => {
  const { store } = await newStore();
  const draft: BudgetDraft = { period: "year", method: "goal", scope: "", amount: "999.01", alert: "80" };
  await savePersonalTemplate(store, "Wedding", draft);
  const [original] = await personalTemplates(store);
  expect(original.draft).toEqual(draft);
  await savePersonalTemplate(store, "Trip", { ...draft, amount: "200.00" }, original);
  await expect(deletePersonalTemplate(store, original)).rejects.toThrow("conflict");
  const [updated] = await personalTemplates(store);
  await deletePersonalTemplate(store, updated);
  expect(await personalTemplates(store)).toEqual([]);
  const state = await store.history.state();
  expect(await store.history.step("undo", state.undo!.id)).toBe("done");
  expect(await personalTemplates(store)).toEqual([updated]);
});
