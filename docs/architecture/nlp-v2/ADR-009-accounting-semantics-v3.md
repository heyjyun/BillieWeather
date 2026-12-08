# ADR-009 — Financial accounting semantics V3

Status: proposed (2026-12-08, NLP V2 Phase III workstream A, `claude-852f5f73-sem`). Design only: no code, flag,
migration or lexicon change is made by this ADR. It resolves OD-S1..S8 of [SEMANTICS-AUDIT.md](SEMANTICS-AUDIT.md)
against the owner's proposed targets (owner brief §5, `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`). Read on `main`
0989b3fb. Personal rules and learned preferences are in [ADR-010](ADR-010-personal-classification.md).

## 1. How it works today (code facts this design rests on)

| Fact | Where |
| --- | --- |
| `kind` is the only totals contract. A row counts when it is live, not excluded, not cancelled and its kind is in `COUNTED_KINDS` (expense, income, refund). transfer, card_payment, opening_balance, adjustment and ignored never count. | `financial-schema.json` `transaction_kinds`; `app/models/finance/domain.rb:41-43,146-163`; `app/models/finance/transaction.rb:122-124`; `packages/finance-core/src/ledger/domain.ts:227` |
| Kind of an imported row = `kind_for_categorized(category, sign, account_type, description)`. The Transfers subtree gives transfer or card_payment, the Income subtree gives income **whatever the sign**, and anything else gives expense (out) or refund (in). For Uncategorized money in, the result is income if `infer_kind` says income, else refund. | `domain.rb:116-129`, `domain.ts:151`; `app/services/finance/entry_classifier.rb:11-21`; `packages/finance-core/src/universal/pipeline.ts:709`; `clients/universal/src/services/store.ts:800,1190,1387` |
| `infer_kind` treats `payment received` / `payment thank you` on any non-liability account as card_payment, because a card statement can be exported without an account type. | `domain.rb:51,101-102`; `financial-schema.json` `kind_inference.rules[2]` |
| A recategorization re-derives kind through `sync_kinds_for_category!` with `update_all` and no `updated_at` bump (Task 01 inventory item). | `transaction.rb:109-120` |
| Categorizer order: MerchantRule → NLP accounting movement → structural (`TRANSFERS`, `infer_kind`) → personal Knowledge → reviewed override → NLP term → System 0 → public gap-fill → Uncategorized. | `app/services/finance/categorizer.rb:156-176`; `packages/finance-core/src/categorizer.ts:206-252`; fixture `packages/finance-core/fixtures/classification-precedence-cases.json` |
| The automatic sweep over Uncategorized rows runs with `nlp: false`, so the structural step (money in → Income) decides there. | `categorizer.rb:235-266`; `packages/finance-core/src/rules.ts:31-38` |
| Semantic rules carry a `semantic` label (loan_payment, tax_refund, reimbursement, p2p, cash, transfer, card_payment, payout …) and a default-category `key`. A `key: null` rule decides "no category" for money out only (`movement?`). | `packages/finance-core/schema/nlp/semantics.json:10,15,17-18,20-23,25-26,30`; `categorizer.rb:217-219` |
| The loan principal/interest split already exists and is authoritative, but only for manual transfers into a loan account and for recurring loan rules. Imported rows are refused (`imported_entry`). | `app/services/finance/financing/loan_payments.rb:3-21,59-68,120,142`; `repayment_split.rb`; `repayment_recorder.rb:5-27,170-188` |
| Links: `finance_transaction_links` with `link_type` transfer, card_payment, refund_of, duplicate_of, pending_to_posted and `status` suggested, confirmed or rejected, `decided_by` user, rule, auto or ai. | `db/schema.rb` `finance_transaction_links`; `financial-schema.json` `link_types` |
| Pairing evidence for own-account moves already exists: `Finance::TransferReview#candidates` (Rails) and `organize.ts` (client): opposite amount, different own account, same currency, ±3 days. | `app/services/finance/transfer_review.rb:10-30`; `packages/finance-core/src/ledger/organize.ts:59-69` |
| Account types include `cash`, `payment_app`, `receivable` and `loan`, and subtypes include `mortgage`, `auto_loan` and `personal_loan`. "Is cash tracked / is the wallet tracked / is this a loan, not a card" can therefore be answered from data that already exists. | `financial-schema.json` `account_types`, `account_subtypes` |
| Categories have a stable `system_key`, but transactions and `finance_merchant_rules` store the category **name**. A new default key that a person does not have falls back to its parent (`name_for_key`). Existing people receive new defaults only through "Add suggested categories". | `app/models/finance/category.rb:5-7,83-124`; `app/services/finance/category_tree.rb:70-72` |
| Tax: `Tax::TransactionMapping` keeps a separate tax *treatment* and its own `needs_review` status. `income.reimbursements` maps to `non_taxable` and `kind == "refund"` maps to non-taxable. | `app/services/tax/transaction_mapping.rb:33,36,60,71,124` |
| SQLite: `transactions.kind` has a CHECK list (0007_ledger.sql:44). PostgreSQL has a CHECK `finance_transactions_kind`. Adding a kind means rebuilding the SQLite table and replacing the PostgreSQL constraint. | `clients/universal/src-tauri/migrations/0007_ledger.sql:44`; `db/schema.rb` |
| Unused today: `transactions.kind_hints` and `validation_status` (SQLite only, 0004); no PostgreSQL equivalent. | `0004_universal_import.sql:36,40` |

