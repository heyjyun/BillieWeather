// Synthetic Facts and an in-memory ReportsBackend for the Reports Studio shell tests (workstream A).
// No network, no AI, no real data.
import { vi } from "vitest";
import type { studio } from "@billie/reporting";
import type { ReportPreferences, ReportsBackend } from "../../src/reports/backend";

type FactTransaction = studio.FactTransaction;

export const TODAY = "2026-12-03";

let next = 0;
export function tx(date: string, flow: FactTransaction["flow"], amount: number | null, category: string[], extra: Partial<FactTransaction> = {}): FactTransaction {
  next += 1;
  return {
    id: `t${next}`, date, flow, amount, originalAmount: amount ?? 0, originalCurrency: "USD", category,
    account: { id: "a1", name: "Checking", institution: "Bank" }, merchant: extra.merchant ?? null, project: null, tags: [],
    recurring: false, description: `Entry ${next}`, workspace: null, ...extra,
  };
}

export function facts(overrides: Partial<studio.ReportFacts> = {}): studio.ReportFacts {
  return {
    schema: "billie-report-facts/1", provider: "local", policyVersion: "test/1", currency: "USD", exponent: 2,
    generatedAt: "2026-12-03T12:00:00.000Z", coverage: { start: "2024-12-01", end: TODAY },
    transactions: [], balances: null, accounts: null, budgets: null, recurring: null, exchangeRates: [],
    quality: { missingRates: 0, uncategorized: 0, truncated: false, earliestData: "2025-01-05", notes: [] },
    features: [],
    ...overrides,
  };
}

/** A year of income and spending, balances, accounts and one budget. */
export function populatedFacts(): studio.ReportFacts {
  const transactions: FactTransaction[] = [];
  for (let month = 1; month <= 11; month += 1) {
    const m = String(month).padStart(2, "0");
    transactions.push(tx(`2026-${m}-01`, "income", 500000, ["Salary"], { merchant: "Employer Inc" }));
    transactions.push(tx(`2026-${m}-03`, "expense", 150000, ["Housing", "Rent"], { merchant: "Landlord" }));
    transactions.push(tx(`2026-${m}-10`, "expense", 42000 + month * 100, ["Food", "Groceries"], { merchant: "Market" }));
    transactions.push(tx(`2026-${m}-15`, "transfer", 100000, [], {}));
  }
  return facts({
    transactions,
    balances: [{ on: "2026-10-31", assets: 2500000, liabilities: 300000, netWorth: 2200000, missing: 0 }, { on: "2026-11-30", assets: 2600000, liabilities: 280000, netWorth: 2320000, missing: 0 }],
    accounts: [
      { id: "a1", name: "Checking", institution: "Bank", side: "asset", type: "checking", balance: 2600000, originalCurrency: "USD" },
      { id: "a2", name: "Card", institution: "Bank", side: "liability", type: "credit_card", balance: 280000, originalCurrency: "USD" },
    ],
    budgets: [{ periodStart: "2026-11-01", periodEnd: "2026-11-30", category: ["Food"], budgeted: 50000, actual: 43100 }],
    features: ["budgets"],
  });
}

export interface FakeBackend extends ReportsBackend {
  prefs: ReportPreferences | null;
  saved: Array<{ filename: string; mime: string; size: number }>;
}

export function fakeBackend(data: studio.ReportFacts | (() => Promise<studio.ReportFacts>), overrides: Partial<ReportsBackend> = {}): FakeBackend {
  const backend: FakeBackend = {
    prefs: null,
    saved: [],
    platform: "macos",
    today: () => TODAY,
    locale: () => "en",
    facts: vi.fn(async () => (typeof data === "function" ? data() : structuredClone(data))),
    preferences: vi.fn(async () => backend.prefs),
    savePreferences: vi.fn(async (preferences: ReportPreferences) => { backend.prefs = preferences; }),
    listReports: vi.fn(async () => []),
    saveReport: vi.fn(async () => { throw new Error("not used"); }),
    deleteReport: vi.fn(async () => undefined),
    listSnapshots: vi.fn(async () => []),
    snapshot: vi.fn(async () => { throw new Error("not used"); }),
    createSnapshot: vi.fn(async () => { throw new Error("not used"); }),
    deleteSnapshot: vi.fn(async () => undefined),
    listExports: vi.fn(async () => []),
    recordExport: vi.fn(async () => undefined),
    saveFile: vi.fn(async (filename: string, bytes: Uint8Array, mime: string) => { backend.saved.push({ filename, mime, size: bytes.byteLength }); return true; }),
    signal: vi.fn(),
    features: vi.fn(async () => ["budgets", "accounts", "balances"]),
    ...overrides,
  };
  return backend;
}
