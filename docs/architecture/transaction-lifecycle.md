# Transaction lifecycle (2026-12-10)

One model for how a ledger row (`finance_transactions`) moves between states on the website: which states exist,
which transitions are allowed, who may trigger each, and what each does to balances, the journal, settlement
links, receipts and the reconciliation state. It consolidates the rules that were spread over
[finance-domain-spec.md](finance-domain-spec.md), [multi-currency-ledger.md](multi-currency-ledger.md) §3 and §5 and
the comments of `Finance::ReceiptReconciler`; where they differ, this file is current.

Code: `Finance::Lifecycle` (`app/services/finance/lifecycle.rb`) is the only writer of the lifecycle columns.
`Finance::LedgerInvariants` (`app/services/finance/ledger_invariants.rb`) checks the result.

## 1. The three dimensions

| Dimension | Columns | Values |
| --- | --- | --- |
| Presence | `deleted_at`, `superseded_by_id`, `settled_into_id` | `live`, `trashed`, `superseded`, `retired` (exactly one) |
| Settlement | `bank_posting_status`, `settlement_status`, cache `settled_amount` / `settled_currency` / `settled_on` | see §4 |
| Reconciliation | `reconciliation_status` | `unreconciled`, `suggested`, `reconciled` |

A row counts in balances and totals only when it is **live** (`Finance::Transaction.live`). The other three presence
states keep the row stored:

- `trashed`: a person removed it; it can be restored or (typed entries only) purged.
- `superseded`: an entry recorded from a receipt, set aside for the bank's row of the same purchase.
- `retired`: a bank statement row that became the settlement evidence of an entry (`settled_into` that entry).

Destroying a row (statement removal, purge, "Delete my financial data") is not a state: the row is gone. Before it
goes, `Lifecycle.before_destroy!` releases everything that pointed at it.

## 2. Presence transitions

`Finance::Lifecycle::PRESENCE_EVENTS` is the whole table. Any other (state, event) pair raises
`Finance::Lifecycle::Refused` and writes nothing.