## 2. Decision: separate dimensions, kind stays the totals contract

Every row is described by six dimensions. Only `kind` drives totals, as today.

| Dimension | Values | Stored? |
| --- | --- | --- |
| direction | sign of `amount` | yes (existing) |
| kind | the existing enum; totals contract | yes (existing) |
| category | name now, `system_key` as the identity for rules and engine output | yes (existing) |
| accounting semantic | the engine's `semantic` (loan_payment, tax_refund, p2p …) plus V3 additions (loan_proceeds, cash_deposit, payment_received) | no, recomputed (deterministic) |
| resolution | `resolved` / `needs_review(reasons[])` / `estimated` | derived, see §3 |
| asset/liability effect | links (transfer, card_payment, refund_of) and LoanRepayment records | yes (existing) |

**Unresolved state.** Money whose meaning is unknown (an unverified P2P inflow, a deposit from an untracked source)
must stay out of income and spending without inventing a transfer pair. Two representations were considered:

- **K1 (recommended for the activation step).** Add a new default category `transfers.unresolved` ("Needs review")
  under the Transfers root. Its kind is `transfer`, so every existing total excludes it with no code change.
  It needs no migration and no new kind, and it is reversible by recategorizing. People who do not yet have the
  category fall back to "Transfers" (`name_for_key`), which also excludes the row. Reports show the
  unresolved in/out sums as a separate line, so the money stays visible.
- **K2.** A new kind `unresolved` (counts: null). It is semantically cleaner, but it changes the shared kind enum:
  the PostgreSQL CHECK must be replaced, the SQLite `transactions` table rebuilt, and every `kind` switch in Ruby
  and TypeScript reviewed. Task 01 Q2 (canonical figures) must agree first. Deferred: K1 rows can be moved to K2
  later by one keyed update (`category system_key = transfers.unresolved`).

**Review queue without a migration (ships first).** A pure function `semantic_review(entry, account_context)` (Ruby)
/ `semanticReview()` (TS) returns review reasons for a stored or incoming row. These are computed, not stored. A row
leaves the queue when the person confirms it through the existing edit path: the edit locks `category`/`kind` in
`user_locked_fields`, and locked rows are never listed. No new state column is needed. Name it
"semantic review" or `review_reason` in code, never "treatment" or `needs_review`, which already belong to Tax.

**AccountContext.** This is the new engine input that the semantic rules need. It is computed once per import or
per sweep, from the person's own accounts: `has_cash_account`, `payment_apps[]` (account names/institutions of type
`payment_app`), `loans[]` (loan accounts with subtype and LoanTerms presence), and the paying account's type and
subtype. Pairing evidence (TransferReview / organize.ts) is passed in for stored rows. Today the engine receives only
`account_type` (`categorizer.rb:478-481`).

**Flags.** Flag defaults live in one data file, `packages/finance-core/schema/semantics-v3.json`
(`{"version":1,"flags":{...}}`), which Ruby (`Finance::SemanticsV3.enabled?(name)`) and TypeScript
(`semanticsV3Enabled(name)`) read. That keeps the two ports from drifting. A Development override exists:
`BILLIE_SEMV3_<NAME>=1` (Rails) and `VITE_BILLIE_SEMV3_<NAME>=1` (client). Every default is `false`, and a
parity test asserts that both ports read the same defaults.

