// Lifecycle rules of a local book (docs/architecture/data-lifecycle.md): what travels with a backup, how older
// and newer backup files are read, whose book a backup is, and that removed things stay removed.
// Synthetic books only; the version 1 fixtures in test/fixtures/backups were written by the last version 1 build.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureBytes, newStore } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { BACKUP_VERSION, BackupError, backupChecksum, createBackup, LOCAL_SCHEMA_VERSION, ownerDigest, readBackup, restoreInto, serializeBackup, type BackupContent } from "../src/services/backup";
import { settingRule } from "../src/services/dataManifest";
import { importFile } from "../src/services/importFile";

const ALICE = "id:00000000-0000-4000-8000-00000000a11c";
const BOB = "id:00000000-0000-4000-8000-0000000000b0";
const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, "fixtures/backups", name)));
const code = (expected: string) => expect.objectContaining({ code: expected });

async function book(owner: string | null = ALICE) {
  const { store, db } = await newStore();
  const driver = sqljsDriver(db);
  await store.setDatabaseName("ZXQ Lifecycle");
  if (owner) await store.setOwner(owner);
  await importFile(store, fixtureBytes("basic-amount.csv"), "basic-amount.csv", "USD");
  return { store, db, driver };
}
const empty = async () => { const made = await newStore(); return { ...made, driver: sqljsDriver(made.db) }; };
const settingsOf = async (driver: ReturnType<typeof sqljsDriver>) => Object.fromEntries((await driver.select<{ key: string; value: string }>("SELECT key, value FROM settings")).map((row) => [row.key, row.value]));

describe("what a backup carries", () => {
  it("carries book settings and removal records, and leaves device state, website mirrors and unsent commands behind", async () => {
    const { driver } = await book();
    const stays = ["report_id", "last_synced_at", "web_sync_version", "web_sync_checked_at", "reports_sync_cursor", "assistant.pending.response_style", "assistant.remote.response_style",
      "website_tag_rule_book", "website_account_tags", "website_market_prices", "baie_knowledge", "tax_snapshot:2026", "tax_snapshot:last_year", `cloud_loan_allocation:${encodeURIComponent(ALICE)}:command:1`];
    const travels = ["month_start_day", "web_sync_enabled", "web_sync_skip", "budget_template:zxq-1", "loan_repayment:plan:zxq", "account_capture:zxq", "assistant.state.response_style", "fx.preferences"];
    for (const key of [...stays, ...travels]) await driver.execute("INSERT INTO settings (key, value) VALUES (?, ?)", [key, key === "web_sync_skip" ? "[\"zxq-hash\"]" : "{\"zxq\":1}"]);

    const backup = await readBackup(await serializeBackup(await createBackup(driver)));
    const keys = backup.tables.settings.rows.map((row) => String(row[0]));
    expect(keys).toEqual(expect.arrayContaining([...travels, "database_name", "currency"]));
    expect(keys.filter((key) => stays.includes(key) || key === "owner_account_id")).toEqual([]);

    const target = await empty();
    await restoreInto(target.driver, backup, { owner: ALICE });
    const restored = await settingsOf(target.driver);
    for (const key of travels) expect(restored[key], key).toBeDefined();
    for (const key of stays) expect(restored[key], key).toBeUndefined();
    expect(restored.owner_account_id).toBe(ALICE);
  });

  it("does not restore what a file smuggles in under a key that never travels", async () => {
    const backup = await createBackup((await book()).driver);
    backup.tables.settings.rows.push(["assistant.pending.response_style", "{\"value\":\"table\"}"], ["reports_sync_cursor", "2099-01-01T00:00:00Z"], ["owner_account_id", BOB]);
    backup.manifest.rows.settings = backup.tables.settings.rows.length;
    backup.checksum = await backupChecksum(backup);
    const target = await empty();
    await restoreInto(target.driver, backup, { owner: ALICE });
    const restored = await settingsOf(target.driver);
    expect(restored["assistant.pending.response_style"]).toBeUndefined();
    expect(restored.reports_sync_cursor).toBeUndefined();
    expect(restored.owner_account_id).toBe(ALICE);
  });

  it("leaves no settings key of a worked book unclassified", async () => {
    const { store, driver } = await book();
    const L = store.ledger;
    const account = await L.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 1000 });
    await L.createEntry({ kind: "expense", amountCents: 500, occurredOn: "2026-10-09", accountId: account.id, category: "Shopping" });
    await store.reportId();
    await store.bookUuid();
    await store.setWebSyncEnabled(false);
    const keys = Object.keys(await settingsOf(driver));
    expect(keys.length).toBeGreaterThan(4);
    expect(keys.filter((key) => !settingRule(key))).toEqual([]);
  });
});

