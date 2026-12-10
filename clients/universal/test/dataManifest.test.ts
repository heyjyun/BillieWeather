// The data-lifecycle manifest (src/services/dataManifest.ts, docs/architecture/data-lifecycle.md) against the
// migrations and against what the code really does. A new table or settings key fails here until it is classified.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "sql.js";
import { newStore } from "./helpers";
import { BACKUP_TABLES, createBackup } from "../src/services/backup";
import { INTERNAL_TABLES, LOCAL_TABLES, SETTING_RULES, settingRule, settingTravels, tablesWhere } from "../src/services/dataManifest";
import { financialTables } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";

const liveTables = (db: Database) => (db.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values ?? []).map((row) => String(row[0])).filter((name) => !INTERNAL_TABLES.has(name)).sort();
const count = (db: Database, table: string) => Number(db.exec(`SELECT COUNT(*) FROM ${table}`)[0].values[0][0]);

/**
 * One synthetic row in `table`, whatever its columns are: constraints, foreign keys and triggers are off (they
 * are not what this file tests), so a table added by a future migration gets a row without any change here.
 */
function insertSynthetic(db: Database, table: string) {
  const columns = db.exec(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table}')`)[0].values
    .map(([name, type, notNull, fallback, pk]) => ({ name: String(name), type: String(type ?? "").toUpperCase(), required: Number(notNull) === 1 && fallback === null, pk: Number(pk) }));
  const integerKey = columns.filter((c) => c.pk > 0).length === 1 && columns.find((c) => c.pk > 0)!.type === "INTEGER";
  const filled = columns.filter((c) => (c.required || c.pk > 0) && !(integerKey && c.pk > 0));
  const value = (c: (typeof columns)[number]) => (/INT|REAL|NUM|FLOA|DOUB/.test(c.type) ? 1 : c.name === "key" ? "zxq_unclassified_probe" : "zxq");
  if (filled.length === 0) db.run(`INSERT INTO ${table} DEFAULT VALUES`);
  else db.run(`INSERT INTO ${table} (${filled.map((c) => c.name).join(", ")}) VALUES (${filled.map(() => "?").join(", ")})`, filled.map(value));
}

async function unguarded() {
  const made = await newStore();
  const triggers = (made.db.exec("SELECT name FROM sqlite_master WHERE type = 'trigger'")[0]?.values ?? []).map((row) => String(row[0]));
  for (const name of triggers) made.db.run(`DROP TRIGGER "${name}"`);
  made.db.run("PRAGMA foreign_keys = OFF");
  made.db.run("PRAGMA ignore_check_constraints = ON");
  return made;
}

