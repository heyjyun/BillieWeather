// P0-5: local backup and restore on synthetic databases (never the real backups folder).
import initSqlJs from "sql.js";
import { migrate, newStore, fixtureBytes } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { BackupError, backupFileName, createBackup, isEncryptedBackup, manifestOf, readBackup, restoreInto, serializeBackup } from "../src/services/backup";
import { importFile } from "../src/services/importFile";

async function populated() {
  const { store, db } = await newStore();
  const driver = sqljsDriver(db);
  await store.setDatabaseName("ZXQ Household");
  await store.setOwner("id:00000000-0000-4000-8000-000000000001");
  await importFile(store, fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
  const L = store.ledger;
  const chk = await L.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 100000 });
  const card = await L.createAccount({ name: "ZXQ Card", type: "credit_card" });
  const [expense] = await L.createEntry({ kind: "expense", amountCents: 8000, occurredOn: "2026-10-09", accountId: card.id, category: "Shopping", merchant: "ZXQ Outfitters", tags: ["gift"] });
  await L.createEntry({ kind: "refund", amountCents: 3000, occurredOn: "2026-10-15", accountId: card.id, category: "Shopping", refundOf: expense });
  await L.createEntry({ kind: "transfer", amountCents: 5000, occurredOn: "2026-10-28", accountId: chk.id, toAccountId: card.id });
  const [trashed] = await L.createEntry({ kind: "expense", amountCents: 1234, occurredOn: "2026-10-29", accountId: chk.id });
  await L.deleteEntries([trashed]);
  await store.addCategory("Coffee");
  await L.setCategoryMeta("Coffee", { parent: "Food & dining" }, await store.customCategories());
  await L.saveBudget({ period: "month", category: "Shopping", amountCents: 20000 });
  await L.saveRecurringRule({ name: "Rent", template: { kind: "expense", amountCents: 100000, accountId: chk.id, category: "Housing" }, frequency: "monthly", startOn: "2026-11-01" });
  await store.reportId();
  return { store, driver };
}

async function emptyDatabase() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db);
  return { store: new FinanceStore(sqljsDriver(db)), driver: sqljsDriver(db), db };
}