**Invariants (above every preference and every flag).**

1. Locked fields, and `category_source = user` with a lock, are never rewritten by automation.
2. Confirmed links decide the kind: a confirmed transfer/card_payment pair is never income or expense, and a
   confirmed refund_of row is a refund of its target.
3. Rows written by RepaymentRecorder (batch_id) keep their split. Only its own `undo` reverses them.
4. No liability balance changes without a confirmed link or a LoanRepayment record created by a person's
   confirmation.
5. No fabricated split, rate, pairing or counterparty. Estimates are labelled `estimated` and are never posted.
6. Historical rows change only through preview → explicit apply → audit → undo (`backfill_preview.rb`,
   `finance:nlp:preview`). Never silently.

## 3. Per decision

Each subsection gives the current behaviour, the proposal, the data needed, what ships now, what needs the owner,
the impact preview and rollback, and the tests. Ruby/TS parity applies to everything that changes classification:
the Ruby and TypeScript ports change together, with one shared fixture, and the SQLite and PostgreSQL stores change
together.

### OD-S1 Loans and mortgages

- **Current.** `loan.mortgage`, `loan.vehicle` and `loan.payment` file the whole payment as expense (Mortgage,
  Vehicle payment, Loan payments; semantics.json:20-22). The split exists only for manual or recurring payments
  (repayment_recorder.rb:188 refuses imported rows). The forecast excludes recorded repayments through
  `LoanPayments#forecast_exclusion_ids` (FIE V2 INTERFACES:46-47 depends on it).
- **Proposed.**
  - (a) If the paying row is linked to one of the person's loan accounts with LoanTerms (AccountContext.loans,
    match on servicer wording plus amount ≈ scheduled payment ± escrow/fees), offer a *split preview*:
    `LoanPayments#split(loan:, payment:, on:)` gives principal, interest, fees and escrow, status `estimated`.
    On confirmation, a new `RepaymentRecorder#split_imported` turns the imported outflow into a principal
    card_payment link to the loan leg plus interest/fee/escrow expenses. It reuses the loan statement's own leg
    when that leg was imported (pair through TransferReview), so the payment is not counted twice.
  - (b) Without linkage or terms, keep the full amount under Mortgage / Loan payments (the current convention, no
    fabricated split) with review reason `loan_payment_unsplit`. If interest is `:incomplete`, ask the person;
    never assume 0.
  - S-14: on a `loan`/`mortgage`/`auto_loan`/`personal_loan` account, file `card.payment.received` under the label
    `transfers.loan_payment` (kind still transfer).
- **Data.** Existing: LoanTerms, servicing profile, links, LoanRepayment audit events, account subtype. New: none,
  except the default key `transfers.loan_payment` (falls back to Transfers).
- **Ships now.**
  - The read-only split preview and the review reason: `semv3_loan_split_preview`.
  - The S-14 label: `semv3_loan_labels`. Label only; totals are unchanged.
- **Needs the owner.** `split_imported` (`semv3_loan_split_imported`). Per confirmed row it moves principal
  out of spending and reduces the loan balance. That is user-confirmed per row, but it changes historical spending
  and liability balances and relaxes a guard the Financing Engine owns.
- **Impact preview and rollback.**
  - Preview per loan: sum of principal that would leave spending per month, and the loan balance after.
  - Rollback: `RepaymentRecorder#undo` (exists) per batch, and the flag off stops new offers.
- **Tests.**
  - The preview matches `RepaymentSplit` fixtures.
  - The imported outflow and the loan-statement leg produce one principal transfer, not two.
  - `forecast_exclusion_ids` includes the split rows.
  - Undo restores the original row byte for byte.
  - Interest `:incomplete` refuses the split.
  - A row of another user is refused.
  - S-14 parity case in `engine-cases.json`.

### OD-S2 Tax refunds

- **Current.** `tax.refund` (semantics.json:10; asset accounts, money in) files to the Income root, so the row
  counts as income. Tax maps it to whatever treatment the Income root has.
- **Proposed.**
  - When the person has tax payments to the same authority in `financial.taxes` in the refund's tax year or the
    year before, the refund becomes kind `refund` in `financial.taxes`. It nets Taxes spending, with a suggested
    `refund_of` link to the largest matching payment, decided_by auto, status suggested.
  - Otherwise, a distinct class `income.tax_refund` (a label within income; totals as today).
  - Period safety: the tax report reads the tax year from `Tax::TransactionMapping`, not the booking date. A refund
    must never make Taxes negative inside one period; any excess above the period's Taxes stays visible as a
    negative category in the report, not hidden.
