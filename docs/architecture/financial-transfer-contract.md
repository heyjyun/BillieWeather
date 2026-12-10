# Financial transfer contract (version 2, 2026-12-10)

Version 2 is implemented on `main`. This is the contract for moving imported statements between books: the cloud book
(Rails/PostgreSQL) and local books (SQLite in the apps). It extends
[multi-currency-ledger.md](multi-currency-ledger.md) (what a row's lifecycle and settlement mean) and does not
change it. Implementations: `clients/universal/src/services/financialTransfer.ts` (types, checks, local read and
write), `cloudTransferRead.ts` (cloud read), `cloudUpload.ts` (cloud write), `transfer.ts` (the transfer on the
Data page), `app/services/finance/transfer_contract.rb` and `ClientApi::V1::FinanceController`.

## 1. The rule

A transfer never reinterprets financial information. For every row the destination either stores what the source
states, or the statement that contains the row is refused as a whole, with the reason, and nothing of it is
written. A destination never books a pending, cancelled, reversed, unsettled or foreign-currency row as a posted
row in the statement's currency. That was the defect of version 1 (NIGHTLY_REVIEW F5).

Refusal is per statement, not per row, because a statement is identified by its file hash: a destination that held
part of a statement would be taken to hold all of it by every later transfer.

## 2. Versions and negotiation

| Version | Meaning |
|---|---|
| 1 | The transfer before 2026-12-10. A row is date, description, amount, category, flags, kind and original description. Every row is posted in the statement's currency. |
| 2 | Version 1 plus the facts in §3 and the relationships in §4. |

* The server names what it accepts in the summary, `GET /api/client/v1/finance`:
  `transfer_contract: {current: 2, supported: [1, 2]}`. A server from before the contract sends no such key, which
  means version 1 only.
* An upload names its version: `statement.contract_version`. Absent means 1.
* **Old app, new server:** the upload has no `contract_version`. It is stored exactly as before, and the answer has
  no new keys. The old app has already dropped the lifecycle before sending, so the server cannot restore it. Only
  updating the app fixes those transfers.
* **New app, old server:** the app asks for the summary first. Without version 2 it sends only statements whose
  rows are all plain (posted, not requiring settlement, in the statement's currency, no original amount, no
  settlement, no FX evidence, not set aside, not a reversal), as version 1. Every other statement is refused on
  the device with `server_contract_too_old`. Relationships of a plain statement are counted as dropped.
* **Unknown version:** a server that receives a version it does not implement answers 422
  `{error: "unsupported_contract_version", supported: [...]}` and stores nothing. An app that sent version 2 and
  receives a success without `contract_version: 2` treats it as an error.
* The download (`GET …/finance/transactions`) is additive: new keys are ignored by older apps. A row whose
  lifecycle status the app does not know is refused (PWA-201), and in a transfer that refuses its statement.
* A future version 3 adds to `supported`. Version 2 messages stay valid.

## 3. What a row carries (version 2)

Decimals are exact strings, never JSON numbers. The upload uses the snake-case names below. On the device the
same facts are `TransferRow` in `financialTransfer.ts`.

| Fact | Upload key | Cloud storage | Local storage |
|---|---|---|---|
| Original identifier | `uuid` | `finance_transactions.uuid` | `transactions.uuid` |
| Recorded denomination | `source_currency` | `source_currency` | `transactions.currency` (and `fx_transaction_evidence.currency` when evidence exists) |
| Original amount | `original_amount`, `original_currency` | same columns | same columns |
| Bank posting status | `bank_posting_status` | same | same |
| Settlement status and cache | `settlement_status`, `settled_amount`, `settled_currency`, `settled_on` | written by `Settlements::Recorder` only | same columns |
| Confirmed settlements | `settlement_allocations[]`: `settled_amount`, `settled_currency`, `settlement_date`, `original_amount`, `rate`, `rate_from`, `rate_source`, `fee_amount`, `bank_reference`, `source`, `settlement`, `settlement_parts` | `finance_settlements` + `finance_settlement_allocations` | `settlements` + `settlement_allocations` |
| Reconciliation status | `reconciliation_status` | same | same |
| FX evidence | `settlement_fx`, `confirmed_fx` (`from`, `to`, `rate`, `source`, `on`) | same jsonb columns | `fx_transaction_evidence` |
| Settlement evidence row | `settled_into` (identifier of the entry) | `settled_into_id`, set by the recorder | `settled_into_id` |
| Reversal | `reverses` (identifier of the offset row) | `reverses_transaction_id` | `reverses_transaction_id` |
| Category, with its tree | `category`, statement `categories[]` (unchanged from version 1) | | |
| Category provenance | `category_source` | same | same |
| Note and dimensions | `note`, `merchant`, `project`, `tags[]` (by name) | `note`, `finance_merchants`/`projects`/`tags` | `note`, `merchants`/`projects`/`tags` |
| Provenance | the destination records its own: `entry_origin` `upload` in the cloud, `import` in a local book | | |

`settlement_allocations[].source` is the identifier of the bank row that evidences the settlement.
`settlement` is present when several rows share one settlement (one payout for several entries). A version 2
upload must send `settlement_parts` with every shared allocation, and the count must match the number of distinct
entries actually inserted. A request without a declared count cannot establish that it includes the entire payout.
If the payout's evidence row declares a target, Rails preserves it independently of row order.

The download sends the same facts: `uuid`, `source_currency`, the lifecycle keys, `settlement_allocations[]` (with
`fee_amount`, `bank_reference`, `source_id`, `source_uuid`, `settlement_uuid`, `settlement_parts`), `settled_into_uuid`, `reverses_uuid`, `note`,
`category_source`, `merchant_id`/`project_id`/`tag_ids`, and `links[]` (the relationships that start at the row:
`{type, to_uuid, amount, status, decided_by}`, `duplicate_of` excluded). Every identifier in the download is looked up
among the person's own rows only.

## 4. Relationships

Statement-level `links[]`: `{type, from, to, amount, status, decided_by}` with `from`/`to` row identifiers and
`type` one of `refund_of`, `transfer`, `card_payment`, `pending_to_posted`. `duplicate_of` does not travel: it is
the destination's own review state, and the destination's duplicate detector decides again.

* A relationship is stored when both ends are in the destination: in this transfer, or already there under the
  same identifier. Otherwise it is **not** attached to anything else. It is counted (`relationships_dropped`) and
  the count is shown to the person.
* A destination that already uses a row's identifier gives the new row a fresh one (`identifiers_reissued`).
  Inside that transfer the sent identifier still names the sent row.
* A local merge is one transaction, so relationships across statements resolve. An upload is one statement per
  request. The app orders statements so that a statement whose settlements name a bank row of another statement
  is sent after it (`inEvidenceOrder`).

## 5. Ownership

Every read and write is scoped to the signed-in person. Identifiers are looked up among that person's rows only.
An identifier that belongs to another person's row is never linked and never reveals anything: the new row gets a
fresh identifier, as for any other collision. Manual entries, recurring entries, accounts, budgets and receipts
are not statements and do not travel in a transfer (they travel in a backup, §8).

## 6. What each destination can store, and what it refuses

### Cloud (`Finance::TransferContract`)

The question in NIGHTLY_REVIEW F5 was whether "settlement facts are recorded only on the website" forbids an
upload with settlements. The rule is specified in multi-currency-ledger.md §5 and it is narrower:
`Finance::Settlements::Recorder` is the only **writer** of settlements, because the cache on the transaction
(`settled_*`, the statuses) must always be rebuildable from confirmed allocations
(`finance:multi_currency:verify`). The contract keeps that rule. An uploaded settled row is inserted as awaiting
settlement, then `Recorder.attach!` (or `attach_many!` for a shared settlement) records each allocation with
`decided_by: "import"`, and the result is compared with what the device stated. The cache is never written by hand.

| Row state | Stored as | Refused when |
|---|---|---|
| posted, not requiring settlement | as stated | |
| pending (unsettled or not) | as stated | |
| cancelled | as stated; not counted (`Transaction.included`) | |
| reversed | as stated; `reverses` set when the offset row resolves | |
| settled, partially settled | recorder settlements; cache must equal the stated one | no account identity (`settlement_needs_account`); no allocations or an evidence row that is not there (`settlement_evidence_missing`); allocations that do not add up, or statuses the recorder cannot produce (`inconsistent_lifecycle`); the recorder's result differs (`settlement_mismatch`) or it refuses (`settlement_refused`, with its code per row) |
| set aside as evidence (`settled_into`) | set aside by the recorder, from the entry's allocation | the entry is there but no allocation names this row (`settlement_evidence_missing`) |
| evidence whose entry did not travel | live row | never (same rule as the device download: the bank row is then the record) |
| unknown status value | | `unknown_lifecycle` |
| unknown currency code | | `unsupported_currency` |
| FX evidence for another denomination | | `inconsistent_fx_evidence` |
| relationship the model refuses (refund above its expense, unbalanced transfer) | | `relationship_refused` |

A refusal is HTTP 422 `{error, rows: [{index, reason}], contract_version}`. A row refused from its stated facts
alone is answered before anything is written, with `error: "unrepresentable"` and every refused row. A refusal found
while storing (the recorder, a relationship, a dimension) names its family in `error` (`settlement_evidence_missing`,
`settlement_mismatch`, `settlement_refused`, `relationship_refused`, `invalid_dimension`) and the first refused row; it
is raised inside the per-user transaction, which is rolled back: no statement, row, account, category or dimension
remains. A message that is not a valid version 2 message (a JSON number for a decimal, a malformed identifier) is
`422 {error: "invalid"}`, as in version 1. A version 2 upload whose every row is already in the cloud answers
`409 all_duplicates` and keeps none of the merchants or projects it named.

Reconciliation status: `reconciled` and `suggested` describe evidence held by the book. They are kept when that
evidence travelled (a settlement, a suggested link). Otherwise the row starts as `unreconciled` and is counted
(`reconciliation_reset`). Claiming `reconciled` without evidence would be false.

After the facts are stored the destination's own automation runs, as for a website import: an uploaded bank row
may settle an entry that was waiting in the cloud. The count is in the answer (`auto_settled`), each such
settlement is audited and can be reversed on the Reconciliation page.

### Local book (`mergeFactsStatements`)

A local book stores every state above. Settlements become `settlements` and `settlement_allocations` rows
(`decided_by` `import`). It refuses a statement for `unknown_lifecycle`, `unsupported_currency`,
`settlement_evidence_missing` and `inconsistent_lifecycle` (`rowProblem`), with the same meaning as the cloud.
A note longer than 500 characters is shortened and a dimension name longer than the column allows is left out.
Both are counted (`dimensionsDropped`). `FinanceStore#mergeData` reports `refused`, `relationshipsDropped`,
`reconciliationReset` and `dimensionsDropped` only when they are not empty or zero, so its answer to a merge without
any of them is the same as before the contract.

## 7. Atomicity and resuming

* Local merge: one SQLite transaction for the categories, statements, rows, settlements, relationships and rules.
  A failure leaves the book exactly as it was.
* Upload: one statement per request, each one database transaction under the per-user lock. A statement is in the
  cloud completely or not at all.
* Resume: a statement the destination already has (same file hash) is skipped. Running an interrupted transfer
  again completes it and changes nothing that had arrived.

## 8. Other ways data moves

| Path | Carries lifecycle and currency | How |
|---|---|---|
| Cloud to local (transfer) | yes | this contract |
| Local to cloud (transfer, "also keep in the cloud") | yes | this contract |
| Local to local (transfer) | yes | this contract |
| Automatic website download (`syncFromWeb`) | yes | lifecycle and allocations since 2026-12; unknown status refused (PWA-201). Owned by the sync contract (`sync-contract.md`) |
| Backup, restore, opening a snapshot | yes | whole tables are copied, including the lifecycle columns, `settlements`, `settlement_allocations`, `fx_transaction_evidence` and `transaction_links` (`backup.ts`, `dataManifest.ts`) |
| Database migration (SQLite and PostgreSQL) | yes | 0017 and `20261202150000` are additive with defaults that keep every existing row posted |
| Statement duplication | not possible | one statement per file hash in a book; re-importing the same file is refused as a duplicate |
| Another device | yes | by backup file, by transfer through the cloud, or by website download |
| Admin official-account transfer (`OfficialAccountSync`) | see [ACCOUNT_DATA_SYNC.md](../infrastructure/ACCOUNT_DATA_SYNC.md) | repaired in the same workstream (PWA-023 / OD-A2) |

## 9. Limits

* A shared settlement whose rows are in different statements cannot be uploaded (`settlement_evidence_missing`).
  The client refuses the affected statements before upload. A local merge can carry the shared settlement
  across statements. Automatic website sync preserves the downloaded settlement identity, allocation count,
  fee, bank reference, and the evidence row's ID so the export can resolve that row's local UUID.
* A transfer link between two currencies needs `fx_details` in the cloud. Local books do not hold them in a
  portable form, so such a link is refused by the cloud (`relationship_refused`) rather than stored unbalanced.
* The cloud download does not send a statement's account identity, so a statement transferred from the cloud into
  a local book is filed under "no account", as before.
* Version 1 apps keep losing lifecycle on upload until they are updated (§2).

## 10. Tests

* `clients/universal/test/financialTransfer.test.ts`: every direction, round trips with generated books (local →
  cloud → local, cloud → local → cloud) compared with `financialSummary` (per currency and lifecycle state: row
  count, sum, posting amount, relationships), refusals, version negotiation, interrupted merge and upload. The
  cloud there is a model in the test file (mocked).
* `test/integration/client_api_transfer_contract_test.rb`: the real server: versions, lifecycle, settlements
  through the recorder, refusals that leave nothing behind, relationships, ownership, round trip through the
  download.