describe("local backup and restore", () => {
  it("restores everything into a new database: rows, links, trash, balances, net worth, categories, budgets, schedules", async () => {
    const { store, driver } = await populated();
    const backup = await readBackup(await serializeBackup(await createBackup(driver)));
    expect(backup.book.name).toBe("ZXQ Household");
    const target = await emptyDatabase();
    const restored = await restoreInto(target.driver, backup, { owner: "id:00000000-0000-4000-8000-000000000001", name: "ZXQ Household (restored)" });
    expect(restored).toEqual(await manifestOf(driver));
    const strip = (rows: unknown[]) => JSON.stringify(rows);
    expect(strip(await target.store.transactions())).toBe(strip(await store.transactions()));
    expect(strip(await target.store.ledger.accounts({ includeArchived: true }))).toBe(strip(await store.ledger.accounts({ includeArchived: true })));
    expect(await target.store.ledger.netWorth()).toEqual(await store.ledger.netWorth());
    expect((await target.store.ledger.trash()).length).toBe(1);
    expect(strip(await target.store.ledger.categoryTree(await target.store.customCategories()))).toBe(strip(await store.ledger.categoryTree(await store.customCategories())));
    expect((await target.store.ledger.budgets("2026-10-20")).map((b) => b.status.spentMinor)).toEqual([5000]);
    expect((await target.store.ledger.recurringRules()).map((r) => r.name)).toEqual(["Rent"]);
    expect(await target.store.statements()).toHaveLength(1);
    // Device identity is not copied: the restored copy gets its own metadata card id.
    expect(await target.store.peekReportId()).toBeNull();
    expect(await target.store.databaseName()).toBe("ZXQ Household (restored)");
    expect((await target.store.ledger.auditEvents({ limit: 1 }))[0].action).toBe("restore_backup");
    // The restored copy keeps working: links and the import trigger.
    const card = (await target.store.ledger.accounts()).find((a) => a.name === "ZXQ Card")!;
    await target.store.ledger.createEntry({ kind: "transfer", amountCents: 100, occurredOn: "2026-11-01", accountId: card.id - 1, toAccountId: card.id });
    await importFile(target.store, fixtureBytes("type-category-symbols.csv"), "t.csv", "USD");
  });

  it("preserves linked facility instruments and posted private-book journals without copying website rule caches", async () => {
    const { store, driver } = await populated();
    const [line] = await store.ledger.createAccounts([{ name: "Synthetic line", type: "credit_card", currency: "USD",
      cards: [{ currency: "USD", label: "Synthetic card" }] }]);
    await driver.transaction([
      { sql: "INSERT INTO credit_facility_profiles(uuid,account_id,shared,created_at,updated_at) VALUES ('synthetic-profile',?,1,'2026-12-01','2026-12-01')", params: [line.id] },
      { sql: "INSERT INTO credit_facility_instruments(credit_facility_profile_id,payment_instrument_id,currency_code,created_at,updated_at) SELECT p.id,i.id,'USD','2026-12-01','2026-12-01' FROM credit_facility_profiles p JOIN payment_instruments i ON i.account_id=p.account_id WHERE p.account_id=?", params: [line.id] },
      { sql: "INSERT INTO local_business_book(id,functional_currency) VALUES (1,'USD')" },
      { sql: "INSERT INTO local_journal_entries(source_key,version,entry_kind,recognition_date,memo,facts,lines) VALUES ('opening',1,'posting','2026-12-01','','{}',?)",
        params: [JSON.stringify([{account:"cash",native:"12.34",currency:"USD",functional:1234},{account:"equity",native:"-12.34",currency:"USD",functional:-1234}])] },
      ...["website_tag_rule_book", "website_account_categories", "website_account_tags", "website_user_institutions", "website_market_prices"].map(key =>
        ({ sql: "INSERT INTO settings(key,value) VALUES (?,?)", params: [key, "private cached snapshot"] })),
    ]);
    const copy = await emptyDatabase();
    await restoreInto(copy.driver, await createBackup(driver));
    for (const table of ["credit_facility_profiles", "credit_facility_instruments", "local_business_book", "local_journal_entries"]) {
      const original = await driver.select(`SELECT * FROM ${table}`);
      expect(original).toHaveLength(1);
      expect(await copy.driver.select(`SELECT * FROM ${table}`)).toEqual(original);
    }
    expect(await copy.driver.select("SELECT value FROM settings WHERE key LIKE 'website_%'")).toEqual([]);
  });

  it("keeps an unsent cloud loan action on its original device and protects the occupied slot", async () => {
    const source = await emptyDatabase();
    await source.driver.execute("INSERT INTO settings(key,value) VALUES ('cloud_loan_allocation:fixture','unsent')");
    expect(await source.store.hasContent()).toBe(true);
    const backup = await createBackup(source.driver);
    expect(backup.tables.settings.rows.flat()).not.toContain("unsent");
    const restored = await emptyDatabase();
    await restoreInto(restored.driver, backup);
    expect(await restored.driver.select("SELECT key FROM settings WHERE key GLOB 'cloud_loan_allocation:*'")).toEqual([]);
    await expect(restoreInto(source.driver, backup)).rejects.toMatchObject({ code: "target_not_empty" });
    await source.driver.execute("DELETE FROM settings WHERE key GLOB 'cloud_loan_allocation:*'");
    await source.driver.execute("INSERT INTO settings(key,value) VALUES ('website_account_tags',?)", [
      JSON.stringify({ owner: "fixture", data: { rows: [], pending: { action: "create", name: "Unsent" } } }),
    ]);
    expect(await source.store.hasContent()).toBe(true);
    await expect(restoreInto(source.driver, backup)).rejects.toMatchObject({ code: "target_not_empty" });
  });

  it("restores asset valuations, linked debt shares and dated lender terms before clearing the restored book", async () => {
    const { store, driver } = await emptyDatabase();
    const loan = await store.ledger.createAccount({ name: "Fixture loan", type: "loan", currency: "USD" });
    await driver.transaction([
      { sql: "INSERT INTO local_fixed_assets(uuid,name,category,currency) VALUES ('asset','Fixture property','real_estate','USD')" },
      { sql: "INSERT INTO local_asset_valuations(uuid,asset_uuid,valued_on,value_minor,basis) VALUES ('value','asset','2026-11-01',123456,'owner_estimate')" },
      { sql: "INSERT INTO local_asset_loans(asset_uuid,account_id,debt_share_bps) VALUES ('asset',?,8000)", params: [loan.id] },
      { sql: "INSERT INTO local_loan_terms(account_id,effective_on,principal_minor,annual_percent,frequency,periods,first_payment_on) VALUES (?,'2026-11-01',50000,'3.125','monthly',12,'2026-12-01')", params: [loan.id] },
    ]);
    const copy = await emptyDatabase();
    await restoreInto(copy.driver, await createBackup(driver));
    const tables = ["local_fixed_assets", "local_asset_valuations", "local_asset_loans", "local_loan_terms"];
    for (const table of tables) {
      expect(await copy.driver.select(`SELECT * FROM ${table}`)).toEqual(await driver.select(`SELECT * FROM ${table}`));
    }
    await expect(copy.driver.execute("UPDATE local_fixed_assets SET currency='EUR'")).rejects.toThrow("asset_has_currency_evidence");
    await copy.store.deleteAllData();
    expect(await copy.store.hasContent()).toBe(false);
    for (const table of tables) expect(await copy.driver.select(`SELECT * FROM ${table}`)).toEqual([]);
  });

  it("encrypts with a passphrase and refuses a wrong one", async () => {
    const { driver } = await populated();
    const bytes = await serializeBackup(await createBackup(driver), "correct horse battery");
    expect(isEncryptedBackup(bytes)).toBe(true);
    expect(new TextDecoder().decode(bytes)).not.toContain("Household");
    await expect(readBackup(bytes)).rejects.toMatchObject({ code: "passphrase_required" });
    await expect(readBackup(bytes, "wrong")).rejects.toMatchObject({ code: "wrong_passphrase" });
    expect((await readBackup(bytes, "correct horse battery")).book.name).toBe("ZXQ Household");
  });

  it("detects tampering and files that are not backups", async () => {
    const { driver } = await populated();
    const content = await createBackup(driver);
    content.tables.transactions.rows[0][4] = 1;
    await expect(readBackup(new TextEncoder().encode(JSON.stringify(content)))).rejects.toMatchObject({ code: "damaged" });
    await expect(readBackup(new TextEncoder().encode("Date,Description\n"))).rejects.toMatchObject({ code: "not_a_backup" });
    await expect(readBackup(new TextEncoder().encode(JSON.stringify({ ...content, schemaVersion: 99 })))).rejects.toMatchObject({ code: "newer_version" });
  });

  it("never restores over a database that holds data, and rolls back a restore that does not verify", async () => {
    const { driver, store } = await populated();
    const backup = await createBackup(driver);
    await expect(restoreInto(driver, backup)).rejects.toMatchObject({ code: "target_not_empty" });
    expect((await store.transactions()).length).toBeGreaterThan(0);
    const target = await emptyDatabase();
    const wrong = { ...backup, manifest: { ...backup.manifest, transactionsAmountCents: backup.manifest.transactionsAmountCents + 1 } };
    await expect(restoreInto(target.driver, wrong)).rejects.toBeInstanceOf(BackupError);
    expect(await target.store.transactions()).toEqual([]);
    expect(await target.store.ledger.accounts({ includeArchived: true })).toEqual([]);
    expect(await target.store.hasContent()).toBe(false);
  });

  it("names backup files safely", () => {
    expect(backupFileName("ZXQ Household / 2026", new Date("2026-11-15T00:00:00Z"))).toBe("billieweather-backup-ZXQ-Household-2026-2026-11-15.bwbackup");
    expect(backupFileName(null, new Date("2026-11-15T00:00:00Z"))).toBe("billieweather-backup-book-2026-11-15.bwbackup");
  });

  it("refuses a target holding only custom categories and preserves that data on failure", async () => {
    const backup = await createBackup((await populated()).driver);
    const target = await emptyDatabase();
    await target.store.addCategory("Existing category");
    expect(await target.store.hasContent()).toBe(true);
    await expect(restoreInto(target.driver, backup)).rejects.toMatchObject({ code: "target_not_empty" });
    expect(await target.store.customCategories()).toContain("Existing category");
  });

  it("rejects malformed JSON documents and never silently drops orphaned financial rows", async () => {
    for (const invalid of [null, [], { format: "billieweather-backup", version: 1, tables: {}, manifest: {} }]) {
      await expect(readBackup(new TextEncoder().encode(JSON.stringify(invalid)))).rejects.toBeInstanceOf(BackupError);
    }
    const backup = await createBackup((await populated()).driver);
    const index = backup.tables.transactions.columns.indexOf("account_id");
    backup.tables.transactions.rows[0][index] = 999999;
    backup.checksum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(backup.tables))))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const target = await emptyDatabase();
    await expect(restoreInto(target.driver, backup)).rejects.toMatchObject({ code: "verify_failed" });
    expect(await target.store.transactions()).toEqual([]);
  });

  it("checks integrity at the restore boundary, including callers that bypass readBackup", async () => {
    const backup = await createBackup((await populated()).driver);
    backup.tables.transactions.rows[0][backup.tables.transactions.columns.indexOf("description")] = "changed";
    const target = await emptyDatabase();
    await expect(restoreInto(target.driver, backup)).rejects.toMatchObject({ code: "damaged" });
    expect(await target.store.hasContent()).toBe(false);
  });
  it("rejects fractional cents even when their sum and checksum are valid", async () => {
    const backup = await createBackup((await populated()).driver);
    const data = backup.tables.transactions;
    const index = data.columns.indexOf("amount_cents");
    data.rows[0][index] = 1.5;
    data.rows[1][index] = 2.5;
    backup.manifest.transactionsAmountCents = data.rows.reduce((sum, row) => sum + Number(row[index]), 0);
    backup.checksum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(backup.tables))))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const target = await emptyDatabase();
    await expect(restoreInto(target.driver, backup)).rejects.toMatchObject({ code: "damaged" });
    expect(await target.store.hasContent()).toBe(false);
  });

  it("restores the cloud statements removed from the book, so the next download does not bring them back", async () => {
    const { store, db } = await newStore();
    await store.setWebSyncEnabled(true);
    await store.applyWebData({
      currency: "USD", rules: [],
      statements: [{ remoteId: 501, filename: "web.csv", currency: "USD", sha256: "d".repeat(64), transactionCount: 1, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-04-01T00:00:00Z" }],
      transactions: [{ remoteId: 9001, remoteStatementId: 501, bookedOn: "2026-03-01", description: "ZXQ WEB", amountCents: -100, category: "Shopping", taxReview: false, excluded: false }],
    });
    await store.removeStatement((await store.statements())[0].id);
    expect([...await store.skippedHashes()]).toEqual(["d".repeat(64)]);
    const target = await emptyDatabase();
    await restoreInto(target.driver, await readBackup(await serializeBackup(await createBackup(sqljsDriver(db)))));
    expect([...await target.store.skippedHashes()]).toEqual(["d".repeat(64)]);
    expect((await target.store.webSyncSettings()).enabled).toBe(true);
    // The restored book does not take the removed statement again from the website.
    await target.store.applyWebData({
      currency: "USD", rules: [],
      statements: [{ remoteId: 501, filename: "web.csv", currency: "USD", sha256: "d".repeat(64), transactionCount: 1, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-04-01T00:00:00Z" }],
      transactions: [{ remoteId: 9001, remoteStatementId: 501, bookedOn: "2026-03-01", description: "ZXQ WEB", amountCents: -100, category: "Shopping", taxReview: false, excluded: false }],
    });
    expect(await target.store.statements()).toEqual([]);
  });

  it("excludes device settings by column name when a backup reorders its columns", async () => {
    const backup = await createBackup((await populated()).driver);
    const settings = backup.tables.settings;
    settings.rows.push(["report_id", "source-device-identity"]);
    settings.columns.reverse();
    settings.rows = settings.rows.map((row) => [...row].reverse());
    backup.manifest.rows.settings = settings.rows.length;
    backup.checksum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(backup.tables))))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const target = await emptyDatabase();
    await restoreInto(target.driver, backup, { owner: "id:new-owner" });
    expect(await target.store.peekReportId()).toBeNull();
    expect(await target.store.owner()).toBe("id:new-owner");
  });

});

