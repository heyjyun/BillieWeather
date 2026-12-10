// The versioned financial transfer contract (docs/architecture/financial-transfer-contract.md), device side.
//
// A statement that moves between two books (cloud to local, local to cloud, local to local) carries, for every
// row, what the source knows beyond date, text and amount: its identifier, the currency it is recorded in, the
// original amount, the lifecycle (bank posting, settlement and reconciliation status), the confirmed settlements,
// FX evidence, note and dimensions; and for the statement the relationships between rows. Version 1 is the
// transfer before 2026-12-10, which carried none of this and so turned every row into a posted row in the
// statement's currency.
//
// Nothing here reinterprets a fact. A statement with a row the destination cannot store as stated is refused as a
// whole, with the reason, and the rest of the transfer goes on.
import type { FxEvidence, FxTransactionQuote } from "@billie/finance-core";
import type { Category } from "@billie/shared-types";
import { sha256Hex } from "../../../../packages/finance-core/src/importer";
import { randomId } from "./ids";
import type { SqlDriver, SqlStatement, WebLifecycle } from "./store";

export const TRANSFER_CONTRACT_VERSION = 2;
/** The versions this build reads and writes. */
export const TRANSFER_CONTRACT_SUPPORTED: readonly number[] = [1, 2];

export const BANK_POSTING_STATUSES = ["pending", "posted", "cancelled", "reversed"] as const;
export const SETTLEMENT_STATUSES = ["not_required", "unsettled", "partially_settled", "settled"] as const;
export const RECONCILIATION_STATUSES = ["unreconciled", "suggested", "reconciled"] as const;
/** duplicate_of is the destination's own review state and does not travel. */
export const TRANSFER_LINK_TYPES = ["transfer", "card_payment", "refund_of", "pending_to_posted"] as const;

export interface TransferLifecycle {
  originalAmount: string | null;
  originalCurrency: string | null;
  bankPostingStatus: (typeof BANK_POSTING_STATUSES)[number];
  settlementStatus: (typeof SETTLEMENT_STATUSES)[number];
  reconciliationStatus: (typeof RECONCILIATION_STATUSES)[number];
  settledAmount: string | null;
  settledCurrency: string | null;
  settledOn: string | null;
}

/** One confirmed settlement portion of a row. Decimals are exact strings. */
export interface TransferAllocation {
  settled_amount: string;
  settled_currency: string;
  settlement_date: string;
  original_amount?: string | null;
  rate?: string | null;
  rate_from?: string | null;
  rate_source: "none" | "derived" | "disclosed";
  fee_amount?: string | null;
  bank_reference?: string | null;
  /** The identifier of the bank row that evidences the settlement (it is set aside: `settledInto`). */
  source?: string | null;
  /** Allocations of several rows that share one settlement (one payout for several invoices) share this id. */
  settlement?: string | null;
  /** Total allocations in the shared payout, including any outside this statement. */
  settlement_parts?: number;
}

export interface TransferRow {
  bookedOn: string;
  description: string;
  amountCents: number;
  category: Category;
  taxReview: boolean;
  excluded: boolean;
  kind?: string;
  originalDescription?: string;
  // ---- contract version 2 ----
  /** The row's identifier in its source book; kept by the destination unless it already uses it. */
  uuid?: string;
  /** The currency the amount is recorded in; null or absent means the statement's currency. */
  sourceCurrency?: string | null;
  /** Absent: the source has no lifecycle facts (a server from before 2026-12), which means posted as recorded. */
  lifecycle?: TransferLifecycle;
  allocations?: TransferAllocation[];
  fx?: FxEvidence;
  /** This bank row is set aside as the settlement evidence of that row. */
  settledInto?: string | null;
  /** This row offsets that row (a full reversal). */
  reverses?: string | null;
  categorySource?: string;
  note?: string | null;
  merchant?: string | null;
  project?: string | null;
  tags?: string[];
}

export interface TransferLink {
  type: (typeof TRANSFER_LINK_TYPES)[number];
  from: string;
  to: string | null;
  amountCents: number | null;
  status: "suggested" | "confirmed" | "rejected";
  decidedBy: "user" | "rule" | "auto" | "ai";
}

/** Why a statement was not transferred. Server reasons arrive as text and are shown as they are named here. */
export type TransferRefusalReason =
  | "unknown_lifecycle" | "unsupported_currency" | "settlement_evidence_missing" | "inconsistent_lifecycle" | "inconsistent_fx_evidence"
  | "settlement_needs_account" | "settlement_mismatch" | "settlement_refused" | "relationship_refused" | "invalid_dimension"
  | "server_contract_too_old" | "unsupported_contract_version" | "unrepresentable";

export interface TransferRefusal {
  filename: string;
  sha256: string;
  reason: TransferRefusalReason;
  /** How many rows the reason applies to (0 when it is about the statement as a whole). */
  rows: number;
}

