// Downloads (read-only) the person's financial data from their BillieWeather web account so
// it can be copied into this device's database. Only GET requests and never a request body;
// nothing on this device is uploaded (enforced by test/privacy.test.ts).
import { expandKnowledge, type KnowledgeSnapshot } from "./knowledge";
import type { Category, Currency, MerchantRule } from "@billie/shared-types";
import { decimalToCents, type FxTransactionQuote } from "@billie/finance-core";
import { API_ORIGIN, AccountError } from "./account";
import type { FinanceStore, WebCategory, WebData, WebLifecycle, WebSyncResult } from "./store";

const FINANCE = `${API_ORIGIN}/api/client/v1/finance`;

// `missing`: the value for a 404 (an endpoint this server does not offer); without it a 404 is "unknown".
async function get<T>(path: string, token: string, options: { missing?: () => T; signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${FINANCE}${path}`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
      cache: "no-store",
      signal: options.signal,
    });
  } catch {
    throw new AccountError("offline");
  }
  if (response.status === 404 && options.missing) return options.missing();
  if (response.status === 401) throw new AccountError("unauthorized");
  if (response.status === 429) throw new AccountError("rate_limited");
  if (!response.ok) throw new AccountError("unknown");
  return (await response.json()) as T;
}

// Receivables Risk Analysis (read-only, docs/architecture/receivables-risk.md), checked by
// src/components/receivables/api.ts. null when this server has the feature off (404).
export const fetchReceivablesData = (token: string, signal?: AbortSignal): Promise<unknown> =>
  get<unknown>("/receivables", token, { missing: () => null, signal });

// Multi-currency lifecycle of a downloaded row (docs/architecture/multi-currency-ledger.md §3), from servers since
// 2026-12. Decimals stay exact strings (never cents); a value this build does not know is dropped, not guessed.
const DECIMAL = /^[+-]?\d{1,30}(?:\.\d{1,30})?$/;
const text = (value: unknown, valid: (v: string) => boolean) => typeof value === "string" && valid(value) ? value : null;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
export function webLifecycle(row: Record<string, unknown>): WebLifecycle | undefined {
  if (!("bank_posting_status" in row) && !("settlement_status" in row)) return undefined;
  const code = (v: string) => /^[A-Z]{3}$/.test(v);
  const settledAmount = text(row.settled_amount, (v) => DECIMAL.test(v));
  const settledCurrency = text(row.settled_currency, code);
  return {
    originalAmount: text(row.original_amount, (v) => DECIMAL.test(v)), originalCurrency: text(row.original_currency, code),
    bankPostingStatus: oneOf(row.bank_posting_status, ["pending", "posted", "cancelled", "reversed"] as const, "posted"),
    settlementStatus: oneOf(row.settlement_status, ["not_required", "unsettled", "partially_settled", "settled"] as const, "not_required"),
    reconciliationStatus: oneOf(row.reconciliation_status, ["unreconciled", "suggested", "reconciled"] as const, "unreconciled"),
    // An amount without its currency (or the reverse) cannot be placed in a subledger.
    settledAmount: settledAmount && settledCurrency ? settledAmount : null, settledCurrency: settledAmount && settledCurrency ? settledCurrency : null,
    settledOn: text(row.settled_on, (v) => /^\d{4}-\d\d-\d\d$/.test(v)),
  };
}

interface Summary { currency: Currency | null; version: string; statement_count: number; transaction_count: number }

export async function fetchWebData(token: string, knownSummary?: Summary, cached?: KnowledgeSnapshot | null): Promise<WebData & { version: string }> {
  const summary = knownSummary ?? await get<Summary>("", token);
  const cursor = cached?.digest ? `?knowledge_version=${cached.version}&knowledge_digest=${cached.digest}` : "";
  const [{ statements }, { rules, knowledge }, { categories, tree }] = await Promise.all([
    get<{ statements: Array<{ id: number; filename: string; currency: Currency; sha256: string; transaction_count: number; closing_balance: string | null; closing_balance_on: string | null; imported_at: string }> }>("/statements", token),
    get<{ knowledge?: unknown; rules: Array<{ merchant_key: string; income: boolean; category: MerchantRule["category"] }> }>(`/rules${cursor}`, token),
    // The person's categories: `tree` (every category, parents first) from servers since 2026-11, else the
    // flat `categories`; a server without them answers 404, which means none.
    get<{ categories: string[]; tree?: unknown }>("/categories", token).catch((error: unknown) => {
      if (error instanceof AccountError && error.code === "unknown") return { categories: [] as string[], tree: undefined };
      throw error;
    }),
  ]);
  const transactions: WebData["transactions"] = [];
  let afterId = 0;
  for (let page = 0; page < 500; page += 1) {
    const body = await get<{ transactions: Array<{ id: number; statement_id: number; booked_on: string; description: string; original_description?: string; kind?: string; source_currency?: string | null; settlement_fx?: FxTransactionQuote | null; confirmed_fx?: FxTransactionQuote | null; amount: string; category: Category; tax_review: boolean; excluded: boolean }>; next_after_id: number | null }>(`/transactions?after_id=${afterId}`, token);
    for (const row of body.transactions) {
      if (!Number.isSafeInteger(row.id) || row.id <= (transactions.at(-1)?.remoteId ?? 0)) throw new AccountError("unknown");
      transactions.push({ remoteId: row.id, remoteStatementId: row.statement_id, bookedOn: row.booked_on, description: row.description,
        amountCents: decimalToCents(row.amount), category: row.category, taxReview: row.tax_review, excluded: row.excluded,
        sourceCurrency: row.source_currency, fx: {settlement: row.settlement_fx, confirmed: row.confirmed_fx},
        kind: row.kind, originalDescription: row.original_description, lifecycle: webLifecycle(row as unknown as Record<string, unknown>) });
    }
    if (!body.next_after_id) break;
    // applyWebData removes absent copies. Never let a truncated or looping page sequence reach
    // it, because absence in a partial response is not evidence that a transaction was deleted.
    if (page === 499 || !Number.isSafeInteger(body.next_after_id) || body.next_after_id <= afterId || body.next_after_id !== body.transactions.at(-1)?.id) throw new AccountError("unknown");
    afterId = body.next_after_id;
  }
  return {
    version: summary.version,
    currency: summary.currency,
    knowledge: expandKnowledge(knowledge, cached),
    statements: statements.map((s) => ({ remoteId: s.id, filename: s.filename, currency: s.currency, sha256: s.sha256, transactionCount: s.transaction_count,
      closingBalanceCents: s.closing_balance === null ? null : decimalToCents(s.closing_balance), closingBalanceOn: s.closing_balance_on, importedAt: s.imported_at })),
    transactions,
    rules: rules.map((r) => ({ merchantKey: r.merchant_key, income: r.income, category: r.category })),
    categories: Array.isArray(categories) ? categories.filter((name): name is string => typeof name === "string") : [],
    ...(Array.isArray(tree) ? { tree: tree.flatMap((entry: unknown): WebCategory[] => {
      const item = entry as Record<string, unknown> | null;
      if (!item || typeof item.name !== "string") return [];
      return [{ name: item.name, parent: typeof item.parent === "string" ? item.parent : null, kind: typeof item.kind === "string" ? item.kind : undefined,
        key: typeof item.key === "string" ? item.key : null, sort_order: typeof item.sort_order === "number" ? item.sort_order : undefined, hidden: item.hidden === true }];
    }) } : {}),
  };
}

export type SyncOutcome =
  | { status: "disabled" }
  | { status: "upToDate" }
  | { status: "updated"; result: WebSyncResult };

/** Checks the website version; downloads and merges only when something changed. */
export async function syncFromWeb(store: FinanceStore, token: string, options: { force?: boolean } = {}): Promise<SyncOutcome> {
  const settings = await store.webSyncSettings();
  if (!settings.enabled) return { status: "disabled" };
  const summary = await get<Summary>("", token);
  if (!options.force && settings.version === summary.version) {
    await store.markWebChecked(null);
    return { status: "upToDate" };
  }
  const data = await fetchWebData(token, summary, await store.cachedKnowledge());
  const result = await store.applyWebData(data);
  await store.markWebChecked(data.version);
  return { status: "updated", result };
}


export interface FxPreferences {
  base_currency: string;
  fx_auto_refresh: boolean;
  fx_show_original: boolean;
  fx_show_change: boolean;
}

export const fetchFx = (token: string, known?: string | null) => get<{
  preferences: FxPreferences;
  snapshot: import("@billie/finance-core").FxSnapshot | null;
  synchronized_at: string | null;
  last_success: string | null;
  archive_version?: string;
  archive?: Array<{snapshot: import("@billie/finance-core").FxSnapshot; synchronized_at: string}>;
}>("/fx?archive=1" + (known ? "&known=" + encodeURIComponent(known) : ""), token);
