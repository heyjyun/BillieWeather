// Loan repayments on the desktop's local ledger (docs/handoff/fixed-assets/DESKTOP_LOAN_REPAYMENT_PATCH.md).
//
// The website splits every loan payment through the Financing Engine (Finance::Financing::LoanPayments). The
// desktop has no loan terms, so it cannot know the interest of a payment. Posting a recurring transfer into a
// loan account as one transfer would reduce the loan by the WHOLE payment, i.e. book the interest as principal.
// That is never done here. Instead, an occurrence of a loan repayment schedule (a transfer / card payment
// schedule into an account of type "loan") is recorded as a PENDING REPAYMENT:
//
//   - one `adjustment` entry on the paying account for -payment, tagged with the schedule occurrence
//     (recurring_rule_id + recurring_on). The cash outflow is preserved (the paying account's balance drops);
//     the loan's balance is NOT touched; adjustments are neither income nor expense, so no interest is reported
//     as spending before anyone knows it; the occurrence counts as recorded, so it is never posted twice.
//   - "pending" is structural, not a text marker: a live adjustment created by a loan repayment schedule.
//
// The person then allocates it, either here (typing the interest -- and fees / escrow -- from the lender's
// statement: never assumed, never 0 by default) or on the website's Financing page. Allocation writes the
// principal as a transfer paying account -> loan (only that part reduces the loan) plus interest / fees /
// escrow expenses, and moves the pending entry to the trash. Undo puts the pending entry back and trashes the
// allocation entries; a pending entry itself can be removed to the trash like any entry.
//
// Desktop entries never reach the server on their own (store.ts: only imported statement rows are
// transferred), so a desktop pending repayment is never counted twice by the website; the website's own loan
// payments are allocated there. The desktop has no cash-flow forecast (website only), so nothing here can be
// projected twice.
import { occurrences } from "@billie/finance-core";
import type { Account, EntryInput, LedgerStore, RecurringRule } from "../services/ledger";
import type { RecurringOccurrenceEntry } from "../services/store";
import { BackendError, type RecurringBackend } from "./backend";
import type { LoanPaymentInfo, RuleRow } from "./model";

/** What this module needs from the local book (FinanceStore + its LedgerStore). */
export interface LoanRepaymentHost {
  ledger: Pick<LedgerStore, "recurringRules" | "dueOccurrences" | "accounts" | "createEntry" | "deleteEntries" | "restoreEntries" | "categoryForKey" | "postDue" | "confirmOccurrence">;
  recurringOccurrenceEntries(ruleIds: readonly number[]): Promise<RecurringOccurrenceEntry[]>;
}

export interface PendingLoanRepayment {
  entryId: number;
  ruleId: number;
  ruleName: string;
  on: string;
  /** Positive, in the paying account's minor units. */
  paymentCents: number;
  fromAccountId: number;
  loanAccountId: number;
  loanName: string;
  currency: string;
}

export interface AllocationParts {
  /** Required: the interest on the lender's statement (0 only when the person says so). */
  interestCents: number | null;
  feesCents?: number | null;
  escrowCents?: number | null;
}

export type AllocationProblem = "interest_required" | "negative_amount" | "parts_exceed_payment";

export interface AllocationResult {
  pendingEntryId: number;
  createdIds: number[];
  principalCents: number;
}

/** Category keys of the allocation parts (same defaults as Finance::Financing::RepaymentRecorder). */
export const PART_CATEGORY_KEYS = { interest: "financial.interest", fees: "financial.bank_fees", escrow: "housing.property_tax" } as const;

const isLoan = (account: Account | undefined) => account?.type === "loan";

/** The loan account a schedule repays, or null when it is not a loan repayment schedule. */
export function loanOf(rule: RecurringRule, accountsById: ReadonlyMap<number, Account>): Account | null {
  const template = rule.template;
  if ((template.kind !== "transfer" && template.kind !== "card_payment") || template.toAccountId == null) return null;
  const to = accountsById.get(Number(template.toAccountId));
  return isLoan(to) ? to! : null;
}

