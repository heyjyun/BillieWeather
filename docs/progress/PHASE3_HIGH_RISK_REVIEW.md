# Phase III high-risk review (campaign claude-852f5f73)

Reviewer: claude-852f5f73-review (read-only review). Date: 2026-12-08.
Commits: 446c7154, 95391cf7, 583d0908, cb7bb803, 84f296ba, c30c0f2a, 550aba55.
Method: `git show` plus reading the surrounding code. No tests were run. Each finding below was checked against the code.

## Important (introduced by these commits)

### I-1. `RefundLinkSuggester#reject!` overwrites a confirmed link, and the row can no longer be undone (95391cf7)
`app/services/finance/refund_link_suggester.rb:69-74`. `find_or_initialize_by(user_id, link_type: "refund_of", from, to)`
finds the existing **confirmed** link (`index_finance_links_unique` allows only one row per link_type/from/to) and sets its
status to `rejected`. Nothing checks eligibility, takes the user lock, or writes an audit event.
Scenario: the person confirms reimbursement R against expense E, so R becomes kind `refund` with kind and category locked. Then
`POST review/semantic/R/reject?expense_id=E` arrives (a stale tab, a double submit, or a crafted request). The link becomes
rejected and R stays a locked `refund` with no confirmed link. `unlink!` now raises `no_link`, so the income cannot be
restored from this page, and `refunded_by_expense` no longer counts R against E's cap. That lets E take more
reimbursements than its amount.
Fix: inside `User.find(id).with_lock`, raise `Invalid, "already_linked"` when a confirmed link exists for the entry (or call
`eligible?`), and only create a link or update a `suggested`/`rejected` one.

### I-2. SEM-7 confirm ignores currency (95391cf7)
`refund_link_suggester.rb:28-41` (candidates) and `:44-51` (confirm!). Neither checks currency, and the cap compares raw
amounts across currencies. `Ledger#create_single` (ledger.rb:430-432) refuses a refund target whose `denominated_currency`
differs from the refund's. Scenario: a CNY 50 reimbursement is offered for and confirmed against a USD 80 expense, because 50 <= 80
numerically. The row becomes a refund in the USD expense's category, which changes category totals in mixed-currency books.
Fix: require `entry.denominated_currency == expense.denominated_currency` in both `candidates` and `confirm!`.

### I-3. L4 apply splits one panel apply into several batches, and Undo reverts only the first (c30c0f2a + 84f296ba)
`app/controllers/finance/categories_controller.rb` `l4_apply` and `app/services/finance/nlp/l4_adapter.rb:164-177`. Rows are
grouped by `[model, usage_event_id]`. Cached rows have `usage_event_id: nil` (l4_adapter.rb:207), so a preview that mixes
cached and fresh rows is applied as at least two `apply_ai_categories` calls. Each call holds its own lock and transaction,
so the apply is not all-or-nothing. The controller returns `batch_id: batch_ids.first`, and
`clients/universal/web/categoriesBackend.ts:220` reads only `batch_id`. Scenario: the person applies 10 suggestions (4
cached, 6 fresh) and clicks Undo. Only one batch is reverted, the other rows keep their AI category, and the UI reports the
apply as undone.
Fix: apply every group in one `Ledger` lock with one batch_id (pass a batch_id into `apply_ai_categories`, or apply per-row
model/usage inside one call). Otherwise return and undo all `batch_ids`.

## Pre-existing / minor

- N-1 (nit) `refund_link_suggester.rb:60`: `confirm!` on a pair the person rejected earlier raises `RecordNotUnique` (unique
  index), which surfaces as a 500 error. The transaction rolls back, so no data is lost. Fix: reuse the rejected row.
- N-2 (nit) `refund_link_suggester.rb:59`: `entry.save!` raises `RecordInvalid`, which the controller does not rescue
  (500 error).
- N-3 (nit) `categorizer.rb` `p2p_inflow_row?` classifies with `amount_minor: 1`, and `rules.ts` omits `accountType`. The
  two sweep guards can disagree on edge cases. They only skip rows, so no category changes.
- N-4 (nit) `categorizer.rb` `shadow_record` swallows every StandardError. If the sweep runs inside an outer transaction, a
  swallowed PG error leaves that transaction aborted. Consider `ActiveRecord::Base.transaction(requires_new: true)` around
  the replay.
- N-5 (nit) `reconcile.ts:71` `candidateInScope` passes everything when the scope is `{}`. This is documented as
  single-user local storage only. Any Rails or multi-user caller must pass `userId`.

## Checked, no issue found
- SemanticsV3: the Ruby env override is skipped in production, and the TS override is skipped when `import.meta.env.PROD`
  (also in Dev.app builds, which is conservative). Flag-off paths return before any V3 logic. `account_context` is built
  only when `semv3_loan_labels` is on. The `Ai::Router` kwarg is passed only when given.
- SEM-6 `imported_split_preview` and `LoanServicing#for` are read-only. The SEM-3 page writes nothing and returns 404 when
  its flag is off.
- SEM-7 confirm/unlink run under the same `User` row lock as Ledger, so the cap is serialized and scoped per user. Unlink
  refuses changed rows. An earlier `undo_batch` cannot revert a confirmed row: its recorded `after` has
  `category_source` rule/ai, which no longer matches `user`.
- PCI-4 `apply_audited`: rows are re-filtered through `automatic` under the lock, so locked categories are excluded. Kind,
  category, category_source and tax_review are audited and restored by `undo_batch`. The flag-off path is unchanged. The
  shadow hook passes `actual:` and runs after the result has been recorded.
- `Categorizer#explain` returns `categorize`'s answer, so the two agree.
- `Knowledge.review` guard: every Ledger path locks the category before calling it. Reject-revocation passes Uncategorized
  rows from the review queue.
- L4: locked rows are excluded through `Categorizer.automatic`. The production approval flag works, and apply goes only
  through `Ledger#apply_ai_categories`.
