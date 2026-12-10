// Every table a migration creates is either book data, which "delete all data", the ownership check
// (hasContent) and backup/restore all cover, or listed here with the reason it is not.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS_DIR, newStore } from "./helpers";
import { BACKUP_TABLES, createBackup, readBackup, restoreInto, serializeBackup } from "../src/services/backup";
import { financialTables } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";

/**
 * Not in BACKUP_TABLES. history_*: the undo history (cleared by deleteAllData's CLEAR_HISTORY, never copied);
 * import_staging_rows: rows of one import while its statement row commits (migration 0004), empty at rest.
 */
const NOT_BACKED_UP = /^(history_(changes|groups|state)|import_staging_rows)$/;
/** Not in financialTables: settings are cleared and checked by their own rules in deleteAllData/hasContent. */
const NOT_FINANCIAL = new Set(["settings"]);

function migrationTables(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8").replace(/--[^\n]*/g, "");
    for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)/gi)) names.add(match[1].toLowerCase());
  }
  return [...names].sort();
}

describe("data table coverage", () => {
  it("puts every table created by a migration into deleteAllData/hasContent and backups, or an explicit exception", async () => {
    const { db } = await newStore();
    // Tables a later migration renamed or dropped (transactions_v3, merchant_rules_v3) no longer exist.
    const live = new Set((db.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values ?? []).map((row) => String(row[0])));
    const tables = migrationTables().filter((name) => live.has(name));
    expect(tables).toContain("report_definitions");
    const backup = new Set<string>(BACKUP_TABLES);
    const financial = new Set<string>(financialTables);
    expect(tables.filter((name) => !NOT_BACKED_UP.test(name) && !backup.has(name))).toEqual([]);
    expect(tables.filter((name) => (name === "import_staging_rows" || !NOT_BACKED_UP.test(name)) && !NOT_FINANCIAL.has(name) && !financial.has(name))).toEqual([]);
    // Nothing listed that no migration creates (a typo would silently cover nothing).
    expect([...backup, ...financial].filter((name) => !live.has(name))).toEqual([]);
  });

  it("deletes, detects and backs up saved reports, snapshots and export history", async () => {
    const { store, db } = await newStore();
    const driver = sqljsDriver(db);
    const at = "2026-12-01T00:00:00.000Z";
    await driver.execute(`INSERT INTO report_definitions (id, uuid, title, schema_version, definition) VALUES (1, 'def-1', 'ZXQ Quarterly', '1', '{}')`);
    await driver.execute(`INSERT INTO report_snapshots (id, uuid, report_definition_id, title, period_end, currency, calculation_version, facts_digest, definition, result, generated_at)
      VALUES (1, 'snap-1', 1, 'ZXQ Quarterly', '2026-11-30', 'USD', '1', '${"a".repeat(64)}', '{}', '{"total":12345}', '${at}')`);
    await driver.execute(`INSERT INTO report_exports (uuid, report_definition_id, report_snapshot_id, title, format, filename, status) VALUES ('exp-1', 1, 1, 'ZXQ Quarterly', 'pdf', 'q.pdf', 'completed')`);
    expect(await store.hasContent()).toBe(true);

    const backup = await readBackup(await serializeBackup(await createBackup(driver)));
    expect(backup.manifest.rows).toMatchObject({ report_definitions: 1, report_snapshots: 1, report_exports: 1 });
    const target = await newStore();
    await restoreInto(sqljsDriver(target.db), backup);
    expect(target.db.exec("SELECT (SELECT COUNT(*) FROM report_definitions), (SELECT COUNT(*) FROM report_snapshots), (SELECT COUNT(*) FROM report_exports)")[0].values).toEqual([[1, 1, 1]]);

    await store.deleteAllData();
    expect(db.exec("SELECT (SELECT COUNT(*) FROM report_definitions) + (SELECT COUNT(*) FROM report_snapshots) + (SELECT COUNT(*) FROM report_exports)")[0].values).toEqual([[0]]);
    expect(await store.hasContent()).toBe(false);
  });

  it("still restores a backup made before Report Studio tables were backed up", async () => {
    const { store, db } = await newStore();
    await store.setDatabaseName("ZXQ Older");
    const older = await createBackup(sqljsDriver(db));
    for (const table of ["report_definitions", "report_snapshots", "report_exports"]) {
      delete older.tables[table];
      delete older.manifest.rows[table];
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(older.tables)));
    older.checksum = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const target = await newStore();
    await restoreInto(sqljsDriver(target.db), await readBackup(await serializeBackup(older)));
    expect(await target.store.databaseName()).toBe("ZXQ Older");
    expect(target.db.exec("SELECT COUNT(*) FROM report_definitions")[0].values).toEqual([[0]]);
  });
});
