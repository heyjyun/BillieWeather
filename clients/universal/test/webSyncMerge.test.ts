// The merge rules of a website download (docs/architecture/sync-contract.md): what the website owns, what
// the person's device work keeps, and that no reachable device state can make a download fail for good.
// Synthetic data only. Audit findings PWA-191 (E1), PWA-193 (E3), PWA-192 (E4), PWA-198/019.
import initSqlJs, { type Database } from "sql.js";
import { migrate, newStore } from "./helpers";
import { FinanceStore, type SqlDriver, type WebData } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { applyWebDimensions, applyWebTransactionDimensions, syncFromWeb } from "../src/services/webSync";
import { API_ORIGIN } from "../src/services/account";
import { applyWebDownload, dismissEvents, readReport } from "../src/services/webSyncApply";

type Tx = { id: number; cents: number; kind?: string; text?: string; category?: string; on?: string };
const web = (rows: Tx[], statement = 501): WebData => ({
  currency: "USD",
  statements: [{ remoteId: statement, filename: "m.pdf", currency: "USD", sha256: String(statement % 10).repeat(64), transactionCount: rows.length, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-04-01T00:00:00Z" }],
  transactions: rows.map((r) => ({ remoteId: r.id, remoteStatementId: statement, bookedOn: r.on ?? "2026-03-02", description: r.text ?? `SYNTH ${r.id}`, amountCents: r.cents, category: r.category ?? "Shopping", taxReview: false, excluded: false, ...(r.kind ? { kind: r.kind } : {}) })),
  rules: [],
} as WebData);
const q = (db: Database, sql: string) => db.exec(sql)[0]?.values ?? [];
const one = (db: Database, sql: string) => q(db, sql)[0]?.[0];
const localId = (db: Database, remoteId: number) => Number(one(db, `SELECT id FROM transactions WHERE remote_id = ${remoteId}`));

async function deviceAccount(store: FinanceStore) {
  return store.ledger.createAccount({ name: "Chk", type: "checking", currency: "USD" } as never);
}

describe("refund links on website copies (PWA-191)", () => {
  async function linked() {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 77, cents: -5000 }]));
    const expense = localId(db, 77);
    const account = await deviceAccount(store);
    const [refund] = await store.ledger.createEntry({ kind: "income", amountCents: 3000, occurredOn: "2026-03-05", accountId: account.id, category: "Income" } as never);
    await store.ledger.linkRefund(refund, expense);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links WHERE link_type = 'refund_of' AND status = 'confirmed'")).toBe(1);
    return { store, db, expense, refund };
  }

  it("applies a website reclassification of the refunded expense, removes the link with a notice, and keeps syncing", async () => {
    const { store, db, expense, refund } = await linked();
    const next = web([{ id: 77, cents: -5000, kind: "transfer" }, { id: 78, cents: -100 }]);
    const result = await applyWebDownload(store, next);
    expect(result).toMatchObject({ transactionsAdded: 1, transactionsUpdated: 1, refused: 0 });
    expect(q(db, `SELECT kind, amount_cents FROM transactions WHERE id = ${expense}`)).toEqual([["transfer", -5000]]);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links")).toBe(0);
    // The refund itself is the person's entry: it stays, as a refund without a target.
    expect(q(db, `SELECT kind, amount_cents, deleted_at FROM transactions WHERE id = ${refund}`)).toEqual([["refund", 3000, null]]);
    const report = await readReport(store.sql);
    expect(report.events.map((event) => [event.code, event.localId])).toEqual([["refund_link_removed", refund]]);
    // Later downloads succeed and do not repeat the notice.
    expect(await applyWebDownload(store, next)).toMatchObject({ transactionsAdded: 0, transactionsUpdated: 0, refused: 0 });
    expect((await readReport(store.sql)).events).toHaveLength(1);
    await dismissEvents(store.sql);
    expect((await readReport(store.sql)).events).toEqual([]);
  });

  it("applies a website amount below the linked refunds and removes the link", async () => {
    const { store, db, expense } = await linked();
    await applyWebDownload(store, web([{ id: 77, cents: -2000 }, { id: 78, cents: -100 }]));
    expect(one(db, `SELECT amount_cents FROM transactions WHERE id = ${expense}`)).toBe(-2000);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links")).toBe(0);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id = 78")).toBe(1);
  });

  it("keeps the link when the website's new amount still covers the refunds", async () => {
    const { store, db, expense, refund } = await linked();
    await applyWebDownload(store, web([{ id: 77, cents: -3000, text: "SYNTH corrected" }]));
    expect(q(db, `SELECT amount_cents, description FROM transactions WHERE id = ${expense}`)).toEqual([[-3000, "SYNTH corrected"]]);
    expect(q(db, "SELECT from_transaction_id, to_transaction_id, status, amount_cents FROM transaction_links")).toEqual([[refund, expense, "confirmed", 3000]]);
    expect((await readReport(store.sql)).events).toEqual([]);
  });

  it("accepts a download that changes an expense and its refund together (valid at the end, invalid half-way)", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -5000 }, { id: 2, cents: 4000, kind: "income", category: "Income" }]));
    await store.ledger.linkRefund(localId(db, 2), localId(db, 1));
    // The refund grows beyond the old expense while the expense grows too; whichever row is written first
    // breaks the trigger's rule against the other's old value.
    const result = await applyWebDownload(store, web([{ id: 1, cents: -9000 }, { id: 2, cents: 8000, kind: "income", category: "Income" }]));
    expect(result).toMatchObject({ transactionsUpdated: 2, refused: 0 });
    expect(q(db, "SELECT amount_cents FROM transactions ORDER BY remote_id")).toEqual([[-9000], [8000]]);
    expect(q(db, "SELECT status, amount_cents FROM transaction_links")).toEqual([["confirmed", 8000]]);
    // And the other way round: the refund now exceeds the expense, so the link goes.
    await applyWebDownload(store, web([{ id: 1, cents: -1000 }, { id: 2, cents: 8000, kind: "income", category: "Income" }]));
    expect(one(db, "SELECT COUNT(*) FROM transaction_links")).toBe(0);
    expect(q(db, "SELECT amount_cents FROM transactions ORDER BY remote_id")).toEqual([[-1000], [8000]]);
  });

  it("removes only the links that no longer hold when several refunds share an expense on a device entry", async () => {
    const { store, db } = await newStore();
    const account = await deviceAccount(store);
    const [expense] = await store.ledger.createEntry({ kind: "expense", amountCents: 5000, occurredOn: "2026-03-01", accountId: account.id, category: "Shopping" } as never);
    const [own] = await store.ledger.createEntry({ kind: "income", amountCents: 2000, occurredOn: "2026-03-03", accountId: account.id, category: "Income" } as never);
    await store.ledger.linkRefund(own, expense);
    await applyWebDownload(store, web([{ id: 9, cents: 2500, kind: "income", category: "Income" }]));
    await store.ledger.linkRefund(localId(db, 9), expense);
    // The website raises its refund: together they would exceed the device expense. The device's own link stays.
    await applyWebDownload(store, web([{ id: 9, cents: 4000, kind: "income", category: "Income" }]));
    expect(q(db, "SELECT from_transaction_id, status FROM transaction_links")).toEqual([[own, "confirmed"]]);
    expect(one(db, "SELECT amount_cents FROM transactions WHERE remote_id = 9")).toBe(4000);
  });

  it("keeps the oldest refunds an expense can still carry and removes only the ones past its new amount", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 77, cents: -5000 }]));
    const expense = localId(db, 77);
    const account = await deviceAccount(store);
    const refunds: number[] = [];
    for (const cents of [2000, 2500]) {
      const [refund] = await store.ledger.createEntry({ kind: "income", amountCents: cents, occurredOn: "2026-03-05", accountId: account.id, category: "Income" } as never);
      await store.ledger.linkRefund(refund, expense);
      refunds.push(refund);
    }
    // 4,500 of refunds on an expense the website lowers to 3,000: the first refund still fits, the second does not.
    await applyWebDownload(store, web([{ id: 77, cents: -3000 }]));
    expect(q(db, "SELECT from_transaction_id, status FROM transaction_links")).toEqual([[refunds[0], "confirmed"]]);
    expect((await readReport(store.sql)).events.map((event) => [event.code, event.localId])).toEqual([["refund_link_removed", refunds[1]]]);
  });

  it("reports a link the refund trigger removed when the website made the refund something else", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -5000 }, { id: 2, cents: 1000, kind: "refund", category: "Income" }]));
    const refund = localId(db, 2);
    await store.ledger.linkRefund(refund, localId(db, 1));
    const untouched = Number(one(db, `SELECT locally_modified FROM transactions WHERE id = ${refund}`)) === 0;
    const result = await applyWebDownload(store, web([{ id: 1, cents: -5000 }, { id: 2, cents: 1000, kind: "income", category: "Income" }]));
    expect(result.refused).toBe(0);
    if (untouched) {
      // The website's kind arrives (the person never changed the copy); the link cannot stay, and the person is told.
      expect(one(db, `SELECT kind FROM transactions WHERE id = ${refund}`)).toBe("income");
      expect(one(db, "SELECT COUNT(*) FROM transaction_links")).toBe(0);
      expect((await readReport(store.sql)).events.map((event) => [event.code, event.localId])).toEqual([["refund_link_removed", refund]]);
    } else {
      // Linking counted as the person's change of the copy: the overlay keeps the kind, and the link holds.
      expect(q(db, "SELECT status FROM transaction_links")).toEqual([["confirmed"]]);
      expect((await readReport(store.sql)).events).toEqual([]);
    }
  });
  // Review finding: the website deletes a linked refund (kept in the trash: it carries a device link) and lowers the
  // expense below it in the same download. The link must not survive, or the kept refund could never be restored.
  it("removes the link of a refund kept in the trash when the expense no longer covers it, so the refund stays restorable", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -5000 }, { id: 2, cents: 4000, kind: "refund", category: "Income" }]));
    const expense = localId(db, 1);
    const refund = localId(db, 2);
    await store.ledger.linkRefund(refund, expense);
    await applyWebDownload(store, web([{ id: 1, cents: -1000 }]));
    expect(q(db, `SELECT remote_id, deleted_at IS NOT NULL FROM transactions WHERE id = ${refund}`)).toEqual([[null, 1]]);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links WHERE link_type = 'refund_of'")).toBe(0);
    expect((await readReport(store.sql)).events.map((event) => [event.code, event.localId])).toContainEqual(["refund_link_removed", refund]);
    await store.ledger.restoreEntries([refund]);
    expect(one(db, `SELECT deleted_at FROM transactions WHERE id = ${refund}`)).toBe(null);
  });
});