/** principal = payment - interest - fees - escrow; interest must be stated; nothing may be negative. */
export function allocate(paymentCents: number, parts: AllocationParts): { ok: true; principalCents: number } | { ok: false; problem: AllocationProblem } {
  if (parts.interestCents == null || !Number.isFinite(parts.interestCents)) return { ok: false, problem: "interest_required" };
  const fees = parts.feesCents ?? 0;
  const escrow = parts.escrowCents ?? 0;
  if ([parts.interestCents, fees, escrow].some((value) => value < 0 || !Number.isInteger(value))) return { ok: false, problem: "negative_amount" };
  const principal = paymentCents - parts.interestCents - fees - escrow;
  if (principal < 0) return { ok: false, problem: "parts_exceed_payment" };
  return { ok: true, principalCents: principal };
}

async function accountMap(host: LoanRepaymentHost): Promise<Map<number, Account>> {
  return new Map((await host.ledger.accounts({ includeArchived: true })).map((account) => [account.id, account]));
}

/** The first date confirmOccurrence would record for a schedule (LedgerStore#dueDatesForRule, first entry). */
function firstDueDate(rule: RecurringRule, today: string): string | null {
  if (rule.paused || !rule.nextOn || rule.nextOn > today) return null;
  const until = rule.endOn && rule.endOn < today ? rule.endOn : today;
  return occurrences(rule.startOn, until, rule.frequency, rule.interval, 400).find((date) => date >= rule.nextOn!) ?? null;
}

/** Records one loan schedule occurrence as a pending repayment. Returns false when it already exists. */
async function recordPending(host: LoanRepaymentHost, rule: RecurringRule, on: string, recorded: ReadonlySet<string>): Promise<boolean> {
  if (recorded.has(`${rule.id}|${on}`)) return false;
  const amount = Math.abs(Math.trunc(rule.template.amountCents ?? 0));
  // An unknown (0) amount is never recorded, same as every other schedule.
  if (amount === 0) throw new BackendError("invalid", 422);
  const input: EntryInput = {
    kind: "adjustment", amountCents: -amount, occurredOn: on, accountId: Number(rule.template.accountId),
    description: rule.template.description?.trim() || rule.name, note: rule.template.note ?? null,
  };
  await host.ledger.createEntry(input, "recurring", "recurring", { ruleId: rule.id, on });
  return true;
}

function recordedSet(entries: readonly RecurringOccurrenceEntry[]): Set<string> {
  return new Set(entries.map((entry) => `${entry.ruleId}|${entry.on}`));
}

/**
 * The safe replacement for LedgerStore#postDue: every due occurrence of a loan repayment schedule is recorded
 * as a pending repayment first; then postDue runs only for schedules whose loan occurrences were all recorded,
 * so it never posts a loan payment as one transfer (it finds them recorded and only moves the schedule on).
 * Same gating as postDue (dueOccurrences, onlyAuto, ruleIds). Returns how many occurrences were recorded.
 */
export async function postDueSafely(host: LoanRepaymentHost, today: string, options: { onlyAuto?: boolean; ruleIds?: number[] } = {}): Promise<number> {
  const rules = await host.ledger.recurringRules();
  const accounts = await accountMap(host);
  const loanRules = new Set(rules.filter((rule) => loanOf(rule, accounts)).map((rule) => rule.id));
  const recorded = recordedSet(await host.recurringOccurrenceEntries([...loanRules]));
  const blocked = new Set<number>();
  let pending = 0;
  for (const { rule, on } of await host.ledger.dueOccurrences(today)) {
    if (!loanRules.has(rule.id) || blocked.has(rule.id)) continue;
    if (options.onlyAuto && !rule.autoPost) continue;
    if (options.ruleIds && !options.ruleIds.includes(rule.id)) continue;
    try {
      if (await recordPending(host, rule, on, recorded)) pending += 1;
    } catch {
      // e.g. the paying account was deleted: leave this schedule due (the page shows it); never a transfer.
      blocked.add(rule.id);
    }
  }
  const allowed = rules.map((rule) => rule.id).filter((id) => !blocked.has(id) && (!options.ruleIds || options.ruleIds.includes(id)));
  const posted = await host.ledger.postDue(today, { onlyAuto: options.onlyAuto, ruleIds: allowed });
  return posted + pending;
}

