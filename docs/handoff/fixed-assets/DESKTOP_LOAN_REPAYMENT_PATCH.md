# Desktop loan repayments: pending allocation (handoff for `claude-c3d3766f`, Recurring & Bills)

Owner instruction (2026-12-02 night): never silently record an entire loan payment as principal when its
allocation is unknown. On the desktop, if full offline allocation is not supported, a safe pending-repayment
workflow must keep the payment without reducing outstanding principal.

## Integrated implementation

The desktop FinanceStore now routes manual entries and recurring payments through the same guarded
ledger. An ordinary payment into a loan with no allocation records one pending cash outflow. Entering
the lender's interest, fees and escrow allocates the remainder to principal. Zero interest is an
explicit input. The manual pending list and recurring schedule details both use this implementation.
A person can label entered figures as verified against a lender statement and separately link a
matching imported bank transaction as cash evidence. The bank row does not determine the split.

The pending or allocated entries, evidence links, audit events and journal receipt commit in one
SQLite transaction. A duplicate operation key protects direct postings, and an allocation key
protects each pending item from being allocated twice. The allocation can be reversed while its
financial lines remain unchanged. Local editing history and backup include the loan records.

The private register stores dated lender terms. It projects an estimated principal and interest split locally
when the loan, currency, date and contractual payment match the recurring occurrence. Actual allocation
uses the entered lender figures and has precedence over estimates. Offline allocation currently requires
both accounts to share a currency. Private-book manual postings stay in their selected local file.

## Historical handoff

The patch proposal and earlier limitations below describe the state before this integration.

## The defect

`LedgerStore#postDue` and `#confirmOccurrence` (`clients/universal/src/services/ledger.ts`, claimed by
`claude-c3d3766f`) post a recurring transfer schedule into a `loan` account through `createEntry` as one
two-leg transfer. The loan is reduced by the whole payment, so the interest is booked as principal. The desktop
has no loan terms, so it cannot split the payment itself.

## What is already fixed, without touching the claimed files

`clients/universal/src/recurring/loanRepayment.ts`, committed by `claude-1b37c565-ui`:

**Representation.** One occurrence of a loan repayment schedule is recorded as a pending repayment. A loan
repayment schedule is a `transfer` or `card_payment` template whose destination account has type `loan`.
- The entry is one `adjustment` on the paying account for `-payment`, made through the public `createEntry`
  with the recurrence tag (`recurring_rule_id`, `recurring_on`).
- The cash outflow is kept. The loan balance is unchanged.
- It is neither income nor expense, so no interest is reported before anyone knows it.
- The occurrence counts as recorded, so it is never posted twice. `postDue`'s existence check also counts
  trashed rows.
- "Pending" is structural: a live adjustment created by a loan repayment schedule. There is no text marker
  and no schema change.

**Allocation.** The person types the interest from the lender's statement; it is never assumed and never 0
by default. Fees and escrow are optional.
- The principal is written as a transfer from the paying account to the loan, so only the principal reduces
  the loan.
- Interest, fees and escrow are written as expenses, using the default categories `financial.interest`,
  `financial.bank_fees` and `housing.property_tax`, the same as `Finance::Financing::RepaymentRecorder`.
- The pending entry goes to the trash.
- Undo trashes the allocation entries and restores the pending entry.
- If a write fails halfway, the entries already written are trashed again.

**Call sites guarded (unclaimed files).**
- `src/pages/Recurring.tsx` wraps `localBackend(...)` with `withLoanRepayments(...)`. "Mark as paid" and
  "Post due" first record a loan occurrence as pending. Then `ledger.confirmOccurrence` / `ledger.postDue` run
  with an explicit `ruleIds` list, find the occurrence already recorded, and only move the schedule on. If
  recording a loan occurrence fails, that schedule is left out of `postDue`, so it is never posted as a transfer.
- `src/hooks/useFinance.tsx` routes the auto-post when a book opens (`postDue(..., { onlyAuto: true })`)
  through `postDueSafely`.
- `FinanceStore#recurringOccurrenceEntries(ruleIds)` (`src/services/store.ts`) is a new read-only query.

**Sync and forecast.** Desktop manual and recurring entries never reach the server; `store.ts` transfers
imported statement rows only. So a desktop pending repayment is never counted a second time by the website,
and website payments are allocated there by `Finance::Financing::LoanPayments`. The desktop has no cash-flow
forecast, so nothing is projected twice.

## Requested change inside `ledger.ts` (defence in depth, a few lines)

Today every caller goes through the guarded paths. This patch makes `LedgerStore` itself refuse to post a loan
payment as one transfer, so a future direct caller of `postDue` / `confirmOccurrence` cannot reintroduce the
defect. With the patch, an unguarded call leaves the loan occurrence due, unrecorded and visible, instead of
booking it as principal.

```diff
--- a/clients/universal/src/services/ledger.ts
+++ b/clients/universal/src/services/ledger.ts
@@ async postDue(today = localToday(), options: { onlyAuto?: boolean; ruleIds?: number[] } = {}): Promise<number> {
     let posted = 0;
     const due = await this.dueOccurrences(today);
+    const loanIds = new Set((await this.accounts({ includeArchived: true })).filter((a) => a.type === "loan").map((a) => a.id));
+    // A loan payment is never posted as one transfer (src/recurring/loanRepayment.ts records it as pending first).
+    const isLoanPayment = (rule: RecurringRule) => (rule.template.kind === "transfer" || rule.template.kind === "card_payment") && loanIds.has(Number(rule.template.toAccountId));
     for (const { rule, on } of due) {
       if (options.onlyAuto && !rule.autoPost) continue;
       if (options.ruleIds && !options.ruleIds.includes(rule.id)) continue;
       const exists = await this.db.select<Row>("SELECT 1 FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [rule.id, on]);
+      if (exists.length === 0 && isLoanPayment(rule)) continue; // leave it due; never principal-only
       if (exists.length === 0) {
@@ async confirmOccurrence(id: number, today = localToday()): Promise<boolean> {
     const exists = await this.db.select<Row>("SELECT 1 FROM transactions WHERE recurring_rule_id = ? AND recurring_on = ?", [rule.id, on]);
+    if (exists.length === 0 && (rule.template.kind === "transfer" || rule.template.kind === "card_payment")
+      && (await this.accounts({ includeArchived: true })).some((a) => a.id === Number(rule.template.toAccountId) && a.type === "loan")) return false;
     if (exists.length === 0) {
```

Tests to add in `clients/universal/test/recurring/localBackend.test.ts` (also claimed): an unwrapped
`localBackend(...).confirmOccurrence` on a loan schedule returns 422 and leaves the loan balance unchanged.
The wrapped behaviour is covered in `test/recurring/loanRepayment.test.ts`.

## Known limits

- Allocation is two-step on SQLite (`createEntry` calls, then `deleteEntries`), not one database transaction.
  A failure is compensated by trashing what was written, but an app crash between the steps could leave both
  the pending entry and some allocation entries live. The page then still lists the payment as pending, and the
  extra entries are visible in Transactions.
- A pending payment never shrinks the loan. If someone never allocates it, the loan is overstated by that
  payment's principal, which is the conservative direction.
- Manual transfers typed into a loan account on the Transactions page are an explicit choice by the person and
  are unchanged.
