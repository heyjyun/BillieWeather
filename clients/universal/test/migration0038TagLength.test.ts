// Migration 0038 (N-TAGLEN): `tags` is rebuilt so a name may be 60 characters, as on the website. The upgrade
// runs on a populated version-37 book, once the way the native app runs it (one transaction, foreign keys ON:
// DROP TABLE cascades into the child tables) and once with foreign keys OFF (the browser preview). Synthetic data only.
import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { migrate } from "./helpers";
import { recordedStore } from "../src/services/history/recorded";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { FinanceStore } from "../src/services/store";

const rows = (db: Database, sql: string) => db.exec(sql)[0]?.values ?? [];
const TABLES = ["tags", "transaction_tags", "account_tags", "tag_rules", "tag_rule_suppressions", "history_groups", "history_changes", "audit_events", "tag_rule_pending"];
const dump = (db: Database) => Object.fromEntries(TABLES.map((table) => [table, rows(db, `SELECT * FROM ${table}`).map((row) => JSON.stringify(row)).sort()]));
/** Indexes and triggers by name; the rebuilt table's own SQL is compared separately. */
const objects = (db: Database) => rows(db, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') ORDER BY type, name");

/** A version-37 book: tags with id gaps, a deleted highest id, website ids, an archived tag, notes, and every table that references tags. */
async function populated(): Promise<Database> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db, 37);
  db.run("PRAGMA foreign_keys = ON");
  // The app of today writes the version-37 book without recording history: its undo layer knows the columns of every
  // later migration (0039 adds settlement_allocations.final), which a version-37 book does not have yet. History is
  // recorded below by the database's own version-37 triggers instead.
  const store = new FinanceStore(sqljsDriver(db));
  const L = store.ledger;
  await L.setBookCurrency("USD");
  const account = await L.createAccount({ name: "ZXQ Checking", type: "checking" });
  const [a] = await L.createEntry({ kind: "expense", amountCents: 1200, occurredOn: "2026-10-01", accountId: account.id, category: "Shopping", description: "ZXQ ONE" } as never);
  const [b] = await L.createEntry({ kind: "expense", amountCents: 3400, occurredOn: "2026-10-02", accountId: account.id, category: "Shopping", description: "ZXQ TWO" } as never);
  await L.setTags([a], ["zxq trip", "zxq work"]);
  await L.setTags([b], ["zxq work", "zxq gone", "zxq last"]);
  const id = (name: string) => Number(rows(db, `SELECT id FROM tags WHERE name = '${name}'`)[0][0]);
  db.run("UPDATE tags SET remote_id = 9001, note = 'from the website', archived_at = '2026-10-03T00:00:00.000Z', sort_order = 7 WHERE name = 'zxq trip'");
  db.run("UPDATE tags SET remote_id = 9002 WHERE name = 'zxq work'");
  db.run("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES ('uuid-forty', ?, '2026-10-01', '2026-10-01')", ["x".repeat(40)]);
  db.run("INSERT INTO account_tags (account_id, tag_id) VALUES (?, ?)", [account.id, id("zxq work")]);
  db.run("INSERT INTO tag_rules (remote_id, tag_id, merchant_key, active) VALUES (77, ?, 'zxq', 1)", [id("zxq work")]);
  db.run("INSERT INTO tag_rules (tag_id, category, active) VALUES (?, 'Shopping', 0)", [id("zxq trip")]);
  db.run("INSERT INTO tag_rule_suppressions (rule_id, transaction_id) VALUES ((SELECT id FROM tag_rules WHERE remote_id = 77), ?)", [a]);
  // A gap in the middle and the highest id deleted: neither id may be handed out again.
  db.run("DELETE FROM tags WHERE name = 'zxq gone'");
  db.run("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES ('uuid-top', 'zxq top', '2026-10-01', '2026-10-01')");
  db.run("DELETE FROM tags WHERE name = 'zxq top'");
  // An edit recorded for undo by the version-37 history triggers (an open group), so the history rows that name a tag
  // must survive the rebuild too.
  db.run("INSERT INTO history_groups (uuid, at, action) VALUES ('uuid-group', '2026-10-04T00:00:00.000Z', 'rename_tag')");
  db.run("UPDATE history_state SET group_id = (SELECT id FROM history_groups WHERE uuid = 'uuid-group') WHERE id = 1");
  db.run("UPDATE tags SET name = 'zxq work' WHERE name = 'zxq work'");
  db.run("UPDATE tags SET note = 'renamed once' WHERE name = 'zxq last'");
  db.run("UPDATE history_state SET group_id = NULL WHERE id = 1");
  expect(Number(rows(db, "SELECT count(*) FROM history_changes WHERE table_name = 'tags'")[0][0])).toBeGreaterThan(0);
  return db;
}

function upgrade(db: Database, foreignKeys: boolean) {
  db.run(`PRAGMA foreign_keys = ${foreignKeys ? "ON" : "OFF"}`);
  db.run("BEGIN");
  migrate(db, 38);
  db.run("COMMIT");
}