const DECIMAL = /^-?\d{1,24}(?:\.\d{1,12})?$/;
const CODE = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An exact decimal string as an integer of 10^-12 units; null when it is not a decimal. */
export function scaled(value: string | null | undefined): bigint | null {
  if (typeof value !== "string" || !DECIMAL.test(value)) return null;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const units = BigInt(whole) * 10n ** 12n + BigInt(fraction.padEnd(12, "0"));
  return negative ? -units : units;
}

const isOneOf = (value: unknown, allowed: readonly string[]) => typeof value === "string" && allowed.includes(value);

/**
 * Whether a row says nothing a version 1 destination would lose: posted as recorded, in the statement's
 * currency, with no original amount, settlement, FX evidence or relationship.
 */
export function isPlainRow(row: TransferRow, statementCurrency: string): boolean {
  const l = row.lifecycle;
  return (row.sourceCurrency == null || row.sourceCurrency === statementCurrency) &&
    (!l || (l.bankPostingStatus === "posted" && l.settlementStatus === "not_required" && l.originalAmount == null && l.originalCurrency == null && l.settledAmount == null)) &&
    !row.allocations?.length && !row.fx?.settlement && !row.fx?.confirmed && !row.settledInto && !row.reverses;
}

export const isPlainStatement = (statement: { currency: string; rows: TransferRow[]; links?: TransferLink[] }) =>
  statement.rows.every((row) => isPlainRow(row, statement.currency)) && !(statement.links ?? []).some((link) => link.status === "confirmed");

/** The first reason one row cannot be stored as stated by any destination of this contract, or null. */
export function rowProblem(row: TransferRow): TransferRefusalReason | null {
  if (row.sourceCurrency != null && !CODE.test(row.sourceCurrency)) return "unsupported_currency";
  const l = row.lifecycle;
  const allocations = row.allocations ?? [];
  if (!l) return allocations.length ? "inconsistent_lifecycle" : null;
  if (!isOneOf(l.bankPostingStatus, BANK_POSTING_STATUSES) || !isOneOf(l.settlementStatus, SETTLEMENT_STATUSES) || !isOneOf(l.reconciliationStatus, RECONCILIATION_STATUSES)) return "unknown_lifecycle";
  if ((l.originalCurrency != null && !CODE.test(l.originalCurrency)) || (l.settledCurrency != null && !CODE.test(l.settledCurrency))) return "unsupported_currency";
  if ((l.originalAmount != null && (scaled(l.originalAmount) === null || l.originalCurrency == null)) || (l.settledOn != null && !DAY.test(l.settledOn))) return "inconsistent_lifecycle";
  const settled = l.settlementStatus === "settled" || l.settlementStatus === "partially_settled";
  if (!settled) return allocations.length || l.settledAmount != null || l.settledCurrency != null ? "inconsistent_lifecycle" : null;
  if (allocations.length === 0) return "settlement_evidence_missing";
  const total = scaled(l.settledAmount);
  if (total === null || l.settledCurrency == null || l.bankPostingStatus !== (l.settlementStatus === "settled" ? "posted" : "pending")) return "inconsistent_lifecycle";
  let sum = 0n;
  for (const a of allocations) {
    const part = scaled(a.settled_amount);
    const rated = a.rate_source !== "none";
    if (part === null || part === 0n || (part < 0n) !== (row.amountCents < 0) || a.settled_currency !== l.settledCurrency || !DAY.test(a.settlement_date) ||
      !isOneOf(a.rate_source, ["none", "derived", "disclosed"]) || (a.original_amount != null && scaled(a.original_amount) === null) ||
      (rated ? scaled(a.rate) === null || scaled(a.rate)! <= 0n || !a.rate_from || !CODE.test(a.rate_from) : a.rate != null) ||
      (a.fee_amount != null && (scaled(a.fee_amount) === null || scaled(a.fee_amount)! < 0n))) return "inconsistent_lifecycle";
    sum += part;
  }
  return sum === total ? null : "inconsistent_lifecycle";
}

/** Why this statement cannot be transferred at all, or null. `refusal` is set by a reader that already knows. */
export function statementRefusal(statement: { filename: string; sha256: string; rows: TransferRow[]; refusal?: { reason: TransferRefusalReason; rows: number } }): TransferRefusal | null {
  if (statement.refusal) return { filename: statement.filename, sha256: statement.sha256, ...statement.refusal };
  const problems = statement.rows.map(rowProblem).filter((reason): reason is TransferRefusalReason => reason !== null);
  const shared = new Map<string, TransferAllocation>();
  for (const row of statement.rows) {
    for (const part of row.allocations ?? []) {
      if (!part.settlement) continue;
      const first = shared.get(part.settlement);
      if (part.rate_source !== "none" || part.rate_from != null || part.fee_amount != null ||
        (first && (first.settlement_date !== part.settlement_date || first.settled_currency !== part.settled_currency ||
          (first.source ?? null) !== (part.source ?? null) || (first.bank_reference ?? null) !== (part.bank_reference ?? null)))) {
        return { filename: statement.filename, sha256: statement.sha256, reason: "settlement_mismatch", rows: 0 };
      }
      shared.set(part.settlement, part);
    }
  }
  return problems.length ? { filename: statement.filename, sha256: statement.sha256, reason: problems[0], rows: problems.length } : null;
}