/** The safe replacement for LedgerStore#confirmOccurrence ("Mark as paid") for any schedule. */
export async function confirmOccurrenceSafely(host: LoanRepaymentHost, ruleId: number, today: string): Promise<boolean> {
  const rules = await host.ledger.recurringRules();
  const rule = rules.find((item) => item.id === ruleId);
  if (!rule) return false;
  if (loanOf(rule, await accountMap(host))) {
    const on = firstDueDate(rule, today);
    if (!on) return false;
    try {
      await recordPending(host, rule, on, recordedSet(await host.recurringOccurrenceEntries([rule.id])));
    } catch {
      return false;
    }
  }
  // For a loan schedule the occurrence is recorded now, so this only moves the schedule on (and audits it).
  return host.ledger.confirmOccurrence(ruleId, today);
}

/** Pending loan repayments (live adjustments recorded by loan repayment schedules), oldest first. */
export async function pendingLoanRepayments(host: LoanRepaymentHost): Promise<PendingLoanRepayment[]> {
  const rules = await host.ledger.recurringRules();
  const accounts = await accountMap(host);
  const loans = new Map(rules.flatMap((rule) => {
    const loan = loanOf(rule, accounts);
    return loan ? [[rule.id, { rule, loan }] as const] : [];
  }));
  const entries = await host.recurringOccurrenceEntries([...loans.keys()]);
  return entries.filter((entry) => !entry.deleted && entry.kind === "adjustment" && entry.amountCents < 0 && entry.accountId !== null)
    .map((entry) => {
      const { rule, loan } = loans.get(entry.ruleId)!;
      return {
        entryId: entry.id, ruleId: rule.id, ruleName: rule.name, on: entry.on, paymentCents: -entry.amountCents, fromAccountId: entry.accountId!,
        loanAccountId: loan.id, loanName: loan.name, currency: accounts.get(entry.accountId!)?.currency ?? loan.currency,
      };
    });
}

/**
 * Allocates one pending repayment: principal transfer (paying account -> loan) + interest / fees / escrow
 * expenses on the paying account, dated like the payment; the pending entry goes to the trash. If any write
 * fails, the entries already written are trashed again and the pending entry stays as it was.
 */
export type PartLabels = Record<"principal" | "interest" | "fees" | "escrow", string>;
const DEFAULT_LABELS: PartLabels = { principal: "Loan principal", interest: "Loan interest", fees: "Loan fees", escrow: "Loan escrow" };

export async function allocatePending(host: LoanRepaymentHost, pending: PendingLoanRepayment, parts: AllocationParts, labels: PartLabels = DEFAULT_LABELS): Promise<AllocationResult> {
  const current = (await pendingLoanRepayments(host)).find((item) => item.entryId === pending.entryId);
  if (!current) throw new BackendError("not_found", 404);
  const split = allocate(current.paymentCents, parts);
  if (!split.ok) throw new AllocationError(split.problem);
  const created: number[] = [];
  const base = { occurredOn: current.on, accountId: current.fromAccountId };
  try {
    if (split.principalCents > 0) {
      created.push(...await host.ledger.createEntry({ ...base, kind: "transfer", toAccountId: current.loanAccountId, amountCents: split.principalCents,
        description: `${labels.principal} · ${current.loanName}` }));
    }
    const amounts = { interest: parts.interestCents ?? 0, fees: parts.feesCents ?? 0, escrow: parts.escrowCents ?? 0 };
    for (const part of ["interest", "fees", "escrow"] as const) {
      if (amounts[part] <= 0) continue;
      const category = await host.ledger.categoryForKey(PART_CATEGORY_KEYS[part]);
      created.push(...await host.ledger.createEntry({ ...base, kind: "expense", amountCents: amounts[part], category, description: `${labels[part]} · ${current.loanName}` }));
    }
    await host.ledger.deleteEntries([current.entryId]);
  } catch (error) {
    if (created.length > 0) await host.ledger.deleteEntries(created);
    throw error;
  }
  return { pendingEntryId: current.entryId, createdIds: created, principalCents: split.principalCents };
}

