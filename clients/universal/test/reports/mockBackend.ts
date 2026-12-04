// A ReportsBackend for Builder / My Reports tests: persistence is the real local store on sql.js with the
// real migrations; facts, files, AI and signals are mocks (no network, no AI).
import initSqlJs from "sql.js";
import { vi } from "vitest";
import { migrate } from "../helpers";
import { sqljsDriver } from "../../src/services/sqljsDriver";
import { createLocalReportStore } from "../../src/reports/localStore";
import type { ReportsBackend } from "../../src/reports/backend";

export async function mockBackend(overrides: Partial<ReportsBackend> = {}) {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  let ids = 0;
  let clock = 0;
  const store = createLocalReportStore(sqljsDriver(db), {
    uuid: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, clock++)).toISOString(),
  });
  const backend: ReportsBackend = {
    platform: "macos",
    today: () => "2026-12-03",
    locale: () => "en",
    facts: vi.fn(async () => { throw new Error("facts not used in this test"); }),
    preferences: async () => null,
    savePreferences: async () => undefined,
    listReports: vi.fn(store.listReports),
    saveReport: vi.fn(store.saveReport),
    deleteReport: vi.fn(store.deleteReport),
    listSnapshots: vi.fn(store.listSnapshots),
    snapshot: vi.fn(store.snapshot),
    createSnapshot: vi.fn(store.createSnapshot),
    deleteSnapshot: vi.fn(store.deleteSnapshot),
    listExports: vi.fn(store.listExports),
    recordExport: vi.fn(store.recordExport),
    saveFile: vi.fn(async () => true),
    signal: vi.fn(),
    features: async () => [],
    ...overrides,
  };
  return { db, store, backend };
}
