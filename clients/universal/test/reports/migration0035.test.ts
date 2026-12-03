// Migration 0035 (Reports 2.0): additive tables for saved definitions, immutable snapshots, export history.
import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { migrate } from "../helpers";

async function database(): Promise<Database> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db, 35);
  return db;
}
const definition = JSON.stringify({ schema: "billie-report/1", title: "Monthly", period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [], blocks: [] });

describe("migration 0035 report studio", () => {
  it("stores a definition with defaults and refuses invalid enums and JSON", async () => {
    const db = await database();
    db.run("INSERT INTO report_definitions (uuid, title, schema_version, definition) VALUES ('u1', 'Monthly', 'billie-report/1', ?)", [definition]);
    const row = db.exec("SELECT kind, status, origin, revision FROM report_definitions")[0].values[0];
    expect(row).toEqual(["report", "saved", "manual", 0]);
    expect(() => db.run("INSERT INTO report_definitions (uuid, title, schema_version, definition, kind) VALUES ('u2', 'x', 'billie-report/1', ?, 'dashboard')", [definition])).toThrow();
    expect(() => db.run("INSERT INTO report_definitions (uuid, title, schema_version, definition) VALUES ('u3', 'x', 'billie-report/1', 'not json')")).toThrow();
  });

  it("keeps snapshots immutable and exports constrained to known formats", async () => {
    const db = await database();
    db.run("INSERT INTO report_snapshots (uuid, title, period_end, currency, calculation_version, facts_digest, definition, result, generated_at) VALUES ('s1', 'Monthly', '2026-11-30', 'USD', 'reports-calc/1.0.0', ?, ?, '{}', '2026-12-03T00:00:00Z')", ["a".repeat(64), definition]);
    expect(() => db.run("UPDATE report_snapshots SET title = 'Changed'")).toThrow(/immutable/);
    expect(() => db.run("INSERT INTO report_exports (uuid, title, format, filename, status) VALUES ('e1', 'x', 'exe', 'x.exe', 'completed')")).toThrow();
    db.run("INSERT INTO report_exports (uuid, report_snapshot_id, title, format, filename, status) VALUES ('e2', 1, 'Monthly', 'pdf', 'monthly.pdf', 'completed')");
    expect(db.exec("SELECT count(*) FROM report_exports")[0].values[0][0]).toBe(1);
  });
});