describe("data manifest: tables", () => {
  it("classifies every table the migrations create, and nothing else", async () => {
    const { db } = await newStore();
    const live = liveTables(db);
    const unclassified = live.filter((name) => !Object.hasOwn(LOCAL_TABLES, name));
    // Add the table to LOCAL_TABLES in src/services/dataManifest.ts (in restore order) and decide: backup,
    // deletion, content. Then add it to financialTables in store.ts if its deletion is "financial".
    expect(unclassified, "tables missing from LOCAL_TABLES (src/services/dataManifest.ts)").toEqual([]);
    expect(Object.keys(LOCAL_TABLES).filter((name) => !live.includes(name)), "LOCAL_TABLES names a table no migration creates").toEqual([]);
    for (const [name, rule] of Object.entries(LOCAL_TABLES)) {
      if (!rule.backup || rule.content === "never") expect(rule.reason, `${name}: say why it is not backed up / not content`).toBeTruthy();
      if (rule.content === "user_rows") expect(rule.userRows, `${name}: userRows SQL`).toBeTruthy();
      if (rule.class === "book") expect(rule.backup, `${name}: book data is always backed up`).toBe(true);
    }
  });

  it("agrees with the lists the code uses", () => {
    expect([...BACKUP_TABLES].sort()).toEqual(tablesWhere((rule) => rule.backup).sort());
    expect([...financialTables].sort()).toEqual(tablesWhere((rule) => rule.deletion === "financial").sort());
    expect(new Set(financialTables).size).toBe(financialTables.length);
  });

  it("\"delete all data\" really empties every table, whatever it holds", async () => {
    const { store, db } = await unguarded();
    const tables = liveTables(db).filter((name) => name !== "history_state");
    for (const table of tables) insertSynthetic(db, table);
    for (const table of tables) expect(count(db, table), table).toBeGreaterThan(0);
    await store.deleteAllData({ forgetName: true });
    expect(tables.filter((table) => count(db, table) > 0), "tables that survive \"delete all data\"").toEqual([]);
    expect(count(db, "history_state")).toBe(1);
  });

  it("a row in any content table makes the database occupied; history alone does not", async () => {
    const { store, db } = await unguarded();
    expect(await store.hasContent()).toBe(false);
    for (const table of liveTables(db).filter((name) => name !== "history_state" && name !== "settings")) {
      insertSynthetic(db, table);
      expect(await store.hasContent(), `${table}: a row here ${LOCAL_TABLES[table].content === "never" ? "is not content" : "is content"}`).toBe(LOCAL_TABLES[table].content !== "never");
      db.run(`DELETE FROM ${table}`);
    }
    expect(await store.hasContent()).toBe(false);
  });

  it("a backup holds exactly the tables marked for backup", async () => {
    const { db } = await unguarded();
    const tables = liveTables(db).filter((name) => name !== "history_state");
    for (const table of tables) insertSynthetic(db, table);
    const backup = await createBackup(sqljsDriver(db));
    expect(Object.keys(backup.tables).sort()).toEqual(tablesWhere((rule) => rule.backup).sort());
    for (const table of tablesWhere((rule) => rule.backup)) expect(backup.tables[table].rows.length, table).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------- settings keys

const SRC = join(__dirname, "../src");
function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** Settings keys and key prefixes written as literals in the client's source. */
function keysInSource(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (key: string, file: string) => {
    const clean = key.replace(/[%*]+$/, "");
    if (clean && !found.has(clean)) found.set(clean, file.slice(SRC.length + 1));
  };
  for (const file of sources()) {
    const text = readFileSync(file, "utf8");
    // SQL fragments over the key column live in files that never name the table (pendingCloudWrites.ts).
    for (const match of text.matchAll(/\bkey\s+(?:NOT\s+)?IN\s*\(((?:\s*'[a-z][a-z_.:]*'\s*,?)+)\)/g)) for (const item of match[1].matchAll(/'([^']+)'/g)) add(item[1], file);
    for (const match of text.matchAll(/\bkey\s+GLOB\s+'([a-z][a-z_.:]*\*)'/g)) add(match[1], file);
    if (!/\bsettings\b|[sS]etting\(/.test(text)) continue;
    // A key built from a literal prefix: "account_capture:" + id, "website_" + kind, `tax_snapshot:${year}`.
    // Only on lines that say they are about a key or the settings table (other code builds ids the same way).
    for (const line of text.split("\n").filter((l) => /\w[kK]ey\b|\bkey\b|\bsettings\b|[sS]etting\(/.test(l))) {
      for (const match of line.matchAll(/["`]([a-z][a-z_.]*[:._])["`]\s*\+|`([a-z][a-z_.]*[:._])\$\{/g)) add(match[1] ?? match[2], file);
    }
    // SQL comparisons of the key column: key = 'x', key GLOB 'x:*', key LIKE 'x.%', key IN ('a', 'b').
    for (const match of text.matchAll(/\bkey\s*(?:=|<>|GLOB|LIKE)\s*'([^'?$]+)'/g)) add(match[1], file);
    for (const match of text.matchAll(/\bkey\s+(?:NOT\s+)?IN\s*\(((?:\s*'[^']+'\s*,?)+)\)/g)) for (const item of match[1].matchAll(/'([^']+)'/g)) add(item[1], file);
    // Rows written with a literal key.
    for (const match of text.matchAll(/INTO\s+settings\s*\(\s*key\s*,\s*value\s*\)\s*(?:VALUES|SELECT)\s*\(?\s*'([^']+)'/gi)) add(match[1], file);
    // The store's helpers, and params lists of the "… WHERE key = $1/?" form.
    for (const match of text.matchAll(/(?:setSetting|settingStatement|\.setting)\(\s*["']([^"']+)["']/g)) add(match[1], file);
    for (const match of text.matchAll(/settings WHERE key (?:=|IN) [^"`]*["`]\s*,\s*\[((?:\s*"[^"]+"\s*,?)+)\]/g)) for (const item of match[1].matchAll(/"([^"]+)"/g)) add(item[1], file);
    // Named key and prefix constants of the modules that keep their state in settings.
    for (const match of text.matchAll(/const\s+\w*(?:[kK]ey|KEY|[pP]refix|PREFIX|SENTINEL|LAST)\w*\s*=\s*(?:\([^)]*\)\s*=>\s*)?["`]([a-z][a-z_.]*[:.]?[a-z_]*[:.]?)(?:["`]|\$\{)/g)) {
      if (/[_:.]/.test(match[1])) add(match[1], file);
    }
  }
  return found;
}

/** Literals the scan picks up that are not settings keys. */
const NOT_SETTINGS = new Set([
  "billie.", // localStorage keys (device preferences; see docs/architecture/data-lifecycle.md)
  "response_style", // the part after "assistant.state." (assistantPreferences.ts styleKey)
  // Literals on key-related lines that are parts of other identifiers, not settings keys:
  "modules.groups.", // i18n message keys
  "occurrence:", "command:", // the part after "loan_repayment:" / "cloud_loan_allocation:<owner>:"
  "http_", // error codes
  "uncategorized_", "opening:", "settlement:", "downloaded:", "txn:", "link:", // journal source keys (local_journal_entries)
  "statement:", // history group ids
  "id:", // owner keys
]);

describe("data manifest: settings keys", () => {
  it("classifies every settings key the source names", () => {
    const keys = [...keysInSource()].filter(([key]) => ![...NOT_SETTINGS].some((prefix) => key.startsWith(prefix)));
    // The scan must keep finding the keys we know are there (or it is silently testing nothing).
    for (const known of ["owner_account_id", "web_sync_skip", "budget_template:", "loan_repayment:", "tax_snapshot:", "reports_sync_cursor", "assistant.pending.", "cloud_loan_allocation:", "website_market_prices", "report_id", "account_capture:", "website_account_tags", "website_"]) {
      expect(keys.map(([key]) => key), `scan lost ${known}`).toContain(known);
    }
    // A literal that ends in a separator is a prefix: it is classified when a prefix rule covers it, or when it
    // only ever completes to exact keys that are ("website_" + kind).
    const completes = (key: string) => /[:._]$/.test(key) && SETTING_RULES.some((rule) => !rule.key.endsWith("*") && rule.key.startsWith(key));
    const unclassified = keys.filter(([key]) => !settingRule(key) && !settingRule(`${key}x`) && !completes(key)).map(([key, file]) => `${key} (${file})`);
    // Add a SETTING_RULES entry in src/services/dataManifest.ts: class (does it travel with a backup?), content, survivesDelete.
    expect(unclassified, "settings keys missing from SETTING_RULES").toEqual([]);
  });

  it("has one rule per key and a reason for each", () => {
    expect(new Set(SETTING_RULES.map((rule) => rule.key)).size).toBe(SETTING_RULES.length);
    for (const rule of SETTING_RULES) expect(rule.note.length, rule.key).toBeGreaterThan(5);
    // Only what travels can be a removal record or survive "delete all data" (besides the owner).
    for (const rule of SETTING_RULES.filter((r) => r.survivesDelete && r.class !== "owner")) expect(settingTravels(rule.key.replace("*", "x")), rule.key).toBe(true);
    // Exact rules win over the prefix rule they fall under.
    expect(settingRule("loan_repayment:sentinel")?.content).toBe(false);
    expect(settingRule("loan_repayment:plan:1")?.content).toBe(true);
    expect(settingRule("zxq_never_heard_of")).toBeNull();
    expect(settingTravels("zxq_never_heard_of")).toBe(true);
  });

  it("applies the rules in SQL exactly as in TypeScript", async () => {
    const { store, db } = await newStore();
    const driver = sqljsDriver(db);
    const sample = (rule: (typeof SETTING_RULES)[number]) => rule.key.replace("*", "zxq-1");
    for (const rule of SETTING_RULES) await driver.execute("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = '1'", [sample(rule)]);
    const backup = await createBackup(driver);
    const carried = new Set(backup.tables.settings.rows.map((row) => String(row[0])));
    for (const rule of SETTING_RULES) expect(carried.has(sample(rule)), `${rule.key} travels`).toBe(rule.class === "book" || rule.class === "removal_record");

    await store.deleteAllData();
    const left = new Set((db.exec("SELECT key FROM settings")[0]?.values ?? []).map((row) => String(row[0])));
    for (const rule of SETTING_RULES) expect(left.has(sample(rule)), `${rule.key} survives`).toBe(rule.survivesDelete === true);
    await store.deleteAllData({ forgetName: true });
    expect(db.exec("SELECT key FROM settings")[0].values).toEqual([["owner_account_id"]]);

    for (const rule of SETTING_RULES) {
      db.run("DELETE FROM settings");
      db.run("INSERT INTO settings (key, value) VALUES (?, '1')", [sample(rule)]);
      expect(await store.hasContent(), `${rule.key} is content`).toBe(rule.content);
    }
  });
});
