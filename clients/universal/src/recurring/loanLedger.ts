// Loan repayments on the desktop's local ledger: the invariant, enforced in the ledger layer, and the atomic operations
// (docs/handoff/fixed-assets/DESKTOP_LOAN_REPAYMENT_PATCH.md; Rails counterpart: Finance::Financing::*).
//
// INVARIANT: an ordinary loan repayment is never silently booked entirely as principal. A transfer / card payment
// INTO an account of type "loan" is written only with an explicit allocation mode:
//   "allocated"       the principal part of a split repayment (written by allocate / recordSplit below)
//   "principal_only"  the person explicitly says the whole payment is principal (recordPrincipalOnly)
//   "gross"           interest and fees are recorded on the loan account itself (statement-style or synthetic data),
//                     so the full payment correctly pays down a balance that already includes them
// Without a mode (the entry form, Billie commands, a recurring loan schedule, a duplicated entry: everything that reaches
// LedgerStore#createEntry), the payment is DEFERRED: recorded as a pending repayment -- one `adjustment` on the paying
// account (cash leaves it; neither income nor expense) -- and the loan is not touched until it is allocated.
// FinanceStore uses LoanGuardedLedgerStore, so every desktop caller goes through this; LedgerStore#postDue /
// #confirmOccurrence / #duplicateEntry call this.createEntry and are covered too.
//
// ATOMICITY: every operation (defer, split now, principal only, allocate a pending repayment, undo, link / unlink a bank
// row) is ONE database transaction (SqlDriver#transaction: Tauri runs it on one connection in BEGIN IMMEDIATE,
// src-tauri/src/transaction.rs). Its statements are LedgerStore's own, captured by a PlanningDriver
// (./plannedLedger.ts), plus:
//   - a record in `settings` (key loan_repayment:<kind>:<id>, JSON value). Its PRIMARY KEY makes a repeated or
//     concurrent operation fail as a whole (idempotency, duplicate prevention); `settings` is covered by the editing
//     history triggers (migration 0010), so app-level Undo / Redo moves records and entries together;
//   - guard statements that re-insert the permanent sentinel key when a precondition no longer holds (the pending entry
//     changed, an allocation entry was edited since, the bank row was already used), so SQLite aborts the transaction.
// A crash before COMMIT leaves nothing; after it, everything. No partial posting can remain, so no recovery pass is
// needed; `verify()` checks the invariants of every record (used by tests and available for diagnostics).
//
// SOURCES of the figures: "stated" (the person typed them) or "statement_verified" (the person confirms they match the
// lender's servicing statement). Contract estimates are shown separately from the amounts actually allocated here. Linking the
// bank row of a payment never changes the source: a bank row proves the cash, not the principal / interest split.
import { LedgerError, LedgerStore, type Account, type EntryInput } from "../services/ledger";
import type { SqlDriver, SqlStatement } from "../services/store";
import { randomId } from "../services/ids";
import { PlanningDriver } from "./plannedLedger";

export type LoanAllocationMode = "allocated" | "principal_only" | "gross";
export type FigureSource = "stated" | "statement_verified";
export type LoanEntryInput = EntryInput & { loanAllocation?: LoanAllocationMode };

export const SENTINEL = "loan_repayment:sentinel";
const PREFIX = "loan_repayment:";
const BANK_ROW_WINDOW_DAYS = 5;

/** Category keys of the allocation parts (same defaults as Finance::Financing::RepaymentRecorder). */
export const PART_CATEGORY_KEYS = { interest: "financial.interest", fees: "financial.bank_fees", escrow: "housing.property_tax" } as const;
export type PartLabels = Record<"principal" | "interest" | "fees" | "escrow", string>;
/** Description of a pending repayment entry when the payment has none (the panel shows it localized). */
export const PENDING_LABEL = "Loan payment (allocation pending)";
export const DEFAULT_LABELS: PartLabels = { principal: "Loan principal", interest: "Loan interest", fees: "Loan fees", escrow: "Loan escrow" };

export interface AllocationParts {
  /** Required unless principal-only: the interest on the lender's statement (0 only when the person says so). */
  interestCents: number | null;
  feesCents?: number | null;
  escrowCents?: number | null;
}

export type AllocationProblem = "interest_required" | "negative_amount" | "parts_exceed_payment";
export type LoanRepaymentCode = AllocationProblem | "not_found" | "already_allocated" | "changed_since" | "currency_mismatch" | "not_a_loan"
  | "bank_row_invalid" | "duplicate";

/** A LedgerError, so LedgerStore#postDue / #confirmOccurrence skip a refused loan occurrence like any invalid entry. */
export class LoanRepaymentError extends LedgerError {
  constructor(readonly reason: LoanRepaymentCode) {
    super("invalid_entry", reason, [reason as never]);
    this.name = "LoanRepaymentError";
  }
  /** Kept for the 86aba9d6 callers that read `problem`. */
  get problem(): LoanRepaymentCode { return this.reason; }
}

export interface PendingLoanRepayment {
  entryId: number;
  entryUuid: string;
  ruleId: number | null;
  ruleName: string | null;
  on: string;
  /** Positive, in the paying account's minor units. */
  paymentCents: number;
  fromAccountId: number;
  loanAccountId: number;
  loanName: string;
  currency: string;
  origin: "recurring" | "manual";
  /** The imported bank row retired into this pending entry (it proves the cash only), or null. */
  bankRowId: number | null;
}