| Event | From → to | Who triggers it | Guards | What else happens in the same database transaction |
| --- | --- | --- | --- | --- |
| `trash` | live → trashed | a person (`Ledger#delete`, batch delete, duplicate review, Billie Command), always through `Ledger` | row is live; a typed transfer's other leg follows | settlements the entry received are reversed (bank rows count again; evidence links go back to `suggested`); receipt entries it had superseded become live; receipts refresh |
| `restore` | trashed → live | a person (`Ledger#restore`, undo of a batch delete), an explicit recurring confirmation of that occurrence | refunds must still fit their expense (I-15) | a bank row sets its receipts' entries aside again (releasing a settlement such an entry received meanwhile); a receipt entry whose receipt was matched meanwhile is set aside at once; open settlement suggestions are offered again |
| `supersede` | live → superseded | `ReceiptReconciler` (automatic exact match, a person's confirm or manual link, restore) | receipt entries only; the superseding row is another row of the same person that is not a receipt entry, not trashed, not superseded; **the entry holds no confirmed settlement** | a person's decision releases the entry's settlement first (the bank row that settled it counts again); an **automatic** match never does: it waits as a suggestion (PWA-195). The receipt's original and category are carried onto the bank row |
| `unsupersede` | superseded → live | `ReceiptReconciler#undo`, the superseding row is trashed or destroyed | | open settlement suggestions are offered again |
| `retire` | live → retired | `Settlements::Recorder` only (attach with a source row) | bank evidence only (never a typed entry); the target is a live entry of the same person; the row holds no settlement of its own | confirmed `pending_to_posted` link; row marked `reconciled` |
| `revive` | retired → live | `Settlements::Recorder.reverse!` (a person, or the release when the entry leaves) | | the evidence link becomes `rejected` (a person said no) or `suggested` (the entry only went to the trash or was set aside) |

Effects on money, for every transition: the sum over live rows changes by exactly the rows that changed presence.
The purchase a settled entry stands for is counted once, either by the entry (bank row retired) or by the bank row
(entry trashed or superseded, settlement reversed). The pair never both count through a confirmed relation and never
both disappear.

Journal: every write here is an `update_columns` on a `Finance::JournalSource` model. WS02's outbox records the
journal marker for such writes itself (`docs/architecture/journal-consistency.md`); the lifecycle code makes no
journal call. (Before the outbox lands, these writes are tracked exactly as the `update_columns` they replaced.)

## 3. What each service may do

| Service | Events |
| --- | --- |
| `Finance::Ledger` | `trash`, `restore` (and destroy through `purge`); nothing else |
| `Finance::ReceiptReconciler` | `supersede`, `unsupersede` |
| `Finance::Settlements::Recorder` | `retire`, `revive`, all settlement transitions (§4) |
| `Finance::Settlements::Reconciler` | suggestions only (`Lifecycle.suggestion!`), then `Recorder` |
| `Finance::RecurringPoster` | creates entries; restores a trashed occurrence only on an explicit confirmation (§6) |
| Imports (`ImportPlan`) | create rows; never change an existing row's lifecycle (they call the two reconcilers) |
| `Finance::DataDeletion`, account deletion | delete everything of the person in foreign-key order |

`test/services/finance/lifecycle_choke_point_test.rb` scans `app/` and `lib/` and fails when another file writes a
lifecycle column of an existing row. `test/services/finance/lifecycle_transitions_test.rb` enumerates every
(state, event) pair: allowed ones run through the owning service and must satisfy every invariant, all others must
be refused by the choke point and leave the row unchanged.

## 4. Settlement states and transitions

| State | `bank_posting_status` | `settlement_status` | Counts in the balance as |
| --- | --- | --- | --- |
| recorded | `posted` | `not_required` | its amount |
| awaiting the bank | `pending` | `unsettled` | not confirmed (estimate only) |
| partially settled | `pending` | `partially_settled` | the confirmed part |
| settled | `posted` | `settled` | the settled amount |

A new entry is *recorded*, except an entry on a bank-held account in a currency other than the account's, which is
*awaiting the bank* (`Transaction#default_lifecycle`). `cancelled` rows never count and cannot be settled.

| Event | Allowed from | To | Trigger |
| --- | --- | --- | --- |
| settle (part) | recorded, awaiting, partial | partial | `Recorder.attach!(final: false)` |
| settle (final) | recorded, awaiting, partial | settled | `Recorder.attach!`, `attach_many!`, reconciler confirm or automatic attach |
| reverse | partial, settled | what remains: settled if a remaining allocation was final or the original is covered, partial otherwise; with no allocation left, **the state the entry had before its first settlement** | `Recorder.reverse!`, the release on trash / supersede / destroy |
| post as entered | awaiting (no allocation) | recorded, `reconciled` | a person (`Recorder.confirm_as_entered!`) |

Reversal memory (PWA-199): each allocation stores `final` (the bank's posting completed the entry) and
`prior_lifecycle` (the three status columns before the entry's first settlement, copied from allocation to
allocation). Before this, a reversal always wrote `pending` / `unsettled`, so a *recorded* entry that had been
matched to its bank row dropped out of the balance when that statement was deleted. Allocations created before the
columns existed have `NULL` and reverse the old way.

Amounts are never rounded: `Recorder.decimal` refuses floats, a settlement is validated at its currency's minor
unit, and a typed amount with more decimals than the account currency is refused (`amount_precision`).

## 5. Invariants (`Finance::LedgerInvariants`)

Each is one owner-scoped query returning offending ids. `violations` returns the list, `check!` raises. Tests run it
after every step of generated operation sequences (`test/services/finance/ledger_invariants_test.rb`); a scheduled
reconciliation can call it per person (it writes nothing and reads no amounts into its result).

| Code | Statement |
| --- | --- |
| `presence_ambiguous` | a row is in exactly one presence state |
| `superseded_invalid` | only a receipt entry is superseded, by another row of the same person that is neither trashed, superseded nor a receipt entry |
| `superseded_without_match` | a superseded entry is superseded by a row its receipt is confirmed to match |
| `not_live_but_settled` | a row that is not live holds no confirmed settlement and no bank row is retired into it |
| `trashed_supersedes` | nothing stays superseded by a trashed row |
| `retired_invalid` | a retired row is the evidence of a confirmed settlement allocated to the live entry it is retired into |
| `settlement_evidence_live` | a confirmed settlement's evidence row is retired into one of the entries it settles |
| `settlement_unbalanced` | a confirmed settlement equals the sum of its allocations |
| `allocation_foreign` | an allocation, its settlement and its transaction share owner and account |
| `settlement_cache` | the settlement cache and the settled statuses on a row are exactly its confirmed allocations |
| `settlement_status_pair` | settled is posted; partially settled is pending |
| `settlement_link` | a confirmed `pending_to_posted` link is a retirement |
| `refund_cap` | linked refunds never exceed their expense, and the target is an expense (I-15) |
| `transfer_split` | both legs of a typed transfer are live or trashed together |
| `receipt_counted_twice` | a receipt's own live entry and a live bank row it is confirmed to match never both count |
| `recurring_occurrence_twice` | one stored entry per recurring occurrence and account |
| `foreign_reference` | statement, account, rule, superseding row, settlement target and links belong to the row's owner |

Not asserted (see task-01 `FINANCIAL-INVARIANTS.md` §D): statement closing balance versus ledger sum, and stored
copies such as `transaction_count`.

## 6. Identity rules that prevent duplicate effects

- **Statement line.** A stored row explains one incoming line with the same account, date, amount and normalized
  description (`DuplicateDetector`). Stored means live, retired, **or trashed bank rows** (PWA-030): re-importing an
  overlapping statement does not bring back a line the person moved to the trash (verdict `duplicate`, reason
  `previously_deleted`); restoring it is the person's choice. A trashed typed entry is not bank evidence and hides
  nothing. Occurrence counting is unchanged: two stored copies explain two incoming lines, a third is new.
- **Typed entry and its bank row (PWA-028).** A typed (or rule-posted) entry in the account's own currency is
  *recorded* at once. When a bank row arrives for the same account, currency and exact amount, dated from one day
  before to five days after the entry, and the duplicate detector did not already pair them, the reconciler creates
  a `pending_to_posted` suggestion (at most three per bank row, nearest date first). Nothing changes in the totals
  until a person decides on the Reconciliation page: confirm retires the bank row into the entry, reject is
  remembered. It is never automatic, because two equal purchases in one week are ordinary.
- **Settlement.** `Settlement.fingerprint` (account, currency, amount, date, source row or bank reference,
  generation) is unique: the same evidence settles once.
- **Recurring occurrence.** Identity is (rule, date, account), enforced by the unique index
  `index_finance_transactions_recurring_once`, which sees trashed rows. The poster uses the same definition: an
  occurrence with any stored entry is handled. A trashed occurrence is not posted again by the rule; an explicit
  confirmation of that date restores the trashed entry (before, it hit the index, was swallowed, and reported
  nothing).
- **Receivable payment.** See [receivables-risk.md](receivables-risk.md) (idempotency key per invoice).

## 7. Ownership

Every lookup in the lifecycle services is scoped by `user_id`, and the composite `(id, user_id)` foreign keys make a
cross-owner reference impossible to store. Three of those keys are declared `ON DELETE SET NULL` without a column
list, which makes PostgreSQL null `user_id` as well and refuse the delete (PWA-013). The application clears the
pointers itself before a transaction is destroyed (`Transaction#release_receipt_evidence`,
`Lifecycle.before_destroy!`); the constraint change is a prepared owner decision (WS07 record).

## 8. Not covered here

- The device (SQLite) ledger keeps its own triggers and services (`clients/universal/src/services/ledger.ts`,
  `localSettlements.ts`); the same model applies, the code is separate. Sync merge rules: `sync-contract.md`.
- Journal posting and its invalidation: `journal-consistency.md`.
- Receivable invoices have their own state model: `receivables-risk.md`.
