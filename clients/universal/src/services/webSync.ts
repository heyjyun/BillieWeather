// Downloads (read-only) the person's financial data from their BillieWeather web account so
// it can be copied into this device's database. Only GET requests and never a request body;
// nothing on this device is uploaded (enforced by test/privacy.test.ts).
import type { RuleBook } from "../categories/standingRulesModel";
import { cacheTagRuleBook } from "./localTagRules";
import { expandKnowledge, type KnowledgeSnapshot } from "./knowledge";
import type { Category, Currency, MerchantRule } from "@billie/shared-types";
import { decimalToCents, type FxTransactionQuote } from "@billie/finance-core";
import { API_ORIGIN, AccountError } from "./account";
import type { FinanceStore, SqlStatement, WebCategory, WebData, WebLifecycle, WebSyncResult } from "./store";
import { UUID } from "./financialTransfer";
import type { DimensionKind } from "./ledger";
import { randomId } from "./ids";
import { applyWebDownload, foldNotes, UNAPPLIED_CODES, type WebSyncIssue } from "./webSyncApply";

const FINANCE = `${API_ORIGIN}/api/client/v1/finance`;

type Reply = { status: number; ok: boolean; json: () => Promise<unknown> };

// During one syncFromWeb run, fetchWebData and fetchWebDimensions both read /categories, and
// fetchWebData and fetchWebTransactionDimensions both page through /transactions. Within a run (same
// token) each of those URLs is downloaded once and its JSON shared; nothing is kept after the run.
const SHARED_PATH = /^\/(?:categories|transactions\?after_id=\d+)$/;
let syncScope: { token: string; replies: Map<string, Promise<Reply>> } | null = null;

async function request(path: string, token: string, signal?: AbortSignal): Promise<Reply> {
  let response: Response;
  try {
    response = await fetch(`${FINANCE}${path}`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
      cache: "no-store",
      signal,
    });
  } catch {
    throw new AccountError("offline");
  }
  let parsed: Promise<unknown> | undefined;
  return { status: response.status, ok: response.ok, json: () => (parsed ??= response.json()) };
}

