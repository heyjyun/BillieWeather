// The desktop Overview's forecast is the local counterpart of Finance::CashFlowForecast's linear engine.
// The scenarios mirror test/services/finance/forecast_unification_test.rb so both platforms are held to
// the same numbers.
import { describe, expect, it } from "vitest";
import { project, recurringSteps, type Day } from "../src/overview/model";
import { localSources } from "../src/overview/local";

const today = "2026-12-05";
const shift = (date: string, n: number) => new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const day = (date: string, income: number, expenses: number): Day => ({ date, income, expenses, counted: true });

describe("recurringSteps", () => {
  const rule = { startOn: "2026-11-10", frequency: "monthly" as const, interval: 1, endOn: null, cents: -10_000 };

  it("puts future occurrences on their date and an overdue, unposted one on today", () => {
    expect(recurringSteps([{ ...rule, nextOn: "2026-12-10" }], today, 40)).toEqual([
      { date: "2026-12-10", cents: -10_000 }, { date: "2027-01-10", cents: -10_000 },
    ]);
    expect(recurringSteps([{ ...rule, nextOn: "2026-11-10" }], today, 10)).toEqual([
      { date: today, cents: -10_000 }, { date: "2026-12-10", cents: -10_000 },
    ]);
  });

  it("stops at the rule's end date", () => {
    expect(recurringSteps([{ ...rule, nextOn: "2026-12-10", endOn: "2026-12-31" }], today, 90)).toEqual([{ date: "2026-12-10", cents: -10_000 }]);
  });
});

describe("project", () => {
  it("averages only non-recurring history and steps a recurring bill down once, on its date", () => {
    // Same ledger as the Rails test "a recurring bill already posted is projected once…": rent posted
    // 25 days ago from its rule, then 210 in, 1 out, 1 out.
    const all = [day(shift(today, -25), 0, 10_000), day(shift(today, -20), 21_000, 0), day(shift(today, -7), 0, 100), day(today, 0, 100)];
    const baseline = all.slice(1);
    const due = shift(today, 5);
    const points = project(all, 0, today, { baseline, recurring: [{ date: due, cents: -10_000 }] });
    const daily = 20_800 / 21;
    expect(points.find((p) => p.date === shift(due, -1))!.balance).toBe(Math.round(daily * 4));
    expect(points.find((p) => p.date === due)!.balance).toBe(Math.round(daily * 5 - 10_000));
    // The old formula smoothed the posted rent into a lower daily slope and never stepped down.
    expect(points[5].balance).not.toBe(Math.round(((21_000 - 10_200) / 26) * 5));
  });
});

describe("localSources forecast", () => {
  it("leaves rule-posted rows out of the average and projects this scope's rules only", async () => {
    const account = (id: number, type: string) => ({
      id, name: `A${id}`, type, accountClass: "asset", includeInNetWorth: true, archived: false, balanceCents: 0,
      unassigned: false, openingBalanceSource: "manual", openingBalanceOn: null, currency: "USD",
    });
    const tx = (id: number, accountId: number, bookedOn: string, amountCents: number, kind: string, origin = "manual") => ({
      id, accountId, bookedOn, amountCents, kind, origin, category: kind === "income" ? "Income" : "Food & dining", excluded: false, statementId: 0,
    });
    const rule = (accountId: number, amountCents: number, kind: string, nextOn: string) => ({
      id: accountId, paused: false, startOn: "2026-11-10", nextOn, endOn: null, frequency: "monthly", interval: 1,
      template: { kind, amountCents, accountId },
    });
    const finance = {
      transactions: [
        tx(1, 1, shift(today, -25), -10_000, "expense", "recurring"),
        tx(2, 1, shift(today, -20), 21_000, "income"),
        tx(3, 1, shift(today, -7), -100, "expense"),
        tx(4, 1, today, -100, "expense"),
        tx(5, 2, shift(today, -10), -99_900, "expense"),
      ],
      statements: [], accounts: [account(1, "checking"), account(2, "savings")], currency: "USD",
      categoryTree: { ancestors: () => [] },
      store: { ledger: { recurringRules: async () => [rule(1, 10_000, "expense", shift(today, 5)), rule(2, 4_000, "expense", shift(today, 3))] } },
    };
    const sources = localSources(finance as never, { account: "1", currency: "USD", period: { startDate: null, endDate: null } } as never, today, (n) => n);
    const points = await sources.forecast();
    const daily = 20_800 / 21;
    expect(points.find((p) => p.date === shift(today, 3))!.balance).toBe(Math.round(daily * 3));
    expect(points.find((p) => p.date === shift(today, 5))!.balance).toBe(Math.round(daily * 5 - 10_000));
  });
});