export interface AllocationResult {
  /** settings key of the record (pass it to undo). */
  key: string;
  pendingEntryId: number | null;
  createdIds: number[];
  principalCents: number;
}

export interface RepaymentRecord {
  key: string;
  kind: "pending" | "allocation" | "split" | "principal_only";
  value: RecordValue;
}

interface RecordValue {
  v: 1;
  kind: RepaymentRecord["kind"];
  loanAccountId: number;
  fromAccountId: number;
  paymentCents: number;
  on: string;
  at: string;
  origin?: "recurring" | "manual";
  ruleId?: number | null;
  pendingUuid?: string | null;
  created?: string[];
  amounts?: Record<string, number>;
  lineImages?: Record<string, unknown[]>;
  principalCents?: number;
  interestCents?: number;
  feesCents?: number;
  escrowCents?: number;
  source?: FigureSource;
}

/** principal = payment - interest - fees - escrow; interest must be stated; nothing may be negative. */
export function allocate(paymentCents: number, parts: AllocationParts): { ok: true; principalCents: number } | { ok: false; problem: AllocationProblem } {
  if (!Number.isSafeInteger(paymentCents) || paymentCents <= 0) return { ok: false, problem: "negative_amount" };
  if (parts.interestCents == null || !Number.isFinite(parts.interestCents)) return { ok: false, problem: "interest_required" };
  const fees = parts.feesCents ?? 0;
  const escrow = parts.escrowCents ?? 0;
  if ([parts.interestCents, fees, escrow].some((value) => value < 0 || !Number.isSafeInteger(value))) return { ok: false, problem: "negative_amount" };
  const principal = paymentCents - parts.interestCents - fees - escrow;
  if (principal < 0) return { ok: false, problem: "parts_exceed_payment" };
  return { ok: true, principalCents: principal };
}

const nowIso = () => new Date().toISOString();
const json = (value: unknown) => JSON.stringify(value);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/** A statement that aborts the whole transaction (UNIQUE on settings.key) unless `condition` holds. */
function guard(condition: string, params: unknown[] = []): SqlStatement {
  return { sql: `INSERT INTO settings (key, value) SELECT ?, 'guard' WHERE NOT (${condition})`, params: [SENTINEL, ...params] };
}

const SENTINEL_ROW: SqlStatement = { sql: "INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')", params: [SENTINEL] };

/** The live rows `uuids` still carry exactly `amounts` (nothing was edited, trashed or set aside since). */
function unchanged(amounts: Record<string, number>): { condition: string; params: unknown[] } {
  const uuids = Object.keys(amounts);
  const cases = uuids.map(() => "WHEN ? THEN ?").join(" ");
  return {
    condition: `(SELECT COUNT(*) FROM transactions WHERE uuid IN (${marks(uuids.length)}) AND deleted_at IS NULL AND settled_into_id IS NULL AND amount_cents = CASE uuid ${cases} END) = ${uuids.length}`,
    params: [...uuids, ...uuids.flatMap((uuid) => [uuid, amounts[uuid]])],
  };
}

// Compare economic and user-edited fields. Changing only a bookkeeping timestamp during
// a history replay leaves the same financial record eligible for repayment undo.
const LINE_IMAGE = "json_array(account_id, booked_on, amount_cents, kind, category, description, note, merchant_id, project_id, currency, excluded, deleted_at, settled_into_id)";
function receipt(key: string, value: RecordValue, ids: string[] = value.created ?? []): SqlStatement {
  return { sql: `INSERT INTO settings(key,value) SELECT ?, json_set(?, '$.lineImages',
    json_group_object(uuid, ${LINE_IMAGE})) FROM transactions WHERE uuid IN (${marks(ids.length)})`,
    params: [key, json(value), ...ids] };
}

export class LoanRepayments {
  constructor(private readonly ledger: LedgerStore, private readonly sql: SqlDriver) {}

  // ------------------------------------------------------------------------------------------ reads

