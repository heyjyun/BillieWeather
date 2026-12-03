// Desktop's RecurringBackend (src/recurring/localBackend.ts) against a real, disposable SQLite book
// (same newStore() helper as ledger-store.test.ts) — field round-tripping for the new template columns,
// confirmOccurrence idempotency, recording-method auto-post gating, and the schedule-aware summary math
// (never a monthly amount × 12).
import { newStore } from "../helpers";
import { localBackend } from "../../src/recurring/localBackend";
import type { RuleDraft } from "../../src/recurring/backend";

async function setup(initialToday = "2027-01-01") {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const checking = await store.ledger.createAccount({ name: "Checking", type: "checking", openingBalanceCents: 500000 });
  const savings = await store.ledger.createAccount({ name: "Savings", type: "savings", openingBalanceCents: 100000 });
  const accounts = () => [
    { id: String(checking.id), name: "Checking", currency: "USD" },
    { id: String(savings.id), name: "Savings", currency: "USD" },
  ];
  let today = initialToday;
  const backend = localBackend({ store, ledger: store.ledger, accounts, today: () => today, getToken: () => null });
  return { store, checking, savings, backend, setToday: (value: string) => { today = value; } };
}

const base: Omit<RuleDraft, "accountId" | "amount" | "frequency"> = {
  name: "Rule", kind: "expense", currency: "USD", amountKind: "fixed", recordingMethod: "smart_match", interval: 1, startOn: "2027-01-01",
};

it("round-trips amount kind, estimated range, recording method and personal/business", async () => {
  const { backend, checking } = await setup();
  const created = await backend.create({
    ...base, kind: "income", amount: "1000.00", accountId: String(checking.id), frequency: "monthly",
    amountKind: "estimated", estimatedMin: "800.00", estimatedMax: "1200.00", recordingMethod: "confirm_before_recording", personalOrBusiness: "business",
  });
  expect(created.amountKind).toBe("estimated");
  expect(Number(created.estimatedMin)).toBe(800);
  expect(Number(created.estimatedMax)).toBe(1200);
  expect(created.recordingMethod).toBe("confirm_before_recording");
  expect(created.personalOrBusiness).toBe("business");

  const { rules } = await backend.list({ direction: "all" });
  expect(rules).toHaveLength(1);
  expect(rules[0].id).toBe(created.id);
});

it("requires Confirm Before Recording or Forecast Only for an unknown amount", async () => {
  const { backend, checking } = await setup();
  await expect(backend.create({ ...base, amount: null, accountId: String(checking.id), frequency: "monthly", amountKind: "unknown", recordingMethod: "smart_match" }))
    .rejects.toThrow();
  const ok = await backend.create({ ...base, amount: null, accountId: String(checking.id), frequency: "monthly", amountKind: "unknown", recordingMethod: "forecast_only" });
  expect(ok.amount).toBeNull();
});

it("confirmOccurrence posts exactly one occurrence and is idempotent, without needing auto-post", async () => {
  const { store, backend, checking, setToday } = await setup();
  const created = await backend.create({ ...base, kind: "expense", amount: "50.00", accountId: String(checking.id), frequency: "monthly", recordingMethod: "confirm_before_recording" });
  expect(created.nextOn).toBe("2027-01-01");

  // postDue never touches a confirm_before_recording / forecast_only schedule.
  await backend.postDue();
  expect((await store.ledger.recurringRules()).find((r) => r.id === Number(created.id))?.nextOn).toBe("2027-01-01");
  expect(await store.transactions()).toHaveLength(0);

  const confirmed = await backend.confirmOccurrence(created.id);
  expect(confirmed.nextOn).toBe("2027-02-01"); // advanced to the next monthly occurrence
  expect(await store.transactions()).toHaveLength(1);

  // Confirming again before February is due does nothing new (nothing to confirm yet).
  await expect(backend.confirmOccurrence(created.id)).rejects.toThrow();
  expect(await store.transactions()).toHaveLength(1);

  // Once February is reached, a second confirm posts THAT occurrence, never a duplicate of January's.
  setToday("2027-02-01");
  const confirmedAgain = await backend.confirmOccurrence(created.id);
  expect(confirmedAgain.nextOn).toBe("2027-03-01");
  const posted = (await store.transactions()).filter((t) => !t.excluded);
  expect(posted).toHaveLength(2);
  expect(new Set(posted.map((t) => t.bookedOn)).size).toBe(2); // never the same date twice

  // Confirming the same (already-posted) occurrence again is a safe no-op, not a duplicate transaction.
  setToday("2027-01-01");
  await expect(backend.confirmOccurrence(created.id)).rejects.toThrow();
  expect(await store.transactions()).toHaveLength(2);
});