describe("website deletions (PWA-193)", () => {
  it("deletes an untouched copy, and keeps a copy with device work in the trash as a device entry", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }, { id: 3, cents: -300 }, { id: 4, cents: -400 }]));
    await store.setCategory(localId(db, 2), "Groceries" as never, false);
    await store.ledger.setTags([localId(db, 3)], ["mytag"]);
    const kept = [localId(db, 2), localId(db, 3)];
    const result = await applyWebDownload(store, web([{ id: 4, cents: -400 }]));
    expect(result.transactionsRemoved).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id = 1")).toBe(0);
    const rows = q(db, `SELECT id, remote_id, deleted_at IS NOT NULL, category, entry_origin FROM transactions WHERE id IN (${kept.join(",")}) ORDER BY id`);
    expect(rows).toEqual([[kept[0], null, 1, "Groceries", "web_copy"], [kept[1], null, 1, "Shopping", "web_copy"]]);
    expect(one(db, `SELECT COUNT(*) FROM transaction_tags WHERE transaction_id = ${kept[1]}`)).toBe(1);
    expect((await readReport(store.sql)).events.map((event) => event.code)).toEqual(["kept_in_trash", "kept_in_trash"]);
    // Not counted any more, restorable, and no later download touches it.
    expect((await store.transactions()).map((t) => t.amountCents)).toEqual([-400]);
    await store.ledger.restoreEntries([kept[0]]);
    expect(await applyWebDownload(store, web([{ id: 4, cents: -400 }]))).toMatchObject({ transactionsRemoved: 0, transactionsUpdated: 0 });
    expect(q(db, `SELECT deleted_at, remote_id FROM transactions WHERE id = ${kept[0]}`)).toEqual([[null, null]]);
  });

  it("keeps the kept copies when their whole statement is deleted on the website", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }]));
    await store.setCategory(localId(db, 2), "Groceries" as never, false);
    const edited = localId(db, 2);
    const result = await applyWebDownload(store, { currency: "USD", statements: [], transactions: [], rules: [] } as WebData);
    expect(result).toMatchObject({ statementsRemoved: 1 });
    expect(one(db, "SELECT COUNT(*) FROM statements WHERE source = 'web'")).toBe(0);
    expect(q(db, `SELECT deleted_at IS NOT NULL, remote_id, (SELECT source_format FROM statements s WHERE s.id = transactions.statement_id) FROM transactions`)).toEqual([[1, null, "manual"]]);
    expect(one(db, "SELECT id FROM transactions")).toBe(edited);
    // The same file uploaded to the website again is downloaded again.
    expect(await applyWebDownload(store, web([{ id: 11, cents: -100 }, { id: 12, cents: -200 }], 502))).toMatchObject({ statementsAdded: 1, transactionsAdded: 2 });
  });

  it("does not leave a device entry as half a transfer when the website deletes the other leg", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 90, cents: 5000, kind: "income", category: "Income" }, { id: 91, cents: -700 }]));
    const copy = localId(db, 90);
    const account = await deviceAccount(store);
    const [own] = await store.ledger.createEntry({ kind: "expense", amountCents: 5000, occurredOn: "2026-03-02", accountId: account.id, category: "Shopping" } as never);
    await store.ledger.linkTransfer(own, copy);
    expect(q(db, `SELECT kind FROM transactions WHERE id IN (${own}, ${copy})`)).toEqual([["transfer"], ["transfer"]]);
    await applyWebDownload(store, web([{ id: 91, cents: -700 }]));
    // The device entry counts as an expense again; the deleted leg is in the trash, also no longer a transfer.
    expect(q(db, `SELECT kind, category, deleted_at FROM transactions WHERE id = ${own}`)).toEqual([["expense", "Uncategorized", null]]);
    expect(q(db, `SELECT kind, deleted_at IS NOT NULL, remote_id FROM transactions WHERE id = ${copy}`)).toEqual([["income", 1, null]]);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links")).toBe(0);
    expect((await readReport(store.sql)).events.map((event) => [event.code, event.localId]).sort()).toEqual([["kept_in_trash", copy], ["transfer_unpaired", own]]);
    expect((await store.transactions()).map((t) => [t.amountCents, t.category]).sort()).toEqual([[-5000, "Uncategorized"], [-700, "Shopping"]]);
  });

  it("keeps a pair whose two legs the website deleted together, in the trash, still paired", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -5000 }, { id: 2, cents: 5000, kind: "income", category: "Income" }, { id: 3, cents: -1 }]));
    const account = await deviceAccount(store);
    await store.sql.execute("UPDATE transactions SET account_id = ? WHERE remote_id = 2", [account.id]);
    await store.ledger.linkTransfer(localId(db, 1), localId(db, 2));
    await applyWebDownload(store, web([{ id: 3, cents: -1 }]));
    expect(q(db, "SELECT kind, deleted_at IS NOT NULL, remote_id FROM transactions WHERE amount_cents IN (-5000, 5000) ORDER BY amount_cents")).toEqual([["transfer", 1, null], ["transfer", 1, null]]);
    expect(one(db, "SELECT COUNT(*) FROM transaction_links WHERE status = 'confirmed'")).toBe(1);
  });
});