// `missing`: the value for a 404 (an endpoint this server does not offer); without it a 404 is "unknown".
async function get<T>(path: string, token: string, options: { missing?: () => T; signal?: AbortSignal } = {}): Promise<T> {
  const scope = syncScope;
  const shared = scope && scope.token === token && !options.signal && SHARED_PATH.test(path);
  let reply: Promise<Reply>;
  if (shared) {
    reply = scope.replies.get(path) ?? request(path, token);
    scope.replies.set(path, reply);
  } else {
    reply = request(path, token, options.signal);
  }
  const response = await reply;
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
// An absent status (an older server) takes the documented default. A status value this build does not know
// (a newer server, e.g. "voided") is not guessed: webLifecycle answers null and the row is refused for this
// download (PWA-201). Refusing the row, rather than failing the download, keeps the rest of the sync working;
// applyWebData counts it in WebSyncResult.refused, keeps a stored copy as it is (never deleted as absent) and
// adds nothing for it. syncFromWeb then does not record the server version as checked, so every later automatic
// sync downloads again (at the usual cadence) instead of answering upToDate; the row is added once a build that
// knows the value downloads it.
const DECIMAL = /^[+-]?\d{1,30}(?:\.\d{1,30})?$/;
const text = (value: unknown, valid: (v: string) => boolean) => typeof value === "string" && valid(value) ? value : null;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T | null =>
  value === undefined || value === null ? fallback : typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : null;
function allocationFacts(raw: unknown) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new AccountError("unknown");
  return raw.map(value => {
    if (!value || typeof value !== "object" || typeof value.settled_amount !== "string" || !DECIMAL.test(value.settled_amount) ||
        !/^[A-Z]{3}$/.test(value.settled_currency) || !/^\d{4}-\d\d-\d\d$/.test(value.settlement_date) ||
        (value.original_amount!=null && (typeof value.original_amount!=="string" || !DECIMAL.test(value.original_amount))) ||
        !["none","derived","disclosed"].includes(value.rate_source) || (value.rate_source==="none" ? value.rate!=null :
        (typeof value.rate!=="string" || !DECIMAL.test(value.rate) || !/^[A-Z]{3}$/.test(value.rate_from)))) throw new AccountError("unknown");
    return {settled_amount:value.settled_amount,settled_currency:value.settled_currency,settlement_date:value.settlement_date,
      original_amount:value.original_amount,rate:value.rate,rate_from:value.rate_from,rate_source:value.rate_source,
      ...(typeof value.source_uuid === "string" && UUID.test(value.source_uuid) ? { source_uuid: value.source_uuid } : {}),
      ...(Number.isSafeInteger(value.source_id) && value.source_id > 0 ? { source_id: value.source_id } : {}),
      ...(typeof value.settlement_uuid === "string" && UUID.test(value.settlement_uuid) ? { settlement_uuid: value.settlement_uuid } : {}),
      ...(Number.isSafeInteger(value.settlement_parts) && value.settlement_parts > 0 ? { settlement_parts: value.settlement_parts } : {}),
      ...(typeof value.fee_amount === "string" && DECIMAL.test(value.fee_amount) ? { fee_amount: value.fee_amount } : {}),
      ...(typeof value.bank_reference === "string" && value.bank_reference.length <= 120 ? { bank_reference: value.bank_reference } : {})};
  });
}
/** undefined: the server sent no lifecycle; null: it sent a status this build does not know (refuse the row). */
export function webLifecycle(row: Record<string, unknown>): WebLifecycle | undefined | null {
  if (!("bank_posting_status" in row) && !("settlement_status" in row)) return undefined;
  const bankPostingStatus = oneOf(row.bank_posting_status, ["pending", "posted", "cancelled", "reversed"] as const, "posted");
  const settlementStatus = oneOf(row.settlement_status, ["not_required", "unsettled", "partially_settled", "settled"] as const, "not_required");
  const reconciliationStatus = oneOf(row.reconciliation_status, ["unreconciled", "suggested", "reconciled"] as const, "unreconciled");
  if (bankPostingStatus === null || settlementStatus === null || reconciliationStatus === null) return null;
  const code = (v: string) => /^[A-Z]{3}$/.test(v);
  const settledAmount = text(row.settled_amount, (v) => DECIMAL.test(v));
  const settledCurrency = text(row.settled_currency, code);
  if (row.settled_into_id!=null && (typeof row.settled_into_id!=="number" || !Number.isSafeInteger(row.settled_into_id) || row.settled_into_id<=0)) throw new AccountError("unknown");
  return {
    ...(row.settled_into_id!==undefined ? {settledIntoRemoteId:row.settled_into_id as number|null} : {}),
    ...(row.settlement_allocations!==undefined ? {allocations:allocationFacts(row.settlement_allocations)} : {}),
    originalAmount: text(row.original_amount, (v) => DECIMAL.test(v)), originalCurrency: text(row.original_currency, code),
    bankPostingStatus, settlementStatus, reconciliationStatus,
    // An amount without its currency (or the reverse) cannot be placed in a subledger.
    settledAmount: settledAmount && settledCurrency ? settledAmount : null, settledCurrency: settledAmount && settledCurrency ? settledCurrency : null,
    settledOn: text(row.settled_on, (v) => /^\d{4}-\d\d-\d\d$/.test(v)),
  };
}

/** An amount this build cannot read becomes NaN: applyWebDownload reports that one row (`row_invalid`) and applies the others. */
const centsOrNaN = (amount: unknown): number => {
  try {
    return typeof amount === "string" ? decimalToCents(amount) : Number.NaN;
  } catch {
    return Number.NaN;
  }
};

interface Summary { currency: Currency | null; version: string; statement_count: number; transaction_count: number; statement_page_size?: number }

interface StatementWire {
  id: number;
  filename: string;
  currency: Currency;
  sha256: string;
  transaction_count: number;
  closing_balance: string | null;
  closing_balance_on: string | null;
  imported_at: string;
}

async function fetchStatements(token: string, summary: Summary): Promise<StatementWire[]> {
  if (!summary.statement_page_size) return (await get<{ statements: StatementWire[] }>("/statements", token)).statements;
  const statements: StatementWire[] = [];
  let afterId = 0;
  for (let page = 0; page < 500; page += 1) {
    const body = await get<{ statements: StatementWire[]; next_after_id: number | null }>(`/statements?after_id=${afterId}`, token);
    for (const statement of body.statements) {
      if (!Number.isSafeInteger(statement.id) || statement.id <= (statements.at(-1)?.id ?? 0)) throw new AccountError("unknown");
      statements.push(statement);
    }
    if (body.next_after_id === null) return statements;
    if (!Number.isSafeInteger(body.next_after_id) || body.next_after_id <= afterId || body.next_after_id !== body.statements.at(-1)?.id) {
      throw new AccountError("unknown");
    }
    afterId = body.next_after_id;
  }
  throw new AccountError("unknown");
}

