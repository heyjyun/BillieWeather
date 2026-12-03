// Whole-plan budget drafts (spec §9.4/§9.5/§11): the client contract of Finance::BudgetDrafts
// (app/services/finance/budget_drafts.rb) and its JSON endpoints under /app/budget_drafts.
//
// The server is authoritative for validation, the impact preview, expiry, idempotency and the
// user/book/environment binding of a proposal. This file only (1) carries the plan, (2) recalculates the
// draft's dependent totals instantly while the person edits (with the shared finance-core budget engine,
// never a calculation of its own), and (3) talks to the website endpoints. It is deliberately a
// website-ledger backend: desktop apps keep their own SQLite ledger and do not get one (no cloud writes
// from a local-ledger client), so PlanWithBillie shows the draft workspace only when a backend is given.
import { categoryBudgetSummary, percentagePlan, zeroBasedSummary } from "../../../../packages/finance-core/src/budget/engine";

export const DRAFT_METHODS = ["simple", "category", "envelope", "percentage", "zero_based", "goal", "revenue_expense", "hybrid"] as const;
export type DraftMethod = (typeof DRAFT_METHODS)[number];
export type LineKind = "spending" | "savings" | "debt";
export type SourceKind = "verified" | "historical" | "user" | "estimate" | "unknown";

export interface DraftLine {
  label: string;
  amount?: string;
  percent?: string;
  kind?: LineKind;
  category?: string;
  source?: { kind: SourceKind; provider?: string; retrieved_at?: string; currency?: string; note?: string };
}

export interface DraftPlan {
  name?: string;
  purpose?: string;
  method: DraftMethod;
  period: "month" | "year";
  currency?: string;
  scope?: string;
  amount?: string;
  alert_percent?: string;
  lines: DraftLine[];
  goal?: { target_amount?: string; target_date?: string; frequency?: "weekly" | "monthly"; contributed?: string };
  forecast?: Record<string, string>;
  funding?: { income_stability?: "stable" | "irregular" | "unknown"; expected_income?: string; confirmed_funds?: string };
  assumptions?: string[];
}

export interface FieldIssue { field: string; code: string; [extra: string]: unknown }

export interface DraftResponse {
  ok: boolean;
  code?: string;
  errors?: FieldIssue[];
  warnings?: FieldIssue[];
  plan?: DraftPlan;
  preview?: Record<string, any>;
  token?: string;
  expires_at?: string;
  activatable?: boolean;
  replayed?: boolean;
  undo_token?: string;
  budget?: { id: number; name: string | null; status: string; method: DraftMethod; period: string; amount: string; version: string };
}

export interface SavedDraft { id: number; name: string | null; method: DraftMethod; period: string; amount: string; currency: string; version: string }

export interface BudgetDraftBackend {
  list(): Promise<SavedDraft[]>;
  load(id: number): Promise<DraftResponse>;
  propose(plan: DraftPlan): Promise<DraftResponse>;
  revise(token: string, plan: DraftPlan): Promise<DraftResponse>;
  /** `confirmed` must come from a real user action (checkbox tick + click); never pass a constant. */
  confirm(input: { token: string; plan: DraftPlan; idempotencyKey: string; confirmed: boolean; activate: boolean }): Promise<DraftResponse>;
  reject(token: string): Promise<DraftResponse>;
  activate(id: number, expectedVersion: string, confirmed: boolean): Promise<DraftResponse>;
  discard(id: number, expectedVersion: string): Promise<DraftResponse>;
  undo(undoToken: string): Promise<DraftResponse>;
}

export const emptyPlan = (): DraftPlan => ({ method: "category", period: "month", amount: "", lines: [] });