- **Data.** Existing: links, `refundable()` cap (domain.rb:165-167), tax mapping. New: default key
  `income.tax_refund` (falls back to Income).
- **Ships now.** Review reason `tax_refund_as_income`. The `income.tax_refund` label, which changes only the
  income-by-category breakdown, behind `semv3_tax_refund_label`.
- **Needs the owner.** Filing as kind `refund` (`semv3_tax_refund_netting`). This changes the income and spending
  totals of new imports: net is unchanged, income goes down and spending goes down. The Tax workspace must agree on
  the treatment of a refund row.
- **Impact preview and rollback.** Preview: the count of affected rows and the change in income and spending per
  year. Rollback: flag off. Rows already filed keep their kind until recategorized, so a re-file is offered through
  preview → apply → undo.
- **Tests.**
  - Federal and state refunds, with and without a matching payment.
  - `SALES TAX REFUND` on a card stays refund in the purchase category (S-11 regression).
  - The refund exceeding the payment is capped by `refundable`.
  - Tax mapping is unchanged for flag-off rows.
  - Ruby/TS parity.

### OD-S3 Reimbursements

- **Current.** `income.reimbursement` (semantics.json:15) files to `income.reimbursements` under Income, so the row
  is income. Tax maps it to `non_taxable` (transaction_mapping.rb:36). There is no reimbursement linkage. The
  `finance_receivable_*` domain is business AR (`BILLIE_FEATURE_RECEIVABLES`), not employee reimbursement.
- **Proposed.**
  - Link suggestions: rank the person's earlier expenses by amount (sum of one or more rows ≤ reimbursement),
    date window (≤ 90 days before), business/project flag and wording. The result is a `refund_of` link with
    status `suggested`, decided_by `auto`.
  - Confirming a link makes the row kind `refund` in the linked expense's category, so it nets that expense,
    within `refundable`.
  - Unlinked rows stay in `income.reimbursements`. Net worth and net cash flow are correct either way; only gross
    income and spending are inflated.
- **Data.** Existing: links, `refundable`, project and tax_review flags. New: none.
- **Ships now.** Suggestions plus confirm/reject/undo, `semv3_reimbursement_links`. Each kind change is a person's
  explicit per-row action, like a recategorization. Review reason `reimbursement_unlinked`.
- **Needs the owner.** Either of these moves totals for every person's history:
  - moving "Refunds & reimbursements" out of the Income root;
  - auto-confirming high-confidence links.
- **Impact preview and rollback.** Preview: the change in income and spending if all suggestions were accepted.
  Rollback: unlink restores kind income and the category (audited `unlink`).
- **Tests.**
  - One-to-one and many-to-one links.
  - Over-reimbursement refused.
  - A cross-account link inside one user is allowed; cross-user is refused.
  - Unlink restores the row.
  - The Tax treatment follows the kind (`refund` → non_taxable).

### OD-S4 ATM and cash deposits

- **Current.** `cash.atm` (semantics.json:23, dir any) files both withdrawals and deposits to `transfers.cash`
  ("Cash withdrawal"), so both are transfers.
- **Proposed.**
  - Withdrawal: a transfer when the person tracks a `cash` account, and paired when that account has the opposite
    leg. With no cash account the money has left the tracked books, so it is spending (`financial.cash_spending`)
    or Needs review. The owner chooses (below).
  - Deposit: a transfer only when paired with a tracked cash account. Otherwise unresolved (K1) with reason
    `cash_deposit_unverified`, never income automatically.
  - Label deposits `transfers.cash_deposit`.
- **Data.** Existing: account type `cash`, pairing. New: default keys `transfers.cash_deposit`, and optionally
  `financial.cash_spending`.
- **Ships now.** Review reasons `atm_untracked_cash` and `cash_deposit_unverified`. The deposit label
  (`semv3_cash_labels`); kind stays transfer.
- **Needs the owner.**
  - The withdrawal without a cash account: transfer (current), spending, or unresolved.
  - Deposits to unresolved (`semv3_unresolved_filing`).
  - Both change totals of new imports.
- **Impact preview and rollback.** Preview: per person, the ATM sums that would enter spending. Rollback: flag off,
  plus a re-file through preview/apply.