export async function fetchWebData(token: string, knownSummary?: Summary, cached?: KnowledgeSnapshot | null): Promise<WebData & { version: string }> {
  const summary = knownSummary ?? await get<Summary>("", token);
  const cursor = cached?.digest ? `?knowledge_version=${cached.version}&knowledge_digest=${cached.digest}` : "";
  const [statements, { rules, knowledge }, { categories, tree }] = await Promise.all([
    fetchStatements(token, summary),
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
      const lifecycle = webLifecycle(row as unknown as Record<string, unknown>);
      transactions.push({ remoteId: row.id, remoteStatementId: row.statement_id, bookedOn: row.booked_on, description: row.description,
        amountCents: centsOrNaN(row.amount), category: row.category, taxReview: row.tax_review, excluded: row.excluded,
        sourceCurrency: row.source_currency, fx: {settlement: row.settlement_fx, confirmed: row.confirmed_fx},
        kind: row.kind, originalDescription: row.original_description, lifecycle: lifecycle ?? undefined, ...(lifecycle === null ? { refused: true as const } : {}) });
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
  | { status: "updated"; result: WebSyncResult; dimensions?: DimensionSyncResult };

// ---------------------------------------------------------------------------------- dimensions
// Merchants (商家), projects (项目) and tags: the other classification dimensions the Categories
// redesign added server-side (Finance::Merchant/Project/Tag, Finance::DimensionsController), read-only
// here like everything else in this file. The device's `merchants`/`projects`/`tags` tables already
// exist and are fully usable locally (services/ledger.ts's LedgerStore#dimensions and friends — see
// src/pages/Lists.tsx); migration 0021 added their `remote_id` column so a download can match rows by
// the website's own Finance::Merchant/Project/Tag id (never re-minting a new id for something that
// already has one — the same rule statements and transactions already follow, migrations 0002/0007).
//
// There is no dedicated route for them yet (config/routes.rb was claimed by another session while this
// was written): the server piggy-backs the lists on `GET …/categories`'s response (see
// app/controllers/client_api/v1/finance_controller.rb's `#categories`/`#dimension_wire`), and the
// per-transaction assignment (`merchant_id`/`project_id`/`tag_ids`) rides on `GET …/transactions`'s rows
// the same way `fetchWebData` reads other transaction fields. An older server, or one where the
// `/categories` endpoint is itself absent, answers without these fields; every list is then empty and
// nothing here changes anything (same "missing means none" rule `fetchWebData` already uses for
// `tree`).

export interface WebDimensionRecord {
  remoteId: number;
  name: string;
  note: string | null;
  archived: boolean;
}

export interface WebDimensionsData {
  unsupported?: boolean;
  tagRuleBook?: RuleBook;
  merchants: WebDimensionRecord[];
  projects: WebDimensionRecord[];
  tags: WebDimensionRecord[];
}

/** `skipped`: website rows (or renames) not applied because of a name another row of this device keeps (or a
 * name longer than the website itself allows); present only when non-zero. Each one is in the sync report. Nothing is truncated. */
export interface DimensionKindSyncResult { added: number; updated: number; removed: number; skipped?: number }
export type DimensionSyncResult = Record<DimensionKind, DimensionKindSyncResult>;

const DIMENSION_TABLE: Record<DimensionKind, string> = { merchant: "merchants", project: "projects", tag: "tags" };
// The local CHECK limits (migration 0007; tags since 0038), the same 60 characters as Finance::Merchant,
// Finance::Project and Finance::Tag (test/schemaConstraintParity.test.ts fails when they drift).
const DIMENSION_NAME_LIMIT: Record<DimensionKind, number> = { merchant: 60, project: 60, tag: 60 };
const DIMENSION_WIRE_KEY: Record<DimensionKind, "merchants" | "projects" | "tags"> = { merchant: "merchants", project: "projects", tag: "tags" };

function parseDimensionRows(value: unknown): WebDimensionRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): WebDimensionRecord[] => {
    const item = entry as Record<string, unknown> | null;
    if (!item || typeof item.id !== "number" || !Number.isSafeInteger(item.id) || item.id <= 0 || typeof item.name !== "string" || !item.name.trim()) throw new AccountError("unknown");
    return [{ remoteId: item.id, name: item.name, note: typeof item.note === "string" ? item.note : null, archived: item.archived === true }];
  });
}

