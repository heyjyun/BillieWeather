// Verification lead vl2: adversarial cases for NIGHTLY_REVIEW §3 rows 35 (530b0829, Report Studio tables are book
// data) and 38 (30cb76d6, web_sync_skip is book data). Copy to clients/universal/test/ in an export and run:
//   npx vitest run test/row35_38_book_data.test.ts
import initSqlJs from "sql.js";
import { migrate, newStore } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";
import { createBackup, readBackup, restoreInto, serializeBackup } from "../src/services/backup";

const OWNER = "id:00000000-0000-4000-8000-000000000001";
const definition = JSON.stringify({ blocks: [] });

async function emptyStore() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  await migrate(db);
  return { store: new FinanceStore(sqljsDriver(db)), driver: sqljsDriver(db) };
}

describe("vl2 rows 35 and 38", () => {
  it("a book holding ONLY a Report Studio definition counts as occupied (another account cannot claim it)", async () => {
    const { store } = await newStore();
    expect(await store.hasContent()).toBe(false);
    await store.sql.execute("INSERT INTO report_definitions (uuid, title, schema_version, definition) VALUES ('r-1', 'Synthetic report', '1', $1)", [definition]);
    expect(await store.hasContent()).toBe(true);
  });

  it("delete all data removes Report Studio definitions, snapshots and exports", async () => {
    const { store } = await newStore();
    await store.sql.execute("INSERT INTO report_definitions (id, uuid, title, schema_version, definition) VALUES (1, 'r-1', 'Synthetic report', '1', $1)", [definition]);
    await store.deleteAllData();
    const left = await store.sql.select<{ n: number }>("SELECT (SELECT count(*) FROM report_definitions) + (SELECT count(*) FROM report_snapshots) + (SELECT count(*) FROM report_exports) AS n");
    expect(Number(left[0].n)).toBe(0);
  });

  it("a backup carries Report Studio rows and the removed-statements record through an encrypted round trip", async () => {
    const { store, db } = await newStore();
    const driver = sqljsDriver(db);
    await store.setOwner(OWNER);
    await store.setDatabaseName("Synthetic book");
    await store.sql.execute("INSERT INTO report_definitions (id, uuid, title, schema_version, definition) VALUES (7, 'r-7', 'Synthetic report', '1', $1)", [definition]);
    await store.sql.execute("INSERT INTO settings (key, value) VALUES ('web_sync_skip', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [JSON.stringify(["a".repeat(64), "b".repeat(64)])]);
    const backup = await readBackup(await serializeBackup(await createBackup(driver), "synthetic passphrase"), "synthetic passphrase");
    const target = await emptyStore();
    await restoreInto(target.driver, backup, { owner: OWNER });
    const defs = await target.store.sql.select<{ uuid: string }>("SELECT uuid FROM report_definitions");
    expect(defs.map((row) => row.uuid)).toEqual(["r-7"]);
    const skip = await target.store.sql.select<{ value: string }>("SELECT value FROM settings WHERE key = 'web_sync_skip'");
    expect(JSON.parse(skip[0].value)).toEqual(["a".repeat(64), "b".repeat(64)]);
  });
});
