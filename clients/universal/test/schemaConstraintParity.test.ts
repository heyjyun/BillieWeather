// Constraint parity between the website (PostgreSQL: db/schema.rb and the Finance models) and this device
// (the SQLite schema the migrations produce) for every value that travels between them. A row that is valid on
// one side must be storable on the other: when the two drift, a download has to refuse or leave out valid data
// (N-TAGLEN: tags were 60 characters on the website and 40 here), or an upload is refused.
//
// The pairs below are explicit data. Add a pair when a new field starts to travel; when a difference is
// intended, list it under INTENDED with the reason, so a change on either side is still noticed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { isTransactionKind } from "@billie/finance-core";
import { migrate } from "./helpers";
import { NAME_MAX } from "../src/services/ledger";
import { webLifecycle } from "../src/services/webSync";

const ROOT = join(__dirname, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const SCHEMA_RB = read("db/schema.rb");
const FINANCIAL_SCHEMA = JSON.parse(read("packages/finance-core/schema/financial-schema.json")) as { transaction_kinds: Record<string, unknown>; entry_origins: string[] };

// ------------------------------------------------------------------------------------------- website side
function railsTable(table: string): string {
  const start = SCHEMA_RB.indexOf(`create_table "${table}"`);
  if (start < 0) throw new Error(`db/schema.rb has no table ${table}`);
  return SCHEMA_RB.slice(start, SCHEMA_RB.indexOf("\n  end", start));
}
function railsColumn(table: string, column: string): { limit: number | null; notNull: boolean } {
  const line = railsTable(table).split("\n").find((text) => new RegExp(`^\\s*t\\.\\w+ "${column}"`).test(text));
  if (!line) throw new Error(`db/schema.rb: ${table}.${column} not found`);
  const limit = /limit: (\d+)/.exec(line);
  return { limit: limit ? Number(limit[1]) : null, notNull: /null: false/.test(line) };
}
/** The values of a `col = ANY (ARRAY[...])` check constraint, by constraint name. */
function railsCheckValues(table: string, constraint: string): string[] {
  const line = railsTable(table).split("\n").find((text) => text.includes(`name: "${constraint}"`));
  if (!line) throw new Error(`db/schema.rb: constraint ${constraint} not found on ${table}`);
  const values = [...line.matchAll(/'([a-z_0-9]+)'::character varying/g)].map((match) => match[1]);
  if (values.length === 0) throw new Error(`db/schema.rb: constraint ${constraint} lists no values`);
  return values.sort();
}
/** `validates :attribute, ... length: {maximum: N}` in a model file (N a number or a constant of that file). */
function modelMaximum(file: string, attribute: string): number {
  const source = read(file);
  const line = source.split("\n").find((text) => new RegExp(`validates [^#]*:${attribute}\\b[^#]*length: \\{maximum: `).test(text));
  const value = line && /length: \{maximum: ([A-Z_]+|\d+)\}/.exec(line)?.[1];
  if (!value) throw new Error(`${file}: no length validation for ${attribute}`);
  if (/^\d+$/.test(value)) return Number(value);
  const constant = new RegExp(`^\\s*${value} = (\\d+)`, "m").exec(source);
  if (!constant) throw new Error(`${file}: constant ${value} not found`);
  return Number(constant[1]);
}
/** `NAME = %w[a b c]` in a Ruby file. */
function rubyWords(file: string, constant: string): string[] {
  const match = new RegExp(`${constant} = %w\\[([^\\]]+)\\]`).exec(read(file));
  if (!match) throw new Error(`${file}: ${constant} not found`);
  return match[1].trim().split(/\s+/).sort();
}

// -------------------------------------------------------------------------------------------- device side
async function deviceSchema(upTo = Infinity): Promise<Database> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db, upTo);
  return db;
}
function tableSql(db: Database, table: string): string {
  const sql = db.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table])[0]?.values[0]?.[0];
  if (typeof sql !== "string") throw new Error(`SQLite has no table ${table}`);
  return sql;
}
/** The longest value the column's CHECK allows; null when the column has no length rule. */
function deviceMaximum(db: Database, table: string, column: string): number | null {
  const sql = tableSql(db, table);
  const match = new RegExp(`length\\(${column}\\) (?:BETWEEN \\d+ AND|<=) (\\d+)`).exec(sql);
  return match ? Number(match[1]) : null;
}
function deviceValues(db: Database, table: string, column: string): string[] {
  const match = new RegExp(`${column} (?:IS NULL OR ${column} )?IN \\(([^)]+)\\)`).exec(tableSql(db, table));
  if (!match) throw new Error(`SQLite ${table}.${column} has no IN (...) check`);
  return match[1].split(",").map((value) => value.trim().replace(/^'|'$/g, "")).sort();
}
function deviceNotNull(db: Database, table: string, column: string): boolean {
  const row = (db.exec(`PRAGMA table_info(${table})`)[0]?.values ?? []).find((info) => info[1] === column);
  if (!row) throw new Error(`SQLite ${table}.${column} not found`);
  return Number(row[3]) === 1;
}