describe("edits made while a download is running (PWA-192)", () => {
  function hooked(db: Database) {
    const state: { hook: null | (() => Promise<void>); when: string } = { hook: null, when: "" };
    const inner = sqljsDriver(db);
    const wrapped: SqlDriver = { ...inner, select: async <T>(sql: string, params?: unknown[]) => {
      // Fires once, on the first matching read, i.e. after the download has read the rows it plans from.
      if (state.hook && sql.includes(state.when)) { const hook = state.hook; state.hook = null; await hook(); }
      return inner.select<T>(sql, params);
    } };
    return { state, store: new FinanceStore(wrapped) };
  }

  it("keeps a category the person sets between the download's read and its write", async () => {
    const { db } = await newStore();
    const { state, store } = hooked(db);
    await applyWebDownload(store, web([{ id: 60, cents: -900, text: "SYNTH A" }]));
    const copy = localId(db, 60);
    state.when = "t.deleted_at IS NOT NULL AS trashed"; // the duplicate check, after the copies were read
    state.hook = async () => { await store.setCategory(copy, "Groceries" as never, false); };
    await applyWebDownload(store, web([{ id: 60, cents: -950, text: "SYNTH A renamed", category: "Dining" }, { id: 61, cents: -100 }]));
    expect(state.hook).toBeNull();
    // The website's facts arrived; the person's category was not overwritten.
    expect(q(db, `SELECT category, locally_modified, description, amount_cents FROM transactions WHERE id = ${copy}`)).toEqual([["Groceries", 1, "SYNTH A renamed", -950]]);
  });

  it("keeps tags and a project the person sets while assignments are being applied", async () => {
    const { db } = await newStore();
    const { state, store } = hooked(db);
    await applyWebDownload(store, web([{ id: 61, cents: -100 }, { id: 62, cents: -200 }]));
    const { localIdFor } = await applyWebDimensions(store, { merchants: [], projects: [{ remoteId: 5, name: "Web project", note: null, archived: false }], tags: [{ remoteId: 9, name: "webtag", note: null, archived: false }] });
    const copy = localId(db, 61);
    state.when = "FROM transaction_tags x JOIN transactions";
    state.hook = async () => { await store.ledger.setTags([copy], ["mine"]); };
    const changed = await applyWebTransactionDimensions(store, [
      { remoteId: 61, merchantRemoteId: null, projectRemoteId: 5, tagRemoteIds: [9] },
      { remoteId: 62, merchantRemoteId: null, projectRemoteId: 5, tagRemoteIds: [9] },
    ], localIdFor);
    expect(changed).toBe(2); // planned from the earlier read
    expect(q(db, `SELECT g.name FROM transaction_tags x JOIN tags g ON g.id = x.tag_id WHERE x.transaction_id = ${copy}`)).toEqual([["mine"]]);
    expect(one(db, `SELECT project_id FROM transactions WHERE id = ${copy}`)).toBeNull();
    // The untouched copy took the website's assignment.
    expect(q(db, "SELECT g.name, (SELECT name FROM projects p WHERE p.id = t.project_id) FROM transactions t JOIN transaction_tags x ON x.transaction_id = t.id JOIN tags g ON g.id = x.tag_id WHERE t.remote_id = 62")).toEqual([["webtag", "Web project"]]);
  });

  it("reads tags with two queries however many rows there are", async () => {
    const { db } = await newStore();
    const inner = sqljsDriver(db);
    let selects = 0;
    const store = new FinanceStore({ ...inner, select: async <T>(sql: string, params?: unknown[]) => { selects += 1; return inner.select<T>(sql, params); } });
    await applyWebDownload(store, web(Array.from({ length: 300 }, (_, i) => ({ id: i + 1, cents: -100 - i }))));
    const { localIdFor } = await applyWebDimensions(store, { merchants: [], projects: [], tags: [{ remoteId: 9, name: "webtag", note: null, archived: false }] });
    selects = 0;
    expect(await applyWebTransactionDimensions(store, Array.from({ length: 300 }, (_, i) => ({ remoteId: i + 1, merchantRemoteId: null, projectRemoteId: null, tagRemoteIds: [9] })), localIdFor)).toBe(300);
    expect(selects).toBe(2);
    expect(one(db, "SELECT COUNT(*) FROM transaction_tags")).toBe(300);
  });
});

