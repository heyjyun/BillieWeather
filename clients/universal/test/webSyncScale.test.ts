// Website downloads at the size of a large book (docs/architecture/sync-contract.md, "Bounded batching"):
// the native batch command refuses more than MAX_STATEMENTS statements in one transaction
// (src-tauri/src/transaction.rs), so the number of statements must not grow with the number of rows
// (audit PWA-197: 3 statements per removed copy made a large website deletion fail for ever).
// Synthetic data only.
import type { Database } from "sql.js";
import { newStore } from "./helpers";
import { FinanceStore, type SqlDriver, type WebData } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { applyWebDimensions, applyWebTransactionDimensions } from "../src/services/webSync";
import { applyWebDownload, readReport } from "../src/services/webSyncApply";

/** src-tauri/src/transaction.rs MAX_STATEMENTS. */
const NATIVE_MAX_STATEMENTS = 100_000;
/** SQLite's default SQLITE_MAX_VARIABLE_NUMBER since 3.32 (the bundled native library and sql.js). */
const MAX_VARIABLES = 32_766;

function nativeLimits(db: Database) {
  const inner = sqljsDriver(db);
  const seen = { largestBatch: 0, largestParams: 0, batches: 0 };
  const driver: SqlDriver = { ...inner, transaction: async (statements) => {
    if (statements.length > NATIVE_MAX_STATEMENTS) throw new Error("too many statements in one transaction");
    seen.batches += 1;
    seen.largestBatch = Math.max(seen.largestBatch, statements.length);
    for (const statement of statements) seen.largestParams = Math.max(seen.largestParams, statement.params?.length ?? 0);
    return inner.transaction(statements);
  } };
  return { store: new FinanceStore(driver), seen };
}