/**
 * What a set of statements amounts to, for comparing a book before and after a transfer: per currency and
 * lifecycle state the number of rows and the exact sum, the confirmed (posting) amount per currency, and the
 * relationships. Two books with the same summary have the same balances and the same lifecycle.
 */
export function financialSummary(statements: Array<{ currency: string; rows: TransferRow[]; links?: TransferLink[] }>) {
  const states = new Map<string, { rows: number; cents: number }>();
  const posting = new Map<string, bigint>();
  const relationships: string[] = [];
  const add = (currency: string, units: bigint) => posting.set(currency, (posting.get(currency) ?? 0n) + units);
  for (const statement of statements) {
    const sign = new Map(statement.rows.filter((row) => row.uuid).map((row) => [row.uuid!, `${row.bookedOn}|${row.amountCents}|${row.originalDescription ?? row.description}`]));
    for (const row of statement.rows) {
      const l = row.lifecycle;
      const currency = row.sourceCurrency ?? statement.currency;
      const live = row.settledInto ? "evidence" : "live";
      const key = [currency, l?.bankPostingStatus ?? "posted", l?.settlementStatus ?? "not_required", live, row.kind ?? "", row.excluded ? "excluded" : "counted"].join("|");
      const state = states.get(key) ?? { rows: 0, cents: 0 };
      states.set(key, { rows: state.rows + 1, cents: state.cents + row.amountCents });
      // The posting: what moves a native balance (docs/architecture/multi-currency-ledger.md §4).
      if (!row.settledInto) {
        if (l?.settledAmount && l.settledCurrency) add(l.settledCurrency, scaled(l.settledAmount) ?? 0n);
        else if ((!l || l.settlementStatus === "not_required") && ["posted", "reversed"].includes(l?.bankPostingStatus ?? "posted")) add(currency, BigInt(row.amountCents) * 10n ** 10n);
      }
      if (l?.originalCurrency) relationships.push(`original|${sign.get(row.uuid ?? "")}|${l.originalAmount}|${l.originalCurrency}`);
      for (const a of row.allocations ?? []) relationships.push(`settlement|${sign.get(row.uuid ?? "")}|${a.settled_amount}|${a.settled_currency}|${a.settlement_date}|${a.original_amount ?? ""}|${a.rate ?? ""}|${a.rate_source}|${a.source ? sign.get(a.source) ?? "elsewhere" : ""}`);
      if (row.settledInto) relationships.push(`evidence|${sign.get(row.uuid ?? "")}|${sign.get(row.settledInto) ?? "elsewhere"}`);
      if (row.reverses) relationships.push(`reverses|${sign.get(row.uuid ?? "")}|${sign.get(row.reverses) ?? "elsewhere"}`);
    }
    for (const link of statement.links ?? []) relationships.push(`${link.type}|${sign.get(link.from) ?? "elsewhere"}|${link.to ? sign.get(link.to) ?? "elsewhere" : ""}|${link.amountCents ?? ""}|${link.status}`);
  }
  return {
    states: Object.fromEntries([...states].sort(([a], [b]) => a.localeCompare(b))),
    posting: Object.fromEntries([...posting].sort(([a], [b]) => a.localeCompare(b)).map(([currency, units]) => [currency, units.toString()])),
    relationships: relationships.sort(),
  };
}

// ---------------------------------------------------------------------------------------------------------
// The wire format of an upload (POST …/finance/statements, contract_version 2). Snake case; decimals as text.