it("postDue posts a smart_match schedule but skips a confirm_before_recording one", async () => {
  const { store, backend, checking } = await setup();
  const auto = await backend.create({ ...base, kind: "expense", amount: "10.00", accountId: String(checking.id), frequency: "daily", recordingMethod: "smart_match" });
  await backend.create({ ...base, kind: "expense", amount: "20.00", accountId: String(checking.id), frequency: "daily", recordingMethod: "confirm_before_recording" });

  await backend.postDue();
  const posted = await store.transactions();
  expect(posted).toHaveLength(1);
  expect(posted[0].amountCents).toBe(-1000);
  const refreshed = (await store.ledger.recurringRules()).find((r) => r.id === Number(auto.id));
  expect(refreshed?.nextOn).not.toBe("2027-01-01"); // advanced past today
});

it("sums schedule-aware totals per period (never a monthly amount x12), excludes transfers from net, and skips paused rules", async () => {
  const { backend, checking, savings } = await setup("2027-01-01");
  await backend.create({ ...base, kind: "income", amount: "1000.00", accountId: String(checking.id), frequency: "monthly" });
  const expense = await backend.create({ ...base, kind: "expense", amount: "30.00", accountId: String(checking.id), frequency: "monthly" });
  await backend.create({ ...base, kind: "transfer", amount: "200.00", accountId: String(checking.id), toAccountId: String(savings.id), frequency: "monthly" });

  const thisMonth = await backend.summary("this_month");
  expect(Number(thisMonth.income.total)).toBe(1000); // one occurrence, not 12
  expect(Number(thisMonth.expenses.total)).toBe(30);
  expect(Number(thisMonth.transfers.total)).toBe(200); // reported...
  expect(Number(thisMonth.netCashFlow.total)).toBe(970); // ...but never pulled into net cash flow

  const annual = await backend.summary("annual"); // a 12-month rolling window from today: 13 monthly dates (both ends inclusive)
  expect(Number(annual.income.total)).toBe(13000);
  expect(Number(annual.income.total)).not.toBe(1000 * 12); // the exact bug this service exists to avoid

  await backend.toggle(expense.id); // pause it
  const afterPause = await backend.summary("this_month");
  expect(Number(afterPause.expenses.total)).toBe(0);
});

// Pattern detection (Finance::RecurringDetector, ported — docs/architecture/recurring-bills-redesign.md
// "Phase 4 (desktop parity)"): grouped from plain ledger entries, not from any recurring rule.
describe("suggestions()", () => {
  it("detects an obvious monthly pattern from three or more consistent charges", async () => {
    const { store, backend, checking } = await setup();
    for (const occurredOn of ["2026-10-05", "2026-11-05", "2026-12-05"]) {
      await store.ledger.createEntry({ kind: "expense", amountCents: 1599, occurredOn, accountId: checking.id, merchant: "Netflix", category: "Entertainment" });
    }
    const suggestions = await backend.suggestions();
    expect(suggestions).toHaveLength(1);
    const suggestion = suggestions[0];
    expect(suggestion.name).toBe("Netflix");
    expect(suggestion.kind).toBe("expense");
    expect(suggestion.accountId).toBe(String(checking.id));
    expect(suggestion.frequency).toBe("monthly");
    expect(suggestion.interval).toBe(1);
    expect(Number(suggestion.estimatedAmount)).toBe(15.99);
    expect(suggestion.amountRange).toBeNull(); // identical amounts: not variable
    expect(suggestion.nextExpectedDate).toBe("2027-01-05");
    expect(suggestion.supportingTransactionIds).toHaveLength(3);
    expect(suggestion.confidence).toBeGreaterThan(0);
    expect((await backend.list({direction:"all"})).suggestionsCount).toBe(1);
    await backend.dismissSuggestion(suggestion);
    expect(await backend.suggestions()).toEqual([]);
    expect((await backend.list({direction:"all"})).suggestionsCount).toBe(0);
  });

  it("does not suggest fewer than three occurrences, inconsistent intervals, or a pattern that already has a rule", async () => {
    const { store, backend, checking } = await setup();
    // Only two occurrences.
    await store.ledger.createEntry({ kind: "expense", amountCents: 500, occurredOn: "2026-11-01", accountId: checking.id, merchant: "Gym" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 500, occurredOn: "2026-12-01", accountId: checking.id, merchant: "Gym" });
    // Three occurrences, but at wildly inconsistent intervals.
    await store.ledger.createEntry({ kind: "expense", amountCents: 900, occurredOn: "2026-09-01", accountId: checking.id, merchant: "Irregular" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 900, occurredOn: "2026-09-20", accountId: checking.id, merchant: "Irregular" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 900, occurredOn: "2026-12-15", accountId: checking.id, merchant: "Irregular" });
    expect(await backend.suggestions()).toHaveLength(0);

    // Three consistent monthly occurrences, but an active rule already covers this exact pattern.
    await backend.create({ ...base, kind: "expense", amount: "40.00", accountId: String(checking.id), frequency: "monthly", merchantName: "Gym Membership" });
    for (const occurredOn of ["2026-10-02", "2026-11-02", "2026-12-02"]) {
      await store.ledger.createEntry({ kind: "expense", amountCents: 4000, occurredOn, accountId: checking.id, merchant: "Gym Membership" });
    }
    expect(await backend.suggestions()).toHaveLength(0);
  });
});

