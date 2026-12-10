import { expect, it, vi } from "vitest";
import { newStore } from "./helpers";
import { enableLocalBusiness, syncLocalBusinessJournal } from "../src/services/localBusinessJournal";

it("reuses transaction rows after an unrelated edit and rereads changes from SQLite", async () => {
  const { db, store } = await newStore();
  try {
    const cash = await store.ledger.createAccount({ name: "Cash", type: "cash", currency: "USD" });
    const input = { accountId: cash.id, kind: "expense" as const, amountCents: 900, occurredOn: "2026-03-01", description: "Paper" };
    const [id] = await store.ledger.createEntry(input);
    const snapshot = vi.spyOn(store.sql, "snapshot");
    const first = await store.refreshTransactions();
    await store.setDatabaseName("Book");
    expect(await store.refreshTransactions()).toBe(first);
    expect(snapshot).toHaveBeenCalledTimes(1);
    await store.ledger.updateEntry(id, { ...input, amountCents: 1200 });
    expect(await store.refreshTransactions()).toEqual(await store.transactions());
    expect(snapshot).toHaveBeenCalledTimes(2);
    await store.ledger.deleteEntries([id]);
    expect(await store.refreshTransactions()).toEqual([]);
    await store.sql.execute("DELETE FROM settings WHERE key='local_transaction_view_revision'");
    const withoutToken = await store.refreshTransactions();
    expect(await store.refreshTransactions()).not.toBe(withoutToken);
  } finally {
    db.close();
  }
});

it("skips an unchanged journal and reconciles again after a source edit", async () => {
  const { db, store } = await newStore();
  try {
    const cash = await store.ledger.createAccount({ name: "Cash", type: "cash", currency: "USD" });
    await enableLocalBusiness(store.sql);
    const snapshot = vi.spyOn(store.sql, "snapshot");
    await Promise.all([syncLocalBusinessJournal(store.sql), syncLocalBusinessJournal(store.sql)]);
    expect(snapshot).not.toHaveBeenCalled();
    await store.ledger.createEntry({ accountId: cash.id, kind: "expense", amountCents: 900, occurredOn: "2026-03-01", description: "Paper" });
    snapshot.mockClear();
    await syncLocalBusinessJournal(store.sql);
    expect(snapshot).toHaveBeenCalledTimes(1);
    await syncLocalBusinessJournal(store.sql);
    expect(snapshot).toHaveBeenCalledTimes(1);

    await store.sql.execute("UPDATE settings SET value='invalid JSON' WHERE key='local_journal_checkpoint'");
    expect(await syncLocalBusinessJournal(store.sql)).toEqual({ currency: "USD", pending: [] });
    expect(snapshot).toHaveBeenCalledTimes(2);

    await store.sql.execute("UPDATE settings SET value=json_set(value,'$.currency','CAD') WHERE key='local_journal_checkpoint'");
    expect(await syncLocalBusinessJournal(store.sql)).toEqual({ currency: "USD", pending: [] });
    expect(snapshot).toHaveBeenCalledTimes(3);

    await store.sql.execute("UPDATE settings SET value=json_set(value,'$.pending',json('[7]')) WHERE key='local_journal_checkpoint'");
    expect(await syncLocalBusinessJournal(store.sql)).toEqual({ currency: "USD", pending: [] });
    expect(snapshot).toHaveBeenCalledTimes(4);
  } finally {
    db.close();
  }
});