/** Downloads the person's merchants, projects and tags (piggy-backed on `/categories`; see above). */
export async function fetchWebDimensions(token: string, signal?: AbortSignal): Promise<WebDimensionsData> {
  const body = await get<{ merchants?: unknown; projects?: unknown; tags?: unknown; tag_rule_book?: RuleBook }>("/categories", token, { missing: () => ({}), signal });
  const fields = [body.merchants, body.projects, body.tags];
  if (fields.every(value => value === undefined)) return { merchants: [], projects: [], tags: [], unsupported: true };
  if (!fields.every(Array.isArray)) throw new AccountError("unknown");
  return { ...(body.tag_rule_book ? {tagRuleBook: body.tag_rule_book} : {}), merchants: parseDimensionRows(body.merchants), projects: parseDimensionRows(body.projects), tags: parseDimensionRows(body.tags) };
}

type LocalDimensionRow = { id: number; name: string; note: string | null; archived_at: string | null; remote_id: number | null };

/** Rows of a dimension table that work done on this device still refers to (the table is aliased `d`). */
const DEVICE_USE: Record<DimensionKind, string> = {
  merchant: "EXISTS (SELECT 1 FROM transactions t WHERE t.merchant_id = d.id AND (t.remote_id IS NULL OR t.locally_modified = 1))",
  project: `EXISTS (SELECT 1 FROM transactions t WHERE t.project_id = d.id AND (t.remote_id IS NULL OR t.locally_modified = 1))
    OR EXISTS (SELECT 1 FROM budgets b WHERE b.project_id = d.id) OR EXISTS (SELECT 1 FROM tag_rules r WHERE r.project_id = d.id AND r.remote_id IS NULL)`,
  tag: `EXISTS (SELECT 1 FROM transaction_tags x JOIN transactions t ON t.id = x.transaction_id WHERE x.tag_id = d.id AND (t.remote_id IS NULL OR t.locally_modified = 1))
    OR EXISTS (SELECT 1 FROM account_tags a WHERE a.tag_id = d.id) OR EXISTS (SELECT 1 FROM tag_rules r WHERE r.tag_id = d.id AND r.remote_id IS NULL)`,
};

/**
 * Merges one kind's download into the device's table (docs/architecture/sync-contract.md, "Merchants,
 * projects and tags").
 *
 * Identity is the website's id. A row already matched by `remote_id` follows the website (name, note,
 * archived). A device row never matched that shares a name (any letter case) with a website row is adopted:
 * it gets that `remote_id`, once (two website rows cannot adopt the same device row). A website row this
 * device has never seen is created.
 *
 * A matched row that is absent from the full download was deleted on the website. Its assignments are
 * removed from website copies the person has not edited. If nothing on this device refers to it any more
 * it is deleted; if device work still uses it (`inUse`: a device entry, an edited copy, a budget, an
 * account, a device tag rule) it stays as a device row (`remote_id` cleared) and is reported as
 * `dimension_kept`. Device budgets are never deleted by a download (PWA-198, PWA-019). When the website
 * deleted a row and created another with the same name, the device row is linked to the new one instead.
 *
 * A row this device created and never matched is not touched because the website does not have it.
 * A website name that clashes with another row's name on this device is not applied (the row is still
 * linked by id) and is reported as `dimension_name_conflict`; a later sync applies it once the clash is
 * gone. Swapped names go through a temporary name. Nothing is truncated.
 * Returns the statements to run (inside the caller's one transaction).
 */