// Desktop Local smart matching (Section 1, Recurring & Bills Final Closure phase): recurring/matching.ts's
// scoring core, wired into LedgerStore.postDue/pendingMatches/confirmMatch/dismissMatch, surfaced here
// through the same matchSuggestions()/confirmMatchSuggestion()/dismissMatchSuggestion() contract web's
// recurringBackend.ts uses — parity with Finance::RecurringMatcher's Ruby behavior (recurring_matcher_test.rb).
describe("smart-match reconciliation (matchSuggestions / confirmMatchSuggestion / dismissMatchSuggestion)", () => {
  it("postDue links a confident, unambiguous existing transaction instead of posting a duplicate", async () => {
    const { store, backend, checking, setToday } = await setup();
    const created = await backend.create({ ...base, kind: "expense", amount: "60.00", accountId: String(checking.id), frequency: "monthly" });
    const [existing] = await store.ledger.createEntry({ kind: "expense", amountCents: 6000, occurredOn: "2027-01-01", accountId: checking.id, merchant: "ISP Co" });
    setToday("2027-01-01");
    expect(await store.ledger.postDue("2027-01-01")).toBe(1);
    expect(await store.transactions()).toHaveLength(1);
    const [{ recurring_rule_id }] = await store.sql.select<{ recurring_rule_id: number }>("SELECT recurring_rule_id FROM transactions WHERE id = ?", [existing]);
    expect(recurring_rule_id).toBe(Number(created.id));
    expect((await store.ledger.recurringRules()).find((r) => r.id === Number(created.id))?.nextOn).toBe("2027-02-01");
    expect(await backend.matchSuggestions!()).toHaveLength(0);
  });

  it("leaves an ambiguous occurrence pending (not posted, schedule not advanced) and surfaces it as a match suggestion", async () => {
    const { store, backend, checking, setToday } = await setup();
    const created = await backend.create({ ...base, kind: "expense", amount: "60.00", accountId: String(checking.id), frequency: "monthly" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 6000, occurredOn: "2027-01-01", accountId: checking.id, merchant: "ISP Co" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 6050, occurredOn: "2027-01-02", accountId: checking.id, merchant: "ISP Co" });
    setToday("2027-01-01");
    expect(await store.ledger.postDue("2027-01-01")).toBe(0);
    expect(await store.transactions()).toHaveLength(2);
    expect((await store.ledger.recurringRules()).find((r) => r.id === Number(created.id))?.nextOn).toBe("2027-01-01");

    const suggestions = await backend.matchSuggestions!();
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ ruleId: created.id, ruleName: "Rule", date: "2027-01-01", alternativeCount: 1 });
  });

  it("confirmMatchSuggestion links the chosen transaction and advances the schedule", async () => {
    const { store, backend, checking, setToday } = await setup();
    const created = await backend.create({ ...base, kind: "expense", amount: "60.00", accountId: String(checking.id), frequency: "monthly" });
    const [first] = await store.ledger.createEntry({ kind: "expense", amountCents: 6000, occurredOn: "2027-01-01", accountId: checking.id, merchant: "ISP Co" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 6050, occurredOn: "2027-01-02", accountId: checking.id, merchant: "ISP Co" });
    setToday("2027-01-01");
    const [suggestion] = await backend.matchSuggestions!();
    expect(suggestion.transactionId).toBe(String(first));
    await backend.confirmMatchSuggestion!(suggestion);
    expect((await store.ledger.entry(first)).amountCents).toBe(-6000);
    const [{ recurring_rule_id }] = await store.sql.select<{ recurring_rule_id: number }>("SELECT recurring_rule_id FROM transactions WHERE id = ?", [first]);
    expect(recurring_rule_id).toBe(Number(created.id));
    expect((await store.ledger.recurringRules()).find((r) => r.id === Number(created.id))?.nextOn).toBe("2027-02-01");
    expect(await backend.matchSuggestions!()).toHaveLength(0);
  });

  it("reserves both payments on confirmation, retries without new rows, and releases both on undo", async () => {
    const { store, backend, checking, setToday } = await setup();
    const rule = await backend.create({ ...base, kind: "expense", amount: "100.00", accountId: String(checking.id), frequency: "monthly" });
    for (const amount of [6000, 4000]) {
      await store.ledger.createEntry({ kind: "expense", amountCents: amount, occurredOn: "2027-01-01", accountId: checking.id, merchant: "ISP" });
    }
    setToday("2027-01-01");
    const [pair] = await backend.matchSuggestions!();
    expect(pair.partialWithIds).toHaveLength(1);
    expect(Number(pair.combinedAmount)).toBe(100);
    await Promise.all([backend.confirmMatchSuggestion!(pair), backend.confirmMatchSuggestion!(pair)]);
    expect(await store.sql.select("SELECT * FROM recurring_match_members")).toHaveLength(2);
    expect(await store.sql.select("SELECT * FROM audit_events WHERE action = 'link'")).toHaveLength(2);
    expect(await store.ledger.postDue("2027-01-01")).toBe(0);
    await backend.unlinkMatch!(rule.id, pair.date);
    expect(await store.sql.select("SELECT * FROM recurring_match_members")).toHaveLength(0);
    expect(await store.transactions()).toHaveLength(2);
  });

  it("dismissMatchSuggestion hides the occurrence from later matchSuggestions() calls, without linking or posting anything", async () => {
    const { store, backend, checking, setToday } = await setup();
    const created = await backend.create({ ...base, kind: "expense", amount: "60.00", accountId: String(checking.id), frequency: "monthly" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 6000, occurredOn: "2027-01-01", accountId: checking.id, merchant: "ISP Co" });
    await store.ledger.createEntry({ kind: "expense", amountCents: 6050, occurredOn: "2027-01-02", accountId: checking.id, merchant: "ISP Co" });
    setToday("2027-01-01");
    const [suggestion] = await backend.matchSuggestions!();
    await backend.dismissMatchSuggestion!(suggestion);
    expect(await backend.matchSuggestions!()).toHaveLength(0);
    expect(await store.transactions()).toHaveLength(2);
    expect((await store.ledger.recurringRules()).find((r) => r.id === Number(created.id))?.nextOn).toBe("2027-01-01");
  });
});