const statement = (remoteId: number, count: number) => ({ remoteId, filename: `s${remoteId}.csv`, currency: "USD" as const, sha256: remoteId.toString(16).padStart(64, "0"), transactionCount: count, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-04-01T00:00:00Z" });
const row = (id: number, cents: number, statementId = 1) => ({ remoteId: id, remoteStatementId: statementId, bookedOn: `2026-${String(1 + (id % 12)).padStart(2, "0")}-${String(1 + (id % 28)).padStart(2, "0")}`, description: `SYNTH MERCHANT ${id}`, amountCents: cents, category: "Shopping", taxReview: false, excluded: false, kind: "expense" });
const download = (rows: ReturnType<typeof row>[]): WebData => ({ currency: "USD", statements: [statement(1, rows.length)], transactions: rows, rules: [] } as WebData);
const one = (db: Database, sql: string) => db.exec(sql)[0]?.values[0]?.[0];

describe("a large book", () => {
  it("applies 100,000 new rows, then 160,000 changes (60,000 deletions, 40,000 edits, 60,000 additions) in bounded batches", async () => {
    const { db } = await newStore();
    const { store, seen } = nativeLimits(db);
    const first = Array.from({ length: 100_000 }, (_, i) => row(i + 1, -100 - (i % 5_000)));
    let started = Date.now();
    expect(await applyWebDownload(store, download(first))).toMatchObject({ transactionsAdded: 100_000, refused: 0 });
    const insertMs = Date.now() - started;
    expect(one(db, "SELECT COUNT(*) FROM transactions")).toBe(100_000);

    // Device work on 500 of the rows the website is about to delete, and on 500 it is about to edit.
    db.run("UPDATE transactions SET category = 'Groceries', locally_modified = 1 WHERE remote_id <= 500 OR remote_id BETWEEN 60001 AND 60500");

    const second = [
      ...first.slice(60_000).map((r) => ({ ...r, amountCents: r.amountCents - 1, category: "Dining" })),
      ...Array.from({ length: 60_000 }, (_, i) => row(100_001 + i, -250 - (i % 300))),
    ];
    started = Date.now();
    const result = await applyWebDownload(store, download(second));
    const mergeMs = Date.now() - started;
    expect(result).toMatchObject({ transactionsAdded: 60_000, transactionsUpdated: 40_000, transactionsRemoved: 60_000, refused: 0 });
    // Every website row is here with the website's amount.
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NOT NULL")).toBe(100_000);
    expect(one(db, "SELECT SUM(amount_cents) FROM transactions WHERE remote_id IS NOT NULL")).toBe(second.reduce((sum, r) => sum + r.amountCents, 0));
    // The person's categories survived on the edited copies; the deleted copies they had changed are in the trash.
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id BETWEEN 60001 AND 60500 AND category = 'Groceries'")).toBe(500);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id > 60500 AND remote_id <= 100000 AND category = 'Dining'")).toBe(39_500);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NULL AND deleted_at IS NOT NULL AND category = 'Groceries'")).toBe(500);
    expect(one(db, "SELECT COUNT(*) FROM transactions")).toBe(100_500);
    const report = await readReport(store.sql);
    expect(report.events.filter((event) => event.code === "kept_in_trash")).toHaveLength(200); // the list is capped; nothing else is
    // Far below the native limits, whatever the row count.
    expect(seen.largestBatch).toBeLessThan(5_000);
    expect(seen.largestParams).toBeLessThan(MAX_VARIABLES);
    console.info(`web sync scale: 100k inserts ${insertMs} ms; 160k changes ${mergeMs} ms; largest batch ${seen.largestBatch} statements, ${seen.largestParams} parameters`);

    // The website deletes everything (deleting the cloud database): 100,000 removals in one download.
    started = Date.now();
    const emptied = await applyWebDownload(store, { currency: "USD", statements: [], transactions: [], rules: [] } as WebData);
    expect(emptied).toMatchObject({ statementsRemoved: 1 });
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE remote_id IS NOT NULL")).toBe(0);
    expect(one(db, "SELECT COUNT(*) FROM transactions")).toBe(1_000); // the 500 + 500 rows the person changed, in the trash
    console.info(`web sync scale: 100k removals ${Date.now() - started} ms; largest batch ${seen.largestBatch} statements`);
  }, 600_000);

  it("assigns merchants, projects and tags to 50,000 rows without one query or one statement per row", async () => {
    const { db } = await newStore();
    const inner = sqljsDriver(db);
    let selects = 0;
    let statements = 0;
    const store = new FinanceStore({ ...inner,
      select: async <T>(sql: string, params?: unknown[]) => { selects += 1; return inner.select<T>(sql, params); },
      transaction: async (batch) => { statements += batch.length; return inner.transaction(batch); } });
    const rows = Array.from({ length: 50_000 }, (_, i) => row(i + 1, -100 - i));
    await applyWebDownload(store, download(rows));
    const dim = (remoteId: number, name: string) => ({ remoteId, name, note: null, archived: false });
    const { localIdFor } = await applyWebDimensions(store, { merchants: [dim(1, "M1"), dim(2, "M2")], projects: [dim(5, "P")], tags: [dim(9, "T1"), dim(10, "T2")] });
    selects = 0;
    statements = 0;
    const started = Date.now();
    const assignment = (i: number) => ({ remoteId: i + 1, merchantRemoteId: 1 + (i % 2), projectRemoteId: i % 3 === 0 ? 5 : null, tagRemoteIds: i % 2 === 0 ? [9, 10] : [9] });
    expect(await applyWebTransactionDimensions(store, rows.map((_, i) => assignment(i)), localIdFor)).toBe(50_000);
    expect(one(db, "SELECT COUNT(*) FROM transaction_tags")).toBe(75_000);
    expect(one(db, "SELECT COUNT(*) FROM transactions WHERE merchant_id IS NOT NULL")).toBe(50_000);
    expect(selects).toBe(2);
    expect(statements).toBeLessThan(200);
    console.info(`web sync scale: 50k assignments ${Date.now() - started} ms, ${statements} statements`);
    // Unchanged assignments write nothing at all.
    selects = 0;
    statements = 0;
    expect(await applyWebTransactionDimensions(store, rows.map((_, i) => assignment(i)), localIdFor)).toBe(0);
    expect(statements).toBe(0);
  }, 600_000);
});