function dimensionMergeStatements(kind: DimensionKind, local: readonly LocalDimensionRow[], rows: readonly WebDimensionRecord[], stamp: string, inUse: ReadonlySet<number> = new Set()): { statements: SqlStatement[]; result: DimensionKindSyncResult; issues: WebSyncIssue[]; removedIds: number[] } {
  const table = DIMENSION_TABLE[kind];
  const key = (name: string) => name.toLowerCase();
  // SQLite's length() counts characters, not UTF-16 code units.
  const fits = (name: string) => [...name].length <= DIMENSION_NAME_LIMIT[kind];
  const byRemote = new Map(local.filter((row) => row.remote_id !== null).map((row) => [Number(row.remote_id), row]));
  const byName = new Map(local.filter((row) => row.remote_id === null).map((row) => [key(row.name), row]));
  const seen = new Set(rows.map((row) => row.remoteId));
  // Deleted on the website. One whose name a new website row carries is linked to that row instead.
  const absent = new Map([...byRemote].filter(([remoteId]) => !seen.has(remoteId)).map(([, row]) => [key(row.name), row]));
  const claimed = new Set<number>();
  const updates: Array<{ existing: LocalDimensionRow; row: WebDimensionRecord }> = [];
  const candidates: WebDimensionRecord[] = [];
  const issues: WebSyncIssue[] = [];
  const conflict = (row: WebDimensionRecord, localId: number | null) => issues.push({ code: "dimension_name_conflict", remoteId: row.remoteId, localId, detail: `${kind}: ${row.name}` });
  for (const row of rows) {
    let existing = byRemote.get(row.remoteId);
    if (!existing) {
      const sameName = byName.get(key(row.name)) ?? absent.get(key(row.name));
      if (sameName && !claimed.has(sameName.id)) existing = sameName;
    }
    if (existing) {
      claimed.add(existing.id);
      updates.push({ existing, row });
    } else if (fits(row.name)) {
      candidates.push(row);
    } else {
      issues.push({ code: "row_invalid", remoteId: row.remoteId, detail: `${kind}: name too long` }); // a name this device's schema cannot hold
    }
  }
  const removedRows = [...absent.values()].filter((row) => !claimed.has(row.id));
  // Only rows that really go free their name; a row kept for device work keeps it.
  const deletedIds = new Set(removedRows.filter((row) => !inUse.has(row.id)).map((row) => row.id));

  // The name every surviving row ends up with. A rename is kept only if no other row ends up with the
  // same name (any letter case); a reverted rename keeps its old name, which can in turn clash with
  // another rename, so this repeats until nothing changes (each pass reverts at least one rename).
  const finalName = new Map<number, string>(local.filter((row) => !deletedIds.has(row.id)).map((row) => [row.id, row.name]));
  const renamed = new Map<number, WebDimensionRecord>();
  for (const { existing, row } of updates) {
    if (row.name === existing.name) continue;
    if (!fits(row.name)) { issues.push({ code: "row_invalid", remoteId: row.remoteId, localId: existing.id, detail: `${kind}: name too long` }); continue; }
    finalName.set(existing.id, row.name);
    renamed.set(existing.id, row);
  }
  const original = new Map(local.map((row) => [row.id, row.name]));
  for (let reverted = true; reverted;) {
    reverted = false;
    const holders = new Map<string, number[]>();
    for (const [id, name] of finalName) holders.set(key(name), [...(holders.get(key(name)) ?? []), id]);
    for (const ids of holders.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        const row = renamed.get(id);
        if (!row) continue;
        renamed.delete(id);
        finalName.set(id, original.get(id)!);
        conflict(row, id); // still linked by remote_id; a later sync tries the rename again
        reverted = true;
      }
    }
  }
  const taken = new Set([...finalName.values()].map(key));
  const inserts = candidates.filter((row) => {
    if (taken.has(key(row.name))) { conflict(row, null); return false; }
    taken.add(key(row.name));
    return true;
  });

  const statements: SqlStatement[] = [];
  // Removals first: a deleted row must free its name (UNIQUE COLLATE NOCASE) before another row takes it.
  const untouched = "SELECT id FROM transactions WHERE remote_id IS NOT NULL AND locally_modified = 0";
  for (const row of removedRows) {
    if (kind === "tag") {
      statements.push({ sql: `DELETE FROM transaction_tags WHERE tag_id = $1 AND transaction_id IN (${untouched})`, params: [row.id] });
      // The website's own rules for this tag went with it (the rule book of this download no longer has them).
      statements.push({ sql: "DELETE FROM tag_rules WHERE tag_id = $1 AND remote_id IS NOT NULL", params: [row.id] });
    } else {
      statements.push({ sql: `UPDATE transactions SET ${kind}_id = NULL, updated_at = $1 WHERE ${kind}_id = $2 AND remote_id IS NOT NULL AND locally_modified = 0`, params: [stamp, row.id] });
    }
    statements.push({ sql: `UPDATE ${table} SET remote_id = NULL, updated_at = $1 WHERE id = $2`, params: [stamp, row.id] });
    // Decided again when the transaction runs: a row the person started using meanwhile stays.
    if (deletedIds.has(row.id)) statements.push({ sql: `DELETE FROM ${table} WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM ${table} d WHERE d.id = $1 AND (${DEVICE_USE[kind]}))`, params: [row.id] });
    else issues.push({ code: "dimension_kept", localId: row.id, remoteId: row.remote_id, detail: `${kind}: ${row.name}` });
  }
  // Two-phase rename: a row taking a name another row still holds (A <-> B swap, rename chains) first
  // moves to a temporary name of its own, so no intermediate state violates UNIQUE.
  const currentHolder = new Map(local.filter((row) => !deletedIds.has(row.id)).map((row) => [key(row.name), row.id]));
  for (const id of renamed.keys()) {
    const holder = currentHolder.get(key(finalName.get(id)!));
    if (holder !== undefined && holder !== id) statements.push({ sql: `UPDATE ${table} SET name = '~' || substr(uuid, 1, 39) WHERE id = $1`, params: [id] });
  }
  let updated = 0;
  for (const { existing, row } of updates) {
    const nextName = finalName.get(existing.id)!;
    const nextArchivedAt = row.archived ? existing.archived_at ?? stamp : null;
    const changed = nextName !== existing.name || (existing.note ?? null) !== row.note || (existing.archived_at !== null) !== row.archived || existing.remote_id !== row.remoteId;
    if (!changed) continue;
    statements.push({ sql: `UPDATE ${table} SET name = $1, note = $2, archived_at = $3, remote_id = $4, updated_at = $5 WHERE id = $6`, params: [nextName, row.note, nextArchivedAt, row.remoteId, stamp, existing.id] });
    updated += 1;
  }
  for (const row of inserts) {
    statements.push({ sql: `INSERT INTO ${table} (uuid, name, note, archived_at, remote_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)`, params: [randomId(), row.name, row.note, row.archived ? stamp : null, row.remoteId, stamp] });
  }
  const skipped = issues.filter((issue) => issue.code !== "dimension_kept").length;
  return { statements, issues, removedIds: [...deletedIds], result: { added: inserts.length, updated, removed: deletedIds.size, ...(skipped > 0 ? { skipped } : {}) } };
}