describe("rows this database cannot take", () => {
  it("skips and reports a row with an impossible value, applies the others, and lists it until it arrives", async () => {
    const { store, db } = await newStore();
    const data = web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }, { id: 3, cents: -300 }]);
    (data.transactions[1] as { bookedOn: unknown }).bookedOn = null;
    const result = await applyWebDownload(store, data);
    expect(result).toMatchObject({ transactionsAdded: 2, refused: 1 });
    expect(q(db, "SELECT remote_id FROM transactions ORDER BY remote_id")).toEqual([[1], [3]]);
    const report = await readReport(store.sql);
    expect(report.current.map((issue) => [issue.code, issue.remoteId, issue.detail])).toEqual([["row_invalid", 2, "date"]]);
    expect(report.currentTotal).toBe(1);
    // A later download in which the row is fine adds it and clears the list.
    expect(await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }, { id: 3, cents: -300 }]))).toMatchObject({ transactionsAdded: 1, refused: 0 });
    expect((await readReport(store.sql)).current).toEqual([]);
  });

  it("does not delete the stored copy of a row it cannot read this time", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }]));
    const data = web([{ id: 1, cents: -100 }, { id: 2, cents: -250 }]);
    (data.transactions[1] as { amountCents: unknown }).amountCents = Number.NaN;
    expect(await applyWebDownload(store, data)).toMatchObject({ transactionsRemoved: 0, refused: 1 });
    expect(q(db, "SELECT remote_id, amount_cents FROM transactions ORDER BY remote_id")).toEqual([[1, -100], [2, -200]]);
  });

  it("reports a row SQLite refuses while writing instead of losing the whole download", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }]));
    // A rule this build's checks do not know about (a later migration, a damaged row): the write itself is refused.
    db.run("CREATE TRIGGER synthetic_guard BEFORE INSERT ON transactions WHEN NEW.description = 'SYNTH 4' BEGIN SELECT RAISE(IGNORE); END");
    const result = await applyWebDownload(store, web([{ id: 1, cents: -150 }, { id: 2, cents: -200 }, { id: 3, cents: -300 }, { id: 4, cents: -400 }]));
    expect(q(db, "SELECT remote_id, amount_cents FROM transactions ORDER BY remote_id")).toEqual([[1, -150], [2, -200], [3, -300]]);
    expect(result.refused).toBe(1);
    expect((await readReport(store.sql)).current.map((issue) => [issue.code, issue.remoteId])).toEqual([["row_not_applied", 4]]);
  });

  it("reports an update SQLite refuses even when the amount and date did not change", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }]));
    db.run("CREATE TRIGGER synthetic_guard BEFORE UPDATE OF description ON transactions WHEN NEW.description = 'SYNTH refused' BEGIN SELECT RAISE(IGNORE); END");
    const result = await applyWebDownload(store, web([{ id: 1, cents: -100, text: "SYNTH refused" }, { id: 2, cents: -200, text: "SYNTH fine" }]));
    expect(q(db, "SELECT remote_id, description FROM transactions ORDER BY remote_id")).toEqual([[1, "SYNTH 1"], [2, "SYNTH fine"]]);
    expect(result.refused).toBe(1);
    expect((await readReport(store.sql)).current.map((issue) => [issue.code, issue.remoteId])).toEqual([["row_not_applied", 1]]);
  });
});