// --------------------------------------------------------------------------------------------- the pairs
/** Text that travels in both directions (or down only): the same longest length on both sides. */
const LENGTHS: Array<{ what: string; rails: () => number[]; device: Array<[table: string, column: string]>; app?: () => number[] }> = [
  { what: "tag name", rails: () => [railsColumn("finance_tags", "name").limit!, modelMaximum("app/models/finance/dimension.rb", "name")], device: [["tags", "name"]], app: () => [NAME_MAX] },
  { what: "merchant name", rails: () => [railsColumn("finance_merchants", "name").limit!, modelMaximum("app/models/finance/dimension.rb", "name")], device: [["merchants", "name"]], app: () => [NAME_MAX] },
  { what: "project name", rails: () => [railsColumn("finance_projects", "name").limit!, modelMaximum("app/models/finance/dimension.rb", "name")], device: [["projects", "name"]], app: () => [NAME_MAX] },
  { what: "category name", rails: () => [railsColumn("finance_categories", "name").limit!, modelMaximum("app/models/finance/category.rb", "name")],
    device: [["categories", "name"], ["custom_categories", "name"], ["transactions", "category"], ["merchant_rules", "category"]] },
  { what: "personal institution name", rails: () => [railsColumn("finance_user_institutions", "name").limit!, modelMaximum("app/models/finance/user_institution.rb", "name")], device: [["user_institutions", "name"]] },
  { what: "account category name", rails: () => [railsColumn("finance_account_categories", "name").limit!, modelMaximum("app/models/finance/account_category.rb", "name")], device: [["account_categories", "name"]] },
  { what: "payment instrument label", rails: () => [railsColumn("finance_payment_instruments", "label").limit!, modelMaximum("app/models/finance/payment_instrument.rb", "label")], device: [["payment_instruments", "label"]] },
  { what: "settlement bank reference", rails: () => [railsColumn("finance_settlements", "bank_reference").limit!], device: [["settlements", "bank_reference"]] },
];

