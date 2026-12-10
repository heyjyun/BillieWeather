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
import type { DimensionKind } from "./ledger";
import { randomId } from "./ids";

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
      original_amount:value.original_amount,rate:value.rate,rate_from:value.rate_from,rate_source:value.rate_source};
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
      const lifecycle = webLifecycle(row as unknown as Record<string, unknown>);
      transactions.push({ remoteId: row.id, remoteStatementId: row.statement_id, bookedOn: row.booked_on, description: row.description,
        amountCents: decimalToCents(row.amount), category: row.category, taxReview: row.tax_review, excluded: row.excluded,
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

/** `skipped`: website rows (or renames) not applied because they break a rule of this device's tables (a
 * tag name over 40 characters, a name another row keeps); present only when non-zero. Nothing is truncated. */
export interface DimensionKindSyncResult { added: number; updated: number; removed: number; skipped?: number }
export type DimensionSyncResult = Record<DimensionKind, DimensionKindSyncResult>;

const DIMENSION_TABLE: Record<DimensionKind, string> = { merchant: "merchants", project: "projects", tag: "tags" };
// The local CHECK limits (migration 0007). Rails allows 60 for tags too; aligning SQLite needs a migration.
const DIMENSION_NAME_LIMIT: Record<DimensionKind, number> = { merchant: 60, project: 60, tag: 40 };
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

/**
 * Merges one kind's download into the device's table: a row already matched (by `remote_id`) or not yet
 * matched but sharing a name (any letter case) is updated in place and gets `remote_id`; a row from the
 * website this device has never seen is created; a row this device had already matched that is now
 * absent from the full download was deleted on the website, so it is removed here too (tombstone by
 * absence — the same rule `applyWebData` already uses for statements and transactions). A row this
 * device created and has never matched to anything on the website (`remote_id` still NULL) is never
 * touched or removed just because the website does not have it: same as a statement imported locally.
 * Website edits always win on a matched row (there is no local "locally_modified" flag for dimensions,
 * same as categories, whose structural fields the website's download already overwrites unconditionally
 * — categoryImportStatements above). A rename that would collide with another of this device's rows is
 * skipped (the row still gets linked by `remote_id`); the next sync tries again once the clash is gone.
 * Removals run before renames and inserts (a delete-and-recreate under the same name frees the name
 * first), and swapped names go through a temporary name. A row whose name breaks a local rule (a tag
 * over 40 characters) is skipped and counted in `skipped` rather than failing the whole download.
 * Returns the statements to run (inside the caller's one transaction). The remote id → local id map
 * per-transaction dimension assignment needs is read back by `applyWebDimensions` once the statements
 * have run (a freshly inserted row's id is not known until then).
 */
function dimensionMergeStatements(kind: DimensionKind, local: readonly LocalDimensionRow[], rows: readonly WebDimensionRecord[], stamp: string): { statements: SqlStatement[]; result: DimensionKindSyncResult } {
  const table = DIMENSION_TABLE[kind];
  const key = (name: string) => name.toLowerCase();
  // SQLite's length() counts characters, not UTF-16 code units.
  const fits = (name: string) => [...name].length <= DIMENSION_NAME_LIMIT[kind];
  const byRemote = new Map(local.filter((row) => row.remote_id !== null).map((row) => [Number(row.remote_id), row]));
  const byName = new Map(local.filter((row) => row.remote_id === null).map((row) => [key(row.name), row]));
  const seen = new Set<number>();
  const claimed = new Set<number>();
  const updates: Array<{ existing: LocalDimensionRow; row: WebDimensionRecord }> = [];
  const candidates: WebDimensionRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    seen.add(row.remoteId);
    let existing = byRemote.get(row.remoteId);
    if (!existing) {
      const sameName = byName.get(key(row.name));
      if (sameName && !claimed.has(sameName.id)) existing = sameName;
    }
    if (existing) {
      claimed.add(existing.id);
      updates.push({ existing, row });
    } else if (fits(row.name)) {
      candidates.push(row);
    } else {
      skipped += 1; // a name this device's schema cannot hold (tags: 40 characters here, 60 on the website)
    }
  }
  const removedRows = [...byRemote].filter(([remoteId]) => !seen.has(remoteId)).map(([, row]) => row);
  const removedIds = new Set(removedRows.map((row) => row.id));

  // The name every surviving row ends up with. A rename is kept only if no other row ends up with the
  // same name (any letter case); a reverted rename keeps its old name, which can in turn clash with
  // another rename, so this repeats until nothing changes (each pass reverts at least one rename).
  const finalName = new Map<number, string>(local.filter((row) => !removedIds.has(row.id)).map((row) => [row.id, row.name]));
  const renamed = new Set<number>();
  for (const { existing, row } of updates) {
    if (row.name === existing.name) continue;
    if (!fits(row.name)) { skipped += 1; continue; }
    finalName.set(existing.id, row.name);
    renamed.add(existing.id);
  }
  const original = new Map(local.map((row) => [row.id, row.name]));
  for (let reverted = true; reverted;) {
    reverted = false;
    const holders = new Map<string, number[]>();
    for (const [id, name] of finalName) holders.set(key(name), [...(holders.get(key(name)) ?? []), id]);
    for (const ids of holders.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        if (!renamed.delete(id)) continue;
        finalName.set(id, original.get(id)!);
        skipped += 1; // still linked by remote_id; the next sync tries the rename again
        reverted = true;
      }
    }
  }
  const taken = new Set([...finalName.values()].map(key));
  const inserts = candidates.filter((row) => {
    if (taken.has(key(row.name))) { skipped += 1; return false; }
    taken.add(key(row.name));
    return true;
  });

  const statements: SqlStatement[] = [];
  // Removals first: a dimension deleted and recreated on the website with the same name must free its
  // name (UNIQUE COLLATE NOCASE) before the new row is inserted.
  for (const row of removedRows) {
    if (kind === "tag") statements.push({ sql: "DELETE FROM transaction_tags WHERE tag_id = $1", params: [row.id] });
    else statements.push({ sql: `UPDATE transactions SET ${kind}_id = NULL, updated_at = $1 WHERE ${kind}_id = $2`, params: [stamp, row.id] });
    if (kind === "project") statements.push({ sql: "DELETE FROM budgets WHERE project_id = $1", params: [row.id] });
    statements.push({ sql: `DELETE FROM ${table} WHERE id = $1`, params: [row.id] });
  }
  // Two-phase rename: a row taking a name another row still holds (A <-> B swap, rename chains) first
  // moves to a temporary name of its own, so no intermediate state violates UNIQUE.
  const currentHolder = new Map(local.filter((row) => !removedIds.has(row.id)).map((row) => [key(row.name), row.id]));
  for (const id of renamed) {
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
  return { statements, result: { added: inserts.length, updated, removed: removedRows.length, ...(skipped > 0 ? { skipped } : {}) } };
}

/** Merges a `fetchWebDimensions` download into the device's merchants/projects/tags tables, one database transaction for all three. */
export async function applyWebDimensions(store: FinanceStore, data: WebDimensionsData): Promise<{ result: DimensionSyncResult; localIdFor: Record<DimensionKind, Map<number, number>> }> {
  const sql = store.sql;
  const stamp = new Date().toISOString();
  const statements: SqlStatement[] = [];
  const result = {} as DimensionSyncResult;
  for (const kind of ["merchant", "project", "tag"] as const) {
    if (data.unsupported) { result[kind] = {added:0, updated:0, removed:0}; continue; }
    const local = await sql.select<LocalDimensionRow>(`SELECT id, name, note, archived_at, remote_id FROM ${DIMENSION_TABLE[kind]}`);
    const merged = dimensionMergeStatements(kind, local, data[DIMENSION_WIRE_KEY[kind]], stamp);
    statements.push(...merged.statements);
    result[kind] = merged.result;
  }
  if (statements.length > 0) await sql.transaction(statements);
  const localIdFor = {} as Record<DimensionKind, Map<number, number>>;
  for (const kind of ["merchant", "project", "tag"] as const) {
    const rows = await sql.select<{ id: number; remote_id: number }>(`SELECT id, remote_id FROM ${DIMENSION_TABLE[kind]} WHERE remote_id IS NOT NULL`);
    localIdFor[kind] = new Map(rows.map((row) => [Number(row.remote_id), Number(row.id)]));
  }
  return { result, localIdFor };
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
 * the person has since edited locally (`locally_modified`) keeps what they set; there is no local
 * database row for a website transaction `applyWebData` has not copied down yet (it must run first).
 */
export async function applyWebTransactionDimensions(store: FinanceStore, rows: readonly WebTransactionDimensions[], localIdFor: Record<DimensionKind, Map<number, number>>): Promise<number> {
  if (rows.length === 0) return 0;
  const sql = store.sql;
  const local = await sql.select<{ id: number; remote_id: number; merchant_id: number | null; project_id: number | null; locally_modified: number }>(
    "SELECT id, remote_id, merchant_id, project_id, locally_modified FROM transactions WHERE remote_id IS NOT NULL",
  );
  const byRemote = new Map(local.map((row) => [Number(row.remote_id), row]));
  const stamp = new Date().toISOString();
  const statements: SqlStatement[] = [];
  let changed = 0;
  for (const row of rows) {
    const existing = byRemote.get(row.remoteId);
    if (!existing || Number(existing.locally_modified) === 1) continue; // not downloaded yet, or the person's own edit wins
    const merchantId = row.merchantRemoteId === null ? null : localIdFor.merchant.get(row.merchantRemoteId) ?? null;
    const projectId = row.projectRemoteId === null ? null : localIdFor.project.get(row.projectRemoteId) ?? null;
    const tagIds = [...new Set(row.tagRemoteIds.flatMap((remoteId) => { const id = localIdFor.tag.get(remoteId); return id === undefined ? [] : [id]; }))].sort((a, b) => a - b);
    const existingTagIds = (await sql.select<{ tag_id: number }>("SELECT tag_id FROM transaction_tags WHERE transaction_id = $1 ORDER BY tag_id", [existing.id])).map((r) => Number(r.tag_id));
    const sameTags = existingTagIds.length === tagIds.length && existingTagIds.every((id, index) => id === tagIds[index]);
    if (existing.merchant_id === merchantId && existing.project_id === projectId && sameTags) continue;
    statements.push({ sql: "UPDATE transactions SET merchant_id = $1, project_id = $2, updated_at = $3 WHERE id = $4", params: [merchantId, projectId, stamp, existing.id] });
    if (!sameTags) {
      statements.push({ sql: "DELETE FROM transaction_tags WHERE transaction_id = $1", params: [existing.id] });
      for (const tagId of tagIds) statements.push({ sql: "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES ($1, $2)", params: [existing.id, tagId] });
    }
    changed += 1;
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
    const result = await store.applyWebData(data);
    const dimensions = await dimensionsRequest;
    const { result: dimensionResult, localIdFor } = await applyWebDimensions(store, dimensions);
    if (dimensions.tagRuleBook) await cacheTagRuleBook(store, dimensions.tagRuleBook);
    // Transaction-level merchant/project/tag assignments reference transactions that must already be
    // applied (applyWebData, just above) and dimensions that must already have a local id (applyWebDimensions,
    // just above) — this pass always runs last.
    if (!dimensions.unsupported) await applyWebTransactionDimensions(store, await fetchWebTransactionDimensions(token), localIdFor);
    // A download that refused rows (PWA-201) is not recorded as this server version: the next automatic sync, at
    // its usual cadence, downloads again rather than answering upToDate, so a build that knows the status adds
    // those rows without waiting for the website data to change.
    await store.markWebChecked(data.version, { forgetVersion: result.refused > 0 });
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
  last_success: string | null;
  archive_version?: string;
  archive?: Array<{snapshot: import("@billie/finance-core").FxSnapshot; synchronized_at: string}>;
}>("/fx?archive=1" + (known ? "&known=" + encodeURIComponent(known) : ""), token);
