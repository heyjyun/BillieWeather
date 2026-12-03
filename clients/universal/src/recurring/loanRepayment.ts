// Loan repayments on the desktop's local ledger (docs/handoff/fixed-assets/DESKTOP_LOAN_REPAYMENT_PATCH.md).
//
// The website splits every loan payment through the Financing Engine (Finance::Financing::LoanPayments). The
// actual interest requires lender evidence even when a contractual estimate exists. Posting a recurring transfer into a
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
import type { Account, RecurringRule } from "../services/ledger";
import type { RecurringOccurrenceEntry } from "../services/store";
import { BackendError, type RecurringBackend } from "./backend";
import type { LoanPaymentInfo, RuleRow } from "./model";
import { allocate, DEFAULT_LABELS, type LoanGuardedLedgerStore, type PartLabels } from "./loanLedger";
export { allocate, PART_CATEGORY_KEYS } from "./loanLedger";
export type { PartLabels } from "./loanLedger";

/** What this module needs from the local book (FinanceStore + its LedgerStore). */
export interface LoanRepaymentHost {
  ledger: Pick<LoanGuardedLedgerStore, "loans" | "recurringRules" | "accounts" | "postDue" | "confirmOccurrence">;
  recurringOccurrenceEntries(ruleIds: readonly number[]): Promise<RecurringOccurrenceEntry[]>;
  estimate?(id:number,on:string,amount:string,currency:string): Promise<{principal:string;interest:string}|null>;
}

export interface PendingLoanRepayment {
  entryId: number;
  bankRowId?: number | null;
  ruleId: number | null;
  ruleName: string | null;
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
  key: string;
  pendingEntryId: number;
  createdIds: number[];
  principalCents: number;
}

const isLoan = (account: Account | undefined) => account?.type === "loan";

/** The loan account a schedule repays, or null when it is not a loan repayment schedule. */
export function loanOf(rule: RecurringRule, accountsById: ReadonlyMap<number, Account>): Account | null {
  const template = rule.template;
  if ((template.kind !== "transfer" && template.kind !== "card_payment") || template.toAccountId == null) return null;
  const to = accountsById.get(Number(template.toAccountId));
  return isLoan(to) ? to! : null;
}

async function accountMap(host: LoanRepaymentHost): Promise<Map<number, Account>> {
  return new Map((await host.ledger.accounts({ includeArchived: true })).map((account) => [account.id, account]));
}

/** All desktop entry points use the guarded ledger. */
export function postDueSafely(host: LoanRepaymentHost, today: string, options: { onlyAuto?: boolean; ruleIds?: number[] } = {}) {
  return host.ledger.postDue(today, options);
}

export function confirmOccurrenceSafely(host: LoanRepaymentHost, ruleId: number, today: string) {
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
  const legacy = entries.filter((entry) => !entry.deleted && entry.kind === "adjustment" && entry.amountCents < 0 && entry.accountId !== null)
    .map((entry) => ({ entryId: entry.id, ruleId: entry.ruleId, ruleName: loans.get(entry.ruleId)!.rule.name, on: entry.on, loan: loans.get(entry.ruleId)!.loan }));
  return host.ledger.loans.pending(legacy);
}

/** The loan journal commits the split, payment evidence and trash operation in one transaction. */
export async function allocatePending(host: LoanRepaymentHost, pending: PendingLoanRepayment, parts: AllocationParts, labels: PartLabels = DEFAULT_LABELS, statementVerified = false): Promise<AllocationResult> {
  const check = allocate(pending.paymentCents, parts);
  if (!check.ok) throw new AllocationError(check.problem);
  const result = await host.ledger.loans.allocate(pending.entryId, parts, { labels, source: statementVerified ? "statement_verified" : "stated" });
  return { ...result, pendingEntryId: pending.entryId };
}

export function undoAllocation(host: LoanRepaymentHost, result: AllocationResult): Promise<void> {
  return host.ledger.loans.undo(result.key);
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
    return Promise.all(rows.map(async (row) => {
      const rule = rules.find((item) => String(item.id) === row.id);
      const loan = rule ? loanOf(rule, accounts) : null;
      if (!loan) return row;
      const mine = pending.filter((item) => String(item.ruleId) === row.id);
      const info: LoanPaymentInfo = {
        loanAccountId: String(loan.id), date: mine[0]?.on ?? row.nextOn, status: mine.length ? "pending_allocation" : "local",
        basis: null, principal: null, interest: null, fees: null, escrow: null, dayCount: null, financingUrl: website.financingUrl,
        pendingCount: mine.length,
      };
      if (!mine.length && info.date && row.amount && host.estimate) {
        const forecast=await host.estimate(loan.id,info.date,row.amount,row.currency);
        if (forecast) Object.assign(info,forecast,{basis:"schedule"});
      }
      return { ...row, loanPayment: info };
    }));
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
      async pending(ruleId) { return (await pendingLoanRepayments(host)).filter((item) => (item.ruleId === null ? "manual" : String(item.ruleId)) === ruleId); },
      allocate: (pending, parts, labels, verified) => allocatePending(host, pending, parts, labels, verified),
      bankCandidates: (item) => host.ledger.loans.bankRowCandidates(item),
      linkBankRow: (item, rowId) => host.ledger.loans.linkBankRow(item.entryId, rowId, item),
      unlinkBankRow: (rowId) => host.ledger.loans.unlinkBankRow(rowId),
      undo: (result) => undoAllocation(host, result),
      openFinancing: website.openFinancing,
    },
  };
}