describe("merchants, projects and tags deleted on the website (PWA-198, PWA-019)", () => {
  const dim = (remoteId: number, name: string) => ({ remoteId, name, note: null, archived: false });

  it("keeps a name-adopted project that device work still uses, with its budget and its device entries", async () => {
    const { store, db } = await newStore();
    const account = await deviceAccount(store);
    const project = await store.ledger.createDimension("project", "Kitchen");
    const [own] = await store.ledger.createEntry({ kind: "expense", amountCents: 1200, occurredOn: "2026-03-02", accountId: account.id, category: "Shopping", project: "Kitchen" } as never);
    await store.ledger.saveBudget({ period: "month", projectId: project.id, amountCents: 50_000 });
    await applyWebDownload(store, web([{ id: 1, cents: -100 }]));
    // The website has a project of the same name: the device row is adopted, and a copy is assigned to it.
    const adopted = await applyWebDimensions(store, { merchants: [], projects: [dim(5, "kitchen")], tags: [] });
    expect(one(db, "SELECT remote_id FROM projects")).toBe(5);
    await applyWebTransactionDimensions(store, [{ remoteId: 1, merchantRemoteId: null, projectRemoteId: 5, tagRemoteIds: [] }], adopted.localIdFor);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE project_id IS NOT NULL")).toBe(2);
    // The website deletes its project.
    const removed = await applyWebDimensions(store, { merchants: [], projects: [], tags: [] });
    expect(removed.result.project).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(removed.issues.map((issue) => [issue.code, issue.localId])).toEqual([["dimension_kept", project.id]]);
    expect(q(db, "SELECT id, remote_id FROM projects")).toEqual([[project.id, null]]);
    expect(one(db, `SELECT project_id FROM transactions WHERE id = ${own}`)).toBe(project.id);
    expect(one(db, "SELECT project_id FROM transactions WHERE remote_id = 1")).toBeNull(); // the website's own assignment went with it
    expect(one(db, "SELECT COUNT(*) FROM budgets")).toBe(1);
  });

  it("keeps a tag on device entries and on copies the person tagged, and removes it only from untouched copies", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }, { id: 2, cents: -200 }]));
    const { localIdFor } = await applyWebDimensions(store, { merchants: [], projects: [], tags: [dim(9, "Trip")] });
    await applyWebTransactionDimensions(store, [{ remoteId: 1, merchantRemoteId: null, projectRemoteId: null, tagRemoteIds: [9] }], localIdFor);
    await store.ledger.setTags([localId(db, 2)], ["Trip"]); // the person's own use of the website's tag
    const removed = await applyWebDimensions(store, { merchants: [], projects: [], tags: [] });
    expect(removed.result.tag.removed).toBe(0);
    expect(q(db, "SELECT name, remote_id FROM tags")).toEqual([["Trip", null]]);
    expect(q(db, "SELECT t.remote_id FROM transaction_tags x JOIN transactions t ON t.id = x.transaction_id")).toEqual([[2]]);
  });

  it("still deletes a website dimension nothing on this device uses", async () => {
    const { store, db } = await newStore();
    await applyWebDownload(store, web([{ id: 1, cents: -100 }]));
    const { localIdFor } = await applyWebDimensions(store, { merchants: [dim(1, "Zed")], projects: [dim(5, "P")], tags: [dim(9, "T")] });
    await applyWebTransactionDimensions(store, [{ remoteId: 1, merchantRemoteId: 1, projectRemoteId: 5, tagRemoteIds: [9] }], localIdFor);
    const removed = await applyWebDimensions(store, { merchants: [], projects: [], tags: [] });
    expect(removed.result).toEqual({ merchant: { added: 0, updated: 0, removed: 1 }, project: { added: 0, updated: 0, removed: 1 }, tag: { added: 0, updated: 0, removed: 1 } });
    expect(removed.issues).toEqual([]);
    expect(one(db, "SELECT (SELECT COUNT(*) FROM merchants) + (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM tags) + (SELECT COUNT(*) FROM transaction_tags)")).toBe(0);
    expect(q(db, "SELECT merchant_id, project_id FROM transactions")).toEqual([[null, null]]);
  });

  it("does not let a rename take the name of a row kept for device work", async () => {
    const { store, db } = await newStore();
    const account = await deviceAccount(store);
    await applyWebDimensions(store, { merchants: [], projects: [dim(5, "Trip"), dim(6, "Holiday")], tags: [] });
    const trip = Number(one(db, "SELECT id FROM projects WHERE remote_id = 5"));
    await store.ledger.createEntry({ kind: "expense", amountCents: 1200, occurredOn: "2026-03-02", accountId: account.id, category: "Shopping", project: "Trip" } as never);
    // The website deletes "Trip" and renames "Holiday" to "Trip": the device still uses its Trip.
    const merged = await applyWebDimensions(store, { merchants: [], projects: [dim(6, "Trip")], tags: [] });
    // The device keeps its own Trip (no longer linked); the website's project stays linked under its old name
    // until the clash is gone, and both facts are reported. Nothing failed and nothing was lost.
    expect(q(db, "SELECT id, name, remote_id FROM projects ORDER BY id")).toEqual([[trip, "Trip", null], [trip + 1, "Holiday", 6]]);
    expect(merged.issues.map((issue) => issue.code).sort()).toEqual(["dimension_kept", "dimension_name_conflict"]);
    expect(one(db, `SELECT project_id FROM transactions WHERE entry_origin = 'manual'`)).toBe(trip);
    expect(merged.result.project.removed).toBe(0);
  });
});

// ------------------------------------------------------------------------------- the whole sync, mocked server

