import { validateAvailableCredit, type CreditFacilityInput } from "./creditFacilities";
import { tagRuleRemovalSuppressions } from "./localTagRules";
import { protectLocalSettlement } from "./localSettlements";
import { initialBudgetPlan, type PlanningMethod } from "./budgetPlanning";
import { BUDGET_VIEWS, type BudgetView } from "../../../../packages/finance-core/src/budget/templates";
// Manual bookkeeping on the device's SQLite database (migration 0007): accounts, manual entries of
// every kind, transfers and refunds with their links, the trash, categories' tree, merchants,
// projects, tags, budgets, recurring entries, reports and the operation log.
//
// Rules (docs/architecture/finance-domain-spec.md):
// - Every write that must be atomic is ONE SQL statement (the Tauri SQL plugin pools connections):
//   a transfer's two legs and its link are one INSERT (trigger transactions_link_pair); a refund and
//   its link are one INSERT (trigger transactions_link_refund).
// - Amounts are signed integer cents from the account's point of view.
// - Deleting is a soft delete into the trash; every change writes an audit event with undo data.
// - Placeholders are `?` (positional in both sql.js and sqlx), never out-of-order `$n`.
import {
  toStorageCents, currencyExponent, accountKey, accountClass, adjustmentFor, isIsoDate, localToday, budgetStatus, categoryKindFor, entryProblems, isAccountType, isDisplayType, splitType, displayType, type AccountSubtype, type DisplayType, isLiability, isTransactionKind, netWorth, nextOccurrence,
  occurrences, periodBounds, signedAmount, totals, transferKind, transferLegs, type AccountType, type BudgetPeriod, type BudgetStatus, type CategoryKind,
  type EntryProblem, type Frequency, type LedgerAccount, type LedgerEntry, type TransactionKind, FREQUENCIES,
  normalizeCategoryName, CategoryTree, flatDefaultCategories, rollUpGroup, rollUpName, SYSTEM_KEYS, UNCATEGORIZED, type CategoryKindName, type CategoryNode, type CategoryRow,
  convertFx, decimalToMinor, minorToDecimalString, centsToDecimalString, merchantKey,
} from "@billie/finance-core";
import { CURRENCIES } from "@billie/shared-types";
import { randomId } from "./ids";
import type { SqlDriver, SqlStatement } from "./store";

import { decimalToStorageCents, liveSql, nativeBalanceEntries, postedMovements, valueEntries, valueLocalPosition, type DenominatedEntry } from "./fxLedger";
import { FxCache } from "./fxCache";
import { evaluate as evaluateMatchCandidates, applyLearnedBoost, learnedEvidenceCount, rejectedTransactionIds, CONFIDENCE_FLOOR, type Evaluation as MatchEvaluation, type MatchCandidateInput, type MatchEvidenceEvent, type MatchKind, MATCH_WINDOW_DAYS } from "../recurring/matching";
// Global institution and crypto-asset registries (docs/architecture/accounts-redesign.md). Not yet
// re-exported from @billie/finance-core's barrel (packages/finance-core/src/index.ts is claimed by
// another session), so these reach the specific module directly — the same pattern already used by
// src/components/TransactionAmounts.tsx for ./amounts.
import { findInstitution } from "../../../../packages/finance-core/src/institutions";
import { findCryptoAsset } from "../../../../packages/finance-core/src/cryptoAssets";

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

export const UNASSIGNED_ACCOUNT_KEY = "__unassigned__";
export const MANUAL_CONTAINER_SHA = "manual-entries:v1";
export const NAME_MAX = 60;

export type LedgerErrorCode =
  | "not_found" | "invalid_name" | "name_taken" | "account_in_use" | "invalid_account_type" | "invalid_entry" | "refund_too_large" | "category_depth"
  | "category_cycle" | "invalid_budget" | "invalid_schedule" | "currency_unknown" | "not_in_trash";

export class LedgerError extends Error {
  constructor(public code: LedgerErrorCode, message: string, public problems: LedgerEntryProblem[] = []) {
    super(message);
    this.name = "LedgerError";
  }
}

export interface Account {
  id: number;
  uuid: string;
  name: string;
  type: AccountType;
  /** Refined type stored beside the base type (mortgage, term deposit, ...); null for plain base types. */
  subtype: AccountSubtype | null;
  /** What people see and choose: the subtype, or the base type. */
  displayType: DisplayType;
  accountClass: "asset" | "liability";
  currency: string;
  institution: string | null;
  last4: string | null;
  accountKey: string | null;
  openingBalanceCents: number;
  openingBalanceOn: string | null;
  balanceSnapshot?: boolean;
  openingBalanceSource: "user" | "statement" | "unknown";
  creditLimitCents: number | null;
  statementDay: number | null;
  dueDay: number | null;
  includeInNetWorth: boolean;
  note: string | null;
  sortOrder: number;
  archived: boolean;
  /** Opening balance plus every live entry (transfers and adjustments included). */
  balanceCents: number;
  entryCount: number;
  /** True for the account holding imported rows whose account was never known. */
  unassigned: boolean;
  /** Global registry id (packages/finance-core institutions.json), when the institution is a global one. */
  globalInstitutionId: string | null;
  /** A personal (per-device) institution row, when the institution is not in the global registry. */
  userInstitutionId: number | null;
  /** Account-organizational classification (spec §8/§9) — never the source of financial nature. */
  accountCategoryId: number | null;
  /** True until a person explicitly picks a category; flips to false the moment they do. */
  categoryAutoAssigned: boolean;
  /** Set only for account_type "investment"; presents the crypto-specific UI without a new account type. */
  cryptoKind: "exchange" | "self_custody" | "other" | null;
}

export interface AccountInput {
  name: string;
  /** A base type or a subtype; a subtype is stored as its base type plus account_subtype. */
  type: DisplayType;
  currency?: string;
  institution?: string | null;
  last4?: string | null;
  openingBalanceCents?: number | null;
  balanceSnapshot?: boolean;
  openingBalanceOn?: string | null;
  creditLimitCents?: number | null;
  statementDay?: number | null;
  dueDay?: number | null;
  includeInNetWorth?: boolean;
  note?: string | null;
  /** Cards drawing on this (credit) account: saved as payment instruments with their currency subledger, never as accounts. */
  cards?: Array<{ currency: string; label: string; last4?: string; settlesInto?: string; settlementMode?: "full" | "partial" }>;
  creditProfile?: Omit<CreditFacilityInput, "accountId" | "cards">;
  /** An existing global institution, chosen from InstitutionSelect's suggestions. Never set together with institutionPick. */
  globalInstitutionId?: string | null;
  /** Free text that did not match a global institution: creates or reuses a personal institution by this name. */
  institutionPick?: string | null;
  /** An explicit category pick (existing row); always stops auto-assignment, same as Finance::AccountCategoryAssignment. */
  accountCategoryId?: number | null;
  /** A category typed inline instead of picked; create-or-reuse by name (top-level), also stops auto-assignment. */
  newCategoryName?: string | null;
  /** Existing tags to set on the account (replaces the current set, like EntryInput's `tags`). */
  tagIds?: number[];
  /** A tag typed inline instead of picked; create-or-reuse by name, added to tagIds. */
  newTagName?: string | null;
  cryptoKind?: "exchange" | "self_custody" | "other" | null;
  /** Replaces every crypto holding on the account. Quantity/cost basis are decimal strings, never floats. */
  cryptoHoldings?: Array<{ cryptoAssetId: string; quantity: string; costBasis?: string | null }>;
}

export const BUILT_IN_CATEGORY_KEYS = ["liquid", "financial", "crypto", "liabilities", "other"] as const;
export type BuiltInCategoryKey = (typeof BUILT_IN_CATEGORY_KEYS)[number];

/** Deterministic category auto-assignment (spec §6, "BAIE S0": no AI call) — mirrors Finance::AccountCategoryAssignment. */
export function builtInCategoryKeyFor(baseType: AccountType, cryptoKind: string | null | undefined): BuiltInCategoryKey {
  if (cryptoKind) return "crypto";
  if (accountClass(baseType) === "liability") return "liabilities";
  if (baseType === "checking" || baseType === "savings" || baseType === "cash" || baseType === "payment_app") return "liquid";
  if (baseType === "investment" || baseType === "receivable") return "financial";
  return "other";
}

export interface UserInstitutionRow { id: number; uuid: string; name: string; accountCount: number }
/** A row in the two-level account category tree. `name` is null for a built-in row — the UI resolves its label from builtInKey. */
export interface AccountCategoryRow { id: number; uuid: string; name: string | null; builtInKey: BuiltInCategoryKey | null; parentId: number | null; sortOrder: number; accountCount: number; hidden: boolean }
export interface CryptoHoldingRow { id: number; cryptoAssetId: string; quantity: string; costBasis: string | null }

/**
 * `EntryProblem` (packages/finance-core) plus a client-local code for a cross-currency/fee-bearing
 * transfer with no explicit destination amount — not added to the shared `EntryProblem` union itself,
 * since that package is owned by another active session; this is purely local to this file's own
 * `validate()`/`createEntry()`.
 */
export type LedgerEntryProblem = EntryProblem | "destination_amount_required";

export interface EntryInput {
  kind: TransactionKind;
  /** The amount as typed: positive. For `adjustment`, the signed change (use `adjustBalance` for a target balance). */
  amountCents: number;
  occurredOn: string;
  time?: string | null;
  accountId: number;
  /** Destination account of a transfer / card payment. */
  toAccountId?: number | null;
  /**
   * The amount the destination account actually receives, when it differs from `amountCents` (a
   * cross-currency transfer, or a same-currency one with a fee taken out of the source leg). Required
   * whenever `accountId` and `toAccountId` have different currencies — see `validate()` — because
   * there is no exchange rate to fall back on here the way `transferLegs` assumes (same-currency,
   * equal-magnitude legs). Mirrors Finance::Ledger#transfer_amounts' `destination_amount` on the Rails
   * side; same field name as RecurringTemplate's own `destinationAmountCents`, so a recurring transfer
   * rule's template already carries exactly what this needs when it posts.
   */
  destinationAmountCents?: number | null;
  /** Taken out of the source leg (so the source leg is `-(amountCents)`, unaffected by the fee — the
   * fee only changes how much of that amount the destination receives, same as the Rails side). */
  feeCents?: number | null;
  category?: string | null;
  description?: string | null;
  note?: string | null;
  merchant?: string | null;
  project?: string | null;
  tags?: string[];
  /** The original expense a refund belongs to (required for kind = refund created by hand, optional otherwise). */
  refundOf?: number | null;
}

export interface EntryDetail {
  id: number;
  uuid: string;
  kind: TransactionKind;
  accountId: number;
  accountName: string;
  amountCents: number;
  occurredOn: string;
  time: string | null;
  category: string;
  description: string;
  originalDescription: string;
  note: string | null;
  merchant: string | null;
  project: string | null;
  tags: string[];
  origin: string;
  excluded: boolean;
  deletedAt: string | null;
  lockedFields: string[];
  categorySource: string;
  /** For a transfer / card payment: the other leg. */
  counterpart: { id: number; accountId: number; accountName: string; amountCents: number; feeCents?: number | null } | null;
  /** For a refund: the expense it refunds. */
  refundOf: { id: number; description: string; amountCents: number } | null;
  /** For an expense: refunds linked to it and what is still refundable. */
  refunds: Array<{ id: number; amountCents: number; occurredOn: string }>;
  refundableCents: number;
}

/** A category in the tree (finance-core categoryTree.ts): name, parent, key, kind, order, hidden, expanded, depth, children. */
export type { CategoryNode, CategoryRow } from "@billie/finance-core";

const toCategoryRow = (row: Row): CategoryRow => ({
  name: String(row.name), parent: str(row.parent), key: str(row.system_key), kind: (["income", "expense", "transfer"].includes(String(row.kind)) ? String(row.kind) : "expense") as CategoryKindName,
  sortOrder: Number(row.sort_order ?? 0), hidden: Number(row.hidden ?? 0) === 1, expanded: Number(row.expanded ?? 0) === 1,
});

/** The statements that seed the default taxonomy into a book without `category_seed` (all or nothing, once). */
export function defaultSeedStatements(): SqlStatement[] {
  const stamp = now();
  const keyName = new Map(flatDefaultCategories.map((category) => [category.key, category.name]));
  const unseeded = "NOT EXISTS (SELECT 1 FROM settings WHERE key = 'category_seed')";
  return [
    ...flatDefaultCategories.map((category) => ({
      sql: `INSERT INTO categories (name, parent, system_key, kind, sort_order, hidden, expanded, created_at, updated_at) SELECT ?, ?, ?, ?, ?, 0, 0, ?, ? WHERE ${unseeded} ON CONFLICT DO NOTHING`,
      params: [category.name, category.parentKey ? keyName.get(category.parentKey) ?? null : null, category.key, category.kind, category.sortOrder, stamp, stamp],
    })),
    { sql: "INSERT INTO settings (key, value) VALUES ('category_seed', 'defaults') ON CONFLICT (key) DO NOTHING" },
  ];
}

export interface Dimension {
  id: number;
  uuid: string;
  name: string;
  note: string | null;
  archived: boolean;
  sortOrder: number;
  entryCount: number;
}
export type DimensionKind = "merchant" | "project" | "tag";
const DIMENSION_TABLE: Record<DimensionKind, string> = { merchant: "merchants", project: "projects", tag: "tags" };

export interface Budget {
  id: number;
  uuid: string;
  period: BudgetPeriod;
  category: string | null;
  projectId: number | null;
  projectName: string | null;
  amountCents: number;
  alertPercent: number;
  missingValuations?: number;
  from: string;
  to: string;
  status: BudgetStatus;
  /** The budget's own display view (§2.6/§15, W8); null until set, same as the Rails column. */
  view: BudgetView | null;
}

export type RecurringAmountKind = "fixed" | "variable" | "estimated" | "unknown";
export type RecurringRecordingMethod = "smart_match" | "auto_record" | "confirm_before_recording" | "forecast_only";
/** Schedules that never post on their own (postDue or page-open auto-post) — only via confirmOccurrence. Mirrors Finance::RecurringRule::NEVER_AUTO_POST. */
export const NEVER_AUTO_POST_RECORDING_METHODS: ReadonlySet<RecurringRecordingMethod> = new Set(["confirm_before_recording", "forecast_only"]);

export interface RecurringTemplate {
  occurrencesLimit?: number | null;
  kind: TransactionKind;
  amountCents: number;
  accountId: number;
  toAccountId?: number | null;
  category?: string | null;
  description?: string | null;
  note?: string | null;
  merchant?: string | null;
  project?: string | null;
  tags?: string[];
  // Field parity with Finance::RecurringRule's template (Rails side): same keys, same meaning — no
  // schema migration needed on either platform, since both store this as a flexible JSON blob.
  amountKind?: RecurringAmountKind;
  estimatedMinCents?: number | null;
  estimatedMaxCents?: number | null;
  recordingMethod?: RecurringRecordingMethod;
  personalOrBusiness?: "personal" | "business" | null;
  /**
   * Cross-currency transfer support. createEntry() (postDue/confirmOccurrence spread `template` into
   * its EntryInput) uses this for the destination leg when the two accounts' currencies differ or a
   * fee is set; see docs/architecture/recurring-bills-redesign.md's Final Closure phase status.
   * updateEntry() also honors this now (commit d50f1fff, "Preserve both transfer amounts and bank
   * fees when editing either leg") — the old same-amount-both-legs bug for editing an already-posted
   * transfer is fixed, not just createEntry().
   */
  destinationAmountCents?: number | null;
  feeCents?: number | null;
}

export function recurringRecordingMethod(rule: Pick<RecurringRule, "template">): RecurringRecordingMethod {
  return rule.template.recordingMethod ?? "smart_match";
}

export function recurringNeverAutoPosts(rule: Pick<RecurringRule, "template">): boolean {
  return NEVER_AUTO_POST_RECORDING_METHODS.has(recurringRecordingMethod(rule));
}

export type RecurringSummaryPeriod = "this_month" | "next_month" | "quarter" | "annual" | "custom";
export interface RecurringSummaryBucket { total: string | null; estimated: boolean }
export interface RecurringSummary {
  period: RecurringSummaryPeriod;
  from: string;
  to: string;
  currency: string;
  income: RecurringSummaryBucket;
  expenses: RecurringSummaryBucket;
  transfers: RecurringSummaryBucket;
  netCashFlow: RecurringSummaryBucket;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `on` plus `days` (negative allowed) — for the matcher's candidate-pool window. */
function shiftIsoDate(on: string, days: number): string {
  const [y, m, d] = on.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d) + days * 86_400_000);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/** `on` plus `months` (negative allowed), clamping the day to the target month's length. */
function addMonths(on: string, months: number): string {
  const [y, m, d] = on.split("-").map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12 + 1;
  return `${year}-${pad2(month)}-${pad2(Math.min(d, daysInMonth(year, month)))}`;
}

/** Mirrors Finance::RecurringSummary#bounds: quarter/annual are rolling windows from today, not calendar-aligned. */
function recurringSummaryBounds(period: RecurringSummaryPeriod, from: string | null, to: string | null, today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number);
  switch (period) {
    case "this_month": return { from: `${y}-${pad2(m)}-01`, to: `${y}-${pad2(m)}-${pad2(daysInMonth(y, m))}` };
    case "next_month": { const first = addMonths(`${y}-${pad2(m)}-01`, 1); const [ny, nm] = first.split("-").map(Number); return { from: first, to: `${ny}-${pad2(nm)}-${pad2(daysInMonth(ny, nm))}` }; }
    case "quarter": return { from: today, to: addMonths(today, 3) };
    case "annual": return { from: today, to: addMonths(today, 12) };
    case "custom": return { from: from && isIsoDate(from) ? from : today, to: to && isIsoDate(to) ? to : today };
  }
}

/** [per-occurrence amountCents, estimated?] or [null, true] when there is genuinely nothing to total. */
function recurringOccurrenceAmountCents(template: RecurringTemplate): [number | null, boolean] {
  const kind = template.amountKind ?? "fixed";
  if (kind === "unknown") return [null, true];
  if (kind === "estimated") {
    if (template.estimatedMinCents != null && template.estimatedMaxCents != null) return [Math.round((template.estimatedMinCents + template.estimatedMaxCents) / 2), true];
    return [template.amountCents ?? null, true];
  }
  return [template.amountCents, kind === "variable"];
}

export interface RecurringRule {
  id: number;
  uuid: string;
  name: string;
  lastMatchOn?: string | null;
  occurrencesPosted?: number;
  template: RecurringTemplate;
  frequency: Frequency;
  interval: number;
  startOn: string;
  endOn: string | null;
  nextOn: string | null;
  autoPost: boolean;
  paused: boolean;
}

/** One `pendingMatches()` entry: a `smart_match` rule's occurrence with a plausible-but-ambiguous
 * candidate transaction, for `localBackend.ts` to shape into a `recurring/model.ts` `MatchSuggestion`. */
export interface PendingMatch {
  ruleId: number; ruleName: string; date: string; transactionId: number; transactionLabel: string;
  transactionAmountCents: number; currency: string; confidence: number; alternativeCount: number; partialWithIds: number[];
  /** The combination's total absolute amount in cents — present only alongside a non-empty partialWithIds. */
  combinedAmountCents?: number;
}

export interface AuditEvent {
  id: number;
  uuid: string;
  at: string;
  actor: string;
  action: string;
  subjectType: string;
  subjectId: string | null;
  batchId: string | null;
  summary: string | null;
  changes: Record<string, [unknown, unknown]> | null;
  undoable: boolean;
}

/** Instructions stored with an audit event to reverse it. */
export type UndoStep =
  // `expect`: values the row must still have for the step to run (a later edit by a person wins).
  // `expectLink`: a link that must still exist. `unlessChanged`: fields put back only while the row
  // still has the value this change wrote (locks and flags a person may have added to since).
  | { op: "set"; table: "transactions"; id: number; fields: Record<string, unknown>; expect?: Record<string, unknown>;
      expectLink?: { link_type: string; from: number; to: number }; unlessChanged?: Record<string, { from: unknown; to: unknown }> }
  | { op: "soft_delete"; ids: number[] }
  // `deletedAt`: only while the rows are in the trash because of this very change.
  | { op: "restore"; ids: number[]; deletedAt?: string }
  | { op: "delete_link"; id?: number; uuid?: string }
  | { op: "insert_link"; link: { link_type: string; from_transaction_id: number; to_transaction_id: number | null; amount_cents: number | null; status: string; decided_by: string } };

const ENTRY_SELECT = `SELECT t.*, a.name AS account_name, m.name AS merchant_name, p.name AS project_name,
  (SELECT group_concat(g.name, char(31)) FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.transaction_id = t.id) AS tag_names
  FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN merchants m ON m.id = t.merchant_id LEFT JOIN projects p ON p.id = t.project_id`;

const parseLocked = (value: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? "[]")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

const toAccount = (row: Row): Account => {
  const type = (isAccountType(row.account_type) ? row.account_type : "other") as AccountType;
  const shown = displayType(type, str(row.account_subtype));
  return {
    id: Number(row.id), uuid: String(row.uuid), name: String(row.name), type, subtype: shown === type ? null : shown as AccountSubtype, displayType: shown, accountClass: accountClass(type), currency: String(row.currency),
    institution: str(row.institution), last4: str(row.last4), accountKey: str(row.account_key), openingBalanceCents: Number(row.opening_balance_cents ?? 0),
    openingBalanceOn: str(row.opening_balance_on), balanceSnapshot: Boolean(row.balance_snapshot), openingBalanceSource: (str(row.opening_balance_source) ?? "user") as Account["openingBalanceSource"],
    creditLimitCents: num(row.credit_limit_cents), statementDay: num(row.statement_day), dueDay: num(row.due_day),
    includeInNetWorth: Number(row.include_in_net_worth ?? 1) === 1, note: str(row.note), sortOrder: Number(row.sort_order ?? 0), archived: row.archived_at !== null && row.archived_at !== undefined,
    balanceCents: Number(row.opening_balance_cents ?? 0) + Number(row.movement ?? 0), entryCount: Number(row.entry_count ?? 0), unassigned: row.account_key === UNASSIGNED_ACCOUNT_KEY,
    globalInstitutionId: str(row.global_institution_id), userInstitutionId: num(row.user_institution_id), accountCategoryId: num(row.account_category_id),
    categoryAutoAssigned: Number(row.category_auto_assigned ?? 1) === 1, cryptoKind: str(row.crypto_kind) as Account["cryptoKind"],
  };
};

const cleanName = (name: string, max = NAME_MAX) => [...normalizeCategoryName(name)].slice(0, max).join("").trim();

export interface AuditInput {
  actor?: string;
  action: string;
  subjectType: string;
  subjectId?: string | number | null;
  batchId?: string | null;
  summary?: string | null;
  changes?: Record<string, [unknown, unknown]> | null;
  undo?: UndoStep[] | null;
}

export class LedgerStore {
  /** `base`: the plain connection, for setup that must never be part of an edit (seeding the default categories). */
  constructor(private db: SqlDriver, private base: SqlDriver = db) {}

  // ---------------------------------------------------------------------------------------- audit

  /** Appends one operation-log event. Values stay on this device (decision Q10). */
  async audit(event: AuditInput): Promise<void> {
    const statement = this.auditStatement(event);
    await this.db.execute(statement.sql, statement.params);
  }