/** Merges a `fetchWebDimensions` download into the device's merchants/projects/tags tables, one database transaction for all three. */
export async function applyWebDimensions(store: FinanceStore, data: WebDimensionsData): Promise<{ result: DimensionSyncResult; localIdFor: Record<DimensionKind, Map<number, number>>; issues: WebSyncIssue[] }> {
  const sql = store.sql;
  const stamp = new Date().toISOString();
  const statements: SqlStatement[] = [];
  const result = {} as DimensionSyncResult;
  const issues: WebSyncIssue[] = [];
  for (const kind of ["merchant", "project", "tag"] as const) {
    if (data.unsupported) { result[kind] = {added:0, updated:0, removed:0}; continue; }
    const table = DIMENSION_TABLE[kind];
    const local = await sql.select<LocalDimensionRow>(`SELECT id, name, note, archived_at, remote_id FROM ${table}`);
    const inUse = new Set((await sql.select<{ id: number }>(`SELECT d.id FROM ${table} d WHERE d.remote_id IS NOT NULL AND (${DEVICE_USE[kind]})`)).map((row) => Number(row.id)));
    const merged = dimensionMergeStatements(kind, local, data[DIMENSION_WIRE_KEY[kind]], stamp, inUse);
    statements.push(...merged.statements);
    result[kind] = merged.result;
    issues.push(...merged.issues);
  }
  if (statements.length > 0) await sql.transaction(statements);
  const localIdFor = {} as Record<DimensionKind, Map<number, number>>;
  for (const kind of ["merchant", "project", "tag"] as const) {
    const rows = await sql.select<{ id: number; remote_id: number }>(`SELECT id, remote_id FROM ${DIMENSION_TABLE[kind]} WHERE remote_id IS NOT NULL`);
    localIdFor[kind] = new Map(rows.map((row) => [Number(row.remote_id), Number(row.id)]));
  }
  return { result, localIdFor, issues };
}

export interface WebTransactionDimensions { remoteId: number; merchantRemoteId: number | null; projectRemoteId: number | null; tagRemoteIds: number[] }

/**
 * Every live transaction's merchant/project/tag assignment, by the website's own ids (not names): a
 * second, narrower pass over `GET …/transactions` (same pagination contract as `fetchWebData`'s own
 * pass; the two stay independent because `WebData`'s transaction rows do not carry these fields).
 */