  async records(kind?: RepaymentRecord["kind"]): Promise<RepaymentRecord[]> {
    const rows = await this.sql.select<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key LIKE ? AND key <> ? ORDER BY key",
      [`${PREFIX}${kind ?? ""}%`, SENTINEL]);
    return rows.flatMap((row) => {
      const parts = String(row.key).split(":");
      if (!["pending", "allocation", "split", "principal_only"].includes(parts[1])) return [];
      try {
        return [{ key: String(row.key), kind: parts[1] as RepaymentRecord["kind"], value: JSON.parse(String(row.value)) as RecordValue }];
      } catch {
        return [];
      }
    });
  }

  private async record(key: string): Promise<RecordValue | null> {
    const [row] = await this.sql.select<{ value: string }>("SELECT value FROM settings WHERE key = ?", [key]);
    return row ? JSON.parse(String(row.value)) as RecordValue : null;
  }

  private async rows(uuids: readonly string[]) {
    if (uuids.length === 0) return [];
    return this.sql.select<{ id: number; uuid: string; amount_cents: number; deleted_at: string | null; settled_into_id: number | null; account_id: number | null; booked_on: string; kind: string }>(
      `SELECT id, uuid, amount_cents, deleted_at, settled_into_id, account_id, booked_on, kind FROM transactions WHERE uuid IN (${marks(uuids.length)})`, [...uuids]);
  }

  private async idsOf(uuids: readonly string[]): Promise<number[]> {
    const rows = await this.rows(uuids);
    return uuids.map((uuid) => Number(rows.find((row) => row.uuid === uuid)?.id ?? NaN)).filter((id) => Number.isFinite(id));
  }

  /** Live pending repayments, oldest first. Registered ones, plus 86aba9d6-era recurring ones found structurally. */
  async pending(legacy: Array<{ entryId: number; ruleId: number; ruleName: string; on: string; loan: Account }> = []): Promise<PendingLoanRepayment[]> {
    const accounts = new Map((await this.ledger.accounts({ includeArchived: true })).map((account) => [account.id, account]));
    const registered = await this.records("pending");
    const rows = await this.rows(registered.map((record) => record.key.slice(`${PREFIX}pending:`.length)));
    const result: PendingLoanRepayment[] = [];
    const evidence = await this.evidenceByTarget();
    for (const record of registered) {
      const uuid = record.key.slice(`${PREFIX}pending:`.length);
      const row = rows.find((item) => item.uuid === uuid);
      if (!row || row.deleted_at !== null || row.settled_into_id !== null) continue;
      if (await this.record(`${PREFIX}allocation:${uuid}`)) continue;
      const loan = accounts.get(record.value.loanAccountId);
      result.push({
        entryId: Number(row.id), entryUuid: uuid, ruleId: record.value.ruleId ?? null, ruleName: null, on: record.value.on, paymentCents: -Number(row.amount_cents),
        fromAccountId: record.value.fromAccountId, loanAccountId: record.value.loanAccountId, loanName: loan?.name ?? "", currency: accounts.get(record.value.fromAccountId)?.currency ?? loan?.currency ?? "",
        origin: record.value.origin ?? "manual", bankRowId: evidence.get(Number(row.id)) ?? null,
      });
    }
    for (const item of legacy) {
      if (result.some((pending) => pending.entryId === item.entryId)) continue;
      const [row] = await this.sql.select<{ uuid: string; amount_cents: number; account_id: number }>("SELECT uuid, amount_cents, account_id FROM transactions WHERE id = ?", [item.entryId]);
      if (!row) continue;
      result.push({
        entryId: item.entryId, entryUuid: String(row.uuid), ruleId: item.ruleId, ruleName: item.ruleName, on: item.on, paymentCents: -Number(row.amount_cents),
        fromAccountId: Number(row.account_id), loanAccountId: item.loan.id, loanName: item.loan.name, currency: accounts.get(Number(row.account_id))?.currency ?? item.loan.currency,
        origin: "recurring", bankRowId: evidence.get(item.entryId) ?? null,
      });
    }
    return result.sort((a, b) => a.on.localeCompare(b.on) || a.entryId - b.entryId);
  }

  private async evidenceByTarget(): Promise<Map<number, number>> {
    const rows = await this.sql.select<{ id: number; settled_into_id: number }>(
      "SELECT t.id, t.settled_into_id FROM transactions t JOIN settings s ON s.key = 'loan_repayment:evidence:' || t.uuid WHERE t.settled_into_id IS NOT NULL");
    return new Map(rows.map((row) => [Number(row.settled_into_id), Number(row.id)]));
  }

  // ----------------------------------------------------------------------------------------- writes

  private planner() {
    const driver = new PlanningDriver(this.sql);
    return { driver, ledger: new LedgerStore(driver, this.sql) };
  }

  private async loanPair(fromAccountId: number, loanAccountId: number): Promise<{ from: Account; loan: Account }> {
    const from = await this.ledger.account(fromAccountId).catch(() => null);
    const loan = await this.ledger.account(loanAccountId).catch(() => null);
    if (!from || !loan) throw new LoanRepaymentError("not_found");
    if (loan.type !== "loan" || from.id === loan.id) throw new LoanRepaymentError("not_a_loan");
    if (from.currency !== loan.currency) throw new LoanRepaymentError("currency_mismatch");
    return { from, loan };
  }

  /** Runs `statements` as ONE transaction; maps an aborted guard / duplicate key to a LoanRepaymentError. */
  private async commit(statements: SqlStatement[], onConflict: () => Promise<LoanRepaymentCode>): Promise<void> {
    try {
      await this.sql.transaction([SENTINEL_ROW, ...statements]);
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      if (/UNIQUE constraint failed|constraint failed/i.test(message)) throw new LoanRepaymentError(await onConflict());
      throw error;
    }
  }

  /**
   * Records a loan payment whose split is not known yet: one `adjustment` on the paying account (-payment), tagged with
   * the schedule occurrence when it comes from one, plus its pending record. `idempotencyKey`: a second call with the
   * same key (double click, retry after a restart) returns the first pending entry instead of writing another.
   */
  async recordPending(input: { fromAccountId: number; loanAccountId: number; paymentCents: number; on: string; description?: string | null; note?: string | null;
    occurrence?: { ruleId: number; on: string }; context?: Pick<EntryInput, "merchant" | "project" | "tags" | "time">; idempotencyKey?: string | null; actor?: string }): Promise<{ pendingId: number; created: boolean }> {
    const amount = Math.abs(input.paymentCents);
    if (!Number.isSafeInteger(amount) || amount === 0) throw new LedgerError("invalid_entry", "An unknown (0) amount is never recorded.", ["amount_zero" as never]);
    // Deferral touches only the paying account, so it needs no common currency (allocation does).
    const from = await this.ledger.account(input.fromAccountId).catch(() => null);
    const loan = await this.ledger.account(input.loanAccountId).catch(() => null);
    if (!from || !loan) throw new LoanRepaymentError("not_found");
    if (loan.type !== "loan" || from.id === loan.id) throw new LoanRepaymentError("not_a_loan");
    const token = input.idempotencyKey || (input.occurrence ? `occurrence:${input.occurrence.ruleId}:${input.occurrence.on}` : null);
    const idem = token ? `${PREFIX}idem:${token}` : null;
    if (idem) {
      const existing = await this.record(idem) as unknown as { pendingUuid?: string } | null;
      if (existing?.pendingUuid) {
        const pending = await this.record(`${PREFIX}pending:${existing.pendingUuid}`);
        if (!pending || pending.paymentCents !== amount || pending.fromAccountId !== input.fromAccountId ||
            pending.loanAccountId !== loan.id || pending.on !== input.on) throw new LoanRepaymentError("duplicate");
        const [id] = await this.idsOf([existing.pendingUuid]);
        if (id !== undefined) return { pendingId: id, created: false };
        throw new LoanRepaymentError("changed_since");
      }
    }
    const { driver, ledger } = this.planner();
    await driver.appendEntry(ledger, { ...input.context, kind: "adjustment", amountCents: -amount, occurredOn: input.on, accountId: input.fromAccountId,
      description: input.description?.trim() || `${PENDING_LABEL} · ${loan.name}`, note: input.note ?? null },
    input.actor ?? (input.occurrence ? "recurring" : "user"), input.occurrence ? "recurring" : "manual", input.occurrence);
    const uuid = driver.createdUuids[0];
    const value: RecordValue = { v: 1, kind: "pending", loanAccountId: loan.id, fromAccountId: input.fromAccountId, paymentCents: amount, on: input.on, at: nowIso(),
      origin: input.occurrence ? "recurring" : "manual", ruleId: input.occurrence?.ruleId ?? null };
    const statements: SqlStatement[] = [
      ...(idem ? [{ sql: "INSERT INTO settings (key, value) VALUES (?, ?)", params: [idem, json({ pendingUuid: uuid })] }] : []),
      ...driver.plan,
      receipt(`${PREFIX}pending:${uuid}`, value, [uuid]),
    ];
    try {
      await this.commit(statements, async () => "duplicate");
    } catch (error) {
      if (!(error instanceof LoanRepaymentError) || !idem || !(await this.record(idem))) throw error;
      // Its key now exists. The normal replay path checks the original inputs and returns its row.
      return this.recordPending(input);
    }
    const [id] = await this.idsOf([uuid]);
    return { pendingId: id, created: true };
  }

  /** The entries of a split: principal transfer (only when > 0) + interest / fees / escrow expenses, planned. */
  private async planSplit(ledger: LedgerStore, driver: PlanningDriver, base: { fromAccountId: number; loanAccountId: number; loanName: string; on: string },
    principalCents: number, parts: Required<Pick<AllocationParts, "interestCents">> & AllocationParts, labels: PartLabels): Promise<Record<string, number>> {
    const amounts: Record<string, number> = {};
    const start = driver.createdUuids.length;
    if (principalCents > 0) {
      await driver.appendEntry(ledger, { kind: "transfer", toAccountId: base.loanAccountId, amountCents: principalCents, occurredOn: base.on, accountId: base.fromAccountId,
        description: `${labels.principal} · ${base.loanName}` });
      const [fromLeg, toLeg] = driver.createdUuids.slice(start, start + 2);
      amounts[fromLeg] = -principalCents;
      amounts[toLeg] = principalCents;
    }
    const values = { interest: parts.interestCents ?? 0, fees: parts.feesCents ?? 0, escrow: parts.escrowCents ?? 0 };
    for (const part of ["interest", "fees", "escrow"] as const) {
      if (values[part] <= 0) continue;
      const category = await ledger.categoryForKey(PART_CATEGORY_KEYS[part]);
      const before = driver.createdUuids.length;
      await driver.appendEntry(ledger, { kind: "expense", amountCents: values[part], category, occurredOn: base.on, accountId: base.fromAccountId,
        description: `${labels[part]} · ${base.loanName}` });
      amounts[driver.createdUuids[before]] = -values[part];
    }
    return amounts;
  }

  /**
   * Allocates one pending repayment: principal transfer + interest / fee / escrow expenses on the paying account, dated
   * like the payment; the pending entry goes to the trash; a bank row retired into it now points at the cash leg. One
   * transaction. Refused (nothing written) when the pending entry changed or was allocated meanwhile.
   */
  async allocate(pendingId: number, parts: AllocationParts, options: { source?: FigureSource; labels?: PartLabels } = {}): Promise<AllocationResult> {
    const pending = (await this.pending()).find((item) => item.entryId === pendingId)
      ?? (await this.legacyPending(pendingId));
    if (!pending) throw new LoanRepaymentError(await this.record(`${PREFIX}allocation:${await this.uuidOf(pendingId)}`) ? "already_allocated" : "not_found");
    const pendingJournal = await this.record(`${PREFIX}pending:${pending.entryUuid}`);
    const expected = pendingJournal?.lineImages?.[pending.entryUuid];
    const split = allocate(pending.paymentCents, parts);
    if (!split.ok) throw new LoanRepaymentError(split.problem);
    await this.loanPair(pending.fromAccountId, pending.loanAccountId);
    const { driver, ledger } = this.planner();
    const amounts = await this.planSplit(ledger, driver, pending, split.principalCents, { ...parts, interestCents: parts.interestCents! }, options.labels ?? DEFAULT_LABELS);
    await ledger.deleteEntries([pending.entryId]);
    const created = Object.keys(amounts);
    const value: RecordValue = {
      v: 1, kind: "allocation", loanAccountId: pending.loanAccountId, fromAccountId: pending.fromAccountId, paymentCents: pending.paymentCents, on: pending.on, at: nowIso(),
      pendingUuid: pending.entryUuid, created, amounts, principalCents: split.principalCents, interestCents: parts.interestCents ?? 0, feesCents: parts.feesCents ?? 0,
      escrowCents: parts.escrowCents ?? 0, source: options.source ?? "stated", origin: pending.origin, ruleId: pending.ruleId,
    };
    const key = `${PREFIX}allocation:${pending.entryUuid}`;
    const cashLeg = created[0];
    const still = unchanged({ [pending.entryUuid]: -pending.paymentCents });
    await this.commit([
      guard(still.condition, still.params),
      guard("EXISTS (SELECT 1 FROM transactions WHERE uuid = ? AND account_id = ? AND kind = 'adjustment' AND booked_on = ?)",
        [pending.entryUuid, pending.fromAccountId, pending.on]),
      ...(expected ? [guard(`EXISTS (SELECT 1 FROM transactions WHERE uuid = ? AND ${LINE_IMAGE} = ?)`, [pending.entryUuid, JSON.stringify(expected)])] : []),
      ...driver.plan,
      receipt(key, value),
      // The bank row that proved the pending cash now proves the allocation's cash leg (it stays set aside).
      ...(cashLeg ? [{ sql: "UPDATE transactions SET settled_into_id = (SELECT id FROM transactions WHERE uuid = ?) WHERE settled_into_id = ?", params: [cashLeg, pending.entryId] }] : []),
    ], async () => (await this.record(key)) ? "already_allocated" : "changed_since");
    return { key, pendingEntryId: pending.entryId, createdIds: await this.idsOf(created), principalCents: split.principalCents };
  }

  /** Splits a payment immediately (no pending step). `idempotencyKey` makes a repeated request a no-op returning the first result. */
  async recordSplit(input: { fromAccountId: number; loanAccountId: number; paymentCents: number; on: string; idempotencyKey?: string | null }, parts: AllocationParts,
    options: { source?: FigureSource; labels?: PartLabels } = {}): Promise<AllocationResult> {
    const amount = Math.abs(input.paymentCents);
    const split = allocate(amount, parts);
    if (!split.ok) throw new LoanRepaymentError(split.problem);
    const { loan } = await this.loanPair(input.fromAccountId, input.loanAccountId);
    const id = input.idempotencyKey ?? randomId();
    const key = `${PREFIX}split:${id}`;
    const existing = await this.record(key);
    if (existing) {
      if (existing.loanAccountId !== loan.id || existing.fromAccountId !== input.fromAccountId || existing.on !== input.on ||
          existing.paymentCents !== amount || existing.interestCents !== parts.interestCents || existing.feesCents !== (parts.feesCents ?? 0) ||
          existing.escrowCents !== (parts.escrowCents ?? 0)) throw new LoanRepaymentError("duplicate");
      return { key, pendingEntryId: null, createdIds: await this.idsOf(existing.created ?? []), principalCents: existing.principalCents! };
    }
    const { driver, ledger } = this.planner();
    const amounts = await this.planSplit(ledger, driver, { ...input, loanName: loan.name }, split.principalCents, { ...parts, interestCents: parts.interestCents! }, options.labels ?? DEFAULT_LABELS);
    const created = Object.keys(amounts);
    const value: RecordValue = { v: 1, kind: "split", loanAccountId: loan.id, fromAccountId: input.fromAccountId, paymentCents: amount, on: input.on, at: nowIso(), created, amounts,
      principalCents: split.principalCents, interestCents: parts.interestCents ?? 0, feesCents: parts.feesCents ?? 0, escrowCents: parts.escrowCents ?? 0, source: options.source ?? "stated", origin: "manual" };
    try {
      await this.commit([...driver.plan, receipt(key, value)], async () => "duplicate");
    } catch (error) {
      if (!(error instanceof LoanRepaymentError) || !input.idempotencyKey || !(await this.record(key))) throw error;
      return this.recordSplit(input, parts, options);
    }
    return { key, pendingEntryId: null, createdIds: await this.idsOf(created), principalCents: split.principalCents };
  }

  /** The person explicitly says the whole payment is principal: one transfer into the loan, recorded as such. */
  async recordPrincipalOnly(input: { fromAccountId: number; loanAccountId: number; paymentCents: number; on: string; description?: string | null; note?: string | null;
    idempotencyKey?: string | null; actor?: string }): Promise<AllocationResult> {
    const amount = Math.abs(input.paymentCents);
    const { loan } = await this.loanPair(input.fromAccountId, input.loanAccountId);
    const id = input.idempotencyKey ?? randomId();
    const key = `${PREFIX}principal_only:${id}`;
    const existing = await this.record(key);
    if (existing) {
      if (existing.paymentCents !== amount || existing.fromAccountId !== input.fromAccountId || existing.loanAccountId !== loan.id || existing.on !== input.on) throw new LoanRepaymentError("duplicate");
      return { key, pendingEntryId: null, createdIds: await this.idsOf(existing.created ?? []), principalCents: existing.principalCents! };
    }
    const { driver, ledger } = this.planner();
    await driver.appendEntry(ledger, { kind: "transfer", toAccountId: loan.id, amountCents: amount, occurredOn: input.on, accountId: input.fromAccountId,
      description: input.description?.trim() || `${DEFAULT_LABELS.principal} · ${loan.name}`, note: input.note ?? null }, input.actor ?? "user");
    const [fromLeg, toLeg] = driver.createdUuids;
    const amounts = { [fromLeg]: -amount, [toLeg]: amount };
    const value: RecordValue = { v: 1, kind: "principal_only", loanAccountId: loan.id, fromAccountId: input.fromAccountId, paymentCents: amount, on: input.on, at: nowIso(),
      created: [fromLeg, toLeg], amounts, principalCents: amount, interestCents: 0, feesCents: 0, escrowCents: 0, source: "stated", origin: "manual" };
    try {
      await this.commit([...driver.plan, receipt(key, value)], async () => "duplicate");
    } catch (error) {
      if (!(error instanceof LoanRepaymentError) || !input.idempotencyKey || !(await this.record(key))) throw error;
      return this.recordPrincipalOnly(input);
    }
    return { key, pendingEntryId: null, createdIds: await this.idsOf([fromLeg, toLeg]), principalCents: amount };
  }

  /**
   * Reverses an allocation (the pending entry comes back, the allocation entries go to the trash), a direct split or a
   * principal-only payment (its entries go to the trash). One transaction; refused with nothing changed when any entry
   * it wrote was edited, trashed or set aside since ("changed_since") or it was already undone ("not_found").
   */
  async undo(key: string): Promise<void> {
    const value = await this.record(key);
    if (!value || !["allocation", "split", "principal_only"].includes(value.kind)) throw new LoanRepaymentError("not_found");
    const created = value.created ?? [];
    const ids = await this.idsOf(created);
    const { driver, ledger } = this.planner();
    const still = unchanged(value.amounts ?? {});
    let pendingId: number | null = null;
    if (value.kind === "allocation" && value.pendingUuid) {
      [pendingId] = await this.idsOf([value.pendingUuid]);
      await ledger.restoreEntries([pendingId]);
    }
    if (ids.length) await ledger.deleteEntries(ids);
    // Bank rows set aside for these entries: back to the pending entry, or released (and their records removed).
    const proofs = ids.length ? await this.sql.select<{ uuid: string }>(`SELECT uuid FROM transactions WHERE settled_into_id IN (${marks(ids.length)})`, ids) : [];
    const statements: SqlStatement[] = [
      guard("EXISTS (SELECT 1 FROM settings WHERE key = ?)", [key]),
      ...(created.length ? [guard(still.condition, still.params)] : []),
      ...Object.entries(value.lineImages ?? {}).map(([uuid, image]) => guard(
        `EXISTS (SELECT 1 FROM transactions WHERE uuid = ? AND ${LINE_IMAGE} = ?)`, [uuid, JSON.stringify(image)])),
      ...(value.pendingUuid ? [guard("EXISTS (SELECT 1 FROM transactions WHERE uuid = ? AND deleted_at IS NOT NULL)", [value.pendingUuid])] : []),
      ...driver.plan,
      // A bank row set aside for this payment points back at the pending entry, or is released for a direct split.
      ...(ids.length ? [{ sql: `UPDATE transactions SET settled_into_id = ? WHERE settled_into_id IN (${marks(ids.length)})`, params: [pendingId, ...ids] }] : []),
      ...(pendingId === null ? proofs.map((proof) => ({ sql: "DELETE FROM settings WHERE key = ?", params: [`${PREFIX}evidence:${proof.uuid}`] })) : []),
      { sql: "DELETE FROM settings WHERE key = ?", params: [key] },
    ];
    await this.commit(statements, async () => (await this.record(key)) ? "changed_since" : "not_found");
  }

  // ---------------------------------------------------------------------------- bank rows (imports)

  /** Imported bank rows on the paying account for exactly this payment's total, ±5 days, not used for anything yet. */
  async bankRowCandidates(target: { fromAccountId: number; paymentCents: number; on: string }): Promise<Array<{ id: number; uuid: string; bookedOn: string; amountCents: number }>> {
    const rows = await this.sql.select<{ id: number; uuid: string; booked_on: string; amount_cents: number }>(
      `SELECT t.id, t.uuid, t.booked_on, t.amount_cents FROM transactions t JOIN statements s ON s.id = t.statement_id
        WHERE t.account_id = ? AND t.amount_cents = ? AND t.deleted_at IS NULL AND t.settled_into_id IS NULL AND s.source_format <> 'manual'
          AND julianday(t.booked_on) BETWEEN julianday(?) - ${BANK_ROW_WINDOW_DAYS} AND julianday(?) + ${BANK_ROW_WINDOW_DAYS}
          AND NOT EXISTS (SELECT 1 FROM settings x WHERE x.key = 'loan_repayment:evidence:' || t.uuid)
        ORDER BY t.booked_on, t.id`, [target.fromAccountId, -Math.abs(target.paymentCents), target.on, target.on]);
    return rows.map((row) => ({ id: Number(row.id), uuid: String(row.uuid), bookedOn: String(row.booked_on), amountCents: Number(row.amount_cents) }));
  }

  /**
   * After the person confirms it, sets the imported bank row aside as the evidence of `targetEntryId` (the pending
   * entry, or the cash leg of a split), so the payment leaves the paying account once. Exact amount only; one bank row
   * proves one payment. Never changes the source of the split (a bank row proves the cash, not principal vs interest).
   */
  async linkBankRow(targetEntryId: number, rowId: number, target: { fromAccountId: number; paymentCents: number; on: string }): Promise<void> {
    const uuid = await this.uuidOf(targetEntryId);
    const record = (await this.records()).find((item) => item.kind === "pending"
      ? item.key === `${PREFIX}pending:${uuid}` : item.value.created?.[0] === uuid);
    if (!record || record.value.paymentCents !== target.paymentCents || record.value.fromAccountId !== target.fromAccountId ||
        record.value.on !== target.on || rowId === targetEntryId) throw new LoanRepaymentError("bank_row_invalid");
    const candidates = await this.bankRowCandidates(target);
    const row = candidates.find((item) => item.id === rowId);
    if (!row) throw new LoanRepaymentError("bank_row_invalid");
    const statements: SqlStatement[] = [
      guard("EXISTS (SELECT 1 FROM transactions WHERE id = ? AND uuid = ? AND account_id = ? AND booked_on = ? AND deleted_at IS NULL AND settled_into_id IS NULL)", [targetEntryId, uuid, target.fromAccountId, target.on]),
      guard("NOT EXISTS (SELECT 1 FROM transactions WHERE settled_into_id = ?)", [targetEntryId]),
      guard(`EXISTS (SELECT 1 FROM transactions t JOIN statements s ON s.id = t.statement_id
        WHERE t.id = ? AND t.uuid = ? AND t.account_id = ? AND t.booked_on = ? AND t.amount_cents = ? AND t.deleted_at IS NULL
          AND t.settled_into_id IS NULL AND s.source_format <> 'manual')`, [rowId, row.uuid, target.fromAccountId, row.bookedOn, row.amountCents]),
      { sql: "INSERT INTO settings (key, value) VALUES (?, ?)", params: [`${PREFIX}evidence:${row.uuid}`, json({ v: 1, rowId, at: nowIso() })] },
      { sql: "UPDATE transactions SET settled_into_id = ?, locally_modified = 1, updated_at = ? WHERE id = ?", params: [targetEntryId, nowIso(), rowId] },
      this.ledger.auditStatement({ action: "link", subjectType: "transaction", subjectId: row.uuid, summary: "loan payment bank row", changes: { settledIntoId: [null, targetEntryId] } }),
    ];
    await this.commit(statements, async () => "bank_row_invalid");
  }

  async unlinkBankRow(rowId: number): Promise<void> {
    const [row] = await this.sql.select<{ uuid: string; settled_into_id: number | null }>("SELECT uuid, settled_into_id FROM transactions WHERE id = ?", [rowId]);
    if (!row) throw new LoanRepaymentError("not_found");
    const key = `${PREFIX}evidence:${row.uuid}`;
    await this.commit([
      guard("EXISTS (SELECT 1 FROM settings WHERE key = ?)", [key]),
      { sql: "UPDATE transactions SET settled_into_id = NULL, updated_at = ? WHERE id = ?", params: [nowIso(), rowId] },
      { sql: "DELETE FROM settings WHERE key = ?", params: [key] },
      this.ledger.auditStatement({ action: "unlink", subjectType: "transaction", subjectId: row.uuid, summary: "loan payment bank row", changes: { settledIntoId: [row.settled_into_id, null] } }),
    ], async () => "not_found");
  }

  // ------------------------------------------------------------------------------------ diagnostics

  /**
   * Checks every record against the ledger and returns the violations (empty = consistent): an allocation whose pending
   * entry is live, a record whose entries are missing, a bank row set aside for an entry that is not live.
   */
  async verify(): Promise<string[]> {
    const problems: string[] = [];
    for (const record of await this.records()) {
      const value = record.value;
      if (record.kind === "allocation" && value.pendingUuid) {
        const [pending] = await this.rows([value.pendingUuid]);
        if (!pending || pending.deleted_at === null) problems.push(`${record.key}: pending entry is live`);
      }
      if (record.kind !== "pending") {
        const rows = await this.rows(value.created ?? []);
        if (rows.length !== (value.created ?? []).length) problems.push(`${record.key}: entries missing`);
      }
    }
    const orphans = await this.sql.select<{ id: number }>(
      `SELECT t.id FROM transactions t JOIN settings s ON s.key = 'loan_repayment:evidence:' || t.uuid
        LEFT JOIN transactions target ON target.id = t.settled_into_id WHERE target.id IS NULL OR target.deleted_at IS NOT NULL`);
    for (const orphan of orphans) problems.push(`bank row ${orphan.id}: set aside for an entry that is not live`);
    return problems;
  }

  private async uuidOf(id: number): Promise<string> {
    const [row] = await this.sql.select<{ uuid: string }>("SELECT uuid FROM transactions WHERE id = ?", [id]);
    return row ? String(row.uuid) : "";
  }

  /** A pending repayment recorded before registration (86aba9d6): a live adjustment of a loan schedule occurrence. */
  private async legacyPending(id: number): Promise<PendingLoanRepayment | null> {
    const [row] = await this.sql.select<{ uuid: string; amount_cents: number; account_id: number; recurring_rule_id: number | null; recurring_on: string | null; kind: string; deleted_at: string | null }>(
      "SELECT uuid, amount_cents, account_id, recurring_rule_id, recurring_on, kind, deleted_at FROM transactions WHERE id = ?", [id]);
    if (!row || row.kind !== "adjustment" || row.deleted_at !== null || row.recurring_rule_id === null || Number(row.amount_cents) >= 0) return null;
    if (await this.record(`${PREFIX}allocation:${row.uuid}`)) return null;
    const rule = (await this.ledger.recurringRules()).find((item) => item.id === Number(row.recurring_rule_id));
    const loanId = rule?.template.toAccountId == null ? null : Number(rule.template.toAccountId);
    const loan = loanId === null ? null : await this.ledger.account(loanId).catch(() => null);
    if (!rule || !loan || loan.type !== "loan") return null;
    return { entryId: id, entryUuid: String(row.uuid), ruleId: rule.id, ruleName: rule.name, on: String(row.recurring_on), paymentCents: -Number(row.amount_cents),
      fromAccountId: Number(row.account_id), loanAccountId: loan.id, loanName: loan.name, currency: loan.currency, origin: "recurring", bankRowId: null };
  }
}