- **Tests.**
  - With and without a cash account.
  - `ATM WITHDRAWAL FEE` stays Bank fees.
  - A deposit paired with a cash-account leg stays a transfer.
  - Parity.

### OD-S5 "Payment received" on asset accounts

- **Current.** `infer_kind` (domain.rb:102) and `card.payment.statement` (semantics.json:18) make `PAYMENT RECEIVED
  FROM ACME CORP` on checking a card_payment, which hides income (S-15).
- **Proposed.** Apply the card-payment reading on a non-liability account only when the account type is unknown
  (`nil`/`other`), the case the rule exists for. On a known checking/savings/payment_app account, the row goes:
  - to card_payment if pairing finds a card leg;
  - to income if a user rule, a receivable customer match or payroll evidence says so;
  - otherwise to unresolved with reason `payment_received_unverified`.
- **Data.** Existing: account_type, pairing, receivables. New: none.
- **Ships now.** The review reason only.
- **Needs the owner, and Task 01.** Changing `kind_inference` in `financial-schema.json` and `kind-cases.json`.
  It is a shared contract (audit X-2), and it changes totals of new imports (card_payment → income/unresolved).
- **Impact preview and rollback.** Preview: rows per account that would change kind. Rollback: revert the schema
  file version (the data file is versioned) and re-file.
- **Tests.**
  - `kind-cases.json` new cases for nil, other, checking and savings.
  - The card statement exported without an account type stays card_payment.
  - Ruby `domain_contract_test` and TS `ledger.test.ts` parity.

### OD-S6 Wallet cash-out and incoming transfers

- **Current.** `transfer.wallet`, `transfer.generic` and `transfer.directed` (semantics.json:25,30) make
  `UBER INSTANT TRANSFER`, `INCOMING WIRE` and 汇款 (money in) transfers. Before the engine they were income.
- **Proposed.** These rows are a transfer when:
  - the source is a tracked `payment_app` account (AccountContext.payment_apps matches the wording), or
  - pairing finds the leg.

  They are income when payroll/payout evidence exists (`income.payout`, `income.direct_deposit`). Otherwise they
  are unresolved, with reason `incoming_funds_unverified`.
- **Data.** Existing only, plus AccountContext.
- **Ships now.** The review reason.
- **Needs the owner.** Filing unresolved (`semv3_unresolved_filing`), which changes new-import totals: transfer
  becomes unresolved, still out of totals. So totals barely move. The visible change is the review queue and the
  "Needs review" line.
- **Rollback.** Flag off.
- **Tests.**
  - Tracked Venmo account vs untracked.
  - Paired vs unpaired.
  - Gig payout evidence.
  - Parity.

### OD-S7 Person-to-person payments

- **Current.** The `p2p` rule (semantics.json:26) has `key: null`. Money out → Uncategorized/expense. Money in →
  structural → **Income** (`movement?` only decides for money out, categorizer.rb:217-219). The `nlp: false` sweep
  (categorizer.rb:235) would also file a P2P inflow left Uncategorized as Income.
- **Proposed.**
  - Stage 1: money in → Uncategorized. The kind stays income (domain.rb:127), so **totals are identical** and the
    row enters the existing Uncategorized review. The sweep must skip rows whose reading has
    `correctionScope == "transaction"` and semantic p2p, or the next sweep undoes stage 1.
  - Stage 2 (owner): both directions without evidence → unresolved.
  - Evidence that resolves a P2P row: a counterparty rule (ADR-010), a note, or a matching receivable/split.
- **Data.** Existing.
- **Ships now.** Stage 1 (`semv3_p2p_inflow_review`) plus the sweep guard. Classification only: income and
  expense totals are unchanged and only the income-by-category label moves.
- **Needs the owner.** Stage 2. It removes P2P outflows (rent paid by Zelle) from spending until reviewed.
- **Impact preview and rollback.**
  - Preview: P2P in and out sums per month.
  - Stage 1 rollback: flag off. Rows already filed Uncategorized can be returned to Income through preview/apply.
    Their kind was never changed.
- **Tests.**
  - Totals before and after stage 1 are equal on a synthetic ledger (`Domain.totals` income/expense/net).
  - The sweep does not re-file.
  - `MerchantRule.remember!` stays line-only for P2P.
  - Parity case.

### OD-S8 Loan proceeds

