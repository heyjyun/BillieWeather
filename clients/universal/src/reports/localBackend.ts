// Desktop ReportsBackend (macOS/Windows, Dev and Stable): Facts from the local store (workstream B's
// buildLocalFacts), saved reports/snapshots/export history in local SQLite 0035 (workstream D's
// createLocalReportStore), files through the platform save dialog, preferences in local settings
// (per book, in this device's storage). No network: AI generation and commentary are absent here, so
// the Studio shows no AI button and resolves requests with the deterministic Level 0/1 resolver only.
//
// The one exception is Reports 2.0 cloud sync (sync.ts, docs/architecture/reports-2.md §Persistence and
// sync): a best-effort background push/pull of saved definitions/personal templates (report_definitions
// only; snapshots and exports are local history and never sync), kicked off when the backend is created
// (so a fresh backend from an auth change, e.g. useAccount().getToken changing identity, resyncs on its
// own), after each save/delete of a report, and on `resync()` (the caller's own job: the Reports page calls
// it when useAccount() reports the connection recovered). Always fire-and-forget and never throws into the
// caller, so Reports keeps working fully offline; signed-out (`getToken` returning null) skips it with no
// network access at all.
import { localToday } from "@billie/finance-core";
import type { studio } from "@billie/reporting";
import type { FinanceStore } from "../services/store";
import { isTauri, saveFile } from "../services/platform";
import { ReportsBackendError, type ReportPreferences, type ReportsBackend } from "./backend";
import { buildLocalFacts } from "./localFacts";
import { createLocalReportStore } from "./localStore";
import { createReportsSync } from "./sync";

const PREFS_KEY = "billie.reports.preferences";

export interface LocalBackendOptions {
  store: FinanceStore;
  locale: () => string;
  /** Book identifier the preferences are kept under (one book's choices never leak into another). */
  bookId?: string;
  /** Clock for tests. */
  today?: () => string;
  now?: () => string;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  save?: typeof saveFile;
  /** Bearer token for Reports 2.0 cloud sync, the same desktop cloud-sync convention as cloudTagRules.ts
   * (typically `useAccount().getToken`). Omitted, or returning null, skips sync entirely: no network. */
  getToken?: () => string | null;
}

function platformName(): ReportsBackend["platform"] {
  if (typeof navigator === "undefined") return "macos";
  return /windows/i.test(navigator.userAgent) ? "windows" : "macos";
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

/** Derived from the data the facts describe (registry template `requires`). */
export function featuresFromFacts(facts: studio.ReportFacts): string[] {
  const features = new Set(facts.features);
  if (facts.accounts && facts.accounts.length) features.add("accounts");
  if (facts.balances && facts.balances.length) features.add("balances");
  if (facts.budgets && facts.budgets.length) features.add("budgets");
  if (facts.recurring && facts.recurring.length) features.add("recurring");
  return [...features];
}

export function createLocalBackend(options: LocalBackendOptions): ReportsBackend {
  const { store } = options;
  const today = options.today ?? (() => localToday());
  const now = options.now ?? (() => new Date().toISOString());
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const prefsKey = `${PREFS_KEY}:${options.bookId ?? "default"}`;
  const persisted = createLocalReportStore(store.sql, { now });
  const getToken = options.getToken ?? (() => null);
  const sync = createReportsSync(store.sql, getToken, { now });
  // Best-effort, non-blocking: a signed-out device or a real network failure must never stop Studio from
  // loading, so errors are swallowed here rather than surfaced (sync.ts itself is a no-op when signed out).
  const resync = () => void sync.sync().catch(() => undefined);
  resync();
  let memoryPrefs: ReportPreferences | null = null;

  const facts = async (window: { start: string | null; end: string }, signal?: AbortSignal) => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const result = await buildLocalFacts(store, window, { today: today(), generatedAt: now() });
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return result;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ReportsBackendError("failed");
    }
  };

  return {
    platform: isTauri() ? platformName() : "macos",
    today,
    locale: options.locale,
    facts,
    async preferences() {
      try {
        const raw = storage?.getItem(prefsKey);
        if (raw) return JSON.parse(raw) as ReportPreferences;
      } catch { /* unreadable: fall back to defaults */ }
      return memoryPrefs;
    },
    async savePreferences(preferences) {
      memoryPrefs = preferences;
      if (!storage) return;
      try { storage.setItem(prefsKey, JSON.stringify(preferences)); } catch { throw new ReportsBackendError("failed"); }
    },
    listReports: () => persisted.listReports(),
    saveReport: async (input) => { const saved = await persisted.saveReport(input); resync(); return saved; },
    deleteReport: async (uuid) => { await persisted.deleteReport(uuid); resync(); },
    listSnapshots: () => persisted.listSnapshots(),
    snapshot: (uuid) => persisted.snapshot(uuid),
    // Snapshots and exports are local history only (sync.ts syncs report_definitions, never these), so
    // they never trigger a resync.
    createSnapshot: (input) => persisted.createSnapshot(input),
    deleteSnapshot: (uuid) => persisted.deleteSnapshot(uuid),
    listExports: () => persisted.listExports(),
    recordExport: (input) => persisted.recordExport(input),
    saveFile: (filename, bytes, mime) => (options.save ?? saveFile)(filename, bytes, mime),
    signal() { /* local learning signals are not recorded on this device */ },
    async features() {
      const day = today();
      try { return featuresFromFacts(await facts({ start: day, end: day })); } catch { return []; }
    },
    resync,
    onDataChanged: sync.onDataChanged,
    dispose: () => sync.cancel(),
  };
}