/**
 * The desktop ledger with the loan repayment invariant. FinanceStore constructs this instead of LedgerStore, so the entry
 * form, Billie commands, receipts, recurring schedules (postDue / confirmOccurrence) and duplicates all go through it.
 */
export class LoanGuardedLedgerStore extends LedgerStore {
  readonly loans: LoanRepayments;

  constructor(sql: SqlDriver, base: SqlDriver = sql) {
    super(sql, base);
    this.loans = new LoanRepayments(this, sql);
  }

  /** The loan account `input` pays into, or null when it is not a payment into a loan. */
  private async paysIntoLoan(input: EntryInput): Promise<Account | null> {
    if ((input.kind !== "transfer" && input.kind !== "card_payment") || input.toAccountId == null) return null;
    const to = await this.account(Number(input.toAccountId));
    return to.type === "loan" ? to : null;
  }

  override async createEntry(input: LoanEntryInput, actor = "user", origin: "manual" | "recurring" = "manual", recurrence?: { ruleId: number; on: string }): Promise<number[]> {
    const { loanAllocation, ...entry } = input;
    const loan = await this.paysIntoLoan(entry);
    if (loan) {
      const problems = await this.validate(entry);
      if (problems.length) throw new LedgerError("invalid_entry", "Invalid loan payment.", problems);
    }
    if (!loan) return super.createEntry(entry, actor, origin, recurrence);
    if (loanAllocation === "allocated" || loanAllocation === "gross") return super.createEntry(entry, actor, origin, recurrence);
    if (loanAllocation === "principal_only") {
      return (await this.loans.recordPrincipalOnly({ fromAccountId: entry.accountId, loanAccountId: loan.id, paymentCents: entry.amountCents, on: entry.occurredOn,
        description: entry.description, note: entry.note, actor })).createdIds;
    }
    // No allocation known: defer. Cash leaves the paying account; the loan waits for the split.
    const { pendingId } = await this.loans.recordPending({ fromAccountId: entry.accountId, loanAccountId: loan.id, paymentCents: entry.amountCents, on: entry.occurredOn,
      description: entry.description, note: entry.note, occurrence: recurrence, actor,
      context: { merchant: entry.merchant, project: entry.project, tags: entry.tags, time: entry.time } });
    return [pendingId];
  }

  /**
   * Editing never turns an entry into a payment into a loan, or changes the amount / destination of one, without an
   * allocation mode: that would silently move principal ("loan_allocation_required"). Other edits (date, text, notes) pass.
   */
  override async updateEntry(id: number, input: LoanEntryInput, actor = "user"): Promise<void> {
    const { loanAllocation, ...entry } = input;
    const loan = await this.paysIntoLoan(entry);
    if (loan && !loanAllocation) {
      const before = await this.entry(id);
      const fromLeg = before.amountCents < 0 ? before : before.counterpart;
      const toLeg = before.amountCents < 0 ? before.counterpart : before;
      const same = (before.kind === "transfer" || before.kind === "card_payment") && toLeg?.accountId === loan.id && fromLeg?.accountId === entry.accountId
        && Math.abs(fromLeg?.amountCents ?? 0) === Math.abs(entry.amountCents)
        && Math.abs(toLeg?.amountCents ?? 0) === Math.abs(entry.destinationAmountCents ?? entry.amountCents);
      if (!same) throw new LedgerError("invalid_entry", "A payment into a loan needs an allocation.", ["loan_allocation_required" as never]);
    }
    return super.updateEntry(id, entry, actor);
  }
}