export function wireRow(row: TransferRow) {
  const l = row.lifecycle;
  return {
    ...(row.uuid ? { uuid: row.uuid } : {}),
    ...(row.sourceCurrency ? { source_currency: row.sourceCurrency } : {}),
    ...(l ? {
      original_amount: l.originalAmount, original_currency: l.originalCurrency, bank_posting_status: l.bankPostingStatus,
      settlement_status: l.settlementStatus, reconciliation_status: l.reconciliationStatus,
      settled_amount: l.settledAmount, settled_currency: l.settledCurrency, settled_on: l.settledOn,
    } : {}),
    ...(row.allocations?.length ? { settlement_allocations: row.allocations.map((a) => ({
      settled_amount: a.settled_amount, settled_currency: a.settled_currency, settlement_date: a.settlement_date, original_amount: a.original_amount ?? null,
      rate: a.rate ?? null, rate_from: a.rate_from ?? null, rate_source: a.rate_source, fee_amount: a.fee_amount ?? null, bank_reference: a.bank_reference ?? null,
      source: a.source ?? null, settlement: a.settlement ?? null,
      ...(a.settlement_parts === undefined ? {} : { settlement_parts: a.settlement_parts }),
    })) } : {}),
    ...(row.fx?.settlement ? { settlement_fx: row.fx.settlement } : {}),
    ...(row.fx?.confirmed ? { confirmed_fx: row.fx.confirmed } : {}),
    ...(row.settledInto ? { settled_into: row.settledInto } : {}),
    ...(row.reverses ? { reverses: row.reverses } : {}),
    ...(row.categorySource ? { category_source: row.categorySource } : {}),
    ...(row.note ? { note: row.note } : {}),
    ...(row.merchant ? { merchant: row.merchant } : {}),
    ...(row.project ? { project: row.project } : {}),
    ...(row.tags?.length ? { tags: row.tags } : {}),
  };
}

export const wireLink = (link: TransferLink) => ({
  type: link.type, from: link.from, to: link.to, amount: link.amountCents === null ? null : centsText(link.amountCents), status: link.status, decided_by: link.decidedBy,
});