- **Current.** No rule. `PERSONAL LOAN DISBURSEMENT` and 贷款发放 become Income (structural);
  `CASH OUT REFI PROCEEDS` becomes a transfer (S-20).
- **Proposed.**
  - New rule `loan.proceeds` (semantic `loan_proceeds`, dir in, asset accounts).
  - Stage 1 (shadow): `key: null`, so the output is unchanged, but the semantic is recognized and review reason
    `loan_proceeds_as_income` is raised.
  - Stage 2 (owner): file under `transfers.loan_proceeds` (kind transfer, out of income).
  - The liability increase happens only when the person links the row to a loan account (a new or existing one).
    That writes a confirmed transfer link from the loan account (the outflow leg is the loan's opening
    disbursement). Never automatic.
- **Data.** Existing links and loan accounts. New: default key `transfers.loan_proceeds`.
- **Ships now.** The shadow rule, the review reason and the "link to a loan account" action (person-confirmed,
  `semv3_loan_proceeds_link`).
- **Needs the owner.** Stage 2 filing (it changes new-import income).
- **Impact preview and rollback.** Rollback: flag off. Unlink removes the liability leg.
- **Tests.**
  - The shadow rule changes no category in the parity fixture.
  - The link creates exactly one liability increase.
  - Unlink restores the original state.
  - Refinance proceeds case.

## 4. Owner decisions (format: what / why / alternatives / recommendation / consequences / can work continue)

| ID | What needs approval | Why | Alternatives | Recommendation | Consequences | Work continues? |
| --- | --- | --- | --- | --- | --- | --- |
| OD-V3-K | The unresolved representation | It changes totals of new imports for S4–S8 | K1 Transfers child `transfers.unresolved`; K2 new kind `unresolved` (migration of both stores); none (keep current) | K1 now, K2 after Task 01 Q2 | New imports with unknown meaning leave income and spending and show as a "Needs review" line | Yes: review queue, labels and links ship without it |
| OD-S1 | Split confirmed imported loan payments (`split_imported`) | It changes historical spending and loan balances per confirmed row | Keep full payment as expense; split only manual (current); split imported on confirmation | Split on confirmation, preview first | Principal leaves spending and the loan balance is right; the forecast relies on exclusion ids | Yes: preview ships now |
| OD-S2 | Tax refund as `refund` of Taxes | It changes income and spending totals (net unchanged) | Income (current); `income.tax_refund` label; refund netting Taxes | Netting when a matching payment exists, else the label | Income no longer inflated by refunds; Tax workspace treatment must follow | Yes: the label ships now |
| OD-S3 | Move reimbursements out of Income, or auto-confirm links | It changes all history | Keep under Income + person-confirmed links; move the category | Keep the category, person-confirmed links only | Linked rows net expenses; unlinked rows stay income | Yes |
| OD-S4 | ATM without a cash account; deposits | It changes new-import totals | Transfer (current); spending; unresolved | Withdrawal → spending (`financial.cash_spending`) when no cash account; deposit → unresolved | Spending includes cash used | Yes |
| OD-S5 | `kind_inference` for payment received on known asset accounts | Shared contract (Task 01) and new-import totals | Keep; income; unresolved | Unresolved unless paired or evidence | Customer income no longer hidden | Yes: the review reason ships now |
| OD-S6 | Unverified incoming funds → unresolved | Review burden; totals barely change | Keep as transfer; income; unresolved | Unresolved (via OD-V3-K) | Visible queue instead of a silent transfer | Yes |
| OD-S7 | P2P both directions → unresolved (stage 2) | It removes P2P spending until reviewed | Stage 1 only; stage 2 | Stage 1 now; stage 2 once counterparty rules (ADR-010 PCI-7) exist, so review is cheap | Rent by Zelle needs one counterparty rule | Yes |
| OD-S8 | Loan proceeds out of income (stage 2) | It changes new-import income | Income (current); transfer | Transfer `transfers.loan_proceeds`, liability only on a person's link | Income no longer includes borrowed money | Yes |
| OD-V3-H | Historical re-file of any of the above | It changes stored history | Never; per-person opt-in preview/apply/undo | Opt-in only, never automatic | Old periods change only when a person applies | Yes |

## 5. Coordination

- **Task 01.** `kind_inference` and `kind-cases.json` (OD-S5) and the definition of "unresolved" in the canonical
  figures (Q2). Every V3 kind write must bump `updated_at`, because `sync_kinds_for_category!` does not, and must
  bump the future `finance_data_versions`.