export async function fetchWebTransactionDimensions(token: string, signal?: AbortSignal): Promise<WebTransactionDimensions[]> {
  const out: WebTransactionDimensions[] = [];
  let afterId = 0;
  for (let page = 0; page < 500; page += 1) {
    const body = await get<{ transactions: Array<{ id: number; merchant_id?: number | null; project_id?: number | null; tag_ids?: number[] }>; next_after_id: number | null }>(`/transactions?after_id=${afterId}`, token, { signal });
    for (const row of body.transactions) {
      if (!Number.isSafeInteger(row.id) || row.id <= afterId) throw new AccountError("unknown");
      if (row.merchant_id === undefined && row.project_id === undefined && row.tag_ids === undefined) continue;
      if (!(row.merchant_id === null || Number.isSafeInteger(row.merchant_id)) ||
          !(row.project_id === null || Number.isSafeInteger(row.project_id)) ||
          !Array.isArray(row.tag_ids) || !row.tag_ids.every(id => Number.isSafeInteger(id) && id > 0)) throw new AccountError("unknown");
      out.push({
        remoteId: row.id,
        merchantRemoteId: typeof row.merchant_id === "number" ? row.merchant_id : null,
        projectRemoteId: typeof row.project_id === "number" ? row.project_id : null,
        tagRemoteIds: Array.isArray(row.tag_ids) ? row.tag_ids.filter((id): id is number => Number.isSafeInteger(id)) : [],
      });
    }
    if (!body.next_after_id) break;
    if (page === 499 || !Number.isSafeInteger(body.next_after_id) || body.next_after_id <= afterId || body.next_after_id !== body.transactions.at(-1)?.id) throw new AccountError("unknown");
    afterId = body.next_after_id;
  }
  return out;
}

/**
 * Applies a `fetchWebTransactionDimensions` download to the local copies of those same website
 * transactions (matched by `transactions.remote_id`, exactly like `applyWebData` matches them). A row
 * the person has edited locally (`locally_modified`) keeps what they set; the test is part of every
 * write, so an edit committed while this pass was reading is kept too (PWA-192). There is no local
 * database row for a website transaction `applyWebData` has not copied down yet (it must run first).
 * Reads are two queries whatever the number of rows; writes are one statement per chunk.
 */
export async function applyWebTransactionDimensions(store: FinanceStore, rows: readonly WebTransactionDimensions[], localIdFor: Record<DimensionKind, Map<number, number>>): Promise<number> {
  if (rows.length === 0) return 0;
  const sql = store.sql;
  const local = await sql.select<{ id: number; remote_id: number; merchant_id: number | null; project_id: number | null; locally_modified: number }>(
    "SELECT id, remote_id, merchant_id, project_id, locally_modified FROM transactions WHERE remote_id IS NOT NULL",
  );
  const byRemote = new Map(local.map((row) => [Number(row.remote_id), row]));
  const tagsOf = new Map<number, number[]>();
  for (const row of await sql.select<{ transaction_id: number; tag_id: number }>(
    "SELECT x.transaction_id, x.tag_id FROM transaction_tags x JOIN transactions t ON t.id = x.transaction_id WHERE t.remote_id IS NOT NULL ORDER BY x.transaction_id, x.tag_id",
  )) tagsOf.set(Number(row.transaction_id), [...(tagsOf.get(Number(row.transaction_id)) ?? []), Number(row.tag_id)]);
  const stamp = new Date().toISOString();
  const fields: Array<[number, number | null, number | null]> = [];
  const retag: Array<{ id: number; tagIds: number[] }> = [];
  let changed = 0;
  for (const row of rows) {
    const existing = byRemote.get(row.remoteId);
    if (!existing || Number(existing.locally_modified) === 1) continue; // not downloaded yet, or the person's own edit wins
    const merchantId = row.merchantRemoteId === null ? null : localIdFor.merchant.get(row.merchantRemoteId) ?? null;
    const projectId = row.projectRemoteId === null ? null : localIdFor.project.get(row.projectRemoteId) ?? null;
    const tagIds = [...new Set(row.tagRemoteIds.flatMap((remoteId) => { const id = localIdFor.tag.get(remoteId); return id === undefined ? [] : [id]; }))].sort((a, b) => a - b);
    const existingTagIds = tagsOf.get(Number(existing.id)) ?? [];
    const sameTags = existingTagIds.length === tagIds.length && existingTagIds.every((id, index) => id === tagIds[index]);
    const sameFields = existing.merchant_id === merchantId && existing.project_id === projectId;
    if (sameFields && sameTags) continue;
    if (!sameFields) fields.push([Number(existing.id), merchantId, projectId]);
    if (!sameTags) retag.push({ id: Number(existing.id), tagIds });
    changed += 1;
  }
  const statements: SqlStatement[] = [];
  const untouched = "SELECT id FROM transactions WHERE locally_modified = 0 AND remote_id IS NOT NULL";
  for (let start = 0; start < fields.length; start += 500) {
    const batch = fields.slice(start, start + 500);
    statements.push({ sql: `WITH incoming(id, merchant_id, project_id) AS (VALUES ${batch.map(() => "(?,?,?)").join(",")})
        UPDATE transactions SET merchant_id = i.merchant_id, project_id = i.project_id, updated_at = ?
        FROM incoming i WHERE transactions.id = i.id AND transactions.locally_modified = 0 AND transactions.remote_id IS NOT NULL`, params: [...batch.flat(), stamp] });
  }
  for (let start = 0; start < retag.length; start += 2000) {
    const batch = retag.slice(start, start + 2000);
    const pairs = batch.flatMap((row) => row.tagIds.map((tagId) => [row.id, tagId]));
    // Both statements test `locally_modified` themselves; they run in one transaction, so they agree.
    statements.push({ sql: `DELETE FROM transaction_tags WHERE transaction_id IN (SELECT value FROM json_each(?)) AND transaction_id IN (${untouched})`, params: [JSON.stringify(batch.map((row) => row.id))] });
    if (pairs.length > 0) statements.push({ sql: `INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE json_extract(value, '$[0]') IN (${untouched})`, params: [JSON.stringify(pairs)] });
  }
  if (statements.length > 0) await sql.transaction(statements);
  return changed;
}