/** Reverses an allocation: the pending entry comes back, the allocation entries go to the trash. */
export async function undoAllocation(host: LoanRepaymentHost, result: AllocationResult): Promise<void> {
  await host.ledger.deleteEntries(result.createdIds);
  await host.ledger.restoreEntries([result.pendingEntryId]);
}

export class AllocationError extends Error {
  constructor(readonly problem: AllocationProblem) {
    super(problem);
    this.name = "AllocationError";
  }
}

/**
 * Wraps the desktop RecurringBackend so "Mark as paid" and "Post due" go through the safe paths above, and
 * every loan schedule row carries its pending repayments (`loanPayment`). Non-loan schedules are unchanged.
 */
export function withLoanRepayments(backend: RecurringBackend, host: LoanRepaymentHost, today: () => string,
  website: { financingUrl: string | null; openFinancing: () => void } = { financingUrl: null, openFinancing: () => undefined }): RecurringBackend {
  const decorate = async (rows: RuleRow[]): Promise<RuleRow[]> => {
    const rules = await host.ledger.recurringRules();
    const accounts = await accountMap(host);
    const pending = await pendingLoanRepayments(host);
    return rows.map((row) => {
      const rule = rules.find((item) => String(item.id) === row.id);
      const loan = rule ? loanOf(rule, accounts) : null;
      if (!loan) return row;
      const mine = pending.filter((item) => String(item.ruleId) === row.id);
      const info: LoanPaymentInfo = {
        loanAccountId: String(loan.id), date: mine[0]?.on ?? row.nextOn, status: mine.length ? "pending_allocation" : "local",
        basis: null, principal: null, interest: null, fees: null, escrow: null, dayCount: null, financingUrl: website.financingUrl,
        pendingCount: mine.length,
      };
      return { ...row, loanPayment: info };
    });
  };
  const one = async (row: RuleRow) => (await decorate([row]))[0];
  return {
    ...backend,
    async list(filters) {
      const result = await backend.list(filters);
      return { ...result, rules: await decorate(result.rules) };
    },
    async create(draft) { return one(await backend.create(draft)); },
    async update(id, draft) { return one(await backend.update(id, draft)); },
    async toggle(id) { return one(await backend.toggle(id)); },
    async skip(id) { return one(await backend.skip(id)); },
    async confirmOccurrence(id) {
      if (!(await confirmOccurrenceSafely(host, Number(id), today()))) throw new BackendError("invalid", 422);
      const { rules } = await backend.list({ direction: "all" });
      const row = rules.find((item) => item.id === id);
      if (!row) throw new BackendError("not_found", 404);
      return one(row);
    },
    async postDue() {
      await postDueSafely(host, today());
    },
    async confirmSuggestion(suggestion) { return one(await backend.confirmSuggestion(suggestion)); },
    loanRepayments: {
      async pending(ruleId) { return (await pendingLoanRepayments(host)).filter((item) => String(item.ruleId) === ruleId); },
      allocate: (pending, parts, labels) => allocatePending(host, pending, parts, labels),
      undo: (result) => undoAllocation(host, result),
      openFinancing: website.openFinancing,
    },
  };
}