type SiteRow = { id: number; amount: string; kind: string; category: string; tag_ids?: number[]; project_id?: number | null };
/** A synthetic website (mocked fetch, no network): pages of 3 rows, a version that changes with the content. */
function fakeSite() {
  const site = { rows: [] as SiteRow[], tags: [] as Array<{ id: number; name: string }>, projects: [] as Array<{ id: number; name: string }>, fail: null as null | ((path: string) => Response | "offline" | null), requests: [] as string[] };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const version = () => JSON.stringify([site.rows, site.tags, site.projects]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input).replace(`${API_ORIGIN}/api/client/v1/finance`, "");
    site.requests.push(path);
    const failure = site.fail?.(path);
    if (failure === "offline") throw new TypeError("network down");
    if (failure) return failure;
    if (path === "") return json({ currency: "USD", version: version(), statement_count: 1, transaction_count: site.rows.length });
    if (path === "/statements") return json({ statements: [{ id: 7, filename: "w.csv", currency: "USD", sha256: "e".repeat(64), transaction_count: site.rows.length, closing_balance: null, closing_balance_on: null, imported_at: "2026-02-01T00:00:00Z" }] });
    if (path.startsWith("/rules")) return json({ rules: [] });
    if (path === "/categories") return json({ categories: [], tree: [], merchants: [], projects: site.projects.map((row) => ({ ...row, note: null, archived: false })), tags: site.tags.map((row) => ({ ...row, note: null, archived: false })) });
    const after = /^\/transactions\?after_id=(\d+)$/.exec(path);
    if (after) {
      const rest = site.rows.filter((row) => row.id > Number(after[1])).sort((a, b) => a.id - b.id);
      const page = rest.slice(0, 3);
      return json({ transactions: page.map((row) => ({ id: row.id, statement_id: 7, booked_on: "2026-01-05", description: `SITE ${row.id}`, amount: row.amount, kind: row.kind, category: row.category, tax_review: false, excluded: false,
        merchant_id: null, project_id: row.project_id ?? null, tag_ids: row.tag_ids ?? [] })), next_after_id: rest.length > 3 ? page[2].id : null });
    }
    return new Response("{}", { status: 404 });
  });
  return site;
}
const expense = (id: number, amount = `-${id}.00`): SiteRow => ({ id, amount, kind: "expense", category: "Shopping" });
const ledgerOf = (db: Database) => q(db, "SELECT remote_id, amount_cents, category, deleted_at IS NOT NULL FROM transactions ORDER BY COALESCE(remote_id, 1000000 + id)");

describe("syncFromWeb against a mocked website: interruptions, lost replies, several devices", () => {
  afterEach(() => vi.restoreAllMocks());

  it("an interrupted download changes nothing and records no version; the next sync completes", async () => {
    const { store, db } = await newStore();
    const site = fakeSite();
    site.rows = Array.from({ length: 8 }, (_, i) => expense(i + 1));
    site.fail = (path) => (path === "/transactions?after_id=3" ? "offline" : null); // the second of three pages
    await expect(syncFromWeb(store, "tok")).rejects.toMatchObject({ code: "offline" });
    expect(one(db, "SELECT COUNT(*) FROM transactions")).toBe(0);
    expect((await store.webSyncSettings()).version).toBeNull();
    site.fail = null;
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 8 } });
    expect(await syncFromWeb(store, "tok")).toEqual({ status: "upToDate" });
  });

  it("a sync that stops between its phases is finished by the next one, with the same result as an uninterrupted sync", async () => {
    const site = fakeSite();
    site.tags = [{ id: 9, name: "Trip" }];
    site.projects = [{ id: 5, name: "Kitchen" }];
    site.rows = Array.from({ length: 7 }, (_, i) => ({ ...expense(i + 1), tag_ids: i % 2 ? [9] : [], project_id: i % 3 ? null : 5 }));
    const whole = await newStore();
    await syncFromWeb(whole.store, "tok");
    const assignments = (db: Database) => q(db, "SELECT t.remote_id, (SELECT name FROM projects p WHERE p.id = t.project_id), (SELECT group_concat(g.name) FROM transaction_tags x JOIN tags g ON g.id = x.tag_id WHERE x.transaction_id = t.id) FROM transactions t ORDER BY t.remote_id");

    const broken = await newStore();
    // The rows are merged, then the merchant/project/tag list cannot be read: the sync fails after its first phase.
    site.fail = (path) => (path === "/categories" ? new Response("{}", { status: 500 }) : null);
    await expect(syncFromWeb(broken.store, "tok")).rejects.toMatchObject({ code: "unknown" });
    expect(one(broken.db, "SELECT COUNT(*) FROM transactions")).toBe(7); // phase one committed
    expect(one(broken.db, "SELECT COUNT(*) FROM tags")).toBe(0);
    expect((await broken.store.webSyncSettings()).version).toBeNull(); // not recorded as downloaded
    site.fail = null;
    expect(await syncFromWeb(broken.store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 0, transactionsUpdated: 0 } });
    expect(assignments(broken.db)).toEqual(assignments(whole.db));
    expect(ledgerOf(broken.db)).toEqual(ledgerOf(whole.db));
    expect(await syncFromWeb(broken.store, "tok")).toEqual({ status: "upToDate" });
  });

  it("two devices keep their own edits and agree on every website fact, through edits and deletions on the website", async () => {
    const site = fakeSite();
    site.rows = Array.from({ length: 7 }, (_, i) => expense(i + 1));
    const a = await newStore();
    const b = await newStore();
    await syncFromWeb(a.store, "tok");
    await syncFromWeb(b.store, "tok");
    await a.store.setCategory(localId(a.db, 2), "Groceries" as never, false); // device A's own work
    await b.store.ledger.setTags([localId(b.db, 3)], ["b-only"]); // device B's own work
    // The website edits row 2, deletes rows 3 and 5, and adds row 8.
    site.rows = [expense(1), expense(2, "-22.00"), expense(4), expense(6), expense(7), expense(8)];
    expect(await syncFromWeb(a.store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 1, transactionsUpdated: 1, transactionsRemoved: 2, refused: 0 } });
    expect(await syncFromWeb(b.store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 1, transactionsUpdated: 1, transactionsRemoved: 2, refused: 0 } });
    const facts = (db: Database) => q(db, "SELECT remote_id, amount_cents FROM transactions WHERE remote_id IS NOT NULL ORDER BY remote_id");
    expect(facts(a.db)).toEqual(facts(b.db));
    expect(facts(a.db)).toEqual([[1, -100], [2, -2200], [4, -400], [6, -600], [7, -700], [8, -800]]);
    expect(one(a.db, "SELECT category FROM transactions WHERE remote_id = 2")).toBe("Groceries"); // A's choice survived the website's edit
    expect(one(b.db, "SELECT category FROM transactions WHERE remote_id = 2")).toBe("Shopping");
    // Row 3 was deleted on the website: B had tagged it, so B keeps it in the trash; A had not, so A dropped it.
    expect(q(a.db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NULL")).toEqual([[0]]);
    expect(q(b.db, "SELECT description, deleted_at IS NOT NULL FROM transactions WHERE remote_id IS NULL")).toEqual([["SITE 3", 1]]);
    for (const device of [a, b]) expect(await syncFromWeb(device.store, "tok")).toEqual({ status: "upToDate" });
  });

  it("a row the device cannot read keeps the sync retrying, lists the row, and settles once the website sends it properly", async () => {
    const { store, db } = await newStore();
    const site = fakeSite();
    site.rows = [expense(1), { ...expense(2), amount: "twelve" }, expense(3)];
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 2, refused: 1 } });
    expect((await store.webSyncSettings()).version).toBeNull();
    expect((await readReport(store.sql)).current.map((issue) => [issue.code, issue.remoteId])).toEqual([["row_invalid", 2]]);
    const before = site.requests.length;
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 0, refused: 1 } }); // downloads again, not "up to date"
    expect(site.requests.length).toBeGreaterThan(before + 1);
    site.rows = [expense(1), expense(2), expense(3)];
    expect(await syncFromWeb(store, "tok")).toMatchObject({ status: "updated", result: { transactionsAdded: 1, refused: 0 } });
    expect(one(db, "SELECT COUNT(*) FROM transactions")).toBe(3);
    expect((await readReport(store.sql)).current).toEqual([]);
    expect(await syncFromWeb(store, "tok")).toEqual({ status: "upToDate" });
  });

  it("a truncated page sequence is never taken as a deletion", async () => {
    const { store, db } = await newStore();
    const site = fakeSite();
    site.rows = Array.from({ length: 7 }, (_, i) => expense(i + 1));
    await syncFromWeb(store, "tok");
    site.rows[0] = expense(1, "-1.50"); // something changed, so the device downloads
    // The second page claims there is more but names a cursor that does not match its last row.
    site.fail = (path) => (path === "/transactions?after_id=3" ? new Response(JSON.stringify({ transactions: [], next_after_id: 99 }), { status: 200 }) : null);
    await expect(syncFromWeb(store, "tok")).rejects.toMatchObject({ code: "unknown" });
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NOT NULL")).toBe(7);
  });
});

