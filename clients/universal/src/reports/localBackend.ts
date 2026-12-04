// Desktop ReportsBackend (macOS/Windows, Dev and Stable): Facts from the local store (workstream B's
// buildLocalFacts), saved reports/snapshots/export history in local SQLite 0035 (workstream D's
// createLocalReportStore), files through the platform save dialog, preferences in local settings
// (per book, in this device's storage). No network: AI generation and commentary are absent here, so
// the Studio shows no AI button and resolves requests with the deterministic Level 0/1 resolver only.
import { localToday } from "@billie/finance-core";
import type { studio } from "@billie/reporting";
import type { FinanceStore } from "../services/store";
import { isTauri, saveFile } from "../services/platform";
import { ReportsBackendError, type ReportPreferences, type ReportsBackend } from "./backend";
import { buildLocalFacts } from "./localFacts";
import { createLocalReportStore } from "./localStore";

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
    saveReport: (input) => persisted.saveReport(input),
    deleteReport: (uuid) => persisted.deleteReport(uuid),
    listSnapshots: () => persisted.listSnapshots(),
    snapshot: (uuid) => persisted.snapshot(uuid),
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
  };
}