const AMOUNT = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;
/** Major-unit decimal text → integer minor units, or null when it is not a valid amount (same format the server accepts). */
export function toMinor(text: string | undefined): number | null {
  const value = (text ?? "").trim();
  if (!AMOUNT.test(value)) return null;
  const [whole, fraction = ""] = value.replace(/,/g, "").split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
export const fromMinor = (minor: number): string => `${minor < 0 ? "-" : ""}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, "0")}`;

export interface LocalTotals { plannedMinor: number; unallocatedMinor: number | null; savingsMinor: number; invalidLines: number; overAllocated: boolean; percentOver: boolean }

/** Dependent totals of a draft, recalculated on every keystroke (spec §9.4). Unknown or invalid line
 * amounts are counted, not guessed. The server preview stays the authority. */
export function localTotals(plan: DraftPlan): LocalTotals {
  const base = toMinor(plan.amount);
  let invalidLines = 0;
  if (plan.method === "percentage") {
    const rows = plan.lines.flatMap((line) => {
      const percent = Number(line.percent);
      if (!line.percent || !Number.isFinite(percent) || percent <= 0) { invalidLines++; return []; }
      return [{ label: line.label, percent, savings: line.kind === "savings" }];
    });
    const summary = percentagePlan(base ?? 0, rows);
    const savingsMinor = summary.allocations.filter((_, i) => rows[i].savings).reduce((t, a) => t + a.plannedMinor, 0);
    return { plannedMinor: base === null ? 0 : (base - summary.unallocatedMinor), unallocatedMinor: base === null ? null : summary.unallocatedMinor, savingsMinor, invalidLines, overAllocated: !summary.isValid, percentOver: !summary.isValid };
  }
  const rows = plan.lines.flatMap((line) => {
    const minor = toMinor(line.amount);
    if (minor === null) { invalidLines++; return []; }
    return [{ label: line.label, amountMinor: minor, kind: (line.kind ?? "spending") as LineKind }];
  });
  if (plan.method === "zero_based") {
    const summary = zeroBasedSummary(base ?? 0, rows);
    return { plannedMinor: summary.allocatedMinor, unallocatedMinor: base === null ? null : summary.unallocatedMinor, savingsMinor: summary.byKindMinor.savings, invalidLines, overAllocated: base !== null && summary.unallocatedMinor < 0, percentOver: false };
  }
  const summary = categoryBudgetSummary(rows.map((r) => ({ label: r.label, plannedMinor: r.amountMinor, actualMinor: 0, kind: r.kind })));
  const savingsMinor = rows.filter((r) => r.kind === "savings").reduce((t, r) => t + r.amountMinor, 0);
  return { plannedMinor: summary.totalPlannedMinor, unallocatedMinor: base === null ? null : base - summary.totalPlannedMinor, savingsMinor, invalidLines, overAllocated: base !== null && summary.totalPlannedMinor > base, percentOver: false };
}

/** A fresh idempotency key per confirmation attempt; reused verbatim when the same attempt is retried. */
export const newIdempotencyKey = (): string =>
  `draft-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;

export interface BudgetDraftEndpoints { base: string } // e.g. "/app/budget_drafts"

const csrf = () => (typeof document === "undefined" ? "" : document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "");

/** The website backend: CSRF-protected same-origin JSON calls. Refusals (4xx with a JSON body) resolve
 * with `ok: false` and the server's code so the UI can explain them; only network failures throw. */
export function httpBudgetDraftBackend({ base }: BudgetDraftEndpoints, fetchImpl: typeof fetch = (...args) => fetch(...args)): BudgetDraftBackend {
  async function call(path: string, method: string, body?: unknown): Promise<any> {
    const response = await fetchImpl(`${base}${path}`, {
      method, credentials: "same-origin",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json", "X-CSRF-Token": csrf() }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try { return await response.json(); } catch { return { ok: false, code: response.ok ? "invalid_response" : "failed" }; }
  }
  return {
    list: async () => ((await call("", "GET")).drafts ?? []) as SavedDraft[],
    load: (id) => call(`/${id}`, "GET"),
    propose: (plan) => call("/proposal", "POST", { plan }),
    revise: (token, plan) => call("/revise", "POST", { token, plan }),
    confirm: ({ token, plan, idempotencyKey, confirmed, activate }) =>
      call("/confirm", "POST", { token, plan, idempotency_key: idempotencyKey, confirmed, activate }),
    reject: (token) => call("/reject", "POST", { token }),
    activate: (id, expectedVersion, confirmed) => call(`/${id}/activate`, "POST", { expected_version: expectedVersion, confirmed }),
    discard: (id, expectedVersion) => call(`/${id}`, "DELETE", { expected_version: expectedVersion }),
    undo: (undoToken) => call("/undo", "POST", { undo_token: undoToken }),
  };
}