  /** The operation-log INSERT for `event`, to run inside the same transaction as the change it records. */
  auditStatement(event: AuditInput): SqlStatement {
    return {
      sql: "INSERT INTO audit_events (uuid, at, actor, action, subject_type, subject_id, batch_id, summary, changes, undo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [randomId(), now(), event.actor ?? "user", event.action, event.subjectType, event.subjectId === undefined || event.subjectId === null ? null : String(event.subjectId),
        event.batchId ?? null, event.summary ?? null, event.changes ? JSON.stringify(event.changes) : null, event.undo && event.undo.length > 0 ? JSON.stringify(event.undo) : null],
    };
  }

  async auditEvents(options: { limit?: number; subjectType?: string; subjectId?: string | number; batchId?: string; actor?: string } = {}): Promise<AuditEvent[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (options.subjectType) { where.push("subject_type = ?"); params.push(options.subjectType); }
    if (options.subjectId !== undefined) { where.push("subject_id = ?"); params.push(String(options.subjectId)); }
    if (options.batchId) { where.push("batch_id = ?"); params.push(options.batchId); }
    if (options.actor) { where.push("actor = ?"); params.push(options.actor); }
    params.push(Math.min(Math.max(1, options.limit ?? 200), 2000));
    const rows = await this.db.select<Row>(`SELECT * FROM audit_events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, params);
    return rows.map((row) => ({
      id: Number(row.id), uuid: String(row.uuid), at: String(row.at), actor: String(row.actor), action: String(row.action), subjectType: String(row.subject_type),
      subjectId: str(row.subject_id), batchId: str(row.batch_id), summary: str(row.summary),
      changes: row.changes ? (JSON.parse(String(row.changes)) as AuditEvent["changes"]) : null, undoable: row.undo !== null && row.undo !== undefined,
    }));
  }

  /**
   * Reverses every event of one batch (newest first), e.g. an "Organize with AI" run. Each event is
   * reversed completely in one database transaction, or skipped when anything it changed was changed
   * again since: a later choice wins, and undoing twice changes nothing. Returns how many steps ran.
   */
  async undoBatch(batchId: string, actor = "user"): Promise<number> {
    const rows = await this.db.select<Row>("SELECT id, undo FROM audit_events WHERE batch_id = ? AND undo IS NOT NULL ORDER BY id DESC", [batchId]);
    let steps = 0;
    for (const row of rows) {
      const plan: SqlStatement[] = [];
      let possible = true;
      for (const step of JSON.parse(String(row.undo)) as UndoStep[]) {
        const statement = await this.undoStatement(step, Number(row.id), batchId);
        if (statement === "conflict") { possible = false; break; }
        if (statement) plan.push(statement);
      }
      if (!possible || plan.length === 0) continue;
      await this.db.transaction(plan);
      steps += plan.length;
    }
    if (steps > 0) await this.audit({ actor, action: "ai_undo", subjectType: "batch", subjectId: batchId, summary: `${steps} change(s) reversed` });
    return steps;
  }

  /** The SQL that reverses one step: null when it is reversed already, "conflict" when the row changed since. */
  private async undoStatement(step: UndoStep, eventId: number, batchId: string): Promise<SqlStatement | null | "conflict"> {
    switch (step.op) {
      case "set": {
        const [current] = await this.db.select<Row>("SELECT * FROM transactions WHERE id = ?", [step.id]);
        if (!current) return "conflict";
        if (step.expect) {
          if (Object.entries(step.expect).some(([key, value]) => current[key] !== value)) return "conflict";
        } else if (await this.changedByPersonSince(current, eventId, batchId)) return "conflict";
        if (step.expectLink) {
          const [link] = await this.db.select<Row>("SELECT id FROM transaction_links WHERE link_type = ? AND from_transaction_id = ? AND to_transaction_id = ? AND status = 'confirmed'",
            [step.expectLink.link_type, step.expectLink.from, step.expectLink.to]);
          if (!link) return "conflict";
        }
        const allowed = ["category", "category_source", "category_confidence", "category_model", "kind", "description", "excluded", "merchant_id", "project_id", "user_locked_fields", "locally_modified", "tax_review", "note", "account_id", "link_hint", "link_target_id"];
        const kept = Object.entries(step.unlessChanged ?? {}).filter(([key, value]) => current[key] === value.to).map(([key, value]): [string, unknown] => [key, value.from]);
        const fields = [...Object.entries(step.fields), ...kept].filter(([key]) => allowed.includes(key));
        if (fields.every(([key, value]) => current[key] === value)) return null;
        return { sql: `UPDATE transactions SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, params: [...fields.map(([, value]) => value), now(), step.id] };
      }
      case "soft_delete": {
        const ids = await this.trashState(step.ids, (deletedAt) => deletedAt === null);
        return ids.length ? { sql: `UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders(ids.length)})`, params: [now(), now(), ...ids] } : null;
      }
      case "restore": {
        const ids = await this.trashState(step.ids, (deletedAt) => (step.deletedAt === undefined ? deletedAt !== null : deletedAt === step.deletedAt));
        if (step.deletedAt !== undefined && ids.length < step.ids.length) return "conflict";
        return ids.length ? { sql: `UPDATE transactions SET deleted_at = NULL, updated_at = ? WHERE id IN (${placeholders(ids.length)})`, params: [now(), ...ids] } : null;
      }
      case "delete_link": {
        const where = step.uuid !== undefined ? "uuid = ?" : "id = ?";
        const [link] = await this.db.select<Row>(`SELECT id FROM transaction_links WHERE ${where}`, [step.uuid ?? step.id]);
        return link ? { sql: "DELETE FROM transaction_links WHERE id = ?", params: [Number(link.id)] } : null;
      }
      case "insert_link":
        return {
          sql: "INSERT OR IGNORE INTO transaction_links (uuid, link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          params: [randomId(), step.link.link_type, step.link.from_transaction_id, step.link.to_transaction_id, step.link.amount_cents, step.link.status, step.link.decided_by, now()],
        };
    }
  }

  private async trashState(ids: readonly number[], keep: (deletedAt: string | null) => boolean): Promise<number[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select<Row>(`SELECT id, deleted_at FROM transactions WHERE id IN (${placeholders(ids.length)})`, [...ids]);
    return rows.filter((row) => keep(str(row.deleted_at))).map((row) => Number(row.id));
  }

  /** For events written before steps carried `expect`: a person edited this row after the event. */
  private async changedByPersonSince(row: Row, eventId: number, batchId: string): Promise<boolean> {
    const [later] = await this.db.select<Row>(
      "SELECT id FROM audit_events WHERE id > ? AND subject_type = 'transaction' AND subject_id = ? AND actor = 'user' AND (batch_id IS NULL OR batch_id <> ?) LIMIT 1",
      [eventId, String(row.uuid), batchId]);
    return later !== undefined;
  }

  // ------------------------------------------------------------------------------------ settings

  async setting(key: string): Promise<string | null> {
    const [row] = await this.db.select<Row>("SELECT value FROM settings WHERE key = ?", [key]);
    return row ? String(row.value) : null;
  }

  private async setSetting(key: string, value: string): Promise<void> {
    await this.db.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value]);
  }

  /** The book's currency: the one imports fixed, else the one chosen for manual bookkeeping. */
  async bookCurrency(): Promise<string | null> {
    return this.setting("currency");
  }

  async setBookCurrency(currency: string): Promise<void> {
    const existing = await this.bookCurrency();
    if (existing && existing !== currency) throw new LedgerError("currency_unknown", "This book already has a currency.");
    await this.setSetting("currency", currency);
  }

  /** Day a "month" starts on for budgets and reports (1–28), like Suishouji's custom month start. */
  async monthStartDay(): Promise<number> {
    const value = Number(await this.setting("month_start_day"));
    return Number.isInteger(value) && value >= 1 && value <= 28 ? value : 1;
  }

  async setMonthStartDay(day: number): Promise<void> {
    if (!Number.isInteger(day) || day < 1 || day > 28) throw new LedgerError("invalid_budget", "Choose a day from 1 to 28.");
    await this.setSetting("month_start_day", String(day));
  }

  // ------------------------------------------------------------------------------------ accounts

  async accounts(options: { includeArchived?: boolean } = {}): Promise<Account[]> {
    const rows = await this.db.select<Row>(`SELECT a.*,
        (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id AND ${liveSql()}) AS entry_count
      FROM accounts a ${options.includeArchived ? "" : "WHERE a.archived_at IS NULL"} ORDER BY a.archived_at IS NOT NULL, a.sort_order, a.id`);
    // Native balance: only the posted component of rows in the account's currency (multi-currency-ledger.md §4).
    const movement = await postedMovements(this.db);
    return rows.map((row) => toAccount({ ...row, movement: movement.get(Number(row.id)) ?? 0 }));
  }

  async account(id: number): Promise<Account> {
    const found = (await this.accounts({ includeArchived: true })).find((account) => account.id === id);
    if (!found) throw new LedgerError("not_found", "Account not found.");
    return found;
  }

  async createAccount(input: AccountInput, actor = "user"): Promise<Account> {
    const [account] = await this.createAccounts([input], actor);
    return account;
  }

  async createAccounts(inputs: AccountInput[], actor = "user", batch?: { key: string; source: "text" | "screenshot"; origins?: Record<string,string>[] }): Promise<Account[]> {
    const book = await this.bookCurrency();
    const currency = book || inputs[0]?.currency;
    if (!currency) throw new LedgerError("currency_unknown", "Confirm the book currency.");
    if (batch?.source === "screenshot" && inputs.some(input => input.currency && input.currency !== currency)) throw new LedgerError("currency_unknown", "Confirm the book currency.");
    if (batch && (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(batch.key) || !["text","screenshot"].includes(batch.source))) throw new LedgerError("invalid_entry","Review the account batch.");
    if (inputs.length < 1 || inputs.length > 20) throw new LedgerError("invalid_entry", "Review up to twenty accounts.");
    const stamp = now();
    const plan: SqlStatement[] = [];
    const uuids = inputs.map(() => randomId());
    const origins = batch?.origins;
    if (origins && (origins.length !== inputs.length || origins.some(fields => Object.entries(fields).some(([field,value]) =>
      !["name","type","institution","currency","amount","date","last4"].includes(field) || ![batch!.source,"suggested","edited","unknown"].includes(value))))) {
      throw new LedgerError("invalid_entry","Review the account field evidence.");
    }
    const signature = JSON.stringify([batch?.source,inputs,origins]);
    const receiptKey = batch ? "account_capture:" + batch.key : null;
    const replay = async () => {
      const receipt = receiptKey && await this.setting(receiptKey);
      if (!receipt) return null;
      const saved = JSON.parse(receipt) as { signature: string; uuids: string[] };
      if (saved.signature !== signature) throw new LedgerError("invalid_entry", "This review has changed.");
      return this.reviewedAccounts(saved.uuids);
    };
    if (batch && !(CURRENCIES as readonly string[]).includes(currency)) throw new LedgerError("currency_unknown","Confirm the book currency.");
    const prior = await replay();
    if (prior) return prior;
    if (receiptKey) plan.push({ sql: "INSERT INTO settings (key,value) VALUES (?,?)", params: [receiptKey, JSON.stringify({ signature, uuids })] });
    const names = new Set<string>();
    for (const [i, input] of inputs.entries()) {
      const accountCurrency = input.currency ?? currency;
      if (!(CURRENCIES as readonly string[]).includes(accountCurrency)) throw new LedgerError("currency_unknown", "Choose a supported account currency.");
      for (const value of [input.openingBalanceCents, input.creditLimitCents]) this.checkNativeCents(value, accountCurrency);
      const name = cleanName(input.name);
      if (!name || input.name.trim().length > 60) throw new LedgerError("invalid_name", "Give this account a name.");
      if (!isDisplayType(input.type)) throw new LedgerError("invalid_account_type", "Unknown account type.");
      const { type: baseType, subtype } = splitType(input.type);
      if ((input.openingBalanceOn && !isIsoDate(input.openingBalanceOn)) || (batch && ((input.openingBalanceCents != null && !input.openingBalanceOn) || (input.openingBalanceOn && input.openingBalanceOn > localToday())))) throw new LedgerError("invalid_entry","Choose a valid balance date.",["date_invalid"]);
      if (input.last4 && !/^\d{4}$/.test(input.last4)) throw new LedgerError("invalid_entry", "Check the last four digits.");
      if (input.openingBalanceCents != null && (!Number.isSafeInteger(input.openingBalanceCents) || Math.abs(input.openingBalanceCents) >= 1e15)) throw new LedgerError("invalid_entry", "Check the balance.");
      if (names.has(name.toLowerCase())) throw new LedgerError("name_taken", "Duplicate account name.");
      names.add(name.toLowerCase());
      await this.checkAccountName(name);
      const activeName = batch ? "" : " AND archived_at IS NULL";
      const kind = baseType === "checking" || baseType === "savings" || baseType === "loan" || baseType === "credit_card" ? baseType : null;
      const identity = kind && input.institution && input.last4 ? accountKey(input.institution, input.last4, kind) : null;
      if (input.cryptoKind && (!["exchange", "self_custody", "other"].includes(input.cryptoKind) || baseType !== "investment")) throw new LedgerError("invalid_entry", "Only an investment account can be a crypto account.");
      if (input.globalInstitutionId && input.institutionPick) throw new LedgerError("invalid_entry", "Choose one institution.");
      if (input.globalInstitutionId && !findInstitution(input.globalInstitutionId)) throw new LedgerError("invalid_entry", "Unknown institution.");
      const globalInstitutionId = input.globalInstitutionId ?? null;
      const userInstitutionId = input.institutionPick ? await this.findOrCreateUserInstitution(input.institutionPick, actor) : null;
      const accountCategoryId = input.newCategoryName?.trim()
        ? await this.findOrCreateAccountCategory(input.newCategoryName, actor)
        : input.accountCategoryId ?? await this.autoAssignedCategoryId(baseType, input.cryptoKind, actor);
      const categoryAutoAssigned = !input.newCategoryName?.trim() && input.accountCategoryId == null;
      // Guard again inside the write transaction so simultaneous previews cannot both create the same account.
      plan.push({ sql: `INSERT INTO accounts (uuid,name,account_type,currency,institution,last4,account_key,opening_balance_cents,opening_balance_on,opening_balance_source,
        credit_limit_cents,statement_day,due_day,include_in_net_worth,note,sort_order,created_at,updated_at,balance_snapshot,account_subtype,
        global_institution_id,user_institution_id,account_category_id,category_auto_assigned,crypto_kind)
        VALUES (?,CASE WHEN EXISTS(SELECT 1 FROM accounts WHERE lower(name)=lower(?)${activeName}) THEN NULL ELSE ? END,?,?,?,?,?,?,?,?,?,?,?,?,?,
        (SELECT COALESCE(MAX(sort_order),0)+1 FROM accounts),?,?,?,?,?,?,?,?,?)`,
        params: [uuids[i], name, name, baseType, accountCurrency, input.institution?.trim() || null, input.last4 || null, identity, input.openingBalanceCents ?? 0,
          input.openingBalanceOn || null, (input.openingBalanceCents === null || (batch && input.openingBalanceCents === undefined)) ? "unknown" : "user", input.creditLimitCents ?? null, input.statementDay ?? null,
          input.dueDay ?? null, input.includeInNetWorth === false ? 0 : 1, input.note?.trim() || null, stamp, stamp, input.openingBalanceOn && (batch || input.balanceSnapshot) && input.openingBalanceCents != null ? 1 : 0, subtype,
          globalInstitutionId, userInstitutionId, accountCategoryId, categoryAutoAssigned ? 1 : 0, input.cryptoKind ?? null] },
        this.auditStatement({ actor, action: "create", subjectType: "account", subjectId: uuids[i], batchId: batch?.key, summary: name,
          changes: { name: [null, name], type: [null, input.type], openingBalanceCents: [null,input.openingBalanceCents], source: [null,batch?.source ?? "manual"], ...(origins ? {origins:[null,origins[i]]} : {}) } }));
      const tagIds = new Set(input.tagIds);
      if (input.newTagName?.trim()) {
        const id = await this.dimensionId("tag", input.newTagName, actor);
        if (id !== null) tagIds.add(id);
      }
      for (const tagId of tagIds) plan.push({ sql: "INSERT INTO account_tags (account_id, tag_id) VALUES ((SELECT id FROM accounts WHERE uuid=?), ?)", params: [uuids[i], tagId] });
      if (input.cryptoHoldings?.length) {
        this.validateCryptoHoldings(input.cryptoHoldings);
        for (const holding of input.cryptoHoldings) plan.push({
          sql: "INSERT INTO crypto_holdings (account_id, crypto_asset_id, quantity, cost_basis, created_at, updated_at) VALUES ((SELECT id FROM accounts WHERE uuid=?), ?, ?, ?, ?, ?)",
          params: [uuids[i], holding.cryptoAssetId, holding.quantity, holding.costBasis ?? null, stamp, stamp],
        });
      }
      const profile = input.creditProfile;
      const profileUuid = profile ? randomId() : null;
      if (profile) {
        if (baseType !== "credit_card") throw new LedgerError("invalid_entry", "Only a credit account can have a credit profile.");
        validateAvailableCredit(profile.availableCredit, input.creditLimitCents ?? null, accountCurrency);
        plan.push({ sql: `INSERT INTO credit_facility_profiles (uuid,account_id,shared,available_credit,available_credit_on,outstanding_status,installment_status,source,created_at,updated_at)
          VALUES (?,(SELECT id FROM accounts WHERE uuid=?),?,?,?,?,?,?,?,?)`, params: [profileUuid, uuids[i], profile.shared || (input.cards?.length ?? 0) > 1 ? 1 : 0,
            profile.availableCredit, profile.availableCredit ? profile.availableCreditOn : null, profile.outstandingKnown ? "known" : "unknown", profile.installments, profile.source, stamp, stamp] });
      }
      if (input.cards?.length) {
        if (baseType !== "credit_card" || input.cards.length > 6) throw new LedgerError("invalid_entry", "Only a credit account carries cards.");
        // The account's own currency subledger, then one per card currency, then each card as a payment instrument.
        const ledger = (code: string, origin: string): SqlStatement => ({ sql: `INSERT INTO account_currency_ledgers (account_id,currency_code,origin,created_at,updated_at)
          SELECT id,?,?,?,? FROM accounts WHERE uuid=? ON CONFLICT(account_id,currency_code) DO NOTHING`, params: [code, origin, stamp, stamp, uuids[i]] });
        plan.push(ledger(accountCurrency, "primary"));
        for (const card of input.cards) {
          const label = card.label.trim();
          if (!(CURRENCIES as readonly string[]).includes(card.currency) || !label || label.length > 60 || (card.last4 && !/^\d{4}$/.test(card.last4))) throw new LedgerError("invalid_entry", "Check the card.");
          if (card.currency !== accountCurrency) plan.push(ledger(card.currency, "user"));
          const instrumentUuid = randomId();
          plan.push({ sql: `INSERT INTO payment_instruments (uuid,account_id,instrument_type,label,last4,created_at,updated_at)
            SELECT ?,id,'physical_card',?,?,?,? FROM accounts WHERE uuid=?`, params: [instrumentUuid, label, card.last4 || null, stamp, stamp, uuids[i]] });
          if (profile) {
            if (card.settlesInto && !(CURRENCIES as readonly string[]).includes(card.settlesInto)) throw new LedgerError("currency_unknown", "Choose a supported settlement currency.");
            plan.push({ sql: `INSERT INTO credit_facility_instruments (credit_facility_profile_id,payment_instrument_id,currency_code,settles_into_currency,settlement_mode,created_at,updated_at)
              VALUES ((SELECT id FROM credit_facility_profiles WHERE uuid=?),(SELECT id FROM payment_instruments WHERE uuid=?),?,?,?,?,?)`,
              params: [profileUuid, instrumentUuid, card.currency, card.settlesInto ?? null, card.settlesInto ? card.settlementMode ?? "full" : null, stamp, stamp] });
          }
        }
      }
    }
    plan.push({ sql: "INSERT INTO settings (key,value) VALUES ('currency',?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN value=excluded.value THEN value ELSE NULL END", params: [currency] });
    try { await this.db.transaction(plan); }
    catch (error) {
      const completed = await replay();
      if (completed) return completed;
      throw error;
    }
    return this.reviewedAccounts(uuids);
  }

  private async reviewedAccounts(uuids: string[]): Promise<Account[]> {
    const accounts = new Map((await this.accounts({ includeArchived: true })).map(account => [account.uuid, account]));
    return uuids.map(uuid => {
      const account = accounts.get(uuid);
      if (!account) throw new LedgerError("invalid_entry", "The original reviewed batch has changed.");
      return account;
    });
  }

  private async checkAccountName(name: string, except?: number): Promise<void> {
    const rows = await this.db.select<Row>("SELECT id FROM accounts WHERE lower(name) = lower(?) AND archived_at IS NULL", [name]);
    if (rows.some((row) => Number(row.id) !== except)) throw new LedgerError("name_taken", "Another account has this name.");
  }

  private checkNativeCents(value: number | null | undefined, currency: string): void {
    if (value == null) return;
    if (!Number.isSafeInteger(value) || value % (10 ** Math.max(0, 2 - currencyExponent(currency))) !== 0)
      throw new LedgerError("invalid_entry", "Amount exceeds this currency's precision.", ["amount_precision"]);
  }

  async updateAccount(id: number, patch: Partial<AccountInput>, actor = "user"): Promise<Account> {
    const before = await this.account(id);
    for (const value of [patch.openingBalanceCents, patch.creditLimitCents]) this.checkNativeCents(value, before.currency);
    if (patch.currency && patch.currency !== before.currency) throw new LedgerError("currency_unknown", "An existing account keeps its currency.");
    const fields: Record<string, unknown> = {};
    if (patch.name !== undefined) {
      const name = cleanName(patch.name);
      if (!name) throw new LedgerError("invalid_name", "Give the account a name.");
      await this.checkAccountName(name, id);
      fields.name = name;
    }
    if (patch.type !== undefined) {
      if (!isDisplayType(patch.type)) throw new LedgerError("invalid_account_type", "Unknown account type.");
      const { type: baseType, subtype } = splitType(patch.type);
      fields.account_type = baseType;
      fields.account_subtype = subtype;
    }
    if (patch.institution !== undefined) fields.institution = patch.institution?.trim() || null;
    if (patch.last4 !== undefined) fields.last4 = patch.last4?.trim() || null;
    if (patch.openingBalanceCents !== undefined) { fields.opening_balance_cents = Math.trunc(patch.openingBalanceCents ?? 0); fields.opening_balance_source = patch.openingBalanceCents === null ? "unknown" : "user"; }
    if (patch.balanceSnapshot !== undefined || patch.openingBalanceOn === null || patch.openingBalanceCents === null) fields.balance_snapshot = patch.balanceSnapshot ? 1 : 0;
    if (patch.openingBalanceOn !== undefined) fields.opening_balance_on = patch.openingBalanceOn;
    if (patch.creditLimitCents !== undefined) fields.credit_limit_cents = patch.creditLimitCents;
    if (patch.statementDay !== undefined) fields.statement_day = patch.statementDay;
    if (patch.dueDay !== undefined) fields.due_day = patch.dueDay;
    if (patch.includeInNetWorth !== undefined) fields.include_in_net_worth = patch.includeInNetWorth ? 1 : 0;
    if (patch.note !== undefined) fields.note = patch.note?.trim() || null;
    const cryptoKind = patch.cryptoKind !== undefined ? patch.cryptoKind : before.cryptoKind;
    const effectiveType = patch.type !== undefined ? splitType(patch.type).type : before.type;
    if (cryptoKind && (!["exchange", "self_custody", "other"].includes(cryptoKind) || effectiveType !== "investment")) throw new LedgerError("invalid_entry", "Only an investment account can be a crypto account.");
    if (patch.cryptoKind !== undefined) fields.crypto_kind = cryptoKind;
    if (patch.globalInstitutionId !== undefined && patch.institutionPick !== undefined && patch.globalInstitutionId && patch.institutionPick) throw new LedgerError("invalid_entry", "Choose one institution.");
    if (patch.globalInstitutionId !== undefined) {
      if (patch.globalInstitutionId && !findInstitution(patch.globalInstitutionId)) throw new LedgerError("invalid_entry", "Unknown institution.");
      fields.global_institution_id = patch.globalInstitutionId;
      fields.user_institution_id = null;
    }
    if (patch.institutionPick !== undefined) {
      fields.user_institution_id = patch.institutionPick ? await this.findOrCreateUserInstitution(patch.institutionPick, actor) : null;
      fields.global_institution_id = null;
    }
    if (patch.newCategoryName?.trim()) {
      fields.account_category_id = await this.findOrCreateAccountCategory(patch.newCategoryName, actor);
      fields.category_auto_assigned = 0;
    } else if (patch.accountCategoryId !== undefined) {
      fields.account_category_id = patch.accountCategoryId;
      fields.category_auto_assigned = 0;
    }
    const entries = Object.entries(fields);
    if (entries.length === 0 && patch.tagIds === undefined && patch.newTagName === undefined && patch.cryptoHoldings === undefined) return before;
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(patch) as Array<keyof AccountInput>) {
      const column = key === "type" ? "account_type" : key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      if (!(column in fields)) continue;
      const was = key === "type" ? before.displayType : (before as unknown as Record<string, unknown>)[key];
      const is = key === "type" ? patch.type : key === "includeInNetWorth" ? fields[column] === 1 : fields[column] ?? null;
      if (was !== is) changes[key] = [was, is];
    }
    // The change and its record are written together.
    if (entries.length > 0) {
      await this.db.transaction([
        { sql: `UPDATE accounts SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, params: [...entries.map(([, value]) => value), now(), id] },
        this.auditStatement({ actor, action: "update", subjectType: "account", subjectId: before.uuid, summary: String(fields.name ?? before.name), changes }),
      ]);
    }
    if (patch.tagIds !== undefined || patch.newTagName !== undefined) await this.setAccountTags(id, patch.tagIds ?? [], patch.newTagName, actor);
    if (patch.cryptoHoldings !== undefined) await this.setCryptoHoldings(id, patch.cryptoHoldings, actor);
    return this.account(id);
  }

  async setAccountArchived(id: number, archived: boolean, actor = "user"): Promise<void> {
    const account = await this.account(id);
    await this.db.transaction([
      { sql: "UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id = ?", params: [archived ? now() : null, now(), id] },
      this.auditStatement({ actor, action: archived ? "archive" : "unarchive", subjectType: "account", subjectId: account.uuid, summary: account.name }),
    ]);
  }

  /** Deletes an account that has never been used. Accounts with entries (even in the trash) or statements are archived instead. */
  async deleteAccount(id: number, actor = "user"): Promise<void> {
    const account = await this.account(id);
    const [usage] = await this.db.select<Row>("SELECT (SELECT COUNT(*) FROM transactions WHERE account_id = ?) AS entries, (SELECT COUNT(*) FROM statements WHERE account_id = ?) AS statements",
      [id, id]);
    if (Number(usage.entries) > 0 || Number(usage.statements) > 0) throw new LedgerError("account_in_use", "This account has entries; archive it instead.");
    await this.db.transaction([
      { sql: "DELETE FROM accounts WHERE id = ?", params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: "account", subjectId: account.uuid, summary: account.name }),
    ]);
  }

  // ------------------------------------------------------------- institutions, categories, tags, crypto

  /** Create-or-reuse a personal institution by name (case-insensitive) — mirrors Finance::UserInstitution.find_or_create_for. */
  private async findOrCreateUserInstitution(name: string, actor: string): Promise<number> {
    const clean = cleanName(name, 100);
    const [row] = await this.db.select<Row>("SELECT id FROM user_institutions WHERE name = ? COLLATE NOCASE", [clean]);
    if (row) return Number(row.id);
    const stamp = now();
    const uuid = randomId();
    await this.db.transaction([
      { sql: "INSERT INTO user_institutions (uuid, name, created_at, updated_at) VALUES (?, ?, ?, ?)", params: [uuid, clean, stamp, stamp] },
      this.auditStatement({ actor, action: "create", subjectType: "user_institution", subjectId: uuid, summary: clean }),
    ]);
    const [created] = await this.db.select<Row>("SELECT id FROM user_institutions WHERE uuid = ?", [uuid]);
    return Number(created.id);
  }

  async createUserInstitution(name: string, actor = "user"): Promise<number> {
    if (!cleanName(name, 100)) throw new LedgerError("invalid_name", "Give it a name.");
    return this.findOrCreateUserInstitution(name, actor);
  }

  async userInstitutions(): Promise<UserInstitutionRow[]> {
    const rows = await this.db.select<Row>(
      `SELECT ui.*, (SELECT COUNT(*) FROM accounts a WHERE a.user_institution_id = ui.id) AS account_count FROM user_institutions ui ORDER BY ui.name COLLATE NOCASE`);
    return rows.map((row) => ({ id: Number(row.id), uuid: String(row.uuid), name: String(row.name), accountCount: Number(row.account_count) }));
  }

  /** Settings → Financial Institutions rename — mirrors Finance::UserInstitution#update(name:). */
  async renameUserInstitution(id: number, name: string, actor = "user"): Promise<void> {
    const clean = cleanName(name, 100);
    if (!clean) throw new LedgerError("invalid_name", "Give it a name.");
    const [current] = await this.db.select<Row>("SELECT uuid, name FROM user_institutions WHERE id = ?", [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    const clash = await this.db.select<Row>("SELECT id FROM user_institutions WHERE name = ? COLLATE NOCASE AND id <> ?", [clean, id]);
    if (clash.length > 0) throw new LedgerError("name_taken", "That name is already used.");
    await this.db.transaction([
      { sql: "UPDATE user_institutions SET name = ?, updated_at = ? WHERE id = ?", params: [clean, now(), id] },
      this.auditStatement({ actor, action: "update", subjectType: "user_institution", subjectId: String(current.uuid), changes: { name: [current.name, clean] } }),
    ]);
  }

  /** Settings → Financial Institutions merge — mirrors Finance::UserInstitution#merge_into!: every account
   * moves to `intoId` first, then the source row is gone (never touches transactions or balances). */
  async mergeUserInstitution(fromId: number, intoId: number, actor = "user"): Promise<void> {
    if (fromId === intoId) return;
    const [from] = await this.db.select<Row>("SELECT uuid, name FROM user_institutions WHERE id = ?", [fromId]);
    const [into] = await this.db.select<Row>("SELECT uuid, name FROM user_institutions WHERE id = ?", [intoId]);
    if (!from || !into) throw new LedgerError("not_found", "Not found.");
    await this.db.transaction([
      { sql: "UPDATE accounts SET user_institution_id = ?, updated_at = ? WHERE user_institution_id = ?", params: [intoId, now(), fromId] },
      { sql: "DELETE FROM user_institutions WHERE id = ?", params: [fromId] },
      this.auditStatement({ actor, action: "merge", subjectType: "user_institution", subjectId: String(into.uuid), summary: `${from.name} → ${into.name}` }),
    ]);
  }

  /** Settings → Financial Institutions remove — mirrors Finance::SettingsController#remove_user_institution:
   * every account is detached (never destroyed) before the row goes. */
  async removeUserInstitution(id: number, actor = "user"): Promise<void> {
    const [current] = await this.db.select<Row>("SELECT uuid, name FROM user_institutions WHERE id = ?", [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    await this.db.transaction([
      { sql: "UPDATE accounts SET user_institution_id = NULL, updated_at = ? WHERE user_institution_id = ?", params: [now(), id] },
      { sql: "DELETE FROM user_institutions WHERE id = ?", params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: "user_institution", subjectId: String(current.uuid), summary: String(current.name) }),
    ]);
  }

  /** Create-or-reuse a top-level category by name (case-insensitive) — mirrors Finance::AccountCategory.find_or_create_for. */
  private async findOrCreateAccountCategory(name: string, actor: string): Promise<number> {
    const clean = cleanName(name, 60);
    const [row] = await this.db.select<Row>("SELECT id FROM account_categories WHERE parent_id IS NULL AND name = ? COLLATE NOCASE", [clean]);
    if (row) return Number(row.id);
    const stamp = now();
    const uuid = randomId();
    await this.db.transaction([
      { sql: `INSERT INTO account_categories (uuid, name, sort_order, created_at, updated_at) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM account_categories), ?, ?)`,
        params: [uuid, clean, stamp, stamp] },
      this.auditStatement({ actor, action: "create", subjectType: "account_category", subjectId: uuid, summary: clean }),
    ]);
    const [created] = await this.db.select<Row>("SELECT id FROM account_categories WHERE uuid = ?", [uuid]);
    return Number(created.id);
  }

  /** The built-in category for `key`, creating the whole default template on first use — mirrors Finance::AccountCategoryAssignment.category_for. */
  private async autoAssignedCategoryId(baseType: AccountType, cryptoKind: string | null | undefined, actor: string): Promise<number> {
    const key = builtInCategoryKeyFor(baseType, cryptoKind);
    const [row] = await this.db.select<Row>("SELECT id FROM account_categories WHERE built_in_key = ?", [key]);
    if (row) return Number(row.id);
    await this.restoreAccountCategoryDefaults(actor);
    const [created] = await this.db.select<Row>("SELECT id FROM account_categories WHERE built_in_key = ?", [key]);
    return Number(created.id);
  }

  /** Recreates any missing built-in top-level category without touching what the person already renamed or created. */
  async restoreAccountCategoryDefaults(actor = "user"): Promise<void> {
    const existing = await this.db.select<Row>("SELECT built_in_key FROM account_categories WHERE built_in_key IS NOT NULL");
    const present = new Set(existing.map((row) => String(row.built_in_key)));
    const stamp = now();
    const plan: SqlStatement[] = [];
    BUILT_IN_CATEGORY_KEYS.forEach((key, index) => {
      if (present.has(key)) return;
      const uuid = randomId();
      plan.push(
        { sql: "INSERT INTO account_categories (uuid, built_in_key, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", params: [uuid, key, key, index, stamp, stamp] },
        this.auditStatement({ actor, action: "create", subjectType: "account_category", subjectId: uuid, summary: key }),
      );
    });
    if (plan.length > 0) await this.db.transaction(plan);
  }

  async accountCategories(): Promise<AccountCategoryRow[]> {
    const rows = await this.db.select<Row>(
      `SELECT c.*, (SELECT COUNT(*) FROM accounts a WHERE a.account_category_id = c.id) AS account_count FROM account_categories c
       ORDER BY c.parent_id IS NOT NULL, c.sort_order, c.name COLLATE NOCASE`);
    return rows.map((row) => ({
      id: Number(row.id), uuid: String(row.uuid), name: row.built_in_key ? null : String(row.name), builtInKey: str(row.built_in_key) as BuiltInCategoryKey | null,
      parentId: num(row.parent_id), sortOrder: Number(row.sort_order), accountCount: Number(row.account_count), hidden: Boolean(row.hidden),
    }));
  }

  async createAccountCategory(name: string, parentId: number | null = null, actor = "user"): Promise<void> {
    const clean = cleanName(name, 60);
    if (!clean || name.trim().length > 60) throw new LedgerError("invalid_name", "Give it a name.");
    const uuid = randomId();
    const stamp = now();
    await this.db.transaction([
      { sql: `INSERT INTO account_categories (uuid,parent_id,name,sort_order,created_at,updated_at)
        VALUES (?, ?, CASE WHEN ? IS NULL OR EXISTS (SELECT 1 FROM account_categories WHERE id=? AND parent_id IS NULL) THEN ? END,
        (SELECT COALESCE(MAX(sort_order),0)+1 FROM account_categories),?,?)`, params: [uuid,parentId,parentId,parentId,clean,stamp,stamp] },
      this.auditStatement({ actor, action: "create", subjectType: "account_category", subjectId: uuid, summary: clean }),
    ]);
  }

  async moveAccountCategory(id: number, parentId: number | null, actor = "user"): Promise<void> {
    const [row] = await this.db.select<Row>("SELECT uuid,parent_id FROM account_categories WHERE id=?", [id]);
    if (!row) throw new LedgerError("not_found", "Category not found.");
    if (row.parent_id === parentId) return;
    const stamp = now();
    await this.db.transaction([
      { sql: `INSERT INTO settings(key,value) SELECT NULL, 'invalid_parent' WHERE ? IS NOT NULL AND
        (? = ? OR EXISTS (SELECT 1 FROM account_categories WHERE parent_id=?) OR NOT EXISTS (SELECT 1 FROM account_categories WHERE id=? AND parent_id IS NULL))`,
        params: [parentId,parentId,id,id,parentId] },
      { sql: "UPDATE account_categories SET parent_id=?, built_in_key=CASE WHEN ? IS NULL THEN built_in_key ELSE NULL END, updated_at=? WHERE id=?", params: [parentId,parentId,stamp,id] },
      this.auditStatement({ actor, action: "move", subjectType: "account_category", subjectId: String(row.uuid), changes: { parentId: [row.parent_id, parentId] } }),
    ]);
  }

  async setAccountCategoryHidden(id: number, hidden: boolean, actor = "user"): Promise<void> {
    const [row] = await this.db.select<Row>("SELECT uuid,hidden FROM account_categories WHERE id=?", [id]);
    if (!row) throw new LedgerError("not_found", "Category not found.");
    if (Boolean(row.hidden) === hidden) return;
    await this.db.transaction([
      { sql: "UPDATE account_categories SET hidden=?, updated_at=? WHERE id=?", params: [hidden ? 1 : 0, now(),id] },
      this.auditStatement({ actor, action: "update", subjectType: "account_category", subjectId: String(row.uuid), changes: { hidden: [Boolean(row.hidden), hidden] } }),
    ]);
  }

  /** Settings → Account Categories rename — mirrors Finance::AccountCategory#rename!: detaches a built-in
   * from its template (clears built_in_key) so restore-defaults reseeds the original under a fresh row
   * instead of overwriting what the person renamed. */
  async renameAccountCategory(id: number, name: string, actor = "user"): Promise<void> {
    const clean = cleanName(name, 60);
    if (!clean) throw new LedgerError("invalid_name", "Give it a name.");
    const [current] = await this.db.select<Row>("SELECT uuid, name, built_in_key, parent_id FROM account_categories WHERE id = ?", [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    const clash = await this.db.select<Row>(
      "SELECT id FROM account_categories WHERE name = ? COLLATE NOCASE AND COALESCE(parent_id,0) = COALESCE(?,0) AND id <> ?", [clean, current.parent_id, id]);
    if (clash.length > 0) throw new LedgerError("name_taken", "That name is already used.");
    await this.db.transaction([
      { sql: "UPDATE account_categories SET name = ?, built_in_key = NULL, updated_at = ? WHERE id = ?", params: [clean, now(), id] },
      this.auditStatement({ actor, action: "update", subjectType: "account_category", subjectId: String(current.uuid), changes: { name: [current.built_in_key ? current.built_in_key : current.name, clean] } }),
    ]);
  }

  /** Settings → Account Categories remove — mirrors Finance::AccountCategory#remove!: subcategories and
   * accounts are reassigned (never destroyed), accounts falling back to auto-assignment, for a built-in
   * or custom category alike. */
  async removeAccountCategory(id: number, actor = "user"): Promise<void> {
    const [current] = await this.db.select<Row>("SELECT uuid, name, built_in_key FROM account_categories WHERE id = ?", [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    await this.db.transaction([
      { sql: "UPDATE account_categories SET parent_id = NULL, updated_at = ? WHERE parent_id = ?", params: [now(), id] },
      { sql: "UPDATE accounts SET account_category_id = NULL, category_auto_assigned = 1, updated_at = ? WHERE account_category_id = ?", params: [now(), id] },
      { sql: "DELETE FROM account_categories WHERE id = ?", params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: "account_category", subjectId: String(current.uuid), summary: String(current.built_in_key ?? current.name) }),
    ]);
  }

  async accountTagIds(accountId: number): Promise<number[]> {
    const rows = await this.db.select<Row>("SELECT tag_id FROM account_tags WHERE account_id = ?", [accountId]);
    return rows.map((row) => Number(row.tag_id));
  }

  /** Replaces an account's tags. `newTagName`, if given, is created (or reused) and added to the set. */
  async setAccountTags(accountId: number, tagIds: readonly number[], newTagName: string | null | undefined, actor = "user"): Promise<void> {
    const ids = [...tagIds];
    if (newTagName?.trim()) {
      const createdId = await this.dimensionId("tag", newTagName, actor);
      if (createdId !== null && !ids.includes(createdId)) ids.push(createdId);
    }
    await this.db.transaction([
      { sql: "DELETE FROM account_tags WHERE account_id = ?", params: [accountId] },
      ...ids.map((tagId): SqlStatement => ({ sql: "INSERT OR IGNORE INTO account_tags (account_id, tag_id) VALUES (?, ?)", params: [accountId, tagId] })),
    ]);
  }

  async cryptoHoldings(accountId: number): Promise<CryptoHoldingRow[]> {
    const rows = await this.db.select<Row>("SELECT * FROM crypto_holdings WHERE account_id = ? ORDER BY id", [accountId]);
    return rows.map((row) => ({ id: Number(row.id), cryptoAssetId: String(row.crypto_asset_id), quantity: String(row.quantity), costBasis: str(row.cost_basis) }));
  }

  private validateCryptoHoldings(holdings: Readonly<NonNullable<AccountInput["cryptoHoldings"]>>): void {
    const seen = new Set<string>();
    for (const holding of holdings) {
      if (!findCryptoAsset(holding.cryptoAssetId)) throw new LedgerError("invalid_entry", "Unknown crypto asset.");
      if (!/^\d{1,20}(?:\.\d{1,10})?$/.test(holding.quantity)) throw new LedgerError("invalid_entry", "Check the quantity.");
      if (holding.costBasis != null && !/^\d{1,18}(?:\.\d{1,2})?$/.test(holding.costBasis)) throw new LedgerError("invalid_entry", "Check the cost basis.");
      if (seen.has(holding.cryptoAssetId)) throw new LedgerError("invalid_entry", "Each asset can appear once.");
      seen.add(holding.cryptoAssetId);
    }
  }

  /** Replaces every crypto holding on the account (spec §13: one row per asset actually held). */
  async setCryptoHoldings(accountId: number, holdings: ReadonlyArray<{ cryptoAssetId: string; quantity: string; costBasis?: string | null }>, actor = "user", expected?: CryptoHoldingRow[]): Promise<void> {
    this.validateCryptoHoldings(holdings);
    const stamp = now();
    const account = await this.account(accountId);
    const guard: SqlStatement[] = expected ? [{
      sql: `INSERT INTO settings(key,value) SELECT NULL,'changed_holdings' WHERE ? <> (
        SELECT json_group_array(json_array(id,crypto_asset_id,quantity,cost_basis)) FROM
        (SELECT id,crypto_asset_id,quantity,cost_basis FROM crypto_holdings WHERE account_id=? ORDER BY id))`,
      params: [JSON.stringify(expected.map(row => [row.id, row.cryptoAssetId, row.quantity, row.costBasis])), accountId],
    }] : [];
    await this.db.transaction([
      ...guard,
      { sql: "DELETE FROM crypto_holdings WHERE account_id = ?", params: [accountId] },
      ...holdings.map((holding): SqlStatement => ({
        sql: "INSERT INTO crypto_holdings (account_id, crypto_asset_id, quantity, cost_basis, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        params: [accountId, holding.cryptoAssetId, holding.quantity, holding.costBasis ?? null, stamp, stamp],
      })),
      this.auditStatement({ actor, action: "update", subjectType: "account", subjectId: account.uuid, summary: account.name, changes: { cryptoHoldings: [null, holdings.length] } }),
    ]);
  }

  async reorderAccounts(ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.transaction(ids.map((id, index) => ({ sql: "UPDATE accounts SET sort_order = ?, updated_at = ? WHERE id = ?", params: [index + 1, now(), id] })));
  }

  /** Records a balance check (余额): one adjustment entry so the computed balance equals what the person sees. Returns the entry id, or null when nothing changes. */
  async adjustBalance(accountId: number, targetCents: number, occurredOn: string, note: string | null = null, actor = "user"): Promise<number | null> {
    const account = await this.account(accountId);
    this.checkNativeCents(targetCents, account.currency);
    if (!isIsoDate(occurredOn) || (account.balanceSnapshot && account.openingBalanceOn && occurredOn < account.openingBalanceOn)) throw new LedgerError("invalid_entry","Choose a valid balance date.",["date_invalid"]);
    if (account.openingBalanceSource === "unknown" || (account.balanceSnapshot && account.openingBalanceOn === occurredOn)) {
      await this.updateAccount(accountId, {openingBalanceCents: targetCents, openingBalanceOn: occurredOn, balanceSnapshot: true}, actor);
      return null;
    }
    const movement = (await postedMovements(this.db, accountId, occurredOn)).get(accountId) ?? 0;
    const delta = adjustmentFor(account.openingBalanceCents + movement, Math.trunc(targetCents));
    if (delta === 0) return null;
    const [id] = await this.createEntry({ kind: "adjustment", amountCents: delta, occurredOn, accountId, category: await this.transferCategory(), description: "Balance adjustment", note }, actor);
    return id;
  }

  /** The account holding imported rows whose account was never known (created on demand). */
  async unassignedAccountId(currency: string): Promise<number> {
    const [row] = await this.db.select<Row>("SELECT id FROM accounts WHERE account_key = ?", [UNASSIGNED_ACCOUNT_KEY]);
    if (row) return Number(row.id);
    const stamp = now();
    await this.db.execute(
      "INSERT INTO accounts (uuid, name, account_type, currency, account_key, opening_balance_source, sort_order, created_at, updated_at) VALUES (?, 'Imported (no account)', 'other', ?, ?, 'unknown', 999, ?, ?)",
      [randomId(), currency, UNASSIGNED_ACCOUNT_KEY, stamp, stamp],
    );
    return this.unassignedAccountId(currency);
  }

  /**
   * Like unassignedAccountId / accountForImport, but writes nothing: the statements that create the account
   * when it does not exist yet (and record that in the operation log), to run INSIDE the caller's own batch,
   * so a batch that fails leaves no account behind (audit A-05). Rows then refer to the account through
   * `(SELECT id FROM accounts WHERE account_key = ?)` with the returned `key`.
   */
  async accountStatementsForImport(info: { key: string | null; institution?: string | null; last4?: string | null; kind?: string | null; currency: string }): Promise<{ key: string; statements: SqlStatement[] }> {
    const key = info.key ?? UNASSIGNED_ACCOUNT_KEY;
    const [row] = await this.db.select<Row>("SELECT id FROM accounts WHERE account_key = ?", [key]);
    if (row) return { key, statements: [] };
    const stamp = now();
    const uuid = randomId();
    if (!info.key) {
      return { key, statements: [{
        sql: "INSERT INTO accounts (uuid, name, account_type, currency, account_key, opening_balance_source, sort_order, created_at, updated_at) VALUES (?, 'Imported (no account)', 'other', ?, ?, 'unknown', 999, ?, ?) ON CONFLICT (account_key) DO NOTHING",
        params: [uuid, info.currency, key, stamp, stamp],
      }] };
    }
    const type: AccountType = info.kind === "checking" || info.kind === "savings" || info.kind === "credit_card" || info.kind === "loan" ? info.kind : "other";
    const base = cleanName(`${info.institution ?? ""}${info.last4 ? ` …${info.last4}` : ""}`) || "Account";
    let name = base;
    for (let n = 2; (await this.db.select<Row>("SELECT 1 FROM accounts WHERE lower(name) = lower(?)", [name])).length > 0; n += 1) name = cleanName(`${base} (${n})`);
    const audit = this.auditStatement({ actor: "import", action: "create", subjectType: "account", subjectId: uuid, summary: name });
    return { key, statements: [
      { sql: "INSERT INTO accounts (uuid, name, account_type, currency, institution, last4, account_key, opening_balance_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?) ON CONFLICT (account_key) DO NOTHING",
        params: [uuid, name, type, info.currency, info.institution ?? null, info.last4 ?? null, key, stamp, stamp] },
      // Only when the account was created by this batch (another import may have created it meanwhile).
      { sql: audit.sql.replace(/ VALUES \((.*)\)$/, " SELECT $1 WHERE EXISTS (SELECT 1 FROM accounts WHERE uuid = ?)"), params: [...(audit.params ?? []), uuid] },
    ] };
  }

  /** The account for an imported statement's account key, created on first import. */
  async accountForImport(info: { key: string | null; institution?: string | null; last4?: string | null; kind?: string | null; currency: string }): Promise<number> {
    if (!info.key) return this.unassignedAccountId(info.currency);
    const [row] = await this.db.select<Row>("SELECT id FROM accounts WHERE account_key = ?", [info.key]);
    if (row) return Number(row.id);
    const type: AccountType = info.kind === "checking" || info.kind === "savings" || info.kind === "credit_card" || info.kind === "loan" ? info.kind : "other";
    const base = cleanName(`${info.institution ?? ""}${info.last4 ? ` …${info.last4}` : ""}`) || "Account";
    let name = base;
    for (let n = 2; (await this.db.select<Row>("SELECT 1 FROM accounts WHERE lower(name) = lower(?)", [name])).length > 0; n += 1) name = cleanName(`${base} (${n})`);
    const stamp = now();
    const uuid = randomId();
    await this.db.transaction([
      { sql: "INSERT INTO accounts (uuid, name, account_type, currency, institution, last4, account_key, opening_balance_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?)",
        params: [uuid, name, type, info.currency, info.institution ?? null, info.last4 ?? null, info.key, stamp, stamp] },
      this.auditStatement({ actor: "import", action: "create", subjectType: "account", subjectId: uuid, summary: name }),
    ]);
    const [created] = await this.db.select<Row>("SELECT id FROM accounts WHERE uuid = ?", [uuid]);
    return Number(created.id);
  }

  // ------------------------------------------------------------------------------ dimensions

  async dimensions(kind: DimensionKind, options: { includeArchived?: boolean } = {}): Promise<Dimension[]> {
    const table = DIMENSION_TABLE[kind];
    const usage = kind === "tag"
      ? "(SELECT COUNT(*) FROM transaction_tags tt JOIN transactions t ON t.id = tt.transaction_id WHERE tt.tag_id = d.id AND t.deleted_at IS NULL)"
      : `(SELECT COUNT(*) FROM transactions t WHERE t.${kind}_id = d.id AND t.deleted_at IS NULL)`;
    const rows = await this.db.select<Row>(`SELECT d.*, ${usage} AS entry_count FROM ${table} d ${options.includeArchived ? "" : "WHERE d.archived_at IS NULL"} ORDER BY d.archived_at IS NOT NULL, d.sort_order, d.name COLLATE NOCASE`);
    return rows.map((row) => ({ id: Number(row.id), uuid: String(row.uuid), name: String(row.name), note: str(row.note), archived: row.archived_at !== null, sortOrder: Number(row.sort_order), entryCount: Number(row.entry_count) }));
  }

  /** Finds a dimension by name (any letter case) or creates it. Null for an empty name. */
  async dimensionId(kind: DimensionKind, name: string | null | undefined, actor = "user"): Promise<number | null> {
    const clean = cleanName(name ?? "", kind === "tag" ? 40 : NAME_MAX);
    if (!clean) return null;
    const table = DIMENSION_TABLE[kind];
    const [row] = await this.db.select<Row>(`SELECT id, archived_at FROM ${table} WHERE name = ? COLLATE NOCASE`, [clean]);
    if (row) {
      if (row.archived_at !== null) await this.db.execute(`UPDATE ${table} SET archived_at = NULL, updated_at = ? WHERE id = ?`, [now(), Number(row.id)]);
      return Number(row.id);
    }
    const stamp = now();
    const uuid = randomId();
    await this.db.transaction([
      { sql: `INSERT INTO ${table} (uuid, name, created_at, updated_at) VALUES (?, ?, ?, ?)`, params: [uuid, clean, stamp, stamp] },
      this.auditStatement({ actor, action: "create", subjectType: kind, subjectId: uuid, summary: clean }),
    ]);
    const [created] = await this.db.select<Row>(`SELECT id FROM ${table} WHERE uuid = ?`, [uuid]);
    return Number(created.id);
  }

  async createDimension(kind: DimensionKind, name: string, note: string | null = null): Promise<Dimension> {
    const clean = cleanName(name, kind === "tag" ? 40 : NAME_MAX);
    if (!clean) throw new LedgerError("invalid_name", "Give it a name.");
    const table = DIMENSION_TABLE[kind];
    if ((await this.db.select<Row>(`SELECT 1 FROM ${table} WHERE name = ? COLLATE NOCASE`, [clean])).length > 0) throw new LedgerError("name_taken", "That name is already used.");
    const id = await this.dimensionId(kind, clean);
    if (note) await this.db.execute(`UPDATE ${table} SET note = ? WHERE id = ?`, [note.trim().slice(0, 500), id]);
    return (await this.dimensions(kind, { includeArchived: true })).find((item) => item.id === id)!;
  }

  async renameDimension(kind: DimensionKind, id: number, name: string, actor = "user"): Promise<void> {
    const clean = cleanName(name, kind === "tag" ? 40 : NAME_MAX);
    if (!clean) throw new LedgerError("invalid_name", "Give it a name.");
    const table = DIMENSION_TABLE[kind];
    const [current] = await this.db.select<Row>(`SELECT uuid, name FROM ${table} WHERE id = ?`, [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    const clash = await this.db.select<Row>(`SELECT id FROM ${table} WHERE name = ? COLLATE NOCASE AND id <> ?`, [clean, id]);
    if (clash.length > 0) throw new LedgerError("name_taken", "That name is already used.");
    await this.db.transaction([
      { sql: `UPDATE ${table} SET name = ?, updated_at = ? WHERE id = ?`, params: [clean, now(), id] },
      this.auditStatement({ actor, action: "update", subjectType: kind, subjectId: String(current.uuid), changes: { name: [current.name, clean] } }),
    ]);
  }

  async setDimensionArchived(kind: DimensionKind, id: number, archived: boolean, actor = "user"): Promise<void> {
    const table = DIMENSION_TABLE[kind];
    const [current] = await this.db.select<Row>(`SELECT uuid, name FROM ${table} WHERE id = ?`, [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    await this.db.transaction([
      { sql: `UPDATE ${table} SET archived_at = ?, updated_at = ? WHERE id = ?`, params: [archived ? now() : null, now(), id] },
      this.auditStatement({ actor, action: archived ? "archive" : "unarchive", subjectType: kind, subjectId: String(current.uuid), summary: String(current.name) }),
    ]);
  }

  /** Moves every entry from one merchant/project/tag to another and removes the first. */
  async mergeDimension(kind: DimensionKind, fromId: number, intoId: number, actor = "user"): Promise<number> {
    if (fromId === intoId) return 0;
    const table = DIMENSION_TABLE[kind];
    const [from] = await this.db.select<Row>(`SELECT uuid, name FROM ${table} WHERE id = ?`, [fromId]);
    const [into] = await this.db.select<Row>(`SELECT uuid, name FROM ${table} WHERE id = ?`, [intoId]);
    if (!from || !into) throw new LedgerError("not_found", "Not found.");
    const [used] = await this.db.select<Row>(kind === "tag" ? "SELECT COUNT(*) AS n FROM transaction_tags WHERE tag_id = ?" : `SELECT COUNT(*) AS n FROM transactions WHERE ${kind}_id = ?`, [fromId]);
    const moved = Number(used?.n ?? 0);
    const statements: SqlStatement[] = kind === "tag"
      ? [
        { sql: "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) SELECT transaction_id, ? FROM transaction_tags WHERE tag_id = ?", params: [intoId, fromId] },
        { sql: "DELETE FROM transaction_tags WHERE tag_id = ?", params: [fromId] },
      ]
      : [{ sql: `UPDATE transactions SET ${kind}_id = ?, updated_at = ? WHERE ${kind}_id = ?`, params: [intoId, now(), fromId] }];
    if (kind === "tag") {
      // Preserve both kinds of tag membership and explicit suppression when rules on the two tags coincide.
      const same = "old.merchant_key IS kept.merchant_key AND old.category IS kept.category AND old.account_id IS kept.account_id AND old.project_id IS kept.project_id";
      statements.push(
        { sql: "INSERT OR IGNORE INTO account_tags (account_id,tag_id) SELECT account_id,? FROM account_tags WHERE tag_id=?", params: [intoId,fromId] },
        { sql: `INSERT OR IGNORE INTO tag_rule_suppressions(rule_id,transaction_id)
          SELECT kept.id,s.transaction_id FROM tag_rules old JOIN tag_rule_suppressions s ON s.rule_id=old.id JOIN tag_rules kept ON ${same} WHERE old.tag_id=? AND kept.tag_id=?`, params:[fromId,intoId] },
        { sql: `UPDATE tag_rules AS kept SET active=1 WHERE kept.tag_id=? AND EXISTS(SELECT 1 FROM tag_rules old WHERE old.tag_id=? AND old.active=1 AND ${same})`, params:[intoId,fromId] },
        { sql: `DELETE FROM tag_rules AS old WHERE old.tag_id=? AND EXISTS(SELECT 1 FROM tag_rules kept WHERE kept.tag_id=? AND ${same})`, params:[fromId,intoId] },
        { sql: "UPDATE tag_rules SET tag_id=? WHERE tag_id=?", params: [intoId,fromId] },
      );
    }
    if (kind === "project") statements.push({ sql: "UPDATE budgets SET project_id = ? WHERE project_id = ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.project_id = ? AND b.period = budgets.period)", params: [intoId, fromId, intoId] });
    await this.db.transaction([
      ...statements,
      { sql: `DELETE FROM ${table} WHERE id = ?`, params: [fromId] },
      this.auditStatement({ actor, action: "merge", subjectType: kind, subjectId: String(into.uuid), summary: `${from.name} → ${into.name}`, changes: { moved: [moved, null] } }),
    ]);
    return moved;
  }

  /** Deletes a merchant/project/tag. Entries keep everything else; the dimension is cleared on them. */
  async deleteDimension(kind: DimensionKind, id: number, actor = "user"): Promise<number> {
    const table = DIMENSION_TABLE[kind];
    const [current] = await this.db.select<Row>(`SELECT uuid, name FROM ${table} WHERE id = ?`, [id]);
    if (!current) throw new LedgerError("not_found", "Not found.");
    const [used] = await this.db.select<Row>(kind === "tag" ? "SELECT COUNT(*) AS n FROM transaction_tags WHERE tag_id = ?" : `SELECT COUNT(*) AS n FROM transactions WHERE ${kind}_id = ?`, [id]);
    const cleared = Number(used?.n ?? 0);
    await this.db.transaction([
      kind === "tag" ? { sql: "DELETE FROM transaction_tags WHERE tag_id = ?", params: [id] }
        : { sql: `UPDATE transactions SET ${kind}_id = NULL, updated_at = ? WHERE ${kind}_id = ?`, params: [now(), id] },
      ...(kind === "project" ? [{ sql: "DELETE FROM budgets WHERE project_id = ?", params: [id] }] : []),
      { sql: `DELETE FROM ${table} WHERE id = ?`, params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: kind, subjectId: String(current.uuid), summary: String(current.name), changes: { entries: [cleared, 0] } }),
    ]);
    return cleared;
  }

  // ------------------------------------------------------------------------------- categories
  // The category tree (migration 0011, docs/architecture/category-hierarchy.md): one `categories` row per
  // category, keyed by name; any depth; the kind belongs to the root; Uncategorized is never a row.

  /**
   * Seeds a book that has never had categories with the default taxonomy, once (setting `category_seed`).
   * Runs on the plain connection, outside any history entry: it is setup, not an edit. Safe to run twice
   * or from two windows: every statement checks the setting inside the same transaction.
   */
  async ensureCategorySeed(): Promise<void> {
    const [row] = await this.base.select<Row>("SELECT value FROM settings WHERE key = 'category_seed'");
    if (row) return;
    await this.base.transaction(defaultSeedStatements());
  }

  /** Every category as stored, seeding the defaults first in a book that has never had any. */
  async categoryRows(): Promise<CategoryRow[]> {
    let rows: Row[];
    try {
      rows = await this.db.select<Row>("SELECT * FROM categories");
    } catch (error) {
      // A book from before migration 0011 that has not been upgraded yet: no categories to offer.
      if (/no such table: categories/.test(String((error as Error)?.message ?? error))) return [];
      throw error;
    }
    if (rows.length === 0) {
      // A book that cannot be written now still reads (an empty tree); the caller's own write reports the problem.
      await this.ensureCategorySeed().catch(() => undefined);
      rows = await this.db.select<Row>("SELECT * FROM categories");
    }
    return rows.map(toCategoryRow);
  }

  /** The person's category tree (lookups, paths, kinds, keys, subtrees). */
  async categoryIndex(): Promise<CategoryTree> {
    return new CategoryTree(await this.categoryRows());
  }

  /** The tree's roots with their children. The argument is ignored (kept for older callers). */
  async categoryTree(_legacy?: readonly string[]): Promise<CategoryNode[]> {
    return (await this.categoryIndex()).roots;
  }

  /** Names in the income tree. The argument is ignored (kept for older callers). */
  async incomeCategories(_legacy?: readonly string[]): Promise<Set<string>> {
    return (await this.categoryIndex()).namesOfKind("income");
  }

  /** The person's current name for a default's key (parent key, then Uncategorized, when it was deleted). */
  async categoryForKey(key: string): Promise<string> {
    return (await this.categoryIndex()).resolveKey(key);
  }

  /** The INSERT of a new category (checks are the caller's: CategoryStore.addCategory). */
  insertCategoryStatement(input: { name: string; parent: string | null; kind: CategoryKindName; key?: string | null; sortOrder: number; hidden?: boolean }): SqlStatement {
    const stamp = now();
    return {
      sql: "INSERT INTO categories (name, parent, system_key, kind, sort_order, hidden, expanded, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
      params: [input.name, input.parent, input.key ?? null, input.kind, input.sortOrder, input.hidden ? 1 : 0, stamp, stamp],
    };
  }

  /** The next sort position among a parent's children (or among the roots). */
  nextSortOrder(tree: CategoryTree, parent: string | null): number {
    const siblings = parent ? tree.get(parent)?.children ?? [] : tree.roots;
    return siblings.reduce((max, node) => Math.max(max, node.sortOrder), 0) + 1;
  }

  /**
   * Moves a category (parent), changes a root's kind, or hides/shows it. Moving under another root gives
   * the whole subtree that root's kind; a move that would make a category its own ancestor is refused
   * (category_cycle). Transfers stays a root; only income and expense roots get a kind from people.
   * The last argument is ignored (kept for older callers).
   */
  async setCategoryMeta(name: string, patch: { parent?: string | null; kind?: CategoryKind; hidden?: boolean }, _legacy?: readonly string[], actor = "user"): Promise<void> {
    const tree = await this.categoryIndex();
    const node = tree.get(name);
    if (!node) throw new LedgerError("not_found", "Category not found.");
    const stamp = now();
    const statements: SqlStatement[] = [];
    let parent = node.parent;
    let kind: CategoryKindName = node.kind;
    if (patch.parent !== undefined && (patch.parent ?? null) !== node.parent) {
      if (patch.parent) {
        const target = tree.get(patch.parent);
        if (!target) throw new LedgerError("not_found", "Parent category not found.");
        if (tree.wouldCycle(node.name, target.name)) throw new LedgerError("category_cycle", "A category cannot be placed inside itself.");
        if (node.key === SYSTEM_KEYS.transfers) throw new LedgerError("category_depth", "Transfers stays at the top level.");
        parent = target.name;
        kind = target.kind;
      } else parent = null;
      statements.push({ sql: "UPDATE categories SET parent = ?, sort_order = ?, updated_at = ? WHERE name = ?", params: [parent, this.nextSortOrder(tree, parent), stamp, node.name] });
    }
    if (patch.kind !== undefined && patch.kind !== node.kind) {
      if (node.parent || parent) throw new LedgerError("category_depth", "A subcategory has its top-level category's tree.");
      if (node.kind === "transfer") throw new LedgerError("category_depth", "Transfers stays a transfer category.");
      if (patch.kind !== "income" && patch.kind !== "expense") throw new LedgerError("invalid_entry", "Choose income or expense.");
      kind = patch.kind;
    }
    if (kind !== node.kind) {
      const names = tree.subtree(node.name);
      statements.push({ sql: `UPDATE categories SET kind = ?, updated_at = ? WHERE name IN (${placeholders(names.length)})`, params: [kind, stamp, ...names] });
      statements.push(...this.syncEntryKindsStatements(names, kind, stamp));
    }
    if (patch.hidden !== undefined && patch.hidden !== node.hidden) {
      statements.push({ sql: "UPDATE categories SET hidden = ?, updated_at = ? WHERE name = ?", params: [patch.hidden ? 1 : 0, stamp, node.name] });
    }
    if (statements.length === 0) return;
    statements.push(this.auditStatement({ actor, action: "update", subjectType: "category", subjectId: node.name,
      changes: Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, [key === "parent" ? node.parent : key === "kind" ? node.kind : node.hidden, value]])) }));
    await this.db.transaction(statements);
  }

  /** Puts siblings in this order (every name must share one parent; others are ignored). */
  async reorderCategories(names: readonly string[]): Promise<void> {
    const tree = await this.categoryIndex();
    const nodes = names.map((name) => tree.get(name)).filter((node): node is CategoryNode => node !== undefined);
    if (nodes.length === 0) return;
    const parent = nodes[0].parent?.toLowerCase() ?? null;
    const siblings = nodes.filter((node) => (node.parent?.toLowerCase() ?? null) === parent);
    const stamp = now();
    await this.db.transaction(siblings.map((node, index) => ({ sql: "UPDATE categories SET sort_order = ?, updated_at = ? WHERE name = ?", params: [index + 1, stamp, node.name] })));
  }

  /** Moves a category one place up (-1) or down (+1) among its siblings. */
  /**
   * Keeps entries' kinds in step with the kind of the category they are in, like Rails'
   * Transaction.sync_kinds_for_category!: a transfer category makes counted entries transfers, an
   * income category makes money in income, an expense category makes counted entries and transfers
   * expenses (refunds for money in). Entries whose kind a person locked are left alone.
   */
  syncEntryKindsStatements(categories: readonly string[], kind: CategoryKindName, stamp = now()): SqlStatement[] {
    if (categories.length === 0) return [];
    const unlocked = `category IN (${placeholders(categories.length)}) AND COALESCE(user_locked_fields, '') NOT LIKE '%"kind"%'`;
    if (kind === "transfer") {
      return [{ sql: `UPDATE transactions SET kind = 'transfer', locally_modified = 1, updated_at = ? WHERE ${unlocked} AND kind IN ('expense', 'income', 'refund')`, params: [stamp, ...categories] }];
    }
    if (kind === "income") {
      return [{ sql: `UPDATE transactions SET kind = 'income', locally_modified = 1, updated_at = ? WHERE ${unlocked} AND kind IN ('expense', 'refund') AND amount_cents > 0`, params: [stamp, ...categories] }];
    }
    return [{ sql: `UPDATE transactions SET kind = CASE WHEN amount_cents > 0 THEN 'refund' ELSE 'expense' END, locally_modified = 1, updated_at = ?
      WHERE ${unlocked} AND kind IN ('expense', 'income', 'refund', 'transfer') AND kind <> CASE WHEN amount_cents > 0 THEN 'refund' ELSE 'expense' END`, params: [stamp, ...categories] }];
  }

  async moveCategoryStep(name: string, step: -1 | 1): Promise<void> {
    const tree = await this.categoryIndex();
    const node = tree.get(name);
    if (!node) throw new LedgerError("not_found", "Category not found.");
    const siblings = (node.parent ? tree.get(node.parent)!.children : tree.roots).map((item) => item.name);
    const index = siblings.indexOf(node.name);
    const swap = index + step;
    if (swap < 0 || swap >= siblings.length) return;
    [siblings[index], siblings[swap]] = [siblings[swap], siblings[index]];
    const stamp = now();
    await this.db.transaction(siblings.map((item, position) => ({ sql: "UPDATE categories SET sort_order = ?, updated_at = ? WHERE name = ?", params: [position + 1, stamp, item] })));
  }

  /** Saves whether a category is shown expanded (a view preference: not an edit, never synced). */
  async setCategoryExpanded(name: string, expanded: boolean): Promise<void> {
    await this.db.execute("UPDATE categories SET expanded = ? WHERE name = ?", [expanded ? 1 : 0, name]);
  }

  /** A rename everywhere the category is held: its row, its children, budgets and schedules (FinanceStore adds entries and rules). */
  renameCategoryMetaStatements(from: string, to: string): SqlStatement[] {
    const stamp = now();
    return [
      { sql: "UPDATE categories SET name = ?, updated_at = ? WHERE name = ?", params: [to, stamp, from] },
      { sql: "UPDATE categories SET parent = ?, updated_at = ? WHERE parent = ?", params: [to, stamp, from] },
      { sql: "UPDATE budgets SET category = ?, updated_at = ? WHERE category = ?", params: [to, stamp, from] },
      { sql: "UPDATE recurring_rules SET template = json_set(template, '$.category', ?), updated_at = ? WHERE json_extract(template, '$.category') = ? COLLATE NOCASE", params: [to, stamp, from] },
    ];
  }

  /**
   * Removing a category from the tree: its children move up to its parent in its place (keeping their
   * order), its budgets move to `destination` unless that already has one for the period (then they
   * go), and schedules follow the entries.
   */
  deleteCategoryMetaStatements(tree: CategoryTree, name: string, destination: string, childrenMoved = false): SqlStatement[] {
    const node = tree.get(name);
    if (!node) return [];
    const stamp = now();
    // `childrenMoved`: a merge has already given the children to the destination.
    const siblings = (node.parent ? tree.get(node.parent)!.children : tree.roots).flatMap((item) => (item === node ? (childrenMoved ? [] : node.children) : [item]));
    const toUncategorized = destination === UNCATEGORIZED;
    return [
      { sql: "DELETE FROM categories WHERE name = ?", params: [node.name] },
      ...siblings.map((item, index) => ({ sql: "UPDATE categories SET parent = ?, sort_order = ?, updated_at = ? WHERE name = ?", params: [node.parent, index + 1, stamp, item.name] })),
      ...(toUncategorized ? [] : [{
        sql: "UPDATE budgets SET category = ?, updated_at = ? WHERE category = ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.category = ? AND b.period = budgets.period AND COALESCE(b.project_id, 0) = COALESCE(budgets.project_id, 0))",
        params: [destination, stamp, node.name, destination],
      }]),
      { sql: "DELETE FROM budgets WHERE category = ?", params: [node.name] },
      { sql: "UPDATE recurring_rules SET template = json_set(template, '$.category', ?), updated_at = ? WHERE json_extract(template, '$.category') = ? COLLATE NOCASE", params: [destination, stamp, node.name] },
    ];
  }

  // ---------------------------------------------------------------------------------- entries

  private async manualContainerId(currency: string): Promise<number> {
    const [row] = await this.db.select<Row>("SELECT id FROM statements WHERE sha256 = ?", [MANUAL_CONTAINER_SHA]);
    if (row) return Number(row.id);
    // One hidden statement row per book holds manual entries, so transactions.statement_id stays NOT NULL
    // without a table rebuild. It has no import batch, so the import trigger never fires for it.
    await this.db.execute(
      "INSERT INTO statements (filename, currency, sha256, transaction_count, imported_at, source, source_format, source_sha256) VALUES ('', ?, ?, 0, ?, 'local', 'manual', ?) ON CONFLICT(sha256) DO NOTHING",
      [currency, MANUAL_CONTAINER_SHA, now(), MANUAL_CONTAINER_SHA],
    );
    return this.manualContainerId(currency);
  }

  private async categoryKindOf(name: string): Promise<CategoryKindName | "any"> {
    return (await this.categoryIndex()).kindOf(name) ?? "any";
  }

  /** The stored spelling of a known category, Uncategorized, or null for anything else. */
  private async knownCategory(name: string | null | undefined): Promise<string | null> {
    const clean = normalizeCategoryName(name ?? "");
    if (!clean) return null;
    if (clean.toLowerCase() === UNCATEGORIZED.toLowerCase()) return UNCATEGORIZED;
    return (await this.categoryIndex()).canonical(clean);
  }

  /** The category transfer legs get: the chosen one when it is in the transfer tree, else Transfers (by key). */
  private async transferCategory(chosen?: string | null): Promise<string> {
    const tree = await this.categoryIndex();
    return chosen && tree.kindOf(chosen) === "transfer" ? tree.canonical(chosen)! : tree.resolveKey(SYSTEM_KEYS.transfers);
  }

  /** 1 when the category is in the Business subtree (flagged for tax review, as in Rails), else 0. */
  private async businessFlag(category: string | null | undefined): Promise<number> {
    const tree = await this.categoryIndex();
    return category && tree.isWithin(category, tree.nameForKey(SYSTEM_KEYS.business)) ? 1 : 0;
  }

  /** Carries forward the bank amounts when editing a transfer from either side. Only a change to the
   * sending amount or the two accounts requires a new destination figure on a cross-currency edit. */
  private existingTransferInput(input: EntryInput, before: EntryDetail): EntryInput {
    if ((input.kind !== "transfer" && input.kind !== "card_payment") || !before.counterpart) return input;
    const debit = before.amountCents < 0 ? before : before.counterpart;
    const credit = before.amountCents < 0 ? before.counterpart : before;
    if (input.accountId !== debit.accountId || input.toAccountId !== credit.accountId) return input;
    const unchanged = Math.abs(input.amountCents) === Math.abs(debit.amountCents);
    return {
      ...input, feeCents: input.feeCents ?? before.counterpart.feeCents,
      destinationAmountCents: input.destinationAmountCents ?? (unchanged ? credit.amountCents : undefined)
    };
  }

  private async entryCurrency(id: number): Promise<string | null> {
    const [row]=await this.db.select<Row>(`SELECT CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END AS code
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN statements s ON s.id=t.statement_id
      LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id WHERE t.id=?`,[id]);
    return row ? str(row.code) : null;
  }

  /** Validates a manual entry and returns the problems found (empty when it can be saved). */
  async validate(input: EntryInput, editingId?: number): Promise<LedgerEntryProblem[]> {
    const editingTransfer = editingId && (input.kind === "transfer" || input.kind === "card_payment") ? await this.entry(editingId) : null;
    if (editingTransfer) input = this.existingTransferInput(input, editingTransfer);
    const category = await this.knownCategory(input.category);
    let refundOf: { amountMinor: number; refundedMinor: number } | null | undefined;
    if (input.kind === "refund" && input.refundOf !== undefined) {
      if (input.refundOf === null) refundOf = null;
      else {
        const [target] = await this.db.select<Row>(`SELECT t.amount_cents FROM transactions t JOIN accounts a ON a.id=t.account_id
          LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id LEFT JOIN statements s ON s.id=t.statement_id
          WHERE t.id=? AND t.deleted_at IS NULL AND t.amount_cents<0 AND (CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END)
          =(SELECT currency FROM accounts WHERE id=?)`, [input.refundOf,input.accountId]);
        const refunded = await this.refundedCents(input.refundOf, editingId);
        refundOf = target ? { amountMinor: Number(target.amount_cents), refundedMinor: refunded } : null;
      }
    }
    const problems: LedgerEntryProblem[] = entryProblems({
      kind: input.kind, amountMinor: Number.isFinite(input.amountCents) ? input.amountCents : null, occurredOn: input.occurredOn, accountId: input.accountId, toAccountId: input.toAccountId,
      categoryKind: category ? await this.categoryKindOf(category) : null, refundOf,
    });
    const accountIds = [input.accountId, ...(input.toAccountId ? [input.toAccountId] : [])];
    for (const id of accountIds) {
      const [a] = await this.db.select<Row>("SELECT currency FROM accounts WHERE id=?", [id]);
      if (!a && !problems.includes("account_required")) problems.push("account_required");
      if (a && id===input.accountId && Number.isFinite(input.amountCents) && input.amountCents % (10 ** Math.max(0,2-currencyExponent(String(a.currency)))) !== 0) problems.push("amount_precision");

    }
    if ((input.kind === "transfer" || input.kind === "card_payment") && input.toAccountId && !problems.includes("account_required")) {
      const [from, to] = await Promise.all([this.account(input.accountId), this.account(input.toAccountId)]);
      // Same currency, no fee: the two legs are equal and opposite (transferLegs) — nothing new to
      // validate. Otherwise (a different currency, or a same-currency transfer with a fee) there is no
      // exchange rate to derive the destination leg from here, so it must be given explicitly.
      const other = editingTransfer?.counterpart;
      const debit = editingTransfer && other ? (editingTransfer.amountCents < 0 ? editingTransfer : other) : null;
      const credit = editingTransfer && other ? (editingTransfer.amountCents < 0 ? other : editingTransfer) : null;
      const legacyUnequal = from.currency === to.currency && other?.feeCents == null && debit?.accountId === from.id && credit?.accountId === to.id &&
        Math.abs(debit.amountCents) !== credit.amountCents;
      const keepLegacy = legacyUnequal && input.feeCents == null && debit.amountCents === -Math.abs(input.amountCents) && credit.amountCents === input.destinationAmountCents;
      if (legacyUnequal || from.currency !== to.currency || (input.feeCents != null && input.feeCents !== 0) || input.destinationAmountCents != null) {
        const fee = input.feeCents ?? 0;
        const amount = Math.abs(input.amountCents);
        const destination = input.destinationAmountCents;
        const sourceQuantum = 10 ** Math.max(0, 2 - currencyExponent(from.currency));
        const targetQuantum = 10 ** Math.max(0, 2 - currencyExponent(to.currency));
        if (amount % sourceQuantum || fee % sourceQuantum || (destination != null && destination % targetQuantum) || !Number.isSafeInteger(fee) || fee < 0 || fee >= amount || destination == null || !Number.isSafeInteger(destination) || destination <= 0 ||
          (from.currency === to.currency && destination !== amount - fee && !keepLegacy)) {
          problems.push("destination_amount_required");
        }
      }
    }
    return problems;
  }

  private async refundedCents(expenseId: number, exceptRefundId?: number): Promise<number> {
    const [row] = await this.db.select<Row>(
      `SELECT COALESCE(SUM(l.amount_cents), 0) AS total FROM transaction_links l JOIN transactions r ON r.id = l.from_transaction_id
       WHERE l.link_type = 'refund_of' AND l.to_transaction_id = ? AND l.status = 'confirmed' AND r.deleted_at IS NULL AND r.id <> ?`, [expenseId, exceptRefundId ?? -1]);
    return Number(row.total);
  }

  /**
   * Creates a manual entry. Transfers and card payments create two legs and their link in one
   * statement; a refund with `refundOf` creates its link in the same statement. Returns the new ids.
   */
  async prepareEntry(input: EntryInput, actor = "user", origin: "manual" | "recurring" = "manual", recurrence?: { ruleId: number; on: string }): Promise<{ uuids: string[]; statements: SqlStatement[] }> {
    if (!isTransactionKind(input.kind)) throw new LedgerError("invalid_entry", "Unknown kind.", ["kind_invalid"]);
    const problems = await this.validate(input);
    if (problems.length > 0) throw new LedgerError(problems.includes("refund_too_large") ? "refund_too_large" : "invalid_entry", `Cannot save: ${problems.join(", ")}`, problems);
    const account = await this.account(input.accountId);
    const containerId = await this.manualContainerId(account.currency);
    const merchantId = await this.dimensionId("merchant", input.merchant, actor);
    const projectId = await this.dimensionId("project", input.project, actor);
    const stamp = now();
    const time = input.time && /^[0-2]\d:[0-5]\d$/.test(input.time) ? input.time : null;
    const note = input.note?.trim().slice(0, 500) || null;
    const columns = "statement_id, account_id, booked_on, occurred_at_time, description, amount_cents, category, kind, entry_origin, merchant_id, project_id, note, currency, direction, category_source, validation_status, locally_modified, user_locked_fields, recurring_rule_id, recurring_on, link_group, link_hint, link_target_id, updated_at, uuid";
    const rowValues = (values: { accountId: number; amount: number; category: string; kind: TransactionKind; description: string; currency?: string; linkGroup?: string | null; linkHint?: string | null; linkTarget?: number | null; uuid: string }) => [
      containerId, values.accountId, input.occurredOn, time, values.description, values.amount, values.category, values.kind, origin, merchantId, projectId, note, values.currency ?? account.currency,
      values.amount < 0 ? "debit" : values.amount > 0 ? "credit" : "zero", "user", "user_confirmed", 1, JSON.stringify(["category", "kind"]),
      recurrence?.ruleId ?? null, recurrence?.on ?? null, values.linkGroup ?? null, values.linkHint ?? null, values.linkTarget ?? null, stamp, values.uuid,
    ];
    const group = randomId();
    // The entry's own id is chosen here, so its tags and its operation-log event can be written with it.
    const uuid = randomId();
    const uuids = [uuid];
    let params: unknown[];
    let first: { amountCents: number; category: string; description: string };
    if (input.kind === "transfer" || input.kind === "card_payment") {
      const to = await this.account(input.toAccountId!);
      const kind = transferKind(to.type);
      // Cross-currency (or fee-bearing) transfers have no rate to derive the destination leg from
      // here, so validate() already required an explicit destinationAmountCents; the source leg
      // always moves the full amount (the fee is absorbed out of that account), mirroring
      // Finance::Ledger#transfer_amounts (app/services/finance/ledger.rb).
      const legs = account.currency !== to.currency || input.feeCents
        ? { from: -Math.abs(input.amountCents), to: Math.abs(input.destinationAmountCents!) }
        : transferLegs(input.amountCents);
      const description = input.description?.trim() || `${account.name} → ${to.name}`;
      uuids.push(randomId());
      const transfers = await this.transferCategory(input.category);
      params = [
        ...rowValues({ accountId: account.id, amount: legs.from, category: transfers, kind, description, linkGroup: group, uuid }),
        ...rowValues({ accountId: to.id, currency: to.currency, amount: legs.to, category: transfers, kind, description, linkGroup: group, linkHint: kind, uuid: uuids[1] }),
      ];
      first = { amountCents: legs.from, category: transfers, description };
    } else {
      const category = categoryKindFor(input.kind) === null ? await this.transferCategory(input.category) : (await this.knownCategory(input.category)) ?? (input.kind === "income" ? await this.categoryForKey(SYSTEM_KEYS.income) : UNCATEGORIZED);
      const amount = input.kind === "adjustment" ? Math.trunc(input.amountCents) : signedAmount(input.kind, input.amountCents);
      const description = input.description?.trim() || (input.merchant?.trim() || category);
      params = rowValues({ accountId: account.id, amount, category, kind: input.kind, description, linkHint: input.kind === "refund" && input.refundOf ? "refund_of" : null, linkTarget: input.kind === "refund" ? input.refundOf ?? null : null, uuid });
      first = { amountCents: amount, category, description };
    }
    const perRow = columns.split(",").length;
    const tagIds = await this.tagIds(input.tags ?? [], actor);
    const mine = `uuid IN (${placeholders(uuids.length)})`;
    const event = this.auditStatement({
      actor, action: "create", subjectType: "transaction", subjectId: uuid, summary: `${input.kind} ${first.description}`,
      changes: { kind: [null, input.kind], amountCents: [null, first.amountCents], account: [null, account.name], occurredOn: [null, input.occurredOn], category: [null, first.category] },
    });
    // One transaction: the entry (both legs of a transfer), the link its insert creates, its tags, the
    // clearing of the insert-time helpers, the container's count and the operation-log event apply
    // together or not at all, so a failed save can be retried without adding the entry twice.
    // The helpers must never outlive the INSERT (migration 0009).
    return { uuids, statements: [
        { sql: `INSERT INTO transactions (${columns}) VALUES ${uuids.map(() => `(${placeholders(perRow)})`).join(", ")}`, params },
        ...(uuids.length === 2 && input.feeCents != null ? [{ sql: "UPDATE transaction_links SET transfer_fee_cents=? WHERE from_transaction_id=(SELECT id FROM transactions WHERE uuid=?) AND to_transaction_id=(SELECT id FROM transactions WHERE uuid=?)", params: [input.feeCents, ...uuids] }] : []),
        { sql: `UPDATE transactions SET link_group = NULL, link_hint = NULL, link_target_id = NULL WHERE ${mine}`, params: uuids },
        ...tagIds.map((tagId) => ({ sql: `INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) SELECT id, ? FROM transactions WHERE ${mine}`, params: [tagId, ...uuids] })),
        // Undo names rows by id, which only the INSERT above knows; the log is append-only, so it is computed here.
        { sql: event.sql.replace(/\?\)$/, `(SELECT json_array(json_object('op', 'soft_delete', 'ids', json_group_array(id))) FROM (SELECT id FROM transactions WHERE ${mine} ORDER BY id)))`),
          params: [...(event.params ?? []).slice(0, -1), ...uuids] },
        { sql: "UPDATE statements SET transaction_count = (SELECT COUNT(*) FROM transactions WHERE statement_id = ?) WHERE id = ?", params: [containerId, containerId] },
    ] };
  }

  async createEntry(input: EntryInput, actor = "user", origin: "manual" | "recurring" = "manual", recurrence?: { ruleId: number; on: string }): Promise<number[]> {
    const { uuids, statements } = await this.prepareEntry(input, actor, origin, recurrence);
    try {
      await this.db.transaction(statements);
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      if (message.includes("refund_too_large")) throw new LedgerError("refund_too_large", "The refunds would be larger than the expense.", ["refund_too_large"]);
      if (message.includes("refund_target_invalid")) throw new LedgerError("invalid_entry", "That expense cannot be refunded.", ["refund_target_required"]);
      throw error;
    }
    const written = await this.db.select<Row>(`SELECT id, uuid FROM transactions WHERE uuid IN (${placeholders(uuids.length)})`, uuids);
    if (written.length !== uuids.length) throw new LedgerError("invalid_entry", "The entry could not be read back.");
    return uuids.map((value) => Number(written.find((row) => row.uuid === value)!.id));
  }

  /** One entry with its links (transfer counterpart, refund target, refunds received). */
  async entry(id: number): Promise<EntryDetail> {
    const [row] = await this.db.select<Row>(`${ENTRY_SELECT} WHERE t.id = ?`, [id]);
    if (!row) throw new LedgerError("not_found", "Entry not found.");
    const links = await this.db.select<Row>("SELECT * FROM transaction_links WHERE (from_transaction_id = ? OR to_transaction_id = ?) AND status = 'confirmed'", [id, id]);
    let counterpart: EntryDetail["counterpart"] = null;
    let refundOf: EntryDetail["refundOf"] = null;
    const refunds: EntryDetail["refunds"] = [];
    for (const link of links) {
      const otherId = Number(link.from_transaction_id) === id ? Number(link.to_transaction_id) : Number(link.from_transaction_id);
      if (!otherId) continue;
      const [other] = await this.db.select<Row>("SELECT t.id, t.account_id, t.amount_cents, t.description, t.booked_on, t.deleted_at, a.name AS account_name FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id WHERE t.id = ?", [otherId]);
      if (!other) continue;
      if (link.link_type === "transfer" || link.link_type === "card_payment") {
        counterpart = { id: otherId, accountId: Number(other.account_id), accountName: String(other.account_name ?? ""), amountCents: Number(other.amount_cents), feeCents: link.transfer_fee_cents == null ? null : Number(link.transfer_fee_cents) };
      } else if (link.link_type === "refund_of") {
        if (Number(link.from_transaction_id) === id) refundOf = { id: otherId, description: String(other.description), amountCents: Number(other.amount_cents) };
        else if (other.deleted_at === null) refunds.push({ id: otherId, amountCents: Number(link.amount_cents ?? other.amount_cents), occurredOn: String(other.booked_on) });
      }
    }
    const amountCents = Number(row.amount_cents);
    const kind = (isTransactionKind(row.kind) ? row.kind : "expense") as TransactionKind;
    return {
      id: Number(row.id), uuid: String(row.uuid), kind, accountId: Number(row.account_id), accountName: String(row.account_name ?? ""), amountCents, occurredOn: String(row.booked_on),
      time: str(row.occurred_at_time), category: String(row.category), description: String(row.description), originalDescription: String(row.original_description ?? row.description),
      note: str(row.note), merchant: str(row.merchant_name), project: str(row.project_name), tags: row.tag_names ? String(row.tag_names).split("\u001f") : [],
      origin: String(row.entry_origin ?? "import"), excluded: Number(row.excluded) === 1, deletedAt: str(row.deleted_at), lockedFields: parseLocked(row.user_locked_fields),
      categorySource: String(row.category_source ?? "legacy"), counterpart, refundOf, refunds,
      refundableCents: kind === "expense" && amountCents < 0 ? Math.max(0, -amountCents - refunds.reduce((sum, item) => sum + item.amountCents, 0)) : 0,
    };
  }

  /**
   * Edits an entry. For a transfer both legs change together (amount, date, accounts, note). The
   * bank's original text never changes; edited fields are locked against automation.
   */
  async updateEntry(id: number, input: EntryInput, actor = "user"): Promise<void> {
    const before = await this.entry(id);
    input = this.existingTransferInput(input, before);
    if (input.kind!=="transfer" && input.kind!=="card_payment" && before.accountId!==input.accountId &&
        (await this.entryCurrency(id))!==(await this.account(input.accountId)).currency) throw new LedgerError("currency_unknown","Moving an entry must preserve its currency.");
    if (before.deletedAt) throw new LedgerError("not_found", "Restore the entry from the trash first.");
    const refundTarget = input.kind === "refund" ? input.refundOf === undefined ? before.refundOf?.id : input.refundOf : undefined;
    const problems = await this.validate({ ...input, refundOf: refundTarget }, id);
    if (problems.length > 0) throw new LedgerError(problems.includes("refund_too_large") ? "refund_too_large" : "invalid_entry", `Cannot save: ${problems.join(", ")}`, problems);
    const merchantId = await this.dimensionId("merchant", input.merchant, actor);
    const projectId = await this.dimensionId("project", input.project, actor);
    const time = input.time && /^[0-2]\d:[0-5]\d$/.test(input.time) ? input.time : null;
    const note = input.note?.trim().slice(0, 500) || null;
    const stamp = now();
    const locked = new Set(before.lockedFields);
    const undo: UndoStep[] = [];
    const statements: SqlStatement[] = [];
    let tagged: number[] = [id];
    const nameOf = async (table: "merchants" | "projects", key: number | null) => (key === null ? null : String((await this.db.select<Row>(`SELECT name FROM ${table} WHERE id = ?`, [key]))[0].name));
    // The entry as it will read once saved, for the operation log.
    let after = { kind: before.kind, amountCents: before.amountCents, occurredOn: input.occurredOn, category: before.category, description: before.description, note,
      merchant: await nameOf("merchants", merchantId), project: await nameOf("projects", projectId), accountName: before.accountName, tags: before.tags };
    const snapshot = async (entryId: number) => {
      const [row] = await this.db.select<Row>("SELECT category, kind, description, merchant_id, project_id, note, account_id, amount_cents, booked_on, occurred_at_time, user_locked_fields, category_source FROM transactions WHERE id = ?", [entryId]);
      return row;
    };
    if (input.kind === "transfer" || input.kind === "card_payment") {
      const fromId = before.amountCents < 0 ? before.id : before.counterpart?.id ?? before.id;
      const toId = before.amountCents < 0 ? before.counterpart?.id ?? null : before.id;
      const to = await this.account(input.toAccountId!);
      const kind = transferKind(to.type);
      const legs = input.destinationAmountCents != null ? { from: -Math.abs(input.amountCents), to: input.destinationAmountCents } : transferLegs(input.amountCents);
      const from = await this.account(input.accountId);
      const description = input.description?.trim() || `${from.name} → ${to.name}`;
      if (!toId || fromId === toId) throw new LedgerError("invalid_entry", "Missing paired transfer leg.");
      const originalDebit = before.amountCents < 0 ? before : before.counterpart!;
      const originalCredit = before.amountCents < 0 ? before.counterpart! : before;
      statements.push({
        sql: `UPDATE history_state SET conflict=NOT EXISTS (SELECT 1 FROM transaction_links l JOIN transactions d ON d.id=l.from_transaction_id
        JOIN transactions c ON c.id=l.to_transaction_id WHERE d.id=? AND c.id=? AND d.account_id=? AND c.account_id=? AND d.amount_cents=? AND c.amount_cents=?
        AND d.deleted_at IS NULL AND c.deleted_at IS NULL AND l.status='confirmed' AND l.link_type IN ('transfer','card_payment') AND l.transfer_fee_cents IS ?) WHERE id=1`,
        params: [fromId, toId, originalDebit.accountId, originalCredit.accountId, originalDebit.amountCents, originalCredit.amountCents, before.counterpart?.feeCents ?? null]
      });
      for (const legId of [fromId, toId].filter((value): value is number => value !== null)) {
        const row = await snapshot(legId);
        undo.push({ op: "set", table: "transactions", id: legId, fields: { kind: row.kind, description: row.description, merchant_id: row.merchant_id, project_id: row.project_id, note: row.note, account_id: row.account_id } });
      }
      // Both legs and their link change together.
      const ids = [fromId, ...(toId ? [toId] : [])];
      tagged = ids;
      const changedMoney = `SELECT id FROM transactions WHERE (id=? AND (account_id IS NOT ? OR amount_cents IS NOT ? OR currency IS NOT ? OR booked_on IS NOT ?))
        OR (id=? AND (account_id IS NOT ? OR amount_cents IS NOT ? OR currency IS NOT ? OR booked_on IS NOT ?))`;
      const proposed = [fromId, from.id, legs.from, from.currency, input.occurredOn, toId, to.id, legs.to, to.currency, input.occurredOn];
      statements.push(protectLocalSettlement(changedMoney, proposed),
        {
          sql: `UPDATE history_state SET conflict=EXISTS (SELECT 1 FROM transactions t JOIN (${changedMoney}) changed ON t.id=changed.id
          WHERE t.remote_id IS NOT NULL OR t.entry_origin NOT IN ('manual','recurring') OR t.original_currency IS NOT NULL
          OR EXISTS (SELECT 1 FROM fx_transaction_evidence WHERE transaction_id=t.id)) WHERE id=1`, params: proposed
        });
      const transfers = await this.transferCategory(input.category);
      after = { ...after, amountCents: id === fromId ? legs.from : legs.to, kind, category: transfers, description, accountName: id === fromId ? from.name : to.name };
      statements.push({ sql:
        `UPDATE transactions SET
           account_id = CASE id WHEN ? THEN ? ELSE ? END,
           currency = CASE id WHEN ? THEN ? ELSE ? END,
           amount_cents = CASE id WHEN ? THEN ? ELSE ? END,
           direction = CASE id WHEN ? THEN 'debit' ELSE 'credit' END,
           booked_on = ?, occurred_at_time = ?, kind = ?, category = ?, description = ?, note = ?, merchant_id = ?, project_id = ?, locally_modified = 1, updated_at = ?
         WHERE id IN (${placeholders(ids.length)})`,
        params: [fromId, from.id, to.id, fromId, from.currency, to.currency, fromId, legs.from, legs.to, fromId, input.occurredOn, time, kind, transfers, description, note, merchantId, projectId, stamp, ...ids],
      }, { sql: "UPDATE transaction_links SET link_type = ?, amount_cents = ?,transfer_fee_cents=? WHERE from_transaction_id = ? AND link_type IN ('transfer', 'card_payment')", params: [kind, legs.to, input.feeCents ?? null, fromId] });
    } else {
      const category = categoryKindFor(input.kind) === null ? await this.transferCategory(input.category) : (await this.knownCategory(input.category)) ?? (input.kind === "income" ? await this.categoryForKey(SYSTEM_KEYS.income) : UNCATEGORIZED);
      const amount = input.kind === "adjustment" ? Math.trunc(input.amountCents) : signedAmount(input.kind, input.amountCents);
      const description = input.description?.trim() || before.description;
      const row = await snapshot(id);
      undo.push({ op: "set", table: "transactions", id, fields: { category: row.category, kind: row.kind, description: row.description, merchant_id: row.merchant_id, project_id: row.project_id, note: row.note, account_id: row.account_id, user_locked_fields: row.user_locked_fields, category_source: row.category_source } });
      if (category !== before.category) locked.add("category");
      if (input.kind !== before.kind) locked.add("kind");
      if (description !== before.description) locked.add("description");
      if ((input.merchant ?? null) !== before.merchant) locked.add("merchant");
      if ((input.project ?? null) !== before.project) locked.add("project");
      if (input.accountId !== before.accountId) locked.add("account");
      // Imported rows keep the bank's amount and date (they are evidence); manual entries change freely.
      const manual = before.origin === "manual" || before.origin === "recurring";
      statements.push(protectLocalSettlement(`SELECT id FROM transactions WHERE id=? AND (kind IS NOT ? OR account_id IS NOT ?
        OR (? AND (amount_cents IS NOT ? OR booked_on IS NOT ?)))`, [id,input.kind,input.accountId,manual ? 1 : 0,amount,input.occurredOn]));
      after = { ...after, ...(manual ? { amountCents: amount } : { occurredOn: before.occurredOn }), kind: input.kind, category, description, accountName: (await this.account(input.accountId)).name };
      statements.push({
        sql: `UPDATE transactions SET account_id = ?, ${manual ? "amount_cents = ?, booked_on = ?, direction = ?," : ""} occurred_at_time = ?, kind = ?, category = ?, description = ?, note = ?, merchant_id = ?, project_id = ?,
           category_source = CASE WHEN category <> ? THEN 'user' ELSE category_source END, user_locked_fields = ?, locally_modified = 1, tax_review = CASE WHEN ? = 1 THEN 1 ELSE tax_review END,
           link_hint = ?, link_target_id = ?, updated_at = ? WHERE id = ?`,
        params: [input.accountId, ...(manual ? [amount, input.occurredOn, amount < 0 ? "debit" : amount > 0 ? "credit" : "zero"] : []), time, input.kind, category, description, note, merchantId, projectId,
          category, JSON.stringify([...locked]), await this.businessFlag(category), input.kind === "refund" ? "refund_of" : null, refundTarget ?? null, stamp, id],
      });
    }
    if (input.tags) {
      const tagIds = await this.tagIds(input.tags, actor);
      statements.push(...await tagRuleRemovalSuppressions(this.db, tagged, { keep: tagIds }));
      statements.push(...LedgerStore.tagStatements(tagged, tagIds, false));
      after.tags = tagIds.length === 0 ? [] : (await this.db.select<Row>(`SELECT name FROM tags WHERE id IN (${placeholders(tagIds.length)})`, tagIds)).map((row) => String(row.name));
    }
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of ["kind", "amountCents", "occurredOn", "category", "description", "note", "merchant", "project", "accountName"] as const) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[key] = [before[key], after[key]];
    }
    if (JSON.stringify([...before.tags].sort()) !== JSON.stringify([...after.tags].sort())) changes.tags = [before.tags, after.tags];
    // The edit, its tags and the record that can undo it: one transaction.
    await this.db.transaction([...statements, this.auditStatement({ actor, action: "update", subjectType: "transaction", subjectId: before.uuid, summary: after.description, changes, undo })]);
  }

  /** The entry and, for a transfer, its other leg (they always move together). */
  private async withCounterparts(ids: readonly number[]): Promise<number[]> {
    const all = new Set(ids);
    for (const id of ids) {
      const links = await this.db.select<Row>("SELECT from_transaction_id, to_transaction_id FROM transaction_links WHERE link_type IN ('transfer', 'card_payment') AND status = 'confirmed' AND (from_transaction_id = ? OR to_transaction_id = ?)", [id, id]);
      for (const link of links) {
        all.add(Number(link.from_transaction_id));
        if (link.to_transaction_id !== null) all.add(Number(link.to_transaction_id));
      }
    }
    return [...all];
  }

  /** Moves entries to the trash (回收站). A transfer's two legs go together. Returns the ids moved. */
  async deleteEntries(ids: readonly number[], actor = "user", batchId: string | null = null): Promise<number[]> {
    const targets = await this.withCounterparts(ids);
    if (targets.length === 0) return [];
    const live = (await this.db.select<Row>(`SELECT id, uuid, description FROM transactions WHERE id IN (${placeholders(targets.length)}) AND deleted_at IS NULL`, targets));
    const liveIds = live.map((row) => Number(row.id));
    if (liveIds.length === 0) return [];
    const stamp = now();
    await this.db.transaction([
      protectLocalSettlement(`SELECT id FROM transactions WHERE id IN (${placeholders(liveIds.length)})`,liveIds),
      { sql: `UPDATE transactions SET deleted_at = ?, locally_modified = 1, updated_at = ? WHERE id IN (${placeholders(liveIds.length)})`, params: [stamp, stamp, ...liveIds] },
      this.auditStatement({ actor, action: liveIds.length > 1 ? "batch_delete" : "delete", subjectType: "transaction", subjectId: liveIds.length === 1 ? String(live[0].uuid) : null, batchId,
        summary: liveIds.length === 1 ? String(live[0].description) : `${liveIds.length} entries`, undo: [{ op: "restore", ids: liveIds, deletedAt: stamp }] }),
    ]);
    return liveIds;
  }

  async restoreEntries(ids: readonly number[], actor = "user"): Promise<number[]> {
    const targets = await this.withCounterparts(ids);
    const trashed = (await this.db.select<Row>(`SELECT id FROM transactions WHERE id IN (${placeholders(targets.length || 1)}) AND deleted_at IS NOT NULL`, targets.length ? targets : [-1])).map((row) => Number(row.id));
    if (trashed.length === 0) return [];
    await this.db.transaction([
      { sql: `UPDATE transactions SET deleted_at = NULL, updated_at = ? WHERE id IN (${placeholders(trashed.length)})`, params: [now(), ...trashed] },
      this.auditStatement({ actor, action: "restore", subjectType: "transaction", summary: `${trashed.length} entries`, undo: [{ op: "soft_delete", ids: trashed }] }),
    ]);
    return trashed;
  }

  /** Permanently removes entries that are already in the trash. Cannot be undone. */
  async purgeEntries(ids: readonly number[], actor = "user"): Promise<number> {
    const targets = await this.withCounterparts(ids);
    const trashed = (await this.db.select<Row>(`SELECT id, uuid, statement_id FROM transactions WHERE id IN (${placeholders(targets.length || 1)}) AND deleted_at IS NOT NULL`, targets.length ? targets : [-1]));
    if (trashed.length === 0) throw new LedgerError("not_in_trash", "Only entries in the trash can be deleted for good.");
    const list = trashed.map((row) => Number(row.id));
    await this.db.transaction([
      { sql: `DELETE FROM transaction_links WHERE from_transaction_id IN (${placeholders(list.length)}) OR to_transaction_id IN (${placeholders(list.length)})`, params: [...list, ...list] },
      { sql: `DELETE FROM transaction_tags WHERE transaction_id IN (${placeholders(list.length)})`, params: list },
      { sql: `DELETE FROM transactions WHERE id IN (${placeholders(list.length)})`, params: list },
      ...[...new Set(trashed.map((row) => Number(row.statement_id)))].map((statementId) => ({
        sql: "UPDATE statements SET transaction_count = (SELECT COUNT(*) FROM transactions WHERE statement_id = ?) WHERE id = ? AND source_format = 'manual'", params: [statementId, statementId],
      })),
      this.auditStatement({ actor, action: "purge", subjectType: "transaction", summary: `${list.length} entries`, changes: { ids: [trashed.map((row) => String(row.uuid)), null] } }),
    ]);
    return list.length;
  }

  /** Empties the trash. Returns how many entries were removed for good. */
  async emptyTrash(actor = "user"): Promise<number> {
    const ids = (await this.db.select<Row>("SELECT id FROM transactions WHERE deleted_at IS NOT NULL")).map((row) => Number(row.id));
    return ids.length ? this.purgeEntries(ids, actor) : 0;
  }

  async trash(): Promise<EntryDetail[]> {
    const rows = await this.db.select<Row>("SELECT id FROM transactions WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC");
    const out: EntryDetail[] = [];
    for (const row of rows) out.push(await this.entry(Number(row.id)));
    return out;
  }

  /** A new manual entry with the same fields (复制). Transfers copy both legs. Returns the new ids. */
  async duplicateEntry(id: number, occurredOn?: string, actor = "user"): Promise<number[]> {
    const entry = await this.entry(id);
    const transfer = entry.kind === "transfer" || entry.kind === "card_payment";
    const fromLeg = transfer && entry.amountCents > 0 && entry.counterpart ? entry.counterpart : null;
    return this.createEntry({
      kind: entry.kind === "opening_balance" || entry.kind === "ignored" ? "adjustment" : entry.kind,
      amountCents: entry.kind === "adjustment" ? entry.amountCents : Math.abs(fromLeg?.amountCents ?? entry.amountCents),
      ...(transfer && entry.counterpart ? { destinationAmountCents: fromLeg ? entry.amountCents : entry.counterpart.amountCents, feeCents: entry.counterpart.feeCents } : {}),
      occurredOn: occurredOn ?? entry.occurredOn, time: entry.time,
      accountId: fromLeg ? fromLeg.accountId : entry.accountId, toAccountId: transfer ? (fromLeg ? entry.accountId : entry.counterpart?.accountId ?? null) : null,
      category: entry.category, description: entry.description, note: entry.note, merchant: entry.merchant, project: entry.project, tags: entry.tags,
      refundOf: entry.kind === "refund" && entry.refundOf && entry.refundOf.amountCents + entry.amountCents <= 0 ? null : undefined,
    }, actor);
  }

  /** Batch edit (批量编辑): category, merchant, project, account, tags. Locks the fields set. */
  async batchUpdate(ids: readonly number[], patch: { category?: string; merchant?: string | null; project?: string | null; accountId?: number; addTags?: string[]; removeTags?: string[] }, actor = "user", batchId: string | null = null, extra: { categorySource?: string; confidence?: number | null; model?: string | null; lock?: boolean } = {}): Promise<number> {
    if (ids.length === 0) return 0;
    const category = patch.category !== undefined ? await this.knownCategory(patch.category) : undefined;
    if (patch.category !== undefined && !category) throw new LedgerError("invalid_entry", "Unknown category.", ["category_kind"]);
    const merchantId = patch.merchant !== undefined ? await this.dimensionId("merchant", patch.merchant, actor) : undefined;
    const projectId = patch.project !== undefined ? await this.dimensionId("project", patch.project, actor) : undefined;
    // Every entry of the batch, its tags and the records that can undo it: one transaction.
    const statements: SqlStatement[] = [];
    let changed = 0;
    for (const id of ids) {
      const [row] = await this.db.select<Row>("SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL", [id]);
      if (!row) continue;
      const kind = String(row.kind) as TransactionKind;
      const locked = new Set(parseLocked(row.user_locked_fields));
      const sets: string[] = [];
      const params: unknown[] = [];
      const undoFields: Record<string, unknown> = {};
      const written: Record<string, unknown> = {};
      // Automation (AI, rules) never overrides what a person chose.
      const respect = extra.lock === false;
      if (category !== undefined && category !== null && categoryKindFor(kind) !== null && !(respect && locked.has("category"))) {
        sets.push("category = ?", "category_source = ?", "category_confidence = ?", "category_model = ?", "tax_review = CASE WHEN ? = 1 THEN 1 ELSE tax_review END");
        params.push(category, extra.categorySource ?? "user", extra.confidence ?? null, extra.model ?? null, await this.businessFlag(category));
        Object.assign(undoFields, { category: row.category, category_source: row.category_source, category_confidence: row.category_confidence, category_model: row.category_model, tax_review: row.tax_review });
        Object.assign(written, { category, category_source: extra.categorySource ?? "user" });
        if (!respect) locked.add("category");
      }
      if (merchantId !== undefined && !(respect && locked.has("merchant"))) { sets.push("merchant_id = ?"); params.push(merchantId); undoFields.merchant_id = row.merchant_id; written.merchant_id = merchantId; if (!respect) locked.add("merchant"); }
      if (projectId !== undefined && !(respect && locked.has("project"))) { sets.push("project_id = ?"); params.push(projectId); undoFields.project_id = row.project_id; written.project_id = projectId; if (!respect) locked.add("project"); }
      if (patch.accountId !== undefined && kind !== "transfer" && kind !== "card_payment") {
        if (Number(row.account_id)!==patch.accountId && (await this.entryCurrency(id)) !== (await this.account(patch.accountId)).currency) throw new LedgerError("currency_unknown","Moving an entry must preserve its currency.");
        sets.push("account_id = ?"); params.push(patch.accountId); undoFields.account_id = row.account_id; written.account_id = patch.accountId; locked.add("account"); }
      if (sets.length > 0) {
        // The change and the record that can undo it are written together. Locks are put back only
        // while nobody added one since; `locally_modified` stays set (a person may rely on it).
        const lockedAfter = JSON.stringify([...locked]);
        statements.push(
          { sql: `UPDATE transactions SET ${sets.join(", ")}, user_locked_fields = ?, locally_modified = 1, updated_at = ? WHERE id = ?`, params: [...params, lockedAfter, now(), id] },
          this.auditStatement({ actor, action: "batch_update", subjectType: "transaction", subjectId: String(row.uuid), batchId, summary: String(row.description),
            changes: Object.fromEntries(Object.keys(undoFields).filter((key) => key !== "tax_review").map((key) => [key, [undoFields[key], null]])),
            undo: [{ op: "set", table: "transactions", id, fields: undoFields, expect: written, unlessChanged: { user_locked_fields: { from: row.user_locked_fields, to: lockedAfter } } }] }),
        );
        changed += 1;
      }
    }
    const added = await this.tagIds(patch.addTags ?? [], actor);
    const removed = await this.tagIds(patch.removeTags ?? [], actor);
    const tagMarker = statements.length;
    if (added.length || removed.length) statements.push(this.markChangedTags(ids, added, removed, false));
    if (added.length) statements.push(...LedgerStore.tagStatements(ids, added, true));
    for (const tagId of removed) {
      statements.push(...await tagRuleRemovalSuppressions(this.db, ids, { remove: [tagId] }));
      statements.push({ sql: `DELETE FROM transaction_tags WHERE tag_id = ? AND transaction_id IN (${placeholders(ids.length)})`, params: [tagId, ...ids] });
    }
    if (statements.length > 0) {
      const writes = await this.db.transaction(statements);
      if (changed === 0 && (added.length || removed.length)) return writes[tagMarker].rowsAffected;
    }
    return changed;
  }

  /** Sets (or with `add`, adds) tags on entries. */
  async setTags(ids: readonly number[], names: readonly string[], actor = "user", add = false): Promise<void> {
    const tagIds = await this.tagIds(names, actor);
    const statements = add ? [] : await tagRuleRemovalSuppressions(this.db, ids, { keep: tagIds });
    statements.push(this.markChangedTags(ids, tagIds, [], !add), ...LedgerStore.tagStatements(ids, tagIds, add));
    if (statements.length > 0) await this.db.transaction(statements);
  }

  /** Preserve an explicit tag edit on the next Web download. Identical memberships stay eligible for updates. */
  private markChangedTags(ids: readonly number[], wanted: readonly number[], removed: readonly number[], replace: boolean): SqlStatement {
    return {
      sql: `UPDATE transactions SET locally_modified=1, updated_at=?
        WHERE id IN (SELECT value FROM json_each(?)) AND (
          EXISTS (SELECT 1 FROM json_each(?) w WHERE w.value NOT IN (SELECT value FROM json_each(?))
            AND NOT EXISTS (SELECT 1 FROM transaction_tags t WHERE t.transaction_id=transactions.id AND t.tag_id=w.value))
          OR EXISTS (SELECT 1 FROM transaction_tags t WHERE t.transaction_id=transactions.id
            AND (t.tag_id IN (SELECT value FROM json_each(?)) OR (? AND t.tag_id NOT IN (SELECT value FROM json_each(?))))))`,
      params: [now(), JSON.stringify(ids), JSON.stringify(wanted), JSON.stringify(removed), JSON.stringify(removed), replace ? 1 : 0, JSON.stringify(wanted)],
    };
  }

  /** The tags' ids; new names are created. (An unused tag left by an interrupted edit changes no entry.) */
  private async tagIds(names: readonly string[], actor: string): Promise<number[]> {
    const tagIds: number[] = [];
    for (const name of names) {
      const tagId = await this.dimensionId("tag", name, actor);
      if (tagId !== null && !tagIds.includes(tagId)) tagIds.push(tagId);
    }
    return tagIds;
  }

  private static tagStatements(ids: readonly number[], tagIds: readonly number[], add: boolean): SqlStatement[] {
    return ids.flatMap((id) => [
      ...(add ? [] : [{ sql: "DELETE FROM transaction_tags WHERE transaction_id = ?", params: [id] }]),
      ...tagIds.map((tagId) => ({ sql: "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)", params: [id, tagId] })),
    ]);
  }

  /** Expenses that can still be refunded, newest first (for the refund form). */
  async refundCandidates(options: { accountId?: number; currency?: string; query?: string; limit?: number } = {}): Promise<Array<{ id: number; occurredOn: string; description: string; amountCents: number; refundableCents: number; accountName: string; category: string }>> {
    const params: unknown[] = [];
    let where = "t.deleted_at IS NULL AND t.kind = 'expense' AND t.amount_cents < 0";
    if (options.accountId) { where += " AND t.account_id = ?"; params.push(options.accountId); }
    if (options.query) { where += " AND t.description LIKE ?"; params.push(`%${options.query}%`); }
    if (options.currency) {
      where += " AND (CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END)=?";
      params.push(options.currency);
    }
    params.push(options.limit ?? 50);
    const rows = await this.db.select<Row>(`SELECT t.id, t.booked_on, t.description, t.amount_cents, t.category, a.name AS account_name,
        -t.amount_cents - COALESCE((SELECT SUM(l.amount_cents) FROM transaction_links l JOIN transactions r ON r.id = l.from_transaction_id
          WHERE l.link_type = 'refund_of' AND l.to_transaction_id = t.id AND l.status = 'confirmed' AND r.deleted_at IS NULL), 0) AS refundable
      FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN statements s ON s.id=t.statement_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id WHERE ${where} ORDER BY t.booked_on DESC, t.id DESC LIMIT ?`, params);
    return rows.filter((row) => Number(row.refundable) > 0).map((row) => ({
      id: Number(row.id), occurredOn: String(row.booked_on), description: String(row.description), amountCents: Number(row.amount_cents), refundableCents: Number(row.refundable),
      accountName: String(row.account_name ?? ""), category: String(row.category),
    }));
  }

  /** Links an existing money-in row to the expense it refunds (also used by "Organize with AI"). */
  async linkRefund(refundId: number, expenseId: number, actor = "user", batchId: string | null = null, decidedBy: "user" | "ai" | "rule" = "user"): Promise<void> {
    const refund = await this.entry(refundId);
    const expense = await this.entry(expenseId);
    if (refund.deletedAt || expense.deletedAt) throw new LedgerError("not_found", "Restore the entry from the trash first.");
    if (refund.amountCents <= 0 || expense.amountCents >= 0 || expense.kind !== "expense") throw new LedgerError("invalid_entry", "A refund links money in to an expense.", ["refund_target_required"]);
    if (refund.refundOf?.id === expenseId) return;
    const [refundCurrency,expenseCurrency]=await Promise.all([this.entryCurrency(refundId),this.entryCurrency(expenseId)]);
    if (!refundCurrency || refundCurrency!==expenseCurrency) throw new LedgerError("currency_unknown","Refund and expense must use the same currency.");
    if (refund.amountCents > (await this.entry(expenseId)).refundableCents) throw new LedgerError("refund_too_large", "The refunds would be larger than the expense.", ["refund_too_large"]);
    const [row] = await this.db.select<Row>("SELECT kind, category, user_locked_fields, category_source FROM transactions WHERE id = ?", [refundId]);
    const source = decidedBy === "ai" || decidedBy === "rule" ? decidedBy : "user";
    await this.db.transaction([
      { sql: "UPDATE transactions SET kind = 'refund', category = ?, category_source = ?, locally_modified = 1, link_hint = 'refund_of', link_target_id = ?, updated_at = ? WHERE id = ?",
        params: [expense.category, source, expenseId, now(), refundId] },
      this.auditStatement({ actor, action: "link", subjectType: "transaction", subjectId: refund.uuid, batchId, summary: `refund of ${expense.description}`,
        changes: { kind: [row.kind, "refund"], category: [row.category, expense.category] },
        undo: [{ op: "set", table: "transactions", id: refundId, fields: { kind: row.kind, category: row.category, category_source: row.category_source,
          link_hint: "refund_of", link_target_id: refund.refundOf?.id ?? null },
          expect: { kind: "refund", category: expense.category, category_source: source }, expectLink: { link_type: "refund_of", from: refundId, to: expenseId } }] }),
    ]);
  }

  /** Pairs two existing rows (one out, one in, opposite amounts, different accounts) as a transfer or card payment. */
  async linkTransfer(outId: number, inId: number, actor = "user", batchId: string | null = null, decidedBy: "user" | "ai" | "rule" = "user"): Promise<void> {
    const out = await this.entry(outId);
    const inn = await this.entry(inId);
    if (out.deletedAt || inn.deletedAt) throw new LedgerError("not_found", "Restore the entry from the trash first.");
    if (out.amountCents >= 0 || inn.amountCents <= 0 || out.amountCents + inn.amountCents !== 0 || out.accountId === inn.accountId) {
      throw new LedgerError("invalid_entry", "A transfer joins money out and the same amount in, in two different accounts.", ["accounts_same"]);
    }
    const toAccount = await this.account(inn.accountId);
    const kind = transferKind(toAccount.type);
    const rows = await this.db.select<Row>("SELECT id, kind, category, category_source, user_locked_fields FROM transactions WHERE id IN (?, ?)", [outId, inId]);
    const linkUuid = randomId();
    const transfers = await this.transferCategory();
    const undo = rows.map((row): UndoStep => ({ op: "set", table: "transactions", id: Number(row.id), fields: { kind: row.kind, category: row.category, category_source: row.category_source },
      expect: { kind, category: transfers }, expectLink: { link_type: kind, from: outId, to: inId } }));
    await this.db.transaction([
      { sql: "UPDATE transactions SET kind = ?, category = ?, locally_modified = 1, updated_at = ? WHERE id IN (?, ?)", params: [kind, transfers, now(), outId, inId] },
      { sql: "INSERT OR IGNORE INTO transaction_links (uuid, link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by, created_at) VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?)",
        params: [linkUuid, kind, outId, inId, inn.amountCents, decidedBy, now()] },
      this.auditStatement({ actor, action: "link", subjectType: "transaction", subjectId: out.uuid, batchId, summary: `${kind}: ${out.accountName} → ${inn.accountName}`,
        changes: { kind: [`${out.kind}/${inn.kind}`, kind] }, undo: [{ op: "delete_link", uuid: linkUuid }, ...undo] }),
    ]);
  }

  /** Marks an entry as the same economic event as another (the duplicate goes to the trash; the link is kept for audit). */
  async markDuplicate(duplicateId: number, ofId: number, actor = "user", batchId: string | null = null, decidedBy: "user" | "ai" | "rule" = "user"): Promise<void> {
    const duplicate = await this.entry(duplicateId);
    if (duplicate.deletedAt || (await this.entry(ofId)).deletedAt) throw new LedgerError("not_found", "Restore the entry from the trash first.");
    const linkUuid = randomId();
    const stamp = now();
    await this.db.transaction([
      { sql: "INSERT OR IGNORE INTO transaction_links (uuid, link_type, from_transaction_id, to_transaction_id, status, decided_by, created_at) VALUES (?, 'duplicate_of', ?, ?, 'confirmed', ?, ?)",
        params: [linkUuid, duplicateId, ofId, decidedBy, stamp] },
      { sql: "UPDATE transactions SET deleted_at = ?, locally_modified = 1, updated_at = ? WHERE id = ?", params: [stamp, stamp, duplicateId] },
      this.auditStatement({ actor, action: "merge", subjectType: "transaction", subjectId: duplicate.uuid, batchId, summary: `duplicate: ${duplicate.description}`,
        undo: [{ op: "restore", ids: [duplicateId], deletedAt: stamp }, { op: "delete_link", uuid: linkUuid }] }),
    ]);
  }

  /** Sets an entry's kind (e.g. "this was a refund, not income"); keeps or fixes the category. */
  async setKind(id: number, kind: TransactionKind, actor = "user", batchId: string | null = null, extra: { categorySource?: string; lock?: boolean } = {}): Promise<void> {
    const [row] = await this.db.select<Row>("SELECT * FROM transactions WHERE id = ?", [id]);
    if (!row || row.deleted_at !== null) throw new LedgerError("not_found", "Entry not found.");
    const locked = new Set(parseLocked(row.user_locked_fields));
    if (extra.lock === false && locked.has("kind")) return;
    // A category of the transfer tree only fits transfer-like kinds, one of the income tree only income.
    const tree = await this.categoryIndex();
    const current = tree.kindOf(String(row.category));
    const category = categoryKindFor(kind) === null ? await this.transferCategory(String(row.category))
      : current === "transfer" || (kind !== "income" && current === "income") ? UNCATEGORIZED : String(row.category);
    if (extra.lock !== false) locked.add("kind");
    const lockedAfter = JSON.stringify([...locked]);
    await this.db.transaction([
      { sql: "UPDATE transactions SET kind = ?, category = ?, category_source = CASE WHEN category <> ? THEN ? ELSE category_source END, user_locked_fields = ?, locally_modified = 1, updated_at = ? WHERE id = ?",
        params: [kind, category, category, extra.categorySource ?? "user", lockedAfter, now(), id] },
      this.auditStatement({ actor, action: "update", subjectType: "transaction", subjectId: String(row.uuid), batchId, summary: String(row.description), changes: { kind: [row.kind, kind], category: [row.category, category] },
        undo: [{ op: "set", table: "transactions", id, fields: { kind: row.kind, category: row.category, category_source: row.category_source }, expect: { kind, category },
          unlessChanged: { user_locked_fields: { from: row.user_locked_fields, to: lockedAfter } } }] }),
    ]);
  }

  // ------------------------------------------------------------------------------ ledger views

  /** Entries for the pure domain functions (live and trashed; trashed are marked deleted). */
  async ledgerEntries(): Promise<DenominatedEntry[]> {
    const rows = await this.db.select<Row>(`SELECT t.id, t.account_id, t.booked_on, t.amount_cents, t.kind, t.category, t.excluded, t.deleted_at,
        t.settled_into_id, t.bank_posting_status, t.settlement_status, t.settled_amount, t.settled_currency, CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END AS source_currency, e.settlement, e.confirmed, m.name AS merchant, p.name AS project,
        t.recurring_rule_id, t.description,
        (SELECT group_concat(g.name, char(31)) FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.transaction_id = t.id) AS tag_names
      FROM transactions t LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id LEFT JOIN statements s ON s.id=t.statement_id LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN merchants m ON m.id = t.merchant_id LEFT JOIN projects p ON p.id = t.project_id`);
    return rows.map((row) => {
      // multi-currency-ledger.md §4: spending basis = COALESCE(settled_amount, amount) in its currency; the posted
      // component alone moves balances; settled_into rows are not live; cancelled rows are not counted.
      const settled = row.settled_amount == null ? null : decimalToStorageCents(String(row.settled_amount));
      const notRequired = (row.settlement_status ?? "not_required") === "not_required";
      const posting = String(row.bank_posting_status ?? "posted");
      const posts = notRequired ? posting === "posted" || posting === "reversed" : settled !== null;
      const currency = row.settled_amount == null ? str(row.source_currency) : str(row.settled_currency);
      return {
      fx: {settlement: row.settlement ? JSON.parse(String(row.settlement)) : null, confirmed: row.confirmed ? JSON.parse(String(row.confirmed)) : null},
      currency, postingCurrency: currency, posts, postedMinor: notRequired ? (posts ? Number(row.amount_cents) : 0) : settled ?? 0,
      id: Number(row.id), accountId: row.account_id === null ? null : Number(row.account_id), occurredOn: String(row.booked_on), amountMinor: settled ?? Number(row.amount_cents),
      kind: (isTransactionKind(row.kind) ? row.kind : "expense") as TransactionKind, category: String(row.category),
      excluded: Number(row.excluded) === 1 || posting === "cancelled", deleted: row.deleted_at !== null || row.settled_into_id != null,
      merchant: str(row.merchant), project: str(row.project), tags: row.tag_names ? String(row.tag_names).split("\u001f") : [],
      recurringRuleId: row.recurring_rule_id === null ? null : Number(row.recurring_rule_id), description: str(row.description),
      };
    });
  }

  async ledgerAccounts(): Promise<LedgerAccount[]> {
    return (await this.accounts({ includeArchived: true })).map((account) => ({ id: account.id, type: account.type, observedOn: account.balanceSnapshot ? account.openingBalanceOn : null, openingBalanceMinor: account.openingBalanceCents, includeInNetWorth: account.includeInNetWorth && account.openingBalanceSource !== "unknown", archived: account.archived }));
  }

  async netWorth(asOf?: string | null) {
    const accounts = await this.accounts({ includeArchived: true });
    const entries=await this.ledgerEntries();
    const currency=await this.bookCurrency();
    const day = asOf ?? localToday();
    const assets = await this.db.select<Row>("SELECT 1 FROM local_fixed_assets WHERE include_in_net_worth=1 AND (acquired_on IS NULL OR acquired_on<=?) AND (disposed_on IS NULL OR disposed_on>?) LIMIT 1", [day, day]);
    const crypto = day === localToday() && await this.db.select<Row>("SELECT 1 FROM crypto_holdings c JOIN accounts a ON a.id=c.account_id WHERE a.include_in_net_worth=1 LIMIT 1");
    // PWA-027: an included account whose balance is unknown makes net worth incomplete (Rails reports it as
    // missing); it is never counted as 0. The valued path marks it missing; without a book currency, refuse here.
    const unknownBalance = accounts.some(a => a.includeInNetWorth && (a.unassigned || a.openingBalanceSource === "unknown"));
    if (!currency && unknownBalance) throw new LedgerError("currency_unknown", "An account balance is unknown, so net worth is incomplete.");
    if (currency && (unknownBalance || assets.length > 0 || (crypto && crypto.length > 0) || accounts.some(a=>a.includeInNetWorth && a.currency!==currency))) {
      const position=await valueLocalPosition(this.db,accounts,entries,currency,asOf??localToday());
      if (!position.totals) {
        if (position.rows.some(row => row.warnings.includes("missing_amount"))) throw new LedgerError("currency_unknown", "An account balance is unknown, so net worth is incomplete.");
        throw new LedgerError("currency_unknown","A dated conversion is required for net worth.");
      }
      return {assetsMinor:decimalToStorageCents(position.totals.assets),liabilitiesMinor:decimalToStorageCents(position.totals.liabilities),netWorthMinor:decimalToStorageCents(position.totals.net_worth)};
    }
    return netWorth(await this.ledgerAccounts(), nativeBalanceEntries(entries, accounts), asOf);
  }

  async valuedNetWorth(currency: string, day = localToday()) {
    return valueLocalPosition(this.db, await this.accounts({includeArchived: true}), await this.ledgerEntries(), currency, day);
  }

  /** Month-end net worth for the last `months` months (oldest first). */
  async netWorthHistory(months = 12, today = localToday(), targetCurrency?: string) {
    const currency = targetCurrency ?? await this.bookCurrency() ?? "USD";
    const accounts = await this.accounts({includeArchived: true});
    const entries = await this.ledgerEntries();
    const out = [];
    const [y, m] = today.split("-").map(Number);
    for (let back = months - 1; back >= 0; back -= 1) {
      const total = y * 12 + (m - 1) - back;
      const year = Math.floor(total / 12);
      const month = (total % 12) + 1;
      const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      const day = end < today ? end : today;
      const position = await valueLocalPosition(this.db, accounts, entries, currency, day);
      out.push({month: day.slice(0, 7), currency, totals: position.totals, missing: position.missing});
    }
    return out;
  }

  /**
   * Income/expense grouped by a dimension over a date range (refunds net within their group). By category,
   * entries roll up to their root; with `focus` (a category), to the focused category's children, its own
   * entries shown as "X (direct)" when it has children, and entries outside its subtree left out.
   */
  async report(dimension: "category" | "account" | "merchant" | "project" | "tag" | "month", range: { from?: string | null; to?: string | null } = {}, focus: string | null = null, targetCurrency?: string): Promise<{ currency: string; missing: number; incomeMinor: number; expenseMinor: number; netMinor: number; rows: Array<{ key: string; incomeMinor: number; expenseMinor: number; count: number }> }> {
    const tree = dimension === "category" ? await this.categoryIndex() : null;
    const currency = targetCurrency ?? await this.bookCurrency() ?? "USD";
    const scoped = (await this.ledgerEntries()).filter(entry =>
      (!tree || !focus || rollUpGroup(tree, entry.category, focus) !== null) &&
      (!range.from || entry.occurredOn >= range.from) && (!range.to || entry.occurredOn <= range.to));
    const {valued: entries, missing} = await valueEntries(this.db, scoped, currency);
    const accountNames = new Map((await this.accounts({ includeArchived: true })).map((account) => [account.id, account.name]));
    const total = totals(entries, range);
    const groups = new Map<string, { key: string; incomeMinor: number; expenseMinor: number; count: number }>();
    const add = (key: string, entry: LedgerEntry) => {
      const group = groups.get(key) ?? { key, incomeMinor: 0, expenseMinor: 0, count: 0 };
      const result = totals([entry]);
      group.incomeMinor += result.incomeMinor;
      group.expenseMinor += result.expenseMinor;
      group.count += 1;
      groups.set(key, group);
    };
    for (const entry of entries) {
      if (totals([entry], range).incomeMinor === 0 && totals([entry], range).expenseMinor === 0) continue;
      if (dimension === "tag") for (const tag of entry.tags?.length ? entry.tags : [""]) add(tag, entry);
      else add(dimension === "category" ? rollUpName(rollUpGroup(tree!, entry.category, focus)!) : dimension === "account" ? accountNames.get(Number(entry.accountId)) ?? "" : dimension === "month" ? entry.occurredOn.slice(0, 7)
        : String((dimension === "merchant" ? entry.merchant : entry.project) ?? ""), entry);
    }
    const rows = [...groups.values()].sort((a, b) => (dimension === "month" ? a.key.localeCompare(b.key) : b.expenseMinor + b.incomeMinor - (a.expenseMinor + a.incomeMinor)));
    return { currency, missing: missing.size, incomeMinor: total.incomeMinor, expenseMinor: total.expenseMinor, netMinor: total.netMinor, rows };
  }

  // ---------------------------------------------------------------------------------- budgets

  async budgets(on = localToday()): Promise<Budget[]> {
    const monthStart = await this.monthStartDay();
    const rows = await this.db.select<Row>("SELECT b.*, p.name AS project_name FROM budgets b LEFT JOIN projects p ON p.id = b.project_id ORDER BY b.period, b.category IS NOT NULL, b.category, b.id");
    const entries = await this.ledgerEntries();
    const currency = await this.bookCurrency() ?? "USD";
    const tree = await this.categoryIndex();
    // A row whose period this book cannot window (the table's CHECK allows month and year only, so none should exist) is
    // left out rather than shown with a month's spending, and rather than failing the whole page.
    return Promise.all(rows.filter((row) => row.period === "month" || row.period === "year").map(async (row) => {
      const period = String(row.period) as BudgetPeriod;
      const bounds = periodBounds(on, period, monthStart);
      // A budget on a category counts spending in its whole subtree.
      const inScope = row.category === null ? null : tree.has(String(row.category)) ? tree.subtreeSet(String(row.category)) : new Set([String(row.category).toLowerCase()]);
      const scoped = entries.filter((entry) => (inScope === null || inScope.has(entry.category.toLowerCase())) && (row.project_id === null || entry.project === row.project_name));
      const withinPeriod = scoped.filter(e => e.occurredOn >= bounds.from && e.occurredOn <= bounds.to);
      const {valued, missing} = await valueEntries(this.db, withinPeriod, currency);
      const spendCents = toStorageCents(totals(valued, bounds).expenseMinor, currencyExponent(currency));
      const spent = spendCents ?? 0;
      const view = str(row.view);
      return {
        id: Number(row.id), uuid: String(row.uuid), period, category: str(row.category), projectId: num(row.project_id), projectName: str(row.project_name), amountCents: Number(row.amount_cents),
        missingValuations: missing.size + Number(spendCents === null), alertPercent: Number(row.alert_percent), from: bounds.from, to: bounds.to, status: budgetStatus(spent, Number(row.amount_cents), Number(row.alert_percent)),
        view: view !== null && (BUDGET_VIEWS as string[]).includes(view) ? (view as BudgetView) : null,
      };
    }));
  }

  async saveBudget(input: { id?: number; period: BudgetPeriod; category?: string | null; projectId?: number | null; amountCents: number; alertPercent?: number; planningMethod?: PlanningMethod }, actor = "user"): Promise<void> {
    // Same bounds as Finance::Budget (amount below 10^13 units, alert_percent an integer 1..100): the device
    // book refuses what the website refuses instead of clamping it (fixtures/budget-platform-parity.json).
    if (!["month", "year"].includes(input.period) || !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents >= 10 ** 15) throw new LedgerError("invalid_budget", "Enter an amount above zero.");
    const alert = input.alertPercent ?? 90;
    if (!Number.isInteger(alert) || alert < 1 || alert > 100) throw new LedgerError("invalid_budget", "Choose a warning level from 1 to 100%.");
    const category = input.category ? await this.knownCategory(input.category) : null;
    if (input.category && !category) throw new LedgerError("invalid_budget", "Unknown category.");
    const stamp = now();
    try {
      await this.db.transaction([
        input.id
          ? { sql: "UPDATE budgets SET period = ?, category = ?, project_id = ?, amount_cents = ?, alert_percent = ?, updated_at = ? WHERE id = ?", params: [input.period, category, input.projectId ?? null, input.amountCents, alert, stamp, input.id] }
          : { sql: "INSERT INTO budgets (uuid, period, category, project_id, amount_cents, alert_percent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params: [randomId(), input.period, category, input.projectId ?? null, input.amountCents, alert, stamp, stamp] },
        ...(!input.id && input.planningMethod && input.planningMethod !== "simple" ? [{
          sql: "INSERT INTO budget_plans (budget_id, document) VALUES (last_insert_rowid(), ?)",
          params: [JSON.stringify(initialBudgetPlan(input.planningMethod))],
        }] : []),
        this.auditStatement({ actor, action: input.id ? "update" : "create", subjectType: "budget", subjectId: input.id ?? null, summary: `${input.period} ${category ?? "all"}`, changes: { amountCents: [null, input.amountCents] } }),
      ]);
    } catch (error) {
      // The native side rejects with a plain string, sql.js with an Error.
      if (String((error as Error)?.message ?? error).includes("UNIQUE")) throw new LedgerError("invalid_budget", "There is already a budget for this.");
      throw error;
    }
  }

  // The display view is a pure rendering preference (§2.6/§15, W8), never the plan itself -- a separate
  // statement from saveBudget, same split as Finance::BudgetActions#set_view on the Rails side.
  async setBudgetView(id: number, view: BudgetView, actor = "user"): Promise<void> {
    await this.db.transaction([
      { sql: "UPDATE budgets SET view = ?, updated_at = ? WHERE id = ?", params: [view, now(), id] },
      this.auditStatement({ actor, action: "update", subjectType: "budget", subjectId: id, summary: `view: ${view}` }),
    ]);
  }

  async deleteBudget(id: number, actor = "user"): Promise<void> {
    await this.db.transaction([
      { sql: "DELETE FROM budgets WHERE id = ?", params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: "budget", subjectId: id }),
    ]);
  }

  // -------------------------------------------------------------------------------- recurring

  async recurringRules(): Promise<RecurringRule[]> {
    const rows = await this.db.select<Row>(`SELECT r.*, (SELECT MAX(t.recurring_on) FROM transactions t
      JOIN recurring_match_members m ON m.transaction_id = t.id
      WHERE t.recurring_rule_id = r.id) AS last_match_on,
      (SELECT COUNT(DISTINCT recurring_on) FROM transactions WHERE recurring_rule_id=r.id) AS occurrences_posted
      FROM recurring_rules r ORDER BY paused, next_on IS NULL, next_on, id`);
    return rows.map((row) => ({
      id: Number(row.id), uuid: String(row.uuid), name: String(row.name), template: JSON.parse(String(row.template)) as RecurringTemplate, frequency: String(row.frequency) as Frequency,
      lastMatchOn: str(row.last_match_on), occurrencesPosted: Number(row.occurrences_posted), interval: Number(row.interval), startOn: String(row.start_on), endOn: str(row.end_on), nextOn: str(row.next_on), autoPost: Number(row.auto_post) === 1, paused: Number(row.paused) === 1,
    }));
  }

  async saveRecurringRule(input: { id?: number; name: string; template: RecurringTemplate; frequency: Frequency; interval?: number; startOn: string; endOn?: string | null; autoPost?: boolean }, actor = "user"): Promise<number> {
    const name = cleanName(input.name);
    if (!name) throw new LedgerError("invalid_name", "Give the schedule a name.");
    if (!FREQUENCIES.includes(input.frequency) || !/^\d{4}-\d{2}-\d{2}$/.test(input.startOn) || (input.endOn && input.endOn < input.startOn)) throw new LedgerError("invalid_schedule", "Check the dates and frequency.");
    const interval = Math.min(365, Math.max(1, Math.trunc(input.interval ?? 1)));
    // An unknown amount is never a confirmed $0 transaction: validate with a placeholder so the
    // schedule can be saved, but the real template keeps whatever amountCents the caller gave (0, by
    // convention) so postDue/confirmOccurrence's own entry validation refuses to post it until a real
    // amount is set — same two-step as Finance::RecurringRulesController#valid_template?.
    const limit = input.template.occurrencesLimit;
    if (limit != null && (!Number.isSafeInteger(limit) || limit < 1)) throw new LedgerError("invalid_schedule","The installment count must be a positive integer.");
    const unknownAmount = (input.template.amountKind ?? "fixed") === "unknown";
    if (unknownAmount && !NEVER_AUTO_POST_RECORDING_METHODS.has(input.template.recordingMethod ?? "smart_match" as RecurringRecordingMethod)) {
      throw new LedgerError("invalid_schedule", "An unknown amount needs Confirm Before Recording or Forecast Only.");
    }
    const validationTemplate = unknownAmount ? { ...input.template, amountCents: 1 } : input.template;
    const problems = await this.validate({ ...validationTemplate, occurredOn: input.startOn, refundOf: undefined });
    if (problems.length > 0) throw new LedgerError("invalid_entry", `Cannot save: ${problems.join(", ")}`, problems);
    const stamp = now();
    const template = JSON.stringify({ ...input.template, tags: input.template.tags ?? [] });
    if (input.id) {
      const [existing] = await this.db.select<Row>("SELECT next_on, start_on FROM recurring_rules WHERE id = ?", [input.id]);
      if (!existing) throw new LedgerError("not_found", "Schedule not found.");
      const nextOn = String(existing.start_on) === input.startOn && existing.next_on ? String(existing.next_on) : input.startOn;
      await this.db.transaction([
        { sql: "UPDATE recurring_rules SET name = ?, template = ?, frequency = ?, interval = ?, start_on = ?, end_on = ?, next_on = ?, auto_post = ?, updated_at = ? WHERE id = ?", params: [name, template, input.frequency, interval, input.startOn, input.endOn ?? null, nextOn, input.autoPost ? 1 : 0, stamp, input.id] },
        this.auditStatement({ actor, action: "update", subjectType: "recurring_rule", subjectId: input.id, summary: name }),
      ]);
      return input.id;
    }
    const uuid = randomId();
    await this.db.transaction([
      { sql: "INSERT INTO recurring_rules (uuid, name, template, frequency, interval, start_on, end_on, next_on, auto_post, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [uuid, name, template, input.frequency, interval, input.startOn, input.endOn ?? null, input.startOn, input.autoPost ? 1 : 0, stamp, stamp] },
      this.auditStatement({ actor, action: "create", subjectType: "recurring_rule", subjectId: uuid, summary: name }),
    ]);
    const [row] = await this.db.select<Row>("SELECT id FROM recurring_rules WHERE uuid = ?", [uuid]);
    return Number(row.id);
  }

  async setRecurringPaused(id: number, paused: boolean, actor = "user"): Promise<void> {
    await this.db.transaction([
      { sql: "UPDATE recurring_rules SET paused = ?, updated_at = ? WHERE id = ?", params: [paused ? 1 : 0, now(), id] },
      this.auditStatement({ actor, action: paused ? "archive" : "unarchive", subjectType: "recurring_rule", subjectId: id }),
    ]);
  }

  /** Deletes a schedule. Entries it already created stay (they are ordinary entries). */
  async deleteRecurringRule(id: number, actor = "user"): Promise<void> {
    await this.db.transaction([
      { sql: "DELETE FROM recurring_rules WHERE id = ?", params: [id] },
      this.auditStatement({ actor, action: "delete", subjectType: "recurring_rule", subjectId: id }),
    ]);
  }

  /** A rule's own due dates, ignoring recording_method (used by confirmOccurrence, which bypasses the auto-post gate explicitly). */
  private dueDatesForRule(rule: RecurringRule, today: string): string[] {
    if (rule.paused || !rule.nextOn || rule.nextOn > today) return [];
    const until = rule.endOn && rule.endOn < today ? rule.endOn : today;
    const remaining = rule.template.occurrencesLimit == null ? 120 : rule.template.occurrencesLimit - (rule.occurrencesPosted ?? 0);
    const dates: string[] = [];
    for (let on=rule.nextOn; on<=until && dates.length<Math.min(120,remaining); on=nextOccurrence(rule.startOn,on,rule.frequency,rule.interval)) dates.push(on);
    return dates;
  }

  /**
   * Occurrences due up to `today` that have not been posted yet and are eligible to auto-post —
   * excludes confirm_before_recording/forecast_only schedules, same as Finance::RecurringPoster
   * without `only_on:`. Used by postDue() and the "N due" badge; confirmOccurrence() bypasses this.
   */
  async dueOccurrences(today = localToday()): Promise<Array<{ rule: RecurringRule; on: string }>> {
    const due: Array<{ rule: RecurringRule; on: string }> = [];
    for (const rule of await this.recurringRules()) {
      if (recurringNeverAutoPosts(rule)) continue;
      for (const on of this.dueDatesForRule(rule, today)) due.push({ rule, on });
    }
    return due.sort((a, b) => a.on.localeCompare(b.on));
  }

  /** The next few dates of a schedule (preview in the form). */
  previewOccurrences(startOn: string, frequency: Frequency, interval = 1, count = 5, endOn: string | null = null): string[] {
    const out: string[] = [];
    let current = startOn;
    while (out.length < count && (!endOn || current <= endOn)) {
      out.push(current);
      current = nextOccurrence(startOn, current, frequency, interval);
    }
    return out;
  }

  /**
   * Finds an existing, not-yet-linked transaction that plausibly already is this rule's occurrence on
   * `on` (the desktop-local counterpart of `Finance::RecurringMatcher#evaluate`, scoring via
   * `recurring/matching.ts`'s deterministic, cross-platform core). `smart_match` rules only — callers
   * check `recordingMethod` first.
   */
  private async evaluateMatch(rule: Pick<RecurringRule, "id" | "template">, on: string): Promise<MatchEvaluation> {
    const kind = rule.template.kind;
    if (kind !== "expense" && kind !== "income" && kind !== "transfer") return { outcome: "none", candidates: [] };
    const from = shiftIsoDate(on, -MATCH_WINDOW_DAYS);
    const to = shiftIsoDate(on, MATCH_WINDOW_DAYS);
    const rejected = await this.rejectedMatchIds(rule.id);
    const rows = await this.db.select<Row>(
      `SELECT t.id, t.account_id, t.kind, t.amount_cents, t.booked_on, t.description, m.name AS merchant FROM transactions t
       LEFT JOIN merchants m ON m.id = t.merchant_id
       WHERE t.account_id = ? AND t.recurring_rule_id IS NULL AND NOT EXISTS (SELECT 1 FROM recurring_match_members rm WHERE rm.transaction_id = t.id) AND t.booked_on BETWEEN ? AND ? AND ${liveSql("t")}
       ${rejected.length > 0 ? `AND t.id NOT IN (${rejected.map(() => "?").join(",")})` : ""}`,
      [rule.template.accountId, from, to, ...rejected]);
    const merchantKeyById = new Map<number, string | null>();
    const pool: MatchCandidateInput[] = rows.map((row) => {
      const id = Number(row.id);
      merchantKeyById.set(id, merchantKey(str(row.merchant) ?? String(row.description ?? "")));
      return { id, accountId: Number(row.account_id), kind: (row.kind === "card_payment" ? "transfer" : row.kind) as MatchKind,
        amountCents: Number(row.amount_cents), occurredOn: String(row.booked_on) };
    });
    const raw = evaluateMatchCandidates({ kind, accountId: rule.template.accountId, amountCents: rule.template.amountCents,
      amountKind: rule.template.amountKind, estimatedMinCents: rule.template.estimatedMinCents, estimatedMaxCents: rule.template.estimatedMaxCents }, on, pool);
    if (raw.candidates.length === 0) return raw;
    // BAIE learned-evidence boost (Finance::RecurringMatcher#apply_learned_boost's desktop-local
    // counterpart): fetch each distinct merchant key's evidence count once, not per candidate.
    const events = await this.matchEvidenceEvents(rule.id);
    const counts = new Map<string, number>();
    const candidates = raw.candidates.map((candidate) => {
      const key = merchantKeyById.get(candidate.transaction.id) ?? null;
      if (key === null) return candidate;
      if (!counts.has(key)) counts.set(key, learnedEvidenceCount(events, key));
      return applyLearnedBoost(candidate, counts.get(key)!);
    });
    const rejectedGroups = await this.db.select<Row>(
      "SELECT json_extract(changes, '$.memberIds[1]') AS ids FROM audit_events WHERE action = 'dismiss' AND subject_type = 'recurring_rule' AND subject_id = ? AND summary = ?",
      [String(rule.id), on]);
    const rejectedSets = new Set(rejectedGroups.map((row) => row.ids));
    const sorted = candidates.filter((candidate) => !rejectedSets.has(JSON.stringify(
      [candidate.transaction.id, ...(candidate.partialWith ?? [])].sort((a, b) => a - b)))).sort((a, b) => b.confidence - a.confidence);
    if (sorted.length === 0) return { outcome: "none", candidates: [] };
    const [best, second] = sorted;
    if (second === undefined && best.confidence >= CONFIDENCE_FLOOR && (best.partialWith?.length ?? 0) === 0) {
      return { outcome: "linked", linkTransaction: best.transaction, candidates: sorted };
    }
    return { outcome: "pending", candidates: sorted };
  }

  /**
   * Transaction ids a person explicitly said "that wasn't a match" for, for this rule — mirrors
   * Finance::RecurringMatcher#rejected_transaction_ids, replayed over this device's own `audit_events`
   * via `recurring/matching.ts`'s shared, pure `rejectedTransactionIds`.
   */
  private async rejectedMatchIds(ruleId: number): Promise<number[]> {
    return rejectedTransactionIds(await this.matchEvidenceEvents(ruleId));
  }

  /**
   * This rule's own link/unlink history, flattened into the plain shape
   * `recurring/matching.ts`'s `learnedEvidenceCount`/`rejectedTransactionIds` replay — the desktop-local
   * counterpart of querying `Finance::AuditEvent` in `Finance::RecurringMatcher#learned_evidence_count`/
   * `#rejected_transaction_ids`. `recurringRuleId`'s before *or* after slot matching `ruleId` catches
   * both a link (null → ruleId) and an unlink (ruleId → null) of a transaction that belongs to this rule.
   */
  private async matchEvidenceEvents(ruleId: number): Promise<MatchEvidenceEvent[]> {
    const rows = await this.db.select<Row>(
      "SELECT subject_id, changes FROM audit_events WHERE action IN ('link', 'unlink') AND subject_type = 'transaction' ORDER BY id");
    const events: MatchEvidenceEvent[] = [];
    for (const row of rows) {
      if (!row.changes) continue;
      let changes: Record<string, [unknown, unknown]>;
      try {
        changes = JSON.parse(String(row.changes)) as Record<string, [unknown, unknown]>;
      } catch {
        continue;
      }
      const [ruleBefore, ruleAfter] = changes.recurringRuleId ?? [null, null];
      if (ruleBefore !== ruleId && ruleAfter !== ruleId) continue;
      const source = changes.source?.[1];
      if (typeof source !== "string") continue;
      const key = changes.merchantKey?.[1];
      events.push({ matchedTransactionId: Number(row.subject_id), merchantKey: typeof key === "string" ? key : null,
        recurringRuleIdAfter: ruleAfter == null ? null : Number(ruleAfter), source });
    }
    return events;
  }

  /**
   * Posts due occurrences as entries (actor "recurring"). Idempotent: an occurrence already posted
   * (unique recurring_rule_id + recurring_on + account) is skipped. `smart_match` rules first look for
   * a real transaction that already is this occurrence (`evaluateMatch`): a confident, unambiguous one
   * is linked instead of posted as a duplicate; an ambiguous/partial one is left due (not posted, not
   * advanced) for the person to resolve via `matchSuggestions`/`confirmMatchSuggestion`, same as
   * Finance::RecurringPoster. `onlyAuto` posts only schedules the person set to post automatically.
   * Returns how many occurrences were posted or linked.
   *
   * Processes each rule's whole backlog in date order and only advances `next_on` past it when every
   * date in that backlog actually resolved (posted, linked, or already existed) — mirroring
   * Finance::RecurringPoster#call's `dates.each { ...; pending ? break : ... }` / `last = dates.last` /
   * `next_on` update guarded by `!pending && failed.none?`. A flat "advance after whichever date I just
   * touched" loop (this method's shape before the Final Closure remaining-gaps round) is wrong here: if
   * an older date in the same rule's backlog is still pending while a newer one resolves cleanly, that
   * would jump `next_on` straight past the older, still-unresolved date — silently dropping it from
   * `due_dates`/`pendingMatches` forever, never posted and never linked. Grouping by rule and only
   * moving `next_on` to right after the *whole* batch once none of it is pending or failed closes that
   * gap; see docs/architecture/recurring-bills-redesign.md's "dismissMatch lifecycle" note.
   */
  async postDue(today = localToday(), options: { onlyAuto?: boolean; ruleIds?: number[] } = {}): Promise<number> {
    let posted = 0;
    for (const rule of await this.recurringRules()) {
      if (recurringNeverAutoPosts(rule)) continue;
      if (options.onlyAuto && !rule.autoPost) continue;
      if (options.ruleIds && !options.ruleIds.includes(rule.id)) continue;
      const dates = this.dueDatesForRule(rule, today);
      let pending = false;
      let failed = false;
      for (const on of dates) {
        const exists = await this.db.select<Row>("SELECT 1 FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [rule.id, on]);
        if (exists.length > 0) continue;
        if (recurringRecordingMethod(rule) === "smart_match") {
          const evaluation = await this.evaluateMatch(rule, on);
          if (evaluation.outcome === "pending") { pending = true; break; }
          if (evaluation.outcome === "linked" && evaluation.linkTransaction) {
            await this.linkRecurringOccurrence(evaluation.linkTransaction.id, rule.id, on);
            posted += 1;
            continue;
          }
        }
        try {
          await this.createEntry({ ...rule.template, occurredOn: on, refundOf: undefined }, "recurring", "recurring", { ruleId: rule.id, on });
          posted += 1;
        } catch (error) {
          if (!(error instanceof LedgerError)) throw error;
          // A schedule whose account was deleted, for example: leave the whole backlog due from here.
          failed = true;
          break;
        }
      }
      const last = dates[dates.length - 1];
      if (last && !pending && !failed) {
        const next = nextOccurrence(rule.startOn, last, rule.frequency, rule.interval);
        await this.db.execute("UPDATE recurring_rules SET next_on = ?, updated_at = ? WHERE id = ?", [rule.endOn && next > rule.endOn ? null : next, now(), rule.id]);
      }
    }
    return posted;
  }

  /** Skips the next due occurrence of a schedule without posting it. */
  async skipOccurrence(id: number): Promise<void> {
    const rule = (await this.recurringRules()).find((item) => item.id === id);
    if (!rule || !rule.nextOn) return;
    const next = nextOccurrence(rule.startOn, rule.nextOn, rule.frequency, rule.interval);
    await this.db.transaction([
      { sql: "UPDATE recurring_rules SET next_on = ?, updated_at = ? WHERE id = ?", params: [rule.endOn && next > rule.endOn ? null : next, now(), id] },
      this.auditStatement({ action: "update", subjectType: "recurring_rule", subjectId: id, summary: `skipped ${rule.nextOn}` }),
    ]);
  }

  /**
   * Posts exactly the next due occurrence of one schedule now — "Confirm receipt" (income) / "Mark as
   * paid" (expense/transfer) — bypassing the confirm_before_recording/forecast_only auto-post gate
   * (an explicit confirm always works, same as Finance::RecurringPoster's `only_on:` path). Idempotent:
   * the (recurring_rule_id, recurring_on, account_id) unique index, same as postDue, makes a second
   * call either a no-op (next_on already advanced past today) or a legitimate next occurrence, never a
   * duplicate of the same date. Returns false when nothing was due or the entry failed validation (e.g.
   * amountCents is still 0 for an "unknown" amount schedule — it is never posted as a $0 transaction).
   */
  async confirmOccurrence(id: number, today = localToday()): Promise<boolean> {
    const rule = (await this.recurringRules()).find((item) => item.id === id);
    if (!rule) return false;
    const [on] = this.dueDatesForRule(rule, today);
    if (!on) return false;
    const exists = await this.db.select<Row>("SELECT 1 FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [rule.id, on]);
    if (exists.length === 0) {
      if (recurringRecordingMethod(rule) === "smart_match") {
        const candidate = await this.evaluateMatch(rule, on);
        if (candidate.outcome === "pending") return false;
        if (candidate.outcome === "linked" && candidate.linkTransaction) {
          const next = nextOccurrence(rule.startOn, on, rule.frequency, rule.interval);
          await this.linkRecurringOccurrence(candidate.linkTransaction.id, rule.id, on, "auto", [],
            { expected: on, next: rule.endOn && next > rule.endOn ? null : next });
          return true;
        }
      }
      try {
        await this.createEntry({ ...rule.template, occurredOn: on, refundOf: undefined }, "recurring", "recurring", { ruleId: rule.id, on });
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        return false;
      }
    }
    const next = nextOccurrence(rule.startOn, on, rule.frequency, rule.interval);
    await this.db.transaction([
      { sql: "UPDATE recurring_rules SET next_on = ?, updated_at = ? WHERE id = ?", params: [rule.endOn && next > rule.endOn ? null : next, now(), id] },
      this.auditStatement({ action: "update", subjectType: "recurring_rule", subjectId: id, summary: `confirmed ${on}` }),
    ]);
    return true;
  }

  /** The merchant key `evaluateMatch`/`linkRecurringOccurrence`/`unlinkRecurringOccurrence` tag their
   * BAIE evidence with — `Finance::RecurringMatcher#merchant_key_for`'s desktop-local counterpart,
   * reusing the same `merchantKey()` (@billie/finance-core) the categorization engine's own merchant
   * rules already key off, rather than a second, independently-evolving normalizer. */
  private async merchantKeyOf(transactionId: number): Promise<string | null> {
    const [row] = await this.db.select<Row>(
      "SELECT t.description, m.name AS merchant FROM transactions t LEFT JOIN merchants m ON m.id = t.merchant_id WHERE t.id = ?", [transactionId]);
    if (!row) return null;
    return merchantKey(str(row.merchant) ?? String(row.description ?? ""));
  }

  /**
   * Links an existing transaction to a recurring occurrence instead of posting a duplicate — the
   * desktop-local counterpart of `Finance::RecurringMatcher#link!`. `recurring/matching.ts`'s
   * `evaluate()` decides which transaction and whether to ask first; this just records the link
   * (and, like the Ruby side, is itself reversible). Only ever touches `recurring_rule_id`/
   * `recurring_on` — never category, kind, tags, or any other field this transaction already has.
   * `source` ("auto" | "user_confirmed" | "user_correction" | "auto_reversal") is tagged onto the audit
   * event's `changes`, alongside the merchant key, exactly like `Finance::RecurringMatcher#link!`'s own
   * `audit(rule, "update", before, {..., "merchant_key" => key, "source" => source})` — only
   * "user_confirmed" is a learning signal (`evaluateMatch`'s `learnedEvidenceCount`).
   */
  async linkRecurringOccurrence(transactionId: number, ruleId: number, on: string, source: "auto" | "user_confirmed" = "auto",
    companions: number[] = [], advance?: { expected: string; next: string | null }): Promise<void> {
    const rule = (await this.recurringRules()).find((item) => item.id === ruleId);
    if (!rule) throw new LedgerError("not_found", "That schedule no longer exists.");
    const ids = [transactionId, ...companions].sort((a, b) => a - b);
    const plan: SqlStatement[] = [];
    for (const id of ids) {
      const key = await this.merchantKeyOf(id);
      // Unique member IDs reserve the whole combination. The scalar SELECT becomes NULL if
      // another operation linked or deleted the row, aborting the entire batch on NOT NULL.
      plan.push({ sql: `INSERT INTO recurring_match_members (transaction_id, primary_transaction_id, recurring_rule_id)
        VALUES (?, (SELECT ? FROM transactions WHERE id = ? AND recurring_rule_id IS NULL AND account_id = ? AND ${liveSql("transactions")}), ?)`,
        params: [id, transactionId, id, rule.template.accountId, ruleId] });
      plan.push(this.auditStatement({ action: "link", subjectType: "transaction", subjectId: id, summary: rule.name,
        changes: { recurringRuleId: [null, ruleId], recurringOn: [null, on], merchantKey: [null, key], source: [null, source], memberIds: [null, ids] } }));
    }
    plan.push({ sql: "UPDATE transactions SET recurring_rule_id = ?, recurring_on = ?, updated_at = ? WHERE id = ?", params: [ruleId, on, now(), transactionId] });
    if (advance) plan.push({ sql: "UPDATE recurring_rules SET next_on = ?, updated_at = ? WHERE id = ? AND next_on = ?", params: [advance.next, now(), ruleId, advance.expected] });
    try {
      await this.db.transaction(plan);
    } catch (error) {
      // Replaying a committed confirmation has no further scheduling or learning effect.
      const committed = await this.db.select<Row>(
        `SELECT m.transaction_id FROM recurring_match_members m JOIN transactions t ON t.id = m.primary_transaction_id
         WHERE t.id = ? AND t.recurring_rule_id = ? AND t.recurring_on = ? ORDER BY m.transaction_id`, [transactionId, ruleId, on]);
      if (committed.length !== ids.length || committed.some((row, i) => Number(row.transaction_id) !== ids[i])) throw error;
    }
  }

  async unlinkRecurringOccurrence(transactionId: number, source: "user_correction" | "auto_reversal" = "user_correction"): Promise<void> {
    const [row] = await this.db.select<Row>("SELECT recurring_rule_id, recurring_on FROM transactions WHERE id = ?", [transactionId]);
    if (row?.recurring_rule_id == null) return;
    const members = await this.db.select<Row>("SELECT transaction_id FROM recurring_match_members WHERE primary_transaction_id = ?", [transactionId]);
    const ids = members.length ? members.map((member) => Number(member.transaction_id)) : [transactionId];
    // Abort the batch before writing audit events if the link changed since the read.
    const plan: SqlStatement[] = [{ sql: `INSERT INTO settings(key, value) SELECT NULL, 'recurring_match_changed'
      WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE id = ? AND recurring_rule_id = ? AND recurring_on = ?)`,
      params: [transactionId, row.recurring_rule_id, row.recurring_on] }];
    for (const id of ids) {
      const event = this.auditStatement({ action: "unlink", subjectType: "transaction", subjectId: id, summary: "",
        changes: { recurringRuleId: [Number(row.recurring_rule_id), null], recurringOn: [row.recurring_on, null],
          merchantKey: [null, await this.merchantKeyOf(id)], source: [null, source], memberIds: [ids, null] } });
      plan.push(event);
    }
    plan.push({ sql: "DELETE FROM recurring_match_members WHERE primary_transaction_id = ? AND recurring_rule_id = ?", params: [transactionId, row.recurring_rule_id] });
    plan.push({ sql: "UPDATE transactions SET recurring_rule_id = NULL, recurring_on = NULL, updated_at = ? WHERE id = ? AND recurring_rule_id = ? AND recurring_on = ?", params: [now(), transactionId, row.recurring_rule_id, row.recurring_on] });
    await this.db.transaction(plan);
  }

  /** Reject this exact set of payments. Another candidate for the same date can still be reviewed. */
  async dismissMatch(ruleId: number, date: string, ids: number[]): Promise<void> {
    await this.audit({ action: "dismiss", subjectType: "recurring_rule", subjectId: ruleId, summary: date,
      changes: { memberIds: [null, [...ids].sort((a, b) => a - b)] } });
  }

  /**
   * Every smart_match rule's unresolved due occurrence that has a plausible-but-ambiguous candidate
   * (never a confident unambiguous one — `postDue`/`confirmOccurrence` already link or post those on
   * their own), for the review bar — the desktop-local counterpart of `Finance::RecurringMatcher#suggestions`.
   * Unlike `dueOccurrences`, this does not exclude confirm_before_recording/forecast_only rules: a
   * suggestion is informational, not itself an auto-post.
   */
  async pendingMatches(today = localToday()): Promise<PendingMatch[]> {
    const out: PendingMatch[] = [];
    for (const rule of await this.recurringRules()) {
      if (rule.paused || recurringRecordingMethod(rule) !== "smart_match") continue;
      for (const on of this.dueDatesForRule(rule, today)) {
        const exists = await this.db.select<Row>("SELECT 1 FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [rule.id, on]);
        if (exists.length > 0) continue;
        const evaluation = await this.evaluateMatch(rule, on);
        if (evaluation.outcome !== "pending") continue;
        const sorted = [...evaluation.candidates].sort((a, b) => b.confidence - a.confidence);
        const best = sorted[0];
        const [detail] = await this.db.select<Row>(
          "SELECT t.description, a.currency AS account_currency, m.name AS merchant FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN merchants m ON m.id = t.merchant_id WHERE t.id = ?",
          [best.transaction.id]);
        out.push({
          ruleId: rule.id, ruleName: rule.name, date: on, transactionId: best.transaction.id,
          transactionLabel: str(detail?.merchant) ?? String(detail?.description ?? "").slice(0, 60),
          transactionAmountCents: Math.abs(best.transaction.amountCents), currency: str(detail?.account_currency) ?? "USD",
          confidence: best.confidence, alternativeCount: sorted.length - 1, partialWithIds: best.partialWith ?? [],
          combinedAmountCents: best.combinedAmountCents,
        });
      }
    }
    return out.sort((a, b) => b.confidence - a.confidence);
  }

  /**
   * Confirms one of `pendingMatches()`'s candidates: links it (tagged `source: "user_confirmed"`, so it
   * can build BAIE evidence — `evaluateMatch`'s `learnedEvidenceCount`) and, only when `date` is this
   * rule's own earliest unresolved occurrence, advances the schedule one step — exactly like `postDue`
   * would have if the match had been unambiguous on its own. Re-evaluates here rather than trusting the
   * caller's chosen transaction id blindly, mirroring `confirm_match`'s re-evaluation in
   * `app/controllers/finance/recurring_rules_controller.rb`: if the occurrence is no longer pending
   * (already resolved, or the candidate no longer exists), this is a no-op.
   *
   * The earliest-unresolved guard matters whenever a rule has more than one pending occurrence at once
   * (`pendingMatches()` can list several for the same rule): confirming a *later* one first must not
   * advance `next_on` past whichever earlier one is still unresolved — the same "don't skip an
   * unresolved backlog item" rule `postDue()`'s own rewrite documents. Rails's `confirm_match` sidesteps
   * this by never touching `next_on` at all (only `link!`'s own `recurring_rule_id`/`recurring_on`); the
   * desktop UI (`RecurringPage.tsx`'s confirm button, same as `postDue`) expects `confirmMatch` to also
   * advance the schedule when it safely can, so instead of dropping that behavior, this reproduces the
   * same whole-batch-respecting guard `postDue()` uses, scoped to a single date.
   */
  async confirmMatch(ruleId: number, date: string, transactionId: number, today = localToday(), companions: number[] = []): Promise<void> {
    const rule = (await this.recurringRules()).find((item) => item.id === ruleId);
    if (!rule || rule.paused || recurringRecordingMethod(rule) !== "smart_match") return;
    const dates = this.dueDatesForRule(rule, today);
    if (!dates.includes(date)) return;
    const evaluation = await this.evaluateMatch(rule, date);
    const candidate = evaluation.candidates.find(({ transaction, partialWith = [] }) =>
      transaction.id === transactionId && partialWith.length === companions.length && partialWith.every((id) => companions.includes(id)));
    if (!candidate) return;
    const next = nextOccurrence(rule.startOn, date, rule.frequency, rule.interval);
    const advance = date === dates[0] && rule.nextOn ? { expected: rule.nextOn, next: rule.endOn && next > rule.endOn ? null : next } : undefined;
    await this.linkRecurringOccurrence(transactionId, ruleId, date, "user_confirmed", companions, advance);
  }

  /**
   * Undoes a confirmed (or auto-linked) smart match: unlinks the transaction from this occurrence so it
   * posts or matches again normally — the desktop-local counterpart of the `unlink_match` occurrence
   * action (`app/controllers/finance/recurring_rules_controller.rb#unlink_match`). Tagged
   * `source: "user_correction"` (the person actively saying "that wasn't a match"), which both revokes
   * any BAIE evidence this link had contributed and remembers the rejection so `evaluateMatch` never
   * offers this exact transaction for this rule again. Does not roll `next_on` back: like Rails, once a
   * later occurrence has already advanced the schedule past this date, undoing a match only frees the
   * transaction itself — this occurrence stops being schedule-tracked, the same cross-platform-shared
   * limitation `docs/architecture/recurring-bills-redesign.md` documents (not a desktop-specific gap).
   * A no-op when nothing is linked to this rule's occurrence on `date`.
   */
  async unlinkMatch(ruleId: number, date: string): Promise<void> {
    const [row] = await this.db.select<Row>("SELECT id FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [ruleId, date]);
    if (!row) return;
    await this.unlinkRecurringOccurrence(Number(row.id), "user_correction");
  }

  /**
   * Schedule-aware recurring income/expense/transfer totals for a period (Recurring & Bills page) —
   * mirrors Finance::RecurringSummary exactly: every bucket sums the ACTUAL occurrence dates a rule
   * has within the window (never a monthly amount × 12), converted to the reporting currency at
   * today's rate, counted once per occurrence. Transfers never count toward income/expenses/netCashFlow.
   * A paused rule contributes nothing; "unknown" amounts contribute nothing but still mark the bucket
   * `estimated`.
   */
  async recurringSummary(period: RecurringSummaryPeriod, from: string | null, to: string | null, today = localToday()): Promise<RecurringSummary> {
    const { from: fromDate, to: toDate } = recurringSummaryBounds(period, from, to, today);
    const rules = (await this.recurringRules()).filter((rule) => !rule.paused);
    const accounts = await this.accounts({ includeArchived: true });
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const reportingCurrency = accounts[0]?.currency ?? "USD";
    const exponent = currencyExponent(reportingCurrency);
    const sheet = await new FxCache(this.db).asOf(today);
    const buckets: Record<"income" | "expenses" | "transfers", { totalMinor: number; estimated: boolean }> = {
      income: { totalMinor: 0, estimated: false },
      expenses: { totalMinor: 0, estimated: false },
      transfers: { totalMinor: 0, estimated: false },
    };
    const bucketKey: Record<TransactionKind, "income" | "expenses" | "transfers" | undefined> = {
      income: "income", expense: "expenses", transfer: "transfers",
    } as Record<TransactionKind, "income" | "expenses" | "transfers" | undefined>;

    for (const rule of rules) {
      const windowEnd = rule.endOn && rule.endOn < toDate ? rule.endOn : toDate;
      const windowStart = rule.startOn > fromDate ? rule.startOn : fromDate;
      if (windowEnd < windowStart) continue;
      let dates: string[];
      if (rule.template.occurrencesLimit != null) {
        const posted = await this.db.select<{on_date:string}>("SELECT DISTINCT recurring_on AS on_date FROM transactions WHERE recurring_rule_id=? AND recurring_on IS NOT NULL",[rule.id]);
        const known = new Set(posted.map(row=>row.on_date));
        for (let date=rule.nextOn; date && date<=windowEnd && known.size<rule.template.occurrencesLimit; date=nextOccurrence(rule.startOn,date,rule.frequency,rule.interval)) known.add(date);
        dates=[...known].filter(date=>date>=fromDate && date<=windowEnd);
      } else {
        dates=occurrences(rule.startOn,windowEnd,rule.frequency,rule.interval,5000).filter(date=>date>=fromDate);
      }
      if (dates.length === 0) continue;

      const key = bucketKey[rule.template.kind];
      if (!key) continue;
      const account = accountById.get(rule.template.accountId);
      const [amountCents, estimated] = recurringOccurrenceAmountCents(rule.template);
      buckets[key].estimated ||= estimated;
      if (amountCents === null || !account) continue;

      const result = convertFx(centsToDecimalString(Math.abs(amountCents)), account.currency, reportingCurrency, today, sheet);
      if (result.converted_amount === null) { buckets[key].estimated = true; continue; }
      const parsed = decimalToMinor(result.converted_amount, exponent);
      if (!parsed.ok) continue;
      buckets[key].totalMinor += parsed.minor * dates.length;
    }

    const format = (bucket: { totalMinor: number; estimated: boolean }): RecurringSummaryBucket => ({ total: minorToDecimalString(bucket.totalMinor, exponent), estimated: bucket.estimated });
    return {
      period, from: fromDate, to: toDate, currency: reportingCurrency,
      income: format(buckets.income), expenses: format(buckets.expenses), transfers: format(buckets.transfers),
      netCashFlow: { total: minorToDecimalString(buckets.income.totalMinor - buckets.expenses.totalMinor, exponent), estimated: buckets.income.estimated || buckets.expenses.estimated },
    };
  }

  // ------------------------------------------------------------------------------- review lists

  /** Rows counted as income that look like refunds or card repayments (P0-2 review list). */
  async suspectIncome(): Promise<Array<{ id: number; occurredOn: string; description: string; amountCents: number; accountName: string; suggested: TransactionKind }>> {
    const { suspectIncome } = await import("@billie/finance-core");
    const rows = await this.db.select<Row>(`SELECT t.id, t.booked_on, t.original_description, t.description, t.amount_cents, t.user_locked_fields, a.name AS account_name, a.account_type
      FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id WHERE t.kind = 'income' AND t.deleted_at IS NULL ORDER BY t.booked_on DESC`);
    return rows.flatMap((row) => {
      if (parseLocked(row.user_locked_fields).includes("kind")) return [];
      const type = isAccountType(row.account_type) ? (row.account_type as AccountType) : null;
      const suggested = suspectIncome({ kind: "income", amountMinor: Number(row.amount_cents), accountType: type === "other" ? null : type, description: String(row.original_description ?? row.description) });
      return suggested ? [{ id: Number(row.id), occurredOn: String(row.booked_on), description: String(row.description), amountCents: Number(row.amount_cents), accountName: String(row.account_name ?? ""), suggested }] : [];
    });
  }

  /** Liability accounts (cards, loans) for forms that need them. */
  async liabilityAccounts(): Promise<Account[]> {
    return (await this.accounts()).filter((account) => isLiability(account.type));
  }
}