// ---------------------------------------------------------------------------------------- random histories

function mulberry(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("random device edits against random website histories", () => {
  it("always applies the website's facts, never loses device work, and never fails", async () => {
    const SQL = await initSqlJs();
    const template = new SQL.Database();
    migrate(template);
    const seedStore = new FinanceStore(sqljsDriver(template));
    await seedStore.ledger.createAccount({ name: "Chk", type: "checking", currency: "USD" } as never);
    const image = template.export();
    // 300 seeds pass (about 65 s); the default keeps the suite quick. WEB_SYNC_SEEDS=300 for the long run.
    const SEEDS = Number(process.env.WEB_SYNC_SEEDS ?? 60);
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const random = mulberry(seed);
      const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
      const db = new SQL.Database(image);
      const store = new FinanceStore(sqljsDriver(db));
      const accountId = Number(one(db, "SELECT id FROM accounts WHERE name = 'Chk'"));
      let nextRemote = 1;
      let site: Tx[] = Array.from({ length: 6 }, () => ({ id: nextRemote++, cents: random() < 0.6 ? -(1000 + Math.floor(random() * 9) * 500) : 1000 + Math.floor(random() * 9) * 500 }))
        .map((row) => ({ ...row, kind: row.cents > 0 ? "income" : "expense", category: row.cents > 0 ? "Income" : "Shopping" }));
      const deviceEntries: number[] = [];
      const context = () => `seed ${seed}`;
      await applyWebDownload(store, web(site));
      for (let round = 0; round < 4; round += 1) {
        // Device operations. Refusals by the ledger's own rules are part of normal use.
        for (let step = 0; step < 4; step += 1) {
          const copies = q(db, "SELECT id, amount_cents, kind FROM transactions WHERE remote_id IS NOT NULL AND deleted_at IS NULL").map(([id, cents, kind]) => ({ id: Number(id), cents: Number(cents), kind: String(kind) }));
          const operation = pick(["refund", "refund", "transfer", "tag", "category", "trash", "entry", "note"] as const);
          try {
            if (operation === "entry" || deviceEntries.length === 0) {
              const cents = 1000 + Math.floor(random() * 9) * 500;
              const [id] = await store.ledger.createEntry({ kind: random() < 0.5 ? "income" : "expense", amountCents: cents, occurredOn: "2026-03-05", accountId, category: "Shopping" } as never);
              deviceEntries.push(id);
            } else if (operation === "refund") {
              const expense = pick(copies.filter((row) => row.kind === "expense" && row.cents < 0));
              const incomes = [...copies.filter((row) => row.cents > 0).map((row) => row.id), ...deviceEntries.filter((id) => Number(one(db, `SELECT amount_cents FROM transactions WHERE id = ${id} AND deleted_at IS NULL`)) > 0)];
              if (expense && incomes.length) { const refund = pick(incomes); await store.ledger.linkRefund(refund, expense.id); }
            } else if (operation === "transfer") {
              const copy = pick(copies);
              const partner = copy && deviceEntries.find((id) => Number(one(db, `SELECT amount_cents FROM transactions WHERE id = ${id} AND deleted_at IS NULL AND kind IN ('income','expense')`)) === -copy.cents);
              if (copy && partner) { await (copy.cents > 0 ? store.ledger.linkTransfer(partner, copy.id) : store.ledger.linkTransfer(copy.id, partner)); }
            } else if (operation === "tag" && copies.length) {
              const copy = pick(copies); await store.ledger.setTags([copy.id], [pick(["a", "b"])]);
            } else if (operation === "category" && copies.length) {
              const copy = pick(copies); await store.setCategory(copy.id, pick(["Groceries", "Dining"]) as never, false);
            } else if (operation === "trash" && copies.length) {
              const copy = pick(copies); await store.ledger.deleteEntries([copy.id]);
            } else if (operation === "note" && copies.length) {
              const copy = pick(copies); db.run("UPDATE transactions SET note = 'mine', locally_modified = 1 WHERE id = ?", [copy.id]);
            }
          } catch (error) {
            if (!/LedgerError|StoreError/.test(String((error as Error)?.constructor?.name)) && !/refund|transfer|invalid|currency|not_found/i.test(String(error))) throw new Error(`${context()}: device ${operation} failed unexpectedly: ${String(error)}`);
          }
        }
        // Website history.
        site = site.flatMap((row): Tx[] => {
          const roll = random();
          if (roll < 0.15) return [];
          if (roll < 0.35) return [{ ...row, cents: Math.sign(row.cents) * (500 + Math.floor(random() * 12) * 500) }];
          if (roll < 0.45) return [{ ...row, kind: pick(["transfer", "expense", "income", "refund"]) }];
          if (roll < 0.5) return [{ ...row, cents: -row.cents, kind: row.cents > 0 ? "expense" : "income" }];
          return [row];
        });
        if (random() < 0.6) site.push({ id: nextRemote++, cents: -2000, kind: "expense", category: "Shopping" });
        const before = new Set(q(db, "SELECT id FROM transactions WHERE remote_id IS NULL AND entry_origin = 'manual'").map(([id]) => Number(id)));
        // Copies that carry device work: they may leave the ledger only through the trash.
        const workedBefore = q(db, `SELECT t.id FROM transactions t WHERE t.remote_id IS NOT NULL AND (t.locally_modified = 1 OR t.note IS NOT NULL
          OR EXISTS (SELECT 1 FROM transaction_links l WHERE t.id IN (l.from_transaction_id, l.to_transaction_id)))`).map(([id]) => Number(id));
        let result;
        try {
          result = await applyWebDownload(store, web(site));
        } catch (error) {
          throw new Error(`${context()} round ${round}: the download failed: ${String(error)}`);
        }
        expect(result.refused, context()).toBe(0);
        // 1. The website's facts are on every copy; a copy exists for every website row.
        const copies = new Map(q(db, "SELECT remote_id, amount_cents FROM transactions WHERE remote_id IS NOT NULL").map(([remote, cents]) => [Number(remote), Number(cents)]));
        expect([...copies].sort((a, b) => a[0] - b[0]), context()).toEqual(site.map((row) => [row.id, row.cents]).sort((a, b) => a[0] - b[0]));
        // 2. Device entries are never removed; copies with device work leave only through the trash.
        for (const id of before) expect(one(db, `SELECT COUNT(*) FROM transactions WHERE id = ${id}`), `${context()} device entry ${id}`).toBe(1);
        for (const id of workedBefore) expect(one(db, `SELECT COUNT(*) FROM transactions WHERE id = ${id}`), `${context()} worked copy ${id}`).toBe(1);
        // A copy the website deleted is never left live (the random history never restores from the trash).
        expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NULL AND entry_origin = 'web_copy' AND deleted_at IS NULL"), context()).toBe(0);
        // 3. Every confirmed refund link satisfies the refund rules, on final values.
        expect(q(db, `SELECT l.id FROM transaction_links l JOIN transactions r ON r.id = l.from_transaction_id JOIN transactions e ON e.id = l.to_transaction_id
          WHERE l.link_type = 'refund_of' AND l.status = 'confirmed' AND (e.kind <> 'expense' OR e.amount_cents >= 0 OR r.kind <> 'refund' OR r.amount_cents <= 0 OR
            (SELECT COALESCE(SUM(o.amount_cents), 0) FROM transaction_links l2 JOIN transactions o ON o.id = l2.from_transaction_id
              WHERE l2.link_type = 'refund_of' AND l2.status = 'confirmed' AND l2.to_transaction_id = e.id AND o.deleted_at IS NULL) > -e.amount_cents)`), context()).toEqual([]);
        expect(one(db, "SELECT COUNT(*) FROM transaction_links WHERE status = 'suggested'"), context()).toBe(0);
        // 4. No live device entry is half a transfer.
        expect(q(db, `SELECT t.id FROM transactions t WHERE t.deleted_at IS NULL AND t.remote_id IS NULL AND t.kind IN ('transfer', 'card_payment') AND NOT EXISTS (
          SELECT 1 FROM transaction_links l JOIN transactions p ON p.id = CASE WHEN l.from_transaction_id = t.id THEN l.to_transaction_id ELSE l.from_transaction_id END
          WHERE l.link_type IN ('transfer', 'card_payment') AND l.status = 'confirmed' AND t.id IN (l.from_transaction_id, l.to_transaction_id) AND p.deleted_at IS NULL)`), context()).toEqual([]);
        // 5. No insert-time helper is left behind, and the scratch tables are gone.
        expect(one(db, "SELECT COUNT(*) FROM transactions WHERE link_hint IS NOT NULL OR link_target_id IS NOT NULL"), context()).toBe(0);
        expect(one(db, "SELECT COUNT(*) FROM sqlite_temp_master WHERE name LIKE 'web_sync_%'"), context()).toBe(0);
        // 6. The same download again changes nothing.
        expect(await applyWebDownload(store, web(site)), context()).toMatchObject({ transactionsAdded: 0, transactionsUpdated: 0, transactionsRemoved: 0, refused: 0 });
      }
      db.close();
    }
  }, 240_000);
});