const centsText = (cents: number) => `${cents < 0 ? "-" : ""}${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

// ---------------------------------------------------------------------------------------------------------
// Reading a local book (FinanceStore#exportData).

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const quote = (value: unknown): FxTransactionQuote | null => {
  if (typeof value !== "string") return null;
  try { return JSON.parse(value) as FxTransactionQuote; } catch { return null; }
};

export interface ExportedStatementRows {
  rows: TransferRow[];
  links: TransferLink[];
  /** Relationships to entries that do not travel (manual entries, another book's rows). */
  relationshipsOmitted: number;
}

/**
 * Every imported row of this book by statement id, oldest first, with its version 2 facts. Manual and recurring
 * entries are not statements and travel in a backup file; rows in the trash stay behind.
 */
export async function exportStatementRows(db: SqlDriver): Promise<Map<number, ExportedStatementRows>> {
  const rows = await db.select<Row>(`SELECT t.id, t.statement_id, t.uuid, t.booked_on, t.description, t.amount_cents, t.category, t.tax_review, t.excluded, t.kind,
      t.original_description, t.category_source, t.note, t.remote_id, s.currency AS statement_currency,
      CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE NULLIF(t.currency,'') END AS source_currency,
      e.settlement AS fx_settlement, e.confirmed AS fx_confirmed, e.settlement_allocations AS web_allocations,
      t.original_amount, t.original_currency, t.bank_posting_status, t.settlement_status, t.reconciliation_status, t.settled_amount, t.settled_currency, t.settled_on,
      t.settled_into_id, t.reverses_transaction_id, m.name AS merchant_name, p.name AS project_name,
      (SELECT group_concat(g.name, char(31)) FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.transaction_id = t.id) AS tag_names
    FROM transactions t JOIN statements s ON s.id = t.statement_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id = t.id
      LEFT JOIN merchants m ON m.id = t.merchant_id LEFT JOIN projects p ON p.id = t.project_id
    WHERE t.deleted_at IS NULL AND COALESCE(s.source_format, '') <> 'manual' AND t.entry_origin NOT IN ('manual', 'recurring')
    ORDER BY t.booked_on, t.id`);
  const uuidOf = new Map(rows.map((row) => [Number(row.id), String(row.uuid)]));
  const webUuidOf = new Map(rows.filter((row) => row.remote_id != null).map((row) => [Number(row.remote_id), String(row.uuid)]));
  const local = await db.select<Row>(`SELECT sa.transaction_id, sa.settled_amount, sa.original_amount, st.uuid AS settlement_uuid, st.settled_currency, st.settlement_date,
      st.effective_fx_rate, st.rate_from_currency, st.rate_source, st.fee_amount, st.bank_reference, st.source_transaction_id,
      (SELECT COUNT(*) FROM settlement_allocations o WHERE o.settlement_id = st.id) AS parts
    FROM settlement_allocations sa JOIN settlements st ON st.id = sa.settlement_id WHERE st.status = 'confirmed' ORDER BY st.settlement_date, sa.id`);
  const localAllocations = new Map<number, TransferAllocation[]>();
  for (const a of local) {
    const list = localAllocations.get(Number(a.transaction_id)) ?? [];
    list.push({
      settled_amount: String(a.settled_amount), settled_currency: String(a.settled_currency), settlement_date: String(a.settlement_date), original_amount: text(a.original_amount),
      rate: text(a.effective_fx_rate), rate_from: text(a.rate_from_currency), rate_source: String(a.rate_source) as TransferAllocation["rate_source"],
      fee_amount: text(a.fee_amount), bank_reference: text(a.bank_reference),
      source: a.source_transaction_id == null ? null : uuidOf.get(Number(a.source_transaction_id)) ?? null,
      settlement: Number(a.parts) > 1 ? String(a.settlement_uuid) : null,
      ...(Number(a.parts) > 1 ? { settlement_parts: Number(a.parts) } : {}),
    });
    localAllocations.set(Number(a.transaction_id), list);
  }
  // The rows set aside as evidence of each entry: for a website copy, whose downloaded allocations may not name
  // their source row, one allocation with one such row identifies it.
  const evidenceOf = new Map<number, number[]>();
  for (const row of rows) if (row.settled_into_id != null) evidenceOf.set(Number(row.settled_into_id), [...(evidenceOf.get(Number(row.settled_into_id)) ?? []), Number(row.id)]);
  const webAllocations = new Map<number, NonNullable<WebLifecycle["allocations"]>>();
  const webParts = new Map<string, number>();
  for (const row of rows) {
    if (row.remote_id == null || typeof row.web_allocations !== "string") continue;
    try {
      const parsed = JSON.parse(row.web_allocations) as NonNullable<WebLifecycle["allocations"]>;
      if (!Array.isArray(parsed) || parsed.some((allocation) => !allocation || typeof allocation !== "object")) continue;
      webAllocations.set(Number(row.id), parsed);
      for (const { settlement_uuid: id } of parsed) {
        if (id) webParts.set(id, (webParts.get(id) ?? 0) + 1);
      }
    } catch { /* A legacy invalid allocation cannot supply settlement evidence. */ }
  }

  const out = new Map<number, ExportedStatementRows>();
  const bucket = (statementId: number) => {
    let entry = out.get(statementId);
    if (!entry) out.set(statementId, entry = { rows: [], links: [], relationshipsOmitted: 0 });
    return entry;
  };
  const statementOf = new Map(rows.map((row) => [Number(row.id), Number(row.statement_id)]));
  for (const row of rows) {
    const id = Number(row.id);
    let allocations = localAllocations.get(id) ?? [];
    if (row.remote_id != null && typeof row.web_allocations === "string") {
      const evidence = evidenceOf.get(id) ?? [];
      const parsed = webAllocations.get(id) ?? [];
      allocations = parsed.map((a) => {
        const parts = a.settlement_parts ?? (a.settlement_uuid ? webParts.get(a.settlement_uuid) : undefined) ?? 1;
        const source = a.source_id === undefined ? undefined : webUuidOf.get(a.source_id);
        return {
          settled_amount: a.settled_amount, settled_currency: a.settled_currency, settlement_date: String(a.settlement_date), original_amount: a.original_amount ?? null,
          rate: a.rate ?? null, rate_from: a.rate_from ?? null, rate_source: (a.rate_source ?? "none") as TransferAllocation["rate_source"],
          fee_amount: a.fee_amount ?? null, bank_reference: a.bank_reference ?? null,
          source: source ?? (parsed.length === 1 && evidence.length === 1 ? uuidOf.get(evidence[0]) : undefined) ?? a.source_uuid ?? null,
          settlement: parts > 1 ? a.settlement_uuid ?? null : null,
          ...(parts > 1 && a.settlement_uuid ? { settlement_parts: parts } : {}),
        };
      });
    }
    const settlement = quote(row.fx_settlement);
    const confirmed = quote(row.fx_confirmed);
    const entry = bucket(Number(row.statement_id));
    const target = row.settled_into_id == null ? null : uuidOf.get(Number(row.settled_into_id)) ?? null;
    const reversed = row.reverses_transaction_id == null ? null : uuidOf.get(Number(row.reverses_transaction_id)) ?? null;
    if ((row.settled_into_id != null && !target) || (row.reverses_transaction_id != null && !reversed)) entry.relationshipsOmitted += 1;
    entry.rows.push({
      bookedOn: String(row.booked_on), description: String(row.description), amountCents: Number(row.amount_cents), category: row.category as Category,
      taxReview: Number(row.tax_review) === 1, excluded: Number(row.excluded) === 1, kind: text(row.kind) ?? undefined, originalDescription: String(row.original_description ?? row.description),
      uuid: String(row.uuid),
      sourceCurrency: row.source_currency == null || row.source_currency === row.statement_currency ? null : String(row.source_currency),
      lifecycle: {
        originalAmount: text(row.original_amount), originalCurrency: text(row.original_currency),
        bankPostingStatus: String(row.bank_posting_status ?? "posted") as TransferLifecycle["bankPostingStatus"],
        settlementStatus: String(row.settlement_status ?? "not_required") as TransferLifecycle["settlementStatus"],
        reconciliationStatus: String(row.reconciliation_status ?? "unreconciled") as TransferLifecycle["reconciliationStatus"],
        settledAmount: text(row.settled_amount), settledCurrency: text(row.settled_currency), settledOn: text(row.settled_on),
      },
      ...(allocations.length ? { allocations } : {}),
      ...(settlement || confirmed ? { fx: { settlement, confirmed } } : {}),
      // A bank row whose entry stays behind (a manual entry) travels as a live row: it is then the record of the purchase.
      settledInto: target, reverses: reversed,
      categorySource: text(row.category_source) ?? undefined, note: text(row.note), merchant: text(row.merchant_name), project: text(row.project_name),
      tags: row.tag_names ? String(row.tag_names).split("\u001f") : [],
    });
  }
  const links = await db.select<Row>(`SELECT link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by FROM transaction_links
    WHERE link_type <> 'duplicate_of' ORDER BY id`);
  for (const link of links) {
    const from = Number(link.from_transaction_id);
    const to = link.to_transaction_id == null ? null : Number(link.to_transaction_id);
    const home = statementOf.get(from) ?? (to === null ? undefined : statementOf.get(to));
    if (home === undefined) continue; // between two entries that do not travel
    if (!uuidOf.has(from) || (to !== null && !uuidOf.has(to))) { bucket(home).relationshipsOmitted += 1; continue; }
    bucket(home).links.push({
      type: String(link.link_type) as TransferLink["type"], from: uuidOf.get(from)!, to: to === null ? null : uuidOf.get(to)!,
      amountCents: link.amount_cents == null ? null : Number(link.amount_cents), status: String(link.status) as TransferLink["status"], decidedBy: String(link.decided_by) as TransferLink["decidedBy"],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Writing into a local book (FinanceStore#mergeData). Everything returned runs in the caller's ONE transaction.

export interface MergeRow {
  row: TransferRow;
  /** Decided by the store: the category known to the target and the kind for it. */
  category: string;
  kind: string;
}

export interface MergeStatement {
  sha256: string;
  currency: string;
  accountId: number;
  accountKey: string | null;
  rows: MergeRow[];
  links: TransferLink[];
}

export interface MergeFactsResult {
  statements: SqlStatement[];
  relationshipsDropped: number;
  reconciliationReset: number;
  dimensionsDropped: number;
}

const COLUMNS = ["statement_id", "booked_on", "description", "amount_cents", "category", "tax_review", "excluded", "updated_at", "kind", "account_id", "original_description", "account_key",
  "uuid", "currency", "original_amount", "original_currency", "bank_posting_status", "settlement_status", "reconciliation_status", "settled_amount", "settled_currency", "settled_on",
  "category_source", "note", "merchant_id", "project_id"] as const;
const CATEGORY_SOURCES = ["user", "rule", "file", "auto", "region", "ai", "legacy"];
const dimension = (name: string | null | undefined, max: number) => {
  const clean = name?.trim().replace(/\s+/g, " ");
  return clean && clean.length <= max ? clean : null;
};

/**
 * The statements that add `fresh` statements' rows, with every version 2 fact, to a book whose `statements`
 * rows for them are inserted earlier in the same transaction. `takenUuids`: the row identifiers the target
 * already uses. Statements must have passed `statementRefusal`.
 */
export async function mergeFactsStatements(fresh: MergeStatement[], takenUuids: ReadonlySet<string>, stamp: string): Promise<MergeFactsResult> {
  const out: MergeFactsResult = { statements: [], relationshipsDropped: 0, reconciliationReset: 0, dimensionsDropped: 0 };
  // The identifier each row gets here: its own unless the target already uses it.
  const stored = new Map<MergeRow, string>();
  const byWire = new Map<string, string>();
  const used = new Set(takenUuids);
  for (const statement of fresh) for (const item of statement.rows) {
    const wanted = item.row.uuid && UUID.test(item.row.uuid) && !used.has(item.row.uuid) ? item.row.uuid : randomId();
    used.add(wanted);
    stored.set(item, wanted);
    if (item.row.uuid) byWire.set(item.row.uuid, wanted);
  }
  /** The target's identifier for a reference: a row of this merge, else a row the target already has, else null. */
  const resolve = (ref: string | null | undefined) => (ref ? byWire.get(ref) ?? (takenUuids.has(ref) ? ref : null) : null);

  // Dimensions first, so the row inserts can name them.
  const names = { merchants: new Map<string, string>(), projects: new Map<string, string>(), tags: new Map<string, string>() };
  for (const statement of fresh) for (const { row } of statement.rows) {
    for (const [table, value, max] of [["merchants", row.merchant, 60], ["projects", row.project, 60], ...(row.tags ?? []).map((tag) => ["tags", tag, 40] as const)] as Array<readonly ["merchants" | "projects" | "tags", string | null | undefined, number]>) {
      if (!value) continue;
      const clean = dimension(value, max);
      if (clean) names[table].set(clean.toLowerCase(), clean); else out.dimensionsDropped += 1;
    }
  }
  for (const table of ["merchants", "projects", "tags"] as const) for (const name of names[table].values()) {
    out.statements.push({ sql: `INSERT INTO ${table} (uuid, name, created_at, updated_at) VALUES ($1, $2, $3, $3) ON CONFLICT (name) DO NOTHING`, params: [randomId(), name, stamp] });
  }

  const after: SqlStatement[] = [];
  const settlements = new Map<string, { uuid: string; accountId: number; currency: string; on: string; total: bigint; first: TransferAllocation; parts: Array<{ row: string; allocation: TransferAllocation }> }>();
  const suggested = new Set<string>();
  for (const statement of fresh) {
    for (const link of statement.links) {
      const from = resolve(link.from);
      const to = link.to ? resolve(link.to) : null;
      if (!from || (link.to && !to)) { out.relationshipsDropped += 1; continue; }
      if (link.status === "suggested") { suggested.add(from); if (to) suggested.add(to); }
      after.push({
        sql: `INSERT INTO transaction_links (uuid, link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by, created_at)
          SELECT $1, $2, (SELECT id FROM transactions WHERE uuid = $3), (SELECT id FROM transactions WHERE uuid = $4), $5, $6, $7, $8
          WHERE NOT EXISTS (SELECT 1 FROM transaction_links WHERE link_type = $2 AND from_transaction_id = (SELECT id FROM transactions WHERE uuid = $3)
            AND to_transaction_id IS (SELECT id FROM transactions WHERE uuid = $4))`,
        params: [randomId(), link.type, from, to, link.amountCents, link.status, link.decidedBy, stamp],
      });
    }
  }
  for (const statement of fresh) {
    for (let start = 0; start < statement.rows.length; start += 50) {
      const batch = statement.rows.slice(start, start + 50);
      const params: unknown[] = [statement.sha256];
      const values = batch.map((item) => {
        const { row } = item;
        const uuid = stored.get(item)!;
        const l = row.lifecycle;
        const settledInto = resolve(row.settledInto);
        if (row.settledInto && !settledInto) out.relationshipsDropped += 1;
        // "reconciled" names evidence stored in this book, "suggested" an open suggestion: without them the row starts over.
        const wanted = l?.reconciliationStatus ?? "unreconciled";
        const kept = wanted === "unreconciled" || (wanted === "reconciled" && ((row.allocations?.length ?? 0) > 0 || !!settledInto)) || (wanted === "suggested" && suggested.has(uuid));
        if (!kept) out.reconciliationReset += 1;
        const merchant = dimension(row.merchant, 60);
        const project = dimension(row.project, 60);
        const base = params.length;
        params.push(row.bookedOn, row.description, row.amountCents, item.category, row.taxReview ? 1 : 0, row.excluded ? 1 : 0, stamp, item.kind, statement.accountId,
          row.originalDescription ?? row.description, statement.accountKey, uuid, row.sourceCurrency && row.sourceCurrency !== statement.currency ? row.sourceCurrency : null,
          l?.originalAmount ?? null, l?.originalCurrency ?? null, l?.bankPostingStatus ?? "posted", l?.settlementStatus ?? "not_required", kept ? wanted : "unreconciled",
          l?.settledAmount ?? null, l?.settledCurrency ?? null, l?.settledOn ?? null,
          row.categorySource && CATEGORY_SOURCES.includes(row.categorySource) ? row.categorySource : "legacy", row.note ? row.note.slice(0, 500) : null, merchant, project);
        const marks = COLUMNS.slice(1).map((column, i) => column === "merchant_id" ? `(SELECT id FROM merchants WHERE name = $${base + i + 1})`
          : column === "project_id" ? `(SELECT id FROM projects WHERE name = $${base + i + 1})` : `$${base + i + 1}`);
        return `((SELECT id FROM statements WHERE sha256 = $1), ${marks.join(", ")})`;
      });
      out.statements.push({ sql: `INSERT INTO transactions (${COLUMNS.join(", ")}) VALUES ${values.join(", ")}`, params });
    }
    for (const item of statement.rows) {
      const { row } = item;
      const uuid = stored.get(item)!;
      const denomination = row.sourceCurrency ?? statement.currency;
      if (row.fx?.settlement || row.fx?.confirmed) {
        after.push({
          sql: "INSERT INTO fx_transaction_evidence (transaction_id, currency, settlement, confirmed) SELECT id, $1, $2, $3 FROM transactions WHERE uuid = $4",
          params: [denomination, row.fx.settlement ? JSON.stringify(row.fx.settlement) : null, row.fx.confirmed ? JSON.stringify(row.fx.confirmed) : null, uuid],
        });
      }
      for (const tag of new Set((row.tags ?? []).map((name) => dimension(name, 40)).filter((name): name is string => name !== null))) {
        after.push({ sql: "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) SELECT t.id, g.id FROM transactions t, tags g WHERE t.uuid = $1 AND g.name = $2", params: [uuid, tag] });
      }
      const settledInto = resolve(row.settledInto);
      if (settledInto) after.push({ sql: "UPDATE transactions SET settled_into_id = (SELECT id FROM transactions WHERE uuid = $1) WHERE uuid = $2", params: [settledInto, uuid] });
      const reverses = resolve(row.reverses);
      if (row.reverses && !reverses) out.relationshipsDropped += 1;
      if (reverses) after.push({ sql: "UPDATE transactions SET reverses_transaction_id = (SELECT id FROM transactions WHERE uuid = $1) WHERE uuid = $2", params: [reverses, uuid] });
      (row.allocations ?? []).forEach((allocation, index) => {
        // Allocations that share a settlement become one settlement here too; any other allocation is its own.
        const key = allocation.settlement ? `shared:${allocation.settlement}` : `${uuid}:${index}`;
        const entry = settlements.get(key) ?? { uuid: randomId(), accountId: statement.accountId, currency: allocation.settled_currency, on: allocation.settlement_date, total: 0n, first: allocation, parts: [] };
        entry.total += scaled(allocation.settled_amount) ?? 0n;
        entry.parts.push({ row: uuid, allocation });
        settlements.set(key, entry);
      });
    }
  }
  for (const [key, settlement] of settlements) {
    const a = settlement.first;
    const shared = settlement.parts.length > 1;
    const source = resolve(a.source);
    if (a.source && !source) out.relationshipsDropped += 1;
    const units = settlement.total < 0n ? -settlement.total : settlement.total;
    const fraction = String(units % 10n ** 12n).padStart(12, "0").replace(/0+$/, "").padEnd(4, "0");
    const amount = shared ? `${settlement.total < 0n ? "-" : ""}${units / 10n ** 12n}.${fraction}` : a.settled_amount;
    const fingerprint = await sha256Hex(new TextEncoder().encode(["transfer", key, settlement.accountId, settlement.currency, amount, settlement.on, settlement.uuid].join("|")));
    after.push(
      { sql: `INSERT INTO account_currency_ledgers (account_id, currency_code, status, origin, created_at, updated_at)
          SELECT id, $1, 'active', CASE WHEN currency = $1 THEN 'primary' ELSE 'posting' END, $2, $2 FROM accounts WHERE id = $3 ON CONFLICT (account_id, currency_code) DO NOTHING`,
        params: [settlement.currency, stamp, settlement.accountId] },
      { sql: `INSERT INTO settlements (uuid, account_id, account_currency_ledger_id, settled_amount, settled_currency, settlement_date, effective_fx_rate, rate_from_currency, rate_source,
            fee_amount, source_transaction_id, bank_reference, decided_by, fingerprint, created_at, updated_at)
          SELECT $1, account_id, id, $2, $3, $4, $5, $6, $7, $8, (SELECT id FROM transactions WHERE uuid = $9), $10, 'import', $11, $12, $12
          FROM account_currency_ledgers WHERE account_id = $13 AND currency_code = $3`,
        params: [settlement.uuid, amount, settlement.currency, settlement.on, shared || a.rate_source === "none" ? null : a.rate ?? null, shared || a.rate_source === "none" ? null : a.rate_from ?? null,
          shared ? "none" : a.rate_source, a.fee_amount ?? null, source, a.bank_reference ?? null, fingerprint, stamp, settlement.accountId] },
    );
    for (const part of settlement.parts) {
      after.push({
        sql: `INSERT INTO settlement_allocations (settlement_id, transaction_id, settled_amount, original_amount, created_at, updated_at)
          SELECT s.id, t.id, $1, $2, $3, $3 FROM settlements s, transactions t WHERE s.uuid = $4 AND t.uuid = $5`,
        params: [part.allocation.settled_amount, part.allocation.original_amount ?? null, stamp, settlement.uuid, part.row],
      });
    }
  }
  out.statements.push(...after);
  return out;
}

/**
 * Statements ordered so that a statement whose settlements name a bank row of another statement comes after it
 * (an upload sends one statement per request, and the evidence must already be there). Stable otherwise.
 */
export function inEvidenceOrder<T extends { rows: TransferRow[] }>(statements: T[]): T[] {
  const home = new Map<string, T>();
  for (const statement of statements) for (const row of statement.rows) if (row.uuid) home.set(row.uuid, statement);
  const done = new Set<T>();
  const visiting = new Set<T>();
  const out: T[] = [];
  const visit = (statement: T) => {
    if (done.has(statement) || visiting.has(statement)) return; // a cycle keeps its given order; the destination then refuses what it cannot resolve
    visiting.add(statement);
    for (const row of statement.rows) for (const allocation of row.allocations ?? []) {
      const needs = allocation.source ? home.get(allocation.source) : undefined;
      if (needs && needs !== statement) visit(needs);
    }
    visiting.delete(statement);
    done.add(statement);
    out.push(statement);
  };
  statements.forEach(visit);
  return out;
}
