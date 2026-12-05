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

describe("localSources forecast on a real local book", () => {
  // Financing::LoanPayments#forecast_exclusion_ids on the desktop: an allocated repayment's interest and fees are
  // expenses, but the active repayment schedule already projects the whole payment, so they leave the average.
  it("keeps an allocated loan repayment's interest and fees out of the average while its schedule projects the payment", async () => {
    const { newStore } = await import("./helpers");
    const { localBackend } = await import("../src/recurring/localBackend");
    const { allocatePending, pendingLoanRepayments, withLoanRepayments } = await import("../src/recurring/loanRepayment");
    const { store } = await newStore();
    await store.ledger.setBookCurrency("USD");
    const checking = await store.ledger.createAccount({ name: "Checking", type: "checking", openingBalanceCents: 500000 });
    const loan = await store.ledger.createAccount({ name: "Car loan", type: "loan", openingBalanceCents: -1200000 });
    const host = { ledger: store.ledger, recurringOccurrenceEntries: (ids: readonly number[]) => store.recurringOccurrenceEntries(ids) };
    const accounts = () => [checking, loan].map((a) => ({ id: String(a.id), name: a.name, currency: "USD" }));
    const backend = withLoanRepayments(localBackend({ store, ledger: store.ledger, accounts, today: () => "2027-01-01", getToken: () => null }), host, () => "2027-01-01",
      { financingUrl: "https://example.test/app/financing", openFinancing: () => undefined });
    const rule = await backend.create({ name: "Car loan payment", kind: "transfer", amount: "300.00", currency: "USD", accountId: String(checking.id), toAccountId: String(loan.id),
      amountKind: "fixed", recordingMethod: "confirm_before_recording", frequency: "monthly", interval: 1, startOn: "2027-01-01" });
    await backend.confirmOccurrence(rule.id);
    const [pending] = await pendingLoanRepayments(host);
    await allocatePending(host, pending, { interestCents: 6000, feesCents: 500 });
    await store.ledger.createEntry({ kind: "income", amountCents: 21000, occurredOn: "2027-01-02", accountId: checking.id, category: "Income", description: "Pay" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 100, occurredOn: "2027-01-10", accountId: checking.id, category: "Shopping", description: "A" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 100, occurredOn: "2027-01-20", accountId: checking.id, category: "Shopping", description: "B" });

    const day = "2027-01-20";
    const finance = { transactions: await store.transactions(), statements: await store.statements(), accounts: await store.ledger.accounts({ includeArchived: true }),
      currency: "USD", categoryTree: { ancestors: () => [] }, store };
    const points = await localSources(finance as never, { account: "", currency: "USD", period: { startDate: null, endDate: null } } as never, day, (n) => n).forecast();
    expect(points.length).toBeGreaterThan(0);
    // 20,800 over the 19 days from the first baseline row; with the interest and fees it would be 14,300 over 20.
    expect(points[1].balance - points[0].balance).toBe(Math.round(20_800 / 19));
    // The schedule's next payment (Feb 1) is the one place the 300.00 appears.
    const feb1 = points.findIndex((p) => p.date === "2027-02-01");
    expect(points[feb1].balance - points[feb1 - 1].balance).toBe(Math.round((20_800 / 19) * 12) - Math.round((20_800 / 19) * 11) - 30_000);
  });
});