/** Value sets that travel: identical on both sides. */
const ENUMS: Array<{ what: string; rails: () => string[][]; device: [table: string, column: string] }> = [
  { what: "transaction kind", rails: () => [railsCheckValues("finance_transactions", "finance_transactions_kind"), Object.keys(FINANCIAL_SCHEMA.transaction_kinds).sort()], device: ["transactions", "kind"] },
  { what: "bank posting status", rails: () => [railsCheckValues("finance_transactions", "finance_transactions_bank_posting_status"), rubyWords("app/services/finance/amounts/resolver.rb", "POSTING_STATUSES")], device: ["transactions", "bank_posting_status"] },
  { what: "settlement status", rails: () => [railsCheckValues("finance_transactions", "finance_transactions_settlement_status"), rubyWords("app/services/finance/amounts/resolver.rb", "SETTLEMENT_STATUSES")], device: ["transactions", "settlement_status"] },
  { what: "reconciliation status", rails: () => [railsCheckValues("finance_transactions", "finance_transactions_reconciliation_status")], device: ["transactions", "reconciliation_status"] },
  { what: "category kind", rails: () => [railsCheckValues("finance_categories", "finance_categories_kind"), rubyWords("app/models/finance/category.rb", "KINDS")], device: ["categories", "kind"] },
  { what: "settlement rate source", rails: () => [railsCheckValues("finance_settlements", "finance_settlements_rate_source"), rubyWords("app/models/finance/settlement.rb", "RATE_SOURCES")], device: ["settlements", "rate_source"] },
  { what: "settlement status (record)", rails: () => [railsCheckValues("finance_settlements", "finance_settlements_status")], device: ["settlements", "status"] },
  { what: "settlement decided by", rails: () => [railsCheckValues("finance_settlements", "finance_settlements_decided_by")], device: ["settlements", "decided_by"] },
  { what: "payment instrument type", rails: () => [railsCheckValues("finance_payment_instruments", "finance_payment_instruments_type")], device: ["payment_instruments", "instrument_type"] },
  { what: "account category built-in key", rails: () => [rubyWords("app/models/finance/account_category.rb", "BUILT_IN_KEYS")], device: ["account_categories", "built_in_key"] },
];

/** Required on the website and required here. */
const REQUIRED: Array<{ rails: [table: string, column: string]; device: [table: string, column: string] }> = [
  { rails: ["finance_tags", "name"], device: ["tags", "name"] },
  { rails: ["finance_merchants", "name"], device: ["merchants", "name"] },
  { rails: ["finance_projects", "name"], device: ["projects", "name"] },
  { rails: ["finance_categories", "name"], device: ["categories", "name"] },
  { rails: ["finance_transactions", "description"], device: ["transactions", "description"] },
  { rails: ["finance_transactions", "kind"], device: ["transactions", "kind"] },
  { rails: ["finance_transactions", "bank_posting_status"], device: ["transactions", "bank_posting_status"] },
  { rails: ["finance_transactions", "settlement_status"], device: ["transactions", "settlement_status"] },
  { rails: ["finance_transactions", "reconciliation_status"], device: ["transactions", "reconciliation_status"] },
  { rails: ["finance_statements", "sha256"], device: ["statements", "sha256"] },
  { rails: ["finance_statements", "filename"], device: ["statements", "filename"] },
];

/**
 * Differences that exist on purpose. Each is pinned to its current values: a change on either side fails the
 * test and has to be looked at again.
 */
const INTENDED: Array<{ what: string; why: string; rails: () => unknown; device: (db: Database) => unknown; expected: { rails: unknown; device: unknown } }> = [
  { what: "transaction description length",
    why: "The website allows 500 characters and this device has no limit. Downloads always fit. A statement transfer with a longer local description is refused by the server as a whole (create_statement parse_row): the transfer contract (WS05) owns that message.",
    rails: () => [railsColumn("finance_transactions", "description").limit, modelMaximum("app/models/finance/transaction.rb", "description")],
    device: (db) => deviceMaximum(db, "transactions", "description"), expected: { rails: [500, 500], device: null } },
  { what: "transaction note length",
    why: "1000 on the website, 500 here. Notes do not travel in either direction (not in the download wire, not in the statement upload).",
    rails: () => modelMaximum("app/models/finance/transaction.rb", "note"), device: (db) => deviceMaximum(db, "transactions", "note"), expected: { rails: 1000, device: 500 } },
  { what: "account name length",
    why: "Website bank accounts allow 100, device accounts 60. Accounts are not synchronized: downloaded rows go to the device's own 'no account' account, and an upload sends institution/last4/kind, never the name.",
    rails: () => modelMaximum("app/models/finance/bank_account.rb", "name"), device: (db) => deviceMaximum(db, "accounts", "name"), expected: { rails: 100, device: 60 } },
  { what: "entry origin",
    why: "The website has origins this device never stores ('receipt'): the download does not carry the origin, every downloaded row is stored as 'web_copy'.",
    rails: () => railsCheckValues("finance_transactions", "finance_transactions_entry_origin").filter((value) => !["import", "legacy", "manual", "recurring", "upload", "web_copy"].includes(value)),
    device: (db) => deviceValues(db, "transactions", "entry_origin"), expected: { rails: ["receipt"], device: ["import", "legacy", "manual", "recurring", "upload", "web_copy"] } },
];