// Synthetic books. A restore is one database transaction with its verification inside it.
describe("atomic, faithful restore", () => {
  const book = async () => {
    const source = await newStore();
    const checking = await source.store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD", openingBalanceCents: 100_000 });
    const [expense] = await source.store.ledger.createEntry({ kind: "expense", amountCents: 8_000, occurredOn: "2026-10-09", accountId: checking.id, category: "Shopping", description: "Outfitters" });
    const [refund] = await source.store.ledger.createEntry({ kind: "refund", amountCents: 3_000, occurredOn: "2026-10-15", accountId: checking.id, refundOf: expense, description: "Outfitters return" });
    return { ...source, checking, expense, refund };
  };
  const empty = async () => {
    const target = await newStore();
    return { ...target, driver: sqljsDriver(target.db) };
  };
  const counts = (db: Awaited<ReturnType<typeof newStore>>["db"]) =>
    Object.fromEntries(["accounts", "statements", "transactions", "transaction_links", "audit_events", "settings"].map((table) => [table, Number(db.exec(`SELECT COUNT(*) FROM ${table}`)[0].values[0][0])]));

  it("a restore that fails verification leaves the new slot completely empty, without any cleanup step", async () => {
    const source = await book();
    const backup = await createBackup(sqljsDriver(source.db));
    const target = await empty();
    const before = counts(target.db);
    // The last INSERT of the batch is replaced by one that cannot succeed: everything before it already ran.
    const failing = { ...target.driver, transaction: (statements: Parameters<typeof target.driver.transaction>[0]) =>
      target.driver.transaction([...statements.slice(0, -1), { sql: "INSERT INTO no_such_table VALUES (1)" }]) };
    await expect(restoreInto(failing, backup, { owner: "id:synthetic" })).rejects.toMatchObject({ code: "verify_failed" });
    expect(counts(target.db)).toEqual(before);
    // The same slot accepts the same backup afterwards.
    await restoreInto(target.driver, backup, { owner: "id:synthetic" });
    expect(counts(target.db).transactions).toBe(counts(source.db).transactions);
  });

  it("restores a book whose refund link predates the refund guards (stale link amount) exactly as it was", async () => {
    const source = await book();
    // A book written before migration 0008: the link amount was not kept in step with its refund.
    source.db.run("DROP TRIGGER transactions_refund_sync_link");
    source.db.run("UPDATE transaction_links SET amount_cents = 2500 WHERE link_type = 'refund_of'");
    const backup = await createBackup(sqljsDriver(source.db));
    const target = await empty();
    await restoreInto(target.driver, backup, { owner: "id:synthetic" });
    const links = (db: typeof source.db) => db.exec("SELECT link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by FROM transaction_links ORDER BY id")[0].values;
    expect(links(target.db)).toEqual(links(source.db));
    expect(links(target.db)[0]).toEqual(["refund_of", source.refund, source.expense, 2500, "confirmed", "user"]);
  });

  it("restores entries whose insert-time link helpers were never cleared, without creating links twice", async () => {
    const source = await book();
    // What an app killed between an insert and its cleanup leaves behind.
    source.db.run("UPDATE transactions SET link_hint = 'refund_of', link_target_id = ? WHERE id = ?", [source.expense, source.refund]);
    const backup = await createBackup(sqljsDriver(source.db));
    const target = await empty();
    await restoreInto(target.driver, backup, { owner: "id:synthetic" });
    expect(counts(target.db).transaction_links).toBe(1);
    expect(target.db.exec("SELECT COUNT(*) FROM transactions WHERE link_hint IS NOT NULL OR link_group IS NOT NULL OR link_target_id IS NOT NULL")[0].values[0][0]).toBe(0);
    expect(await target.store.ledger.netWorth()).toEqual(await source.store.ledger.netWorth());
  });

  it("captures every table from one snapshot", async () => {
    const source = await book();
    const driver = sqljsDriver(source.db);
    let snapshots = 0;
    const counting = { ...driver, select: driver.select, snapshot: <T,>(queries: Parameters<typeof driver.snapshot>[0]) => { snapshots += 1; return driver.snapshot<T>(queries); } };
    const backup = await createBackup(counting);
    expect(snapshots).toBe(1);
    expect(Object.keys(backup.tables)).toEqual(expect.arrayContaining(["settings", "accounts", "transactions", "transaction_links", "audit_events"]));
  });
});