describe.each([{ mode: "foreign keys ON (native app)", foreignKeys: true }, { mode: "foreign keys OFF (browser preview)", foreignKeys: false }])("migration 0038, $mode", ({ foreignKeys }) => {
  it("keeps every row, id and reference of a populated book", async () => {
    const db = await populated();
    const before = dump(db);
    const highWater = Number(rows(db, "SELECT seq FROM sqlite_sequence WHERE name = 'tags'")[0][0]);
    expect(before.tags.length).toBe(4);
    expect(highWater).toBeGreaterThan(Number(rows(db, "SELECT max(id) FROM tags")[0][0]));
    expect(rows(db, "SELECT count(*) FROM tags WHERE length(name) = 40")[0][0]).toBe(1);
    expect(before.transaction_tags.length).toBe(4);
    expect(before.account_tags.length).toBe(1);
    expect(before.tag_rules.length).toBe(2);
    expect(before.tag_rule_suppressions.length).toBe(1);

    upgrade(db, foreignKeys);

    expect(dump(db)).toEqual(before);
    expect(rows(db, "PRAGMA table_info(tags)").map((column) => column[1])).toEqual(["id", "uuid", "name", "note", "sort_order", "archived_at", "created_at", "updated_at", "remote_id"]);
    expect(rows(db, "SELECT name FROM sqlite_master WHERE name LIKE 'billie_v38%' OR name = 'tags_v38'")).toEqual([]);
    db.run("PRAGMA foreign_keys = ON");
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    expect(rows(db, "PRAGMA integrity_check")).toEqual([["ok"]]);
    // The high-water mark survives: a new tag never reuses the id of a deleted one.
    db.run("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES ('uuid-new', 'zxq new', '2026-10-05', '2026-10-05')");
    expect(Number(rows(db, "SELECT id FROM tags WHERE name = 'zxq new'")[0][0])).toBe(highWater + 1);
  });

  it("leaves the same indexes and triggers as before, and the child tables still cascade from tags", async () => {
    const db = await populated();
    const before = objects(db);
    upgrade(db, foreignKeys);
    expect(objects(db)).toEqual(before);
    expect(String(rows(db, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tags'")[0][0])).toContain("length(name) BETWEEN 1 AND 60");
    for (const table of ["transaction_tags", "account_tags", "tag_rules"]) {
      expect(rows(db, `PRAGMA foreign_key_list(${table})`).filter((key) => key[2] === "tags").map((key) => [key[3], key[4], key[6]])).toEqual([["tag_id", "id", "CASCADE"]]);
    }
    db.run("PRAGMA foreign_keys = ON");
    db.run("DELETE FROM tags WHERE name = 'zxq work'");
    expect(rows(db, "SELECT count(*) FROM transaction_tags")[0][0]).toBe(2);
    expect(rows(db, "SELECT count(*) FROM account_tags")[0][0]).toBe(0);
    expect(rows(db, "SELECT count(*) FROM tag_rules")[0][0]).toBe(1);
    expect(rows(db, "SELECT count(*) FROM tag_rule_suppressions")[0][0]).toBe(0);
  });

  it("accepts 60 characters, refuses 61 and an empty name, and keeps names unique in any letter case", async () => {
    const db = await populated();
    upgrade(db, foreignKeys);
    const insert = (uuid: string, name: string) => db.run("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES (?, ?, '2026-10-05', '2026-10-05')", [uuid, name]);
    insert("u60", "标".repeat(60));
    expect(() => insert("u61", "y".repeat(61))).toThrow(/CHECK/);
    expect(() => insert("u0", "")).toThrow(/CHECK/);
    expect(() => insert("udup", "ZXQ Work")).toThrow(/UNIQUE/);
    expect(() => db.run("INSERT INTO tags (uuid, name, remote_id, created_at, updated_at) VALUES ('urem', 'zxq other', 9001, 'x', 'x')")).toThrow(/UNIQUE/);
  });

  it("still records tag edits for undo and redo, and the app accepts a 60-character tag", async () => {
    const db = await populated();
    upgrade(db, foreignKeys);
    // The app of today runs on the newest schema: the migrations after 0038 come first.
    migrate(db);
    db.run("PRAGMA foreign_keys = ON");
    const store = recordedStore(new FinanceStore(sqljsDriver(db)));
    const step = async (direction: "undo" | "redo") => store.history.step(direction, (await store.history.state())[direction]!.id);
    const tag = (await store.ledger.dimensions("tag")).find((row) => row.name === "zxq work")!;
    const long = "w".repeat(60);
    await store.ledger.renameDimension("tag", tag.id, long);
    expect(rows(db, `SELECT name FROM tags WHERE id = ${tag.id}`)[0][0]).toBe(long);
    expect(await step("undo")).toBe("done");
    expect(rows(db, `SELECT name, remote_id FROM tags WHERE id = ${tag.id}`)[0]).toEqual(["zxq work", 9002]);
    expect(await step("redo")).toBe("done");
    expect(rows(db, `SELECT name FROM tags WHERE id = ${tag.id}`)[0][0]).toBe(long);
    // The app cuts a longer name to the limit (as it always did), now at 60 characters.
    const created = await store.ledger.createDimension("tag", "z".repeat(61));
    expect(created.name).toBe("z".repeat(60));
    expect(await step("undo")).toBe("done");
    expect(rows(db, `SELECT count(*) FROM tags WHERE id = ${created.id}`)[0][0]).toBe(0);
  });
});

it("the version-37 schema refused a 41-character tag name (what 0038 repairs)", async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db, 37);
  expect(() => db.run("INSERT INTO tags (uuid, name, created_at, updated_at) VALUES ('u41', ?, 'x', 'x')", ["y".repeat(41)])).toThrow(/CHECK/);
});
