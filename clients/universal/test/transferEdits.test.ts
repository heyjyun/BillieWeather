import { newStore } from "./helpers";

it("preserves both currencies and disclosed fee across edits from either side, device undo and redo", async () => {
  const { store, db } = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const debit = await store.ledger.createAccount({ name: "USD", type: "checking", currency: "USD" });
    // Local account creation uses the book currency. Restore a foreign account as in a pre-existing mixed book.
    const stamp = new Date().toISOString();
    const credit = { id: (await store.sql.execute("INSERT INTO accounts(uuid,name,account_type,currency,created_at,updated_at) VALUES ('restored-eur','EUR','checking','EUR',?,?)", [stamp, stamp])).lastInsertId! };
    const original = { kind: "transfer" as const, accountId: debit.id, toAccountId: credit.id, amountCents: 10000, occurredOn: "2026-12-01" };
    const [from, to] = await store.ledger.createEntry({ ...original, destinationAmountCents: 9200, feeCents: 150 });
    const rows = () => store.sql.select("SELECT amount_cents,currency FROM transactions WHERE id IN (?,?) ORDER BY id", [from, to]);
    const initial = [{ amount_cents: -10000, currency: "USD" }, { amount_cents: 9200, currency: "EUR" }];
    expect(await rows()).toEqual(initial);
    await store.ledger.updateEntry(to, { ...original, note: "Bank confirmation", occurredOn: "2026-12-02" });
    expect(await rows()).toEqual(initial);
    expect((await store.ledger.entry(to)).counterpart?.feeCents).toBe(150);
    await expect(store.ledger.updateEntry(from, { ...original, amountCents: 10100 })).rejects.toThrow("destination_amount_required");
    await store.record("edit", scoped => scoped.ledger.updateEntry(from, { ...original, amountCents: 12000, destinationAmountCents: 11000, feeCents: 200 }));
    const recent = (await store.history.state()).undo!;
    expect(await store.history.step("undo", recent.id)).toBe("done");
    expect(await rows()).toEqual(initial);
    expect((await store.ledger.entry(from)).counterpart?.feeCents).toBe(150);
    expect(await store.history.step("redo", recent.id)).toBe("done");
    expect(await rows()).toEqual([{ amount_cents: -12000, currency: "USD" }, { amount_cents: 11000, currency: "EUR" }]);
    expect((await store.ledger.entry(to)).counterpart?.feeCents).toBe(200);
    const [copyFrom, copyTo] = await store.ledger.duplicateEntry(to);
    expect((await store.ledger.entry(copyFrom)).amountCents).toBe(-12000);
    expect((await store.ledger.entry(copyTo)).amountCents).toBe(11000);
    await store.sql.execute("INSERT INTO fx_transaction_evidence(transaction_id,currency) VALUES (?,'USD')", [from]);
    await expect(store.ledger.updateEntry(from,{...original,amountCents:12100,destinationAmountCents:11000,feeCents:200})).rejects.toThrow();
    expect((await store.ledger.entry(from)).amountCents).toBe(-12000);
  } finally { db.close(); }
});

it("keeps legacy same-currency unequal legs intact without manufacturing a disclosed fee", async () => {
  const { store, db } = await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const from = await store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD" });
    const to = await store.ledger.createAccount({ name: "Savings", type: "savings", currency: "USD" });
    const base = { kind: "transfer" as const, accountId: from.id, toAccountId: to.id, amountCents: 10000, occurredOn: "2026-12-01" };
    const [debit, credit] = await store.ledger.createEntry({ ...base, destinationAmountCents: 9700, feeCents: 300 });
    await store.sql.execute("UPDATE transaction_links SET transfer_fee_cents=NULL WHERE from_transaction_id=?", [debit]);
    await store.ledger.updateEntry(credit, { ...base, note: "Historical statement" });
    expect((await store.ledger.entry(credit)).amountCents).toBe(9700);
    expect((await store.ledger.entry(debit)).counterpart?.feeCents).toBeNull();
    await expect(store.ledger.updateEntry(debit, { ...base, destinationAmountCents: 9900, feeCents: 300 })).rejects.toThrow();
  } finally { db.close(); }
});