/** Every drift between the two sides, as readable lines (empty when they agree). */
function drift(db: Database): string[] {
  const problems: string[] = [];
  for (const pair of LENGTHS) {
    const rails = pair.rails();
    const device = pair.device.map(([table, column]) => deviceMaximum(db, table, column));
    const app = pair.app?.() ?? [];
    const all = [...rails, ...device, ...app];
    if (all.some((value) => value !== all[0])) problems.push(`${pair.what}: website ${rails.join("/")}, device ${pair.device.map(([table, column], index) => `${table}.${column}=${device[index]}`).join(" ")}${app.length ? `, app ${app.join("/")}` : ""}`);
  }
  for (const pair of ENUMS) {
    const device = deviceValues(db, ...pair.device);
    for (const rails of pair.rails()) {
      if (JSON.stringify(rails) !== JSON.stringify(device)) problems.push(`${pair.what}: website [${rails}] device [${device}]`);
    }
  }
  for (const pair of REQUIRED) {
    if (railsColumn(...pair.rails).notNull !== deviceNotNull(db, ...pair.device)) problems.push(`${pair.rails.join(".")} and ${pair.device.join(".")} disagree on NOT NULL`);
  }
  return problems;
}

describe("website and device constraints agree for everything that travels", () => {
  it("has no drift in lengths, value sets and required fields", async () => {
    expect(drift(await deviceSchema())).toEqual([]);
  });

  it("would have caught the 40-character tag limit of the version-37 schema", async () => {
    expect(drift(await deviceSchema(37))).toEqual(["tag name: website 60/60, device tags.name=40, app 60"]);
  });

  it.each(INTENDED)("intended difference is unchanged: $what", async ({ rails, device, expected }) => {
    expect({ rails: rails(), device: device(await deviceSchema()) }).toEqual(expected);
  });

  it("the download accepts every lifecycle status and kind the website can store, and nothing else", () => {
    const postings = railsCheckValues("finance_transactions", "finance_transactions_bank_posting_status");
    const settlements = railsCheckValues("finance_transactions", "finance_transactions_settlement_status");
    const reconciliations = railsCheckValues("finance_transactions", "finance_transactions_reconciliation_status");
    for (const bank_posting_status of postings) for (const settlement_status of settlements) for (const reconciliation_status of reconciliations) {
      expect(webLifecycle({ bank_posting_status, settlement_status, reconciliation_status })).toMatchObject({ bankPostingStatus: bank_posting_status, settlementStatus: settlement_status, reconciliationStatus: reconciliation_status });
    }
    expect(webLifecycle({ bank_posting_status: "voided", settlement_status: settlements[0] })).toBeNull();
    for (const kind of railsCheckValues("finance_transactions", "finance_transactions_kind")) expect(isTransactionKind(kind)).toBe(true);
  });

  it("the website's amount range fits this device's integer cents exactly", () => {
    // finance_transactions_amount_range: |amount| < 10^13 with two decimals, i.e. below 10^15 cents.
    expect(railsTable("finance_transactions")).toContain("amount > '-10000000000000'::bigint::numeric AND amount < '10000000000000'::bigint::numeric");
    expect(Number.isSafeInteger(10 ** 15)).toBe(true);
  });
});