describe("backup format versions", () => {
  it("writes version 2 with the owner's digest under the checksum", async () => {
    const backup = await createBackup((await book()).driver);
    expect(BACKUP_VERSION).toBe(2);
    expect(backup).toMatchObject({ version: 2, schemaVersion: LOCAL_SCHEMA_VERSION, owner: await ownerDigest(ALICE) });
    expect(JSON.stringify(backup)).not.toContain(ALICE);
    expect((await createBackup((await book(null)).driver)).owner).toBeNull();
    // The owner cannot be swapped without the file reading as damaged.
    const forged = { ...backup, owner: await ownerDigest(BOB) };
    await expect(readBackup(await serializeBackup(forged))).rejects.toEqual(code("damaged"));
    await expect(readBackup(await serializeBackup({ ...backup, owner: "bob" } as BackupContent))).rejects.toEqual(code("damaged"));
  });

  it("restores a version 1 backup of the current schema exactly (plain and encrypted)", async () => {
    for (const [file, passphrase] of [["v1-schema37.bwbackup", null], ["v1-schema37-encrypted.bwbackup", "zxq synthetic passphrase"]] as const) {
      const backup = await readBackup(fixture(file), passphrase);
      expect(backup.version).toBe(1);
      expect(backup.owner).toBeUndefined();
      const target = await empty();
      const manifest = await restoreInto(target.driver, backup, { owner: BOB });
      expect(manifest.transactionsAmountCents).toBe(backup.manifest.transactionsAmountCents);
      expect(manifest.rows).toMatchObject({ transactions: backup.manifest.rows.transactions, accounts: backup.manifest.rows.accounts, budgets: 1, report_definitions: 1, transaction_links: backup.manifest.rows.transaction_links });
      expect(await target.store.databaseName()).toBe("ZXQ Fixture Book");
      // Removal records and the trash came along; device state did not.
      expect([...await target.store.skippedHashes()]).toEqual(["zxq-removed-hash"]);
      expect(Number((await target.driver.select<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NOT NULL"))[0].n)).toBe(1);
      expect(await target.store.peekReportId()).toBeNull();
      // A version 1 file names no owner: it restores for whoever holds it, as it always did.
      expect(await target.store.owner()).toBe(BOB);
    }
    await expect(readBackup(fixture("v1-schema37-encrypted.bwbackup"), "wrong")).rejects.toEqual(code("wrong_passphrase"));
  });

  it("restores a version 1 backup from before the category tree (schema 10)", async () => {
    const backup = await readBackup(fixture("v1-schema10.bwbackup"));
    expect(backup).toMatchObject({ version: 1, schemaVersion: 10 });
    expect(backup.tables.categories).toBeUndefined();
    const target = await empty();
    await restoreInto(target.driver, backup, { owner: ALICE });
    expect(await target.store.databaseName()).toBe("ZXQ Legacy");
    expect(await target.store.customCategories()).toContain("ZXQ Hobby");
    expect(Number((await target.driver.select<{ n: number }>("SELECT COUNT(*) AS n FROM categories WHERE name = 'ZXQ Hobby'"))[0].n)).toBe(1);
  });

  it("says \"made by a newer version\", never \"damaged\", for an intact file from a later build", async () => {
    const backup = await createBackup((await book()).driver);
    const resealed = async (change: (copy: BackupContent) => void) => {
      const copy = JSON.parse(JSON.stringify(backup)) as BackupContent;
      change(copy);
      copy.checksum = await backupChecksum(copy);
      return copy;
    };
    // A later file format, plain or encrypted.
    await expect(readBackup(await serializeBackup({ ...backup, version: BACKUP_VERSION + 1 }))).rejects.toEqual(code("newer_version"));
    const sealed = JSON.parse(new TextDecoder().decode(await serializeBackup(backup, "zxq passphrase")));
    await expect(readBackup(new TextEncoder().encode(JSON.stringify({ ...sealed, version: BACKUP_VERSION + 1 })), "zxq passphrase")).rejects.toEqual(code("newer_version"));
    // A later schema.
    await expect(readBackup(await serializeBackup({ ...backup, schemaVersion: LOCAL_SCHEMA_VERSION + 1 }))).rejects.toEqual(code("newer_version"));
    // A table this build does not know (same format, same schema number).
    const withTable = await resealed((copy) => { copy.tables.zxq_future_table = { columns: ["id", "note"], rows: [[1, "zxq"]] }; copy.manifest.rows.zxq_future_table = 1; });
    await expect(readBackup(await serializeBackup(withTable))).rejects.toEqual(code("newer_version"));
    // A column this build does not know: nothing is written, and it is not called damage.
    const withColumn = await resealed((copy) => { copy.tables.accounts.columns.push("zxq_future_column"); copy.tables.accounts.rows.forEach((row) => row.push("zxq")); });
    const target = await empty();
    await expect(restoreInto(target.driver, await readBackup(await serializeBackup(withColumn)), { owner: ALICE })).rejects.toEqual(code("newer_version"));
    expect(await target.store.hasContent()).toBe(false);
  });

  it("still says \"damaged\" for a file that was changed, whatever it claims to be", async () => {
    const backup = await createBackup((await book()).driver);
    const tampered = JSON.parse(JSON.stringify(backup)) as BackupContent;
    tampered.tables.zxq_future_table = { columns: ["id"], rows: [[1]] };
    tampered.manifest.rows.zxq_future_table = 1; // checksum not recomputed
    await expect(readBackup(await serializeBackup(tampered))).rejects.toEqual(code("damaged"));
    const badName = JSON.parse(JSON.stringify(backup)) as BackupContent;
    badName.tables["x; DROP TABLE accounts"] = { columns: ["id"], rows: [] };
    badName.manifest.rows["x; DROP TABLE accounts"] = 0;
    badName.checksum = await backupChecksum(badName);
    await expect(readBackup(await serializeBackup(badName))).rejects.toEqual(code("damaged"));
    await expect(readBackup(await serializeBackup({ ...backup, version: 0 }))).rejects.toEqual(code("damaged"));
    // A version 1 file cannot carry an owner (it would sit outside the checksum).
    const v1 = JSON.parse(new TextDecoder().decode(fixture("v1-schema37.bwbackup")));
    await expect(readBackup(new TextEncoder().encode(JSON.stringify({ ...v1, owner: await ownerDigest(BOB) })))).rejects.toEqual(code("damaged"));
  });
});

describe("whose book a backup is", () => {
  it("refuses to restore one account's backup into another account, and writes nothing", async () => {
    const backup = await readBackup(await serializeBackup(await createBackup((await book(ALICE)).driver), "zxq passphrase"), "zxq passphrase");
    const target = await empty();
    const error = await restoreInto(target.driver, backup, { owner: BOB }).catch((e) => e);
    expect(error).toBeInstanceOf(BackupError);
    expect(error.code).toBe("other_account");
    expect(await target.store.hasContent()).toBe(false);
    expect(await target.store.owner()).toBeNull();
    expect(await target.store.transactions()).toEqual([]);
  });

  it("restores for the same account, under its earlier email key too", async () => {
    const emailKey = "email:0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f";
    const made = await createBackup((await book(emailKey)).driver);
    const mine = await empty();
    await restoreInto(mine.driver, made, { owner: ALICE, ownerAliases: [emailKey] });
    expect(await mine.store.owner()).toBe(ALICE);
    await expect(restoreInto((await empty()).driver, made, { owner: ALICE })).rejects.toEqual(code("other_account"));
    await expect(restoreInto((await empty()).driver, made, { owner: BOB, ownerAliases: ["email:bob"] })).rejects.toEqual(code("other_account"));
  });

  it("restores a book made signed out for whoever holds the file, and has an explicit override for support", async () => {
    const unowned = await createBackup((await book(null)).driver);
    const target = await empty();
    await restoreInto(target.driver, unowned, { owner: BOB });
    expect(await target.store.owner()).toBe(BOB);
    const alices = await createBackup((await book(ALICE)).driver);
    const forced = await empty();
    await restoreInto(forced.driver, alices, { owner: BOB, allowOtherAccount: true });
    expect(await forced.store.owner()).toBe(BOB);
  });
});

describe("removed things stay removed", () => {
  it("a restored book remembers the cloud statements removed from it, the trash, purges and suppressed tag rules", async () => {
    const { store, driver } = await book();
    const L = store.ledger;
    const account = await L.createAccount({ name: "ZXQ Checking", type: "checking" });
    const [kept] = await L.createEntry({ kind: "expense", amountCents: 100, occurredOn: "2026-10-01", accountId: account.id, category: "Shopping", description: "ZXQ KEPT" });
    const [trashed] = await L.createEntry({ kind: "expense", amountCents: 200, occurredOn: "2026-10-02", accountId: account.id, category: "Shopping", description: "ZXQ TRASHED" });
    const [purged] = await L.createEntry({ kind: "expense", amountCents: 300, occurredOn: "2026-10-03", accountId: account.id, category: "Shopping", description: "ZXQ PURGED" });
    await L.deleteEntries([trashed, purged]);
    await L.purgeEntries([purged]);
    await driver.execute("INSERT INTO settings (key, value) VALUES ('web_sync_skip', '[\"zxq-removed-1\",\"zxq-removed-2\"]')");
    await driver.execute("INSERT INTO report_definitions (uuid, title, schema_version, definition, deleted_at) VALUES ('def-gone', 'ZXQ Removed report', '1', '{}', '2026-12-01T00:00:00.000Z')");
    expect(kept).toBeGreaterThan(0);

    const target = await empty();
    await restoreInto(target.driver, await readBackup(await serializeBackup(await createBackup(driver))), { owner: ALICE });
    expect([...await target.store.skippedHashes()].sort()).toEqual(["zxq-removed-1", "zxq-removed-2"]);
    const rows = await target.driver.select<{ description: string; deleted_at: string | null }>("SELECT description, deleted_at FROM transactions WHERE description GLOB 'ZXQ *' ORDER BY description");
    expect(rows.map((row) => [row.description, row.deleted_at !== null])).toEqual([["ZXQ KEPT", false], ["ZXQ TRASHED", true]]);
    expect((await target.driver.select<{ deleted_at: string | null }>("SELECT deleted_at FROM report_definitions WHERE uuid = 'def-gone'"))[0].deleted_at).toBe("2026-12-01T00:00:00.000Z");
  });

  it("\"delete all data\" keeps the record of removed cloud statements while website download stays on", async () => {
    const { store, driver } = await book();
    await driver.execute("INSERT INTO settings (key, value) VALUES ('web_sync_skip', '[\"zxq-removed-1\"]')");
    await store.deleteAllData();
    expect(await store.transactions()).toEqual([]);
    expect((await store.webSyncSettings()).enabled).toBe(true);
    // Otherwise the next download would bring the removed statement back with everything else.
    expect([...await store.skippedHashes()]).toEqual(["zxq-removed-1"]);
    expect(await store.owner()).toBe(ALICE);
    // Removing the database itself forgets everything but whose slot it is.
    await store.deleteAllData({ forgetName: true });
    expect(await settingsOf(driver)).toEqual({ owner_account_id: ALICE });
  });
});

describe("what makes a database occupied", () => {
  it("counts settings-only book data and unsent commands, not synced mirrors or device state", async () => {
    for (const key of ["budget_template:zxq", "loan_repayment:plan:zxq", "month_start_day", "account_capture:zxq", "web_sync_skip", "assistant.pending.response_style", `cloud_loan_allocation:${encodeURIComponent(ALICE)}:command:1`]) {
      const { store, driver } = await empty();
      await driver.execute("INSERT INTO settings (key, value) VALUES (?, '{}')", [key]);
      expect(await store.hasContent(), key).toBe(true);
    }
    const { store, driver } = await empty();
    for (const key of ["owner_account_id", "report_id", "web_sync_enabled", "web_sync_version", "category_seed", "fx.preferences", "assistant.state.response_style", "assistant.remote.response_style", "website_tag_rule_book", "website_account_tags", "tax_snapshot:2026", "baie_knowledge", "loan_repayment:sentinel"]) {
      await driver.execute("INSERT INTO settings (key, value) VALUES (?, '{}')", [key]);
    }
    expect(await store.hasContent()).toBe(false);
  });
});
