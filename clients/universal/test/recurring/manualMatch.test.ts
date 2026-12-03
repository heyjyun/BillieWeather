import { newStore } from "../helpers";

it.each([1, 2])("confirm considers %i already recorded candidate(s) before writing", async count => {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "Bank", type: "checking" });
  const on = "2026-12-03";
  const template = { kind: "expense", amountCents: 1200, accountId: account.id, recordingMethod: "smart_match" } as const;
  const id = await store.ledger.saveRecurringRule({ name: "Internet", template, startOn: on, frequency: "monthly" });
  for (let n = 0; n < count; n++) await store.ledger.createEntry({ ...template, occurredOn: on });
  expect(await store.ledger.confirmOccurrence(id, on)).toBe(count === 1);
  expect(await store.transactions()).toHaveLength(count);
  expect(await store.recurringOccurrenceEntries([id])).toHaveLength(count === 1 ? 1 : 0);
});