- **FIE V2.** `forecast_exclusion_ids` stay stable (S1). `AiCategorizer` root detection by literal path segment
  (audit X-1) must recognize `transfers.unresolved` as a transfer.
- **Tax.** The treatment of refund-kind tax refunds (S2). Avoid the "treatment" and `needs_review` names.
- **Performance.** No totals cache exists today. Nothing to invalidate beyond the per-request cache.
- **Financing Engine.** `split_imported` relaxes the `imported_entry` guard (repayment_recorder.rb:188). That needs
  its owner's review.

## 6. Implementation tasks (ordered; Sonnet-sized)

"Ready" means it can start now without owner approval: classification only or person-confirmed per row,
flag default off, no migration.

| ID | Ready | Task | Files | Flag | Tests | Depends | Risk | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SEM-0 | Ready | Flag file and loaders | `packages/finance-core/schema/semantics-v3.json`, `app/services/finance/semantics_v3.rb`, `packages/finance-core/src/semanticsV3.ts` | all, default off | parity of defaults; env override only outside production | — | low | Done (flag-off). `semantics-v3.json`, `Finance::SemanticsV3`, `semanticsV3.ts`; defaults and loan-proceeds wording shared by both ports; env override ignored in production. |
| SEM-1 | Ready | AccountContext (cash, payment apps, loans with subtype/terms, pairing evidence) passed to Categorizer/explain; no behaviour change | `categorizer.rb`, `categorizer.ts`, `import_plan.rb`, `pipeline.ts`, `store.ts` | — | fixture `account-context-cases.json`; existing precedence fixture unchanged | SEM-0 | medium (signatures in watched overlap files) | Done (flag-off). `Finance::AccountContext` / `accountContext.ts`, `account-context-cases.json`; `categorize(..., account_context:)` / `explain(..., accountContext)`. Not yet passed by `import_plan.rb`, `pipeline.ts`, `store.ts` or `statement_importer.rb` (callers outside this wave; no behaviour change either way). Plumbing done (flag-off): `ImportContext.accountContext` (OFX path in `pipeline.ts`), `FinanceStore.accountContext()`, `ImportPlan` (reads the context only when `semv3_loan_labels` is on) and a new optional `account_context:` kwarg on `Ai::Router.classification`. `normalize.ts` (CSV/table path) and `statement_importer.rb` are not touched: the latter categorizes before the account is known (no account type), and `ImportPlan` re-decides with it. |
| SEM-2 | Ready | `semantic_review` / `semanticReview` pure function with all reasons of §3 | `app/services/finance/semantic_review.rb`, `packages/finance-core/src/semanticReview.ts`, fixture `semantic-review-cases.json` | `semv3_review_queue` | Ruby/TS parity; locked rows never listed | SEM-1 | low | Done (pure function, not flag-gated; surfaces will gate on `semv3_review_queue`). `semantic_review.rb` / `semanticReview.ts`, `semantic-review-cases.json` (27 cases). Reasons: tax_refund_as_income, reimbursement_unlinked, atm_untracked_cash, cash_deposit_unverified, payment_received_unverified, incoming_funds_unverified, loan_payment_unsplit, loan_proceeds_as_income, p2p_inflow_unverified. |
| SEM-3 | Ready | Review queue surfaces (Rails Reviews page, client review list); confirm = existing edit that locks | `reviews_controller.rb`, views, client review component | `semv3_review_queue` | system/vitest; no write without person action | SEM-2 | low | Done (flag-off). Rails page `review/semantic` (`reviews#semantic`, `semantic_queue.rb`, `semantic.html.erb`, tab in `_review_tabs`), 404 and no tab unless `semv3_review_queue`; computed, writes nothing; 6 locales in `billie_semantic_review.*.yml`. Deviation: placed beside the Rails income/duplicates review lists (same Reviews surface), not in the client Categories bundle, so no `public/*.js` rebuild. Client review list not built. |
| SEM-4 | Ready | P2P inflow → Uncategorized, plus the sweep guard in `recategorize_uncategorized!` and `rules.ts` | `categorizer.rb/.ts`, `rules.ts` | `semv3_p2p_inflow_review` | totals-equal invariant test; sweep does not re-file; parity | SEM-0 | medium (totals must stay identical) | Done (flag-off). Stage 1 in `categorizer.rb/.ts` (withholds only the Income filing, so kind and totals are unchanged) plus the sweep guard in `recategorize_uncategorized!` and `rules.ts`. Flag-off equivalence tested on categorize-cases, precedence and engine cases. |
| SEM-5 | Ready | Loan/card label on loan accounts (S-14): engine account condition `loan` via subtype | `nlp/classify.rb/.ts`, `lexicon` validators, `semantics.json` | `semv3_loan_labels` | engine-cases regen; kind unchanged | SEM-1 | low | Done (flag-off). Deviation: implemented in the categorizers (key remap of card_payment on a loan account from AccountContext), not in `nlp/classify` or the lexicon, so no manifest bump or engine-cases regen was needed; kind unchanged. `semantics-v3-cases.json`. |
| SEM-6 | Ready | Loan split preview for imported payments (read-only, `estimated`) | `loan_payments.rb` (new read method), review UI | `semv3_loan_split_preview` | RepaymentSplit fixtures; `:incomplete` asks | SEM-2 | low | Done (flag-off). `LoanPayments#imported_split_preview(entry, loan:)`: read-only, `estimated` / `incomplete` (never 0 interest) / `refused`; shown on the review page when `semv3_loan_split_preview` is on and exactly one loan has terms. `split_imported` not touched (SEM-12). |
| SEM-7 | Ready | Reimbursement/refund link suggestions + confirm/reject/undo | new `app/services/finance/refund_link_suggester.rb`, TS port, links UI | `semv3_reimbursement_links` | many-to-one; cap; unlink restores; cross-user refused | SEM-2 | medium | Done (flag-off). `Finance::RefundLinkSuggester`: computed candidates (<=90 days, room under `Domain.refundable`, ranked), person-confirmed `confirm!` (kind refund in the expense category, locks, confirmed `refund_of` link, audit `link`), `reject!`, `unlink!` (restores from the audit record, audit `unlink`, refused after later edits); many-to-one, cap, cross-user refused. Deviation: suggestions are computed on demand, not stored as `suggested` links (no write without a person action); undo is its own audit pair, not `undo_batch`, because `undo_batch` does not remove links. |
| SEM-8 | Ready | `loan.proceeds` shadow rule (`key: null`) + "link to loan account" action | `semantics.json`, manifest bump, ledger link action | `semv3_loan_proceeds_link` | engine-cases: no category changed; link creates one liability leg | SEM-2 | medium (lexicon version) | Shadow stage done (flag-off). Deviation: observation in the categorizers from `semantics-v3.json` `loan_proceeds.phrases` over the engine's folded text, not a `semantics.json` rule, so the lexicon is untouched; recorded in `semantic_observations` / `explain().observations`, never changes a category. The "link to loan account" action is not built. |
| SEM-9 | Owner (OD-V3-K) + coordination | Default keys `transfers.unresolved`, `transfers.loan_payment`, `transfers.loan_proceeds`, `transfers.cash_deposit`, `income.tax_refund`, `financial.cash_spending`; verify SQLite tree propagation | `default-categories.json`, category seeding | — | add_suggested adds them; fallback to parent | — | medium (shared schema) | Not started. |
| SEM-10 | Owner (OD-V3-K, S4, S6, S7 st.2, S8 st.2) | Unresolved filing for new imports | `categorizer.rb/.ts`, `semantics.json` | `semv3_unresolved_filing` | per-reason cases; "Needs review" report line | SEM-9 | high (totals) | Not started. |
| SEM-11 | Owner (OD-S2) | Tax refund netting | engine + Tax mapping | `semv3_tax_refund_netting` | §3 S2 list | SEM-7, SEM-9 | high | Not started. |
| SEM-12 | Owner (OD-S1) | `RepaymentRecorder#split_imported` | `repayment_recorder.rb`, `loan_payments.rb` | `semv3_loan_split_imported` | §3 S1 list; forecast exclusion | SEM-6 | high | Not started. |
| SEM-13 | Owner (OD-S5) + Task 01 | `kind_inference` change | `financial-schema.json`, `kind-cases.json`, `domain.rb/.ts` | schema version | contract tests both ports | SEM-1 | high (shared contract) | Not started. |
| SEM-14 | Owner (OD-V3-H) | Opt-in historical re-file (preview/apply/undo, audited, never locked rows) | `nlp/backfill_preview.rb`, rake, UI | per person | apply/undo round trip; locked rows untouched | SEM-10..13 | high | Not started. |
