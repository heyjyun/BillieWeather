# Official account business data transfers

A signed-in operator with an active two-factor grant in each environment opens **Support Admin → Account Data Sync** in the source, selects one of the four official emails and the datasets, downloads the encrypted archive, then uploads it to the destination. The administrator signs in independently to each site. The export, preview, application and rollback all use the current environment's database and release marker. No service opens a connection to the other environment.

The destination displays field-level differences including destination-only deletions. Merge preserves destination-only records. Replace operates only on the selected datasets. A preview expires after 30 minutes and only its author can apply it. New previews are required after any selected destination data changes. Archives expire after 24 hours.

The ledger catalog covers profiles, books, bank accounts, their currency ledgers and payment instruments, currency balances, merchants, projects, tags, categories, rules, budgets, statements, transactions, their tags and links, settlements and settlement allocations, receivables, and receipt metadata and matches. Select all datasets for the complete portable server ledger as listed below; what it does not carry is listed in [Outside the transfer](#outside-the-transfer). References are remapped using account-scoped business keys. Include related datasets when the referenced records do not already exist at the destination. Private receipt attachments block the receipt dataset. Device-only books, transient drafts, local workflow state, AI interactions, private files, account identity and authentication, and historic operational records are outside the portable ledger. So are each viewer's account display preferences and the Business journal (journal entries, journal lines and the chart of accounts), which the destination derives from its own ledger. A referential conflict aborts the entire transaction.

## Lifecycle and settlement facts

A transaction row carries its whole multi-currency lifecycle ([multi-currency-ledger.md](../architecture/multi-currency-ledger.md) §3 and §5): the original amount and currency, the bank posting, settlement and reconciliation statuses, the settled amount, currency and date, the payment instrument, the entry a reversal reverses, and the entry a statement row was retired into as settlement evidence. Pending, cancelled and reversed entries arrive in that state, and a retired statement row stays retired, so a settled purchase is counted once on both sides.

| Dataset | Business key | References |
| --- | --- | --- |
| Currency ledgers | account and currency code | accounts |
| Payment instruments | UUID | accounts |
| Settlements | UUID | accounts, currency ledgers, statements, transactions (the evidence row), settlements (the one it reverses) |
| Settlement allocations | settlement and transaction | settlements, transactions |

Each allocation includes its final-posting flag and the transaction's lifecycle before settlement. The settlement recorder uses both when a bank settlement is reversed.

A currency ledger is matched by account and currency because the destination opens the primary ledger of an account itself. Its UUID, status and origin are then updated to the source's. The link from a currency ledger to the destination's chart of accounts stays local.

The transfer never reinterprets an entry. After the rows are written and before the transaction commits, every entry the transfer touched is checked against the confirmed settlements now at the destination, using a stricter check than `finance:multi_currency:verify`. An entry is settled or partially settled if and only if it has confirmed allocations. Its settled amount, currency and date must match their total, currency and latest settlement date. Entries without confirmed allocations must have no settled amount, currency or date. If the check fails, for example because transactions were selected without settlements and settlement allocations and the destination does not already hold them, the whole apply is refused and nothing is written. A transaction that names a payment instrument, a settlement that names a currency ledger, and every other reference are refused in the same way when the referenced record is neither selected nor present.

Rows are written with bulk statements (`insert_all!`, `update_all`, `delete`), without model callbacks, so the transfer itself posts nothing to the destination's Business journal. After an apply or a rollback that touched accounts, transactions, links, settlements, settlement allocations or receivable payments has committed, the workflow enqueues `Finance::ReconcileBookJob` for the account's default Business book, which posts from the ledger as it now stands and so honours every entry's lifecycle.

## Outside the transfer

`OfficialAccountSync::Catalog` lists, for every transferred table, the columns that stay local (`EXCLUDED_COLUMNS`) and classifies every other `finance_*` table (`EXCLUDED_TABLES`). A test fails when a migration adds a column or a finance table that is in neither list.

- Columns kept local: ids, owners and timestamps; the profile's assistant state; request idempotency keys of payments and receipts; an account's institution and account category assignment; a currency ledger's link to the chart of accounts; and the budget planning fields (name, purpose, method, status, currency, parent, period configuration, scope, rollover, notifications, automation, template). A budget created by a transfer has the default planning method; an existing destination budget keeps its own planning fields.
- Derived at the destination: the Business journal and chart of accounts, period and flow facts, materialization state, report snapshots and signals, insights, forecasts, budget notifications and restatements, prediction snapshots, and exchange rate and market price caches.
- Local state: display, sidebar, module and category preferences, audit and change logs, command executions, assistant messages, capture tokens, bank connections and their events, devices and local database reports, statement drafts, organize and learning runs, category proposals, report exports, feedback, and receivable match candidates.
- Account data not yet portable: account categories and account tags, user institutions, budget periods, allocations, goals, revisions and templates, custom categories, crypto holdings, credit facilities, financing scenarios, fixed assets and their categories, cash flows, liabilities, transactions and valuations, forecast assumptions, loan terms, rate periods and servicing profiles, recurring match members, report definitions, tag rules and their suppressions, and receivable collection events. The destination keeps its own rows of these tables.

## Archive format

An archive states its format number inside the signed, encrypted payload (`OfficialAccountSync::Archive::VERSION`).

| Format | Since | Content |
| --- | --- | --- |
| 1 | first release | Transactions without lifecycle fields. No currency ledgers, payment instruments, settlements or settlement allocations. |
| 2 | unreleased | Transaction lifecycle and settlement data without the allocation final-posting flag and pre-settlement lifecycle. |
| 3 | 2026-12-10 (PWA-023) | The full catalog described above. |

A release reads its own format only. A format 1 archive is refused whatever datasets it contains, with a message that names the format: its transactions would all arrive as posted, live and unsettled. Archives expire after 24 hours, so the remedy is always a new export, and both environments must run the same release before a transfer. Every row must also carry exactly the catalog's field list (the one documented exception is `ocr_text` on receipts). A preview or a rollback backup stored by an older release whose rows lack current fields cannot be applied or rolled back. A backup of datasets whose field lists did not change can still be rolled back.

Raise the format number whenever a field or dataset is added whose absence would change the meaning of a row, and add a line to the table.

## Independent environment keys

Use separately generated RSA keys of at least 3072 bits. Configure the current environment's PEM private key in its secret store as `BILLIE_SYNC_PRIVATE_KEY` and the other environment's PEM public key as `BILLIE_SYNC_PEER_PUBLIC_KEY`. Only the public keys are exchanged. Each archive has a fresh AES-256-GCM data key wrapped for its destination and is signed by its source. Missing keys disable transfer.

Production additionally requires `BILLIE_SYNC_SYNTHETIC_DIGESTS`, a comma-separated allowlist of exact synthetic dataset SHA-256 fingerprints. Under independent review, generate the fingerprint **from the known synthetic fixture in Development**, using `OfficialAccountSync::Archive.digest([email, OfficialAccountSync::Dataset.new(user).snapshot(groups)])`. A digest derived from live Production or supplied by a transfer request is unsuitable as evidence of synthetic provenance. Reviewers must verify every source fixture field, including free text. The Production export recomputes the fingerprint over the official email and entire selected portable dataset before producing any archive. Changing any field requires separate review. An empty allowlist disables Production exports.

## Audit and recovery

The destination encrypts a backup of every selected dataset under its own environment's Rails secret before modifying records, in the transaction that records the transfer. The activity list records timestamps, operator IDs, direction, account, mode, per-dataset counts and status. Data values and backups stay encrypted at rest in the transfer history. Standard database backups and the corresponding Rails secret must be retained together for disaster recovery. A currently authorized destination administrator can roll back once, provided the selected destination records still match the applied snapshot. Concurrent updates and stale backups are rejected. Rollback is also refused when it would remove a currency ledger that the Business journal already references. The entire attempted rollback is reverted and the posted audit history stays intact. This limitation still blocks operational use of official-account transfers.
