// periodBounds (finance-core) throws for a period the device book cannot window. The two device callers must cope:
// Ledger.budgets() leaves such a row out, loadBudgetActuals() refuses it. Month and year keep their exact behaviour.
import { loadBudgetActuals } from "../src/services/budgetPlanningDevice";
import { newStore } from "./helpers";

async function storeWithBudgets() {
  const { store, db } = await newStore();
  await store.ledger.setBookCurrency("USD");
  await store.ledger.saveBudget({ period: "month", amountCents: 10000 });
  await store.ledger.saveBudget({ period: "year", amountCents: 120000 });
  // The CHECK forbids other kinds; switch it off only to simulate a corrupted or foreign file.
  db.run("PRAGMA ignore_check_constraints = ON");
  db.run("INSERT INTO budgets (uuid, period, category, amount_cents, created_at, updated_at) VALUES ('u-w', 'weekly', 'Food & dining', 5000, 't', 't')");
  db.run("PRAGMA ignore_check_constraints = OFF");
  return { store, db };
}

describe("device budgets with a period the book cannot window", () => {
  it("budgets() returns the month and year budgets and omits the unsupported row", async () => {
    const { store } = await storeWithBudgets();
    const rows = await store.ledger.budgets("2026-10-15");
    expect(rows.map((row) => row.period).sort()).toEqual(["month", "year"]);
    expect(rows.find((row) => row.period === "month")).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(rows.find((row) => row.period === "year")).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("loadBudgetActuals refuses the unsupported row and still loads month and year", async () => {
    const { store, db } = await storeWithBudgets();
    const id = (period: string) => Number(db.exec("SELECT id FROM budgets WHERE period = ?", [period])[0].values[0][0]);
    await expect(loadBudgetActuals(store, id("weekly"), "2026-10-15")).rejects.toThrow("invalid");
    await expect(loadBudgetActuals(store, id("month"), "2026-10-15")).resolves.toBeDefined();
    await expect(loadBudgetActuals(store, id("year"), "2026-10-15")).resolves.toBeDefined();
  });
});