/** Checks the website version; downloads and merges only when something changed. */
export async function syncFromWeb(store: FinanceStore, token: string, options: { force?: boolean } = {}): Promise<SyncOutcome> {
  const settings = await store.webSyncSettings();
  if (!settings.enabled) return { status: "disabled" };
  const summary = await get<Summary>("", token);
  if (!options.force && settings.version === summary.version) {
    await store.markWebChecked(null);
    return { status: "upToDate" };
  }
  const scope = { token, replies: new Map<string, Promise<Reply>>() };
  syncScope = scope;
  try {
    // /categories and the /transactions pages are downloaded once and shared by the three readers
    // (see SHARED_PATH); the dimensions request starts alongside the data download. Applying keeps its
    // order: data, then dimensions, then transaction dimensions.
    const dimensionsRequest = fetchWebDimensions(token);
    dimensionsRequest.catch(() => undefined);
    const data = await fetchWebData(token, summary, await store.cachedKnowledge());
    const result = await applyWebDownload(store, data);
    const dimensions = await dimensionsRequest;
    const { result: dimensionResult, localIdFor, issues } = await applyWebDimensions(store, dimensions);
    if (dimensions.tagRuleBook) await cacheTagRuleBook(store, dimensions.tagRuleBook);
    // Transaction-level merchant/project/tag assignments reference transactions that must already be
    // applied (applyWebDownload, just above) and dimensions that must already have a local id (applyWebDimensions,
    // just above) — this pass always runs last.
    if (!dimensions.unsupported) await applyWebTransactionDimensions(store, await fetchWebTransactionDimensions(token), localIdFor);
    if (issues.length > 0) await foldNotes(store.sql, issues);
    // A download that could not apply every website row (a status this build does not know, PWA-201; a value this
    // database refuses) is not recorded as this server version: the next automatic sync, at its usual cadence,
    // downloads again rather than answering upToDate, so the rows arrive as soon as they can be stored. The rows
    // are listed in the sync report (FinanceStore.sql settings `web_sync_report`).
    // A website name this device could not apply because of a clash (dimension_name_conflict) is retried the same way, so
    // it arrives once the person resolves the clash, without waiting for the website to change.
    const unapplied = result.refused > 0 || issues.some((issue) => UNAPPLIED_CODES.has(issue.code) || issue.code === "dimension_name_conflict");
    await store.markWebChecked(data.version, { forgetVersion: unapplied });
    return { status: "updated", result, dimensions: dimensionResult };
  } finally {
    if (syncScope === scope) syncScope = null;
  }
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
  selection_revision?: number;
  selection_through?: number;
  last_success: string | null;
  archive_version?: string;
  archive?: import("./fxCache").FxArchiveRecord[];
}>("/fx?archive=1" + (known ? "&known=" + encodeURIComponent(known) : ""), token);

export const fetchFxSelections = (token: string, after: number) =>
  get<import("./fxCache").FxSelectionPage>("/fx?selection_after=" + after, token);

export const fetchFxHistory = (token: string, before: string) =>
  get<import("./fxCache").FxHistoryPage>("/fx?archive=1&before=" + encodeURIComponent(before), token);
