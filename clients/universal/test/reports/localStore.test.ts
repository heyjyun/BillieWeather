// Reports 2.0 local persistence on the real 0035 migration (sql.js): definitions with revision conflicts,
// soft delete, immutable snapshots, export history.
import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { studio } from "@billie/reporting";
import { migrate } from "../helpers";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import { createLocalReportStore } from "../../src/reports/localStore";
import { ReportsBackendError } from "../../src/reports/backend";
import { definition, result } from "./storeFixtures";

async function setup() {
  const SQL = await initSqlJs();
  const db: Database = new SQL.Database();
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  let clock = 0;
  let ids = 0;
  const store = createLocalReportStore(sqljsDriver(db), {
    now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, clock++)).toISOString(),
    uuid: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
  });
  return { db, store };
}

const input = (title = "Monthly") => ({ kind: "report" as const, status: "saved" as const, title, origin: "manual" as const, templateKey: null, definition: definition(title) });

describe("local report store (0035)", () => {
  it("saves, lists and updates a definition with an optimistic revision", async () => {
    const { store } = await setup();
    const saved = await store.saveReport(input());
    expect(saved.revision).toBe(0);
    expect(saved.definition.id).toBe(saved.uuid);
    const updated = await store.saveReport({ ...input("Monthly v2"), uuid: saved.uuid, revision: 0 });
    expect(updated.revision).toBe(1);
    expect(updated.title).toBe("Monthly v2");
    expect((await store.listReports()).map((r) => r.title)).toEqual(["Monthly v2"]);
  });

  it("refuses a stale or blind save with a conflict and never overwrites", async () => {
    const { store } = await setup();
    const saved = await store.saveReport(input());
    await store.saveReport({ ...input("Device A"), uuid: saved.uuid, revision: 0 });
    await expect(store.saveReport({ ...input("Device B"), uuid: saved.uuid, revision: 0 })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.saveReport({ ...input("Blind"), uuid: saved.uuid })).rejects.toBeInstanceOf(ReportsBackendError);
    const [current] = await store.listReports();
    expect(current.title).toBe("Device A");
    expect(current.revision).toBe(1);
  });

  it("validates every definition before storing it", async () => {
    const { store, db } = await setup();
    const bad = { ...input(), definition: { ...definition(), blocks: [{ id: "c1", type: "chart", query: { metrics: ["total_spending"], dimensions: [{ id: "category" }] }, visualization: { type: "line" } }] } } as never;
    await expect(store.saveReport(bad)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.saveReport({ ...input(), definition: { ...definition(), blocks: [{ id: "x", type: "sql", query: "DROP TABLE x" }] } as never })).rejects.toMatchObject({ code: "invalid" });
    await expect(store.saveReport(input("  "))).rejects.toMatchObject({ code: "invalid" });
    expect(db.exec("SELECT count(*) FROM report_definitions")[0].values[0][0]).toBe(0);
  });

  it("soft-deletes definitions", async () => {
    const { store, db } = await setup();
    const saved = await store.saveReport(input());
    await store.deleteReport(saved.uuid);
    expect(await store.listReports()).toEqual([]);
    expect(await store.report(saved.uuid)).toBeNull();
    expect(db.exec("SELECT deleted_at IS NOT NULL FROM report_definitions")[0].values[0][0]).toBe(1);
    await expect(store.deleteReport(saved.uuid)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.saveReport({ ...input(), uuid: saved.uuid, revision: 0 })).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps personal templates and drafts apart from reports by kind/status", async () => {
    const { store } = await setup();
    await store.saveReport({ ...input("Template"), kind: "template" });
    await store.saveReport({ ...input("Draft"), status: "draft" });
    const list = await store.listReports();
    expect(list.map((r) => [r.title, r.kind, r.status]).sort()).toEqual([["Draft", "report", "draft"], ["Template", "template", "saved"]]);
  });

  it("creates immutable snapshots with period, calculation version, exchange rates and digest", async () => {
    const { store, db } = await setup();
    const saved = await store.saveReport(input());
    const summary = await store.createSnapshot({ reportUuid: saved.uuid, title: "Monthly — Nov", definition: saved.definition, result: result() });
    expect(summary).toMatchObject({ reportUuid: saved.uuid, periodStart: "2025-12-01", periodEnd: "2026-11-30", currency: "USD", calculationVersion: studio.CALCULATION_VERSION });
    const full = await store.snapshot(summary.uuid);
    expect(full.result).toEqual(result());
    expect(full.definition.title).toBe("Monthly");
    expect(db.exec("SELECT exchange_rates, facts_digest FROM report_snapshots")[0].values[0]).toEqual([JSON.stringify(result().exchangeRates), "a".repeat(64)]);
    expect(() => db.run("UPDATE report_snapshots SET title = 'x'")).toThrow(/immutable/);
    // A second snapshot of the same report is a new row; the first is untouched.
    const second = await store.createSnapshot({ reportUuid: saved.uuid, title: "Monthly — Dec", definition: saved.definition, result: { ...result(), generatedAt: "2026-12-02T00:00:00.000Z" } });
    expect(second.uuid).not.toBe(summary.uuid);
    expect((await store.snapshot(summary.uuid)).result).toEqual(result());
    expect((await store.listSnapshots()).map((s) => s.title)).toEqual(["Monthly — Dec", "Monthly — Nov"]);
  });

  it("refuses an invalid snapshot", async () => {
    const { store } = await setup();
    await expect(store.createSnapshot({ reportUuid: null, title: "x", definition: definition(), result: { ...result(), factsDigest: "short" } })).rejects.toMatchObject({ code: "invalid" });
    await expect(store.createSnapshot({ reportUuid: "missing", title: "x", definition: definition(), result: result() })).rejects.toMatchObject({ code: "not_found" });
    await expect(store.snapshot("missing")).rejects.toMatchObject({ code: "not_found" });
  });

  it("records export history (metadata only) and keeps it when a snapshot is deleted", async () => {
    const { store } = await setup();
    const saved = await store.saveReport(input());
    const snap = await store.createSnapshot({ reportUuid: saved.uuid, title: "Monthly", definition: saved.definition, result: result() });
    await store.recordExport({ title: "Monthly", format: "pdf", scope: "report", filename: "monthly.pdf", byteSize: 2048, status: "completed", reportUuid: saved.uuid, snapshotUuid: snap.uuid, sha256: "b".repeat(64) });
    await store.recordExport({ title: "Monthly", format: "png", scope: "block", blockKey: "m1", filename: "m1.png", byteSize: null, status: "failed", reportUuid: saved.uuid, snapshotUuid: null, sha256: null });
    await expect(store.recordExport({ title: "x", format: "exe" as never, scope: "report", filename: "x.exe", byteSize: 1, status: "completed", reportUuid: null, snapshotUuid: null, sha256: null })).rejects.toMatchObject({ code: "invalid" });
    await expect(store.recordExport({ title: "x", format: "csv", scope: "report", filename: "../x.csv", byteSize: 1, status: "completed", reportUuid: null, snapshotUuid: null, sha256: null })).rejects.toMatchObject({ code: "invalid" });
    let exports = await store.listExports();
    expect(exports.map((e) => [e.format, e.scope, e.status, e.snapshotUuid])).toEqual([["png", "block", "failed", null], ["pdf", "report", "completed", snap.uuid]]);
    await store.deleteSnapshot(snap.uuid);
    expect(await store.listSnapshots()).toEqual([]);
    exports = await store.listExports();
    expect(exports).toHaveLength(2);
    expect(exports[1].snapshotUuid).toBeNull();
    expect(exports[1].reportUuid).toBe(saved.uuid);
  });
});