it("counts paired installments once, respects the cap in previews, forecasts and posting, and filters by date and amount",async()=>{
  const {backend,store,checking,savings,setToday}=await setup("2027-01-01");
  const rule=await backend.create({...base,kind:"transfer",amount:"10.00",accountId:String(checking.id),toAccountId:String(savings.id),
    frequency:"monthly",occurrencesLimit:2,recordingMethod:"auto_record"});
  expect(rule.upcoming).toHaveLength(2);
  const low=await backend.list({direction:"all",amountMax:"9.99"});
  expect(low.rules).toEqual([]);
  expect((await backend.list({direction:"all",dateFrom:"2027-03-01"})).rules).toEqual([]);
  const before=await backend.summary("annual");
  expect(Number(before.transfers.total)).toBe(20);
  await store.record("create",scope=>scope.ledger.postDue("2027-01-01"));
  const group=(await store.history.state()).undo!;
  expect(await store.history.step("undo",group.id)).toBe("done");
  expect(await store.history.step("redo",group.id)).toBe("done");
  let row=(await backend.list({direction:"all"})).rules[0];
  expect(row.occurrencesPosted).toBe(1);
  expect(row.upcoming).toHaveLength(1);
  setToday("2027-05-10");
  await backend.postDue();
  await backend.postDue();
  row=(await backend.list({direction:"all"})).rules[0];
  expect(row.occurrencesPosted).toBe(2);
  expect(row.scheduleStatus).toBe("ended");
  expect(row.upcoming).toEqual([]);
  expect(await store.sql.select("SELECT count(*) AS n FROM transactions WHERE recurring_rule_id=?",[Number(rule.id)])).toEqual([{n:4}]);
  expect(await store.ledger.confirmOccurrence(Number(rule.id),"2027-06-01")).toBe(false);
  expect(Number((await backend.summary("annual")).transfers.total)).toBe(0);
  expect(Number((await backend.summary("custom","2027-01-01","2027-02-28")).transfers.total)).toBe(20);
  // Reassigning a sole member to another date counts as a replacement, but one leg of a pair cannot open a third installment.
  await expect(store.sql.execute("UPDATE transactions SET recurring_on='2027-03-01' WHERE id=(SELECT MIN(id) FROM transactions WHERE recurring_rule_id=?)",[Number(rule.id)])).rejects.toThrow("recurring_occurrence_limit");
});
