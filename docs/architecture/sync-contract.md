# Sync contract: website, Universal Client and SQLite

Status: in force from the Fable deep architecture campaign, workstream 03 (2026-12-10). This is the one
description of how data moves between the Rails website and a device book (`clients/universal`, SQLite).
Code that disagrees with it is a defect. Related: `multi-currency-ledger.md` (lifecycle facts),
`category-hierarchy.md` (categories and dimensions), `editing-history.md` (undo), `sync-contract.md` §9
(what a change feed would replace).

## 1. Shape of the system

- **Download (website → device)** is the only bulk replication. `syncFromWeb` (`src/services/webSync.ts`)
  compares the server fingerprint (`GET /api/client/v1/finance`, `version`) with the one stored in the book
  (`settings.web_sync_version`). When they differ it downloads the whole ledger (keyset pages of 2,000 rows)
  and merges it: `applyWebDownload` (`src/services/webSyncApply.ts`), then `applyWebDimensions`, then
  `applyWebTransactionDimensions`, then `markWebChecked`.
- **Upload (device → website)** is never automatic replication. It is a set of explicit commands, each with
  its own idempotency rule (§7), and the statement transfer, which workstream 05 owns
  (`transfer.ts`, `cloudUpload.ts`, `FinanceController#create_statement`).
- A device edit of a website copy (category, kind, tags, notes, links) stays on the device. The website is
  not a backup of device edits. This is by design and unchanged.

Terms: a **website copy** is a `transactions` row with `remote_id IS NOT NULL`. A **device entry** has
`remote_id IS NULL`. **Device work** on a copy is anything the person did to it on this device.

## 2. Ownership of a website copy

| Data | Owner | Rule on download |
| --- | --- | --- |
| `amount_cents`, `booked_on`, `statement_id`, `original_description` at insert, lifecycle columns (0017), FX evidence, `settled_into_id` | website | always written |
| `description` | website, unless the person locked it (`user_locked_fields` contains `description` and `locally_modified = 1`) | written unless locked |
| `category`, `tax_review`, `excluded`, `kind` | overlay: website until the person changes the copy (`locally_modified = 1`), then device | written only while `locally_modified = 0` |
| `merchant_id`, `project_id`, tag assignments | overlay, same flag | written only while `locally_modified = 0` |
| `note`, `transaction_links` (refund, transfer, card payment, duplicate), recurring matches, `deleted_at` (device trash) | device only | never written; see §3 for repairs |

The overlay flag is per row, not per field: once the person changes anything on a copy, the website's later
category, kind, exclusion, merchant, project and tags for that row no longer arrive. Amount, date, text and
lifecycle still do. A per-field overlay would need a column per field or a wider use of `user_locked_fields`;
it is not done (see §10).

**The rule is evaluated by SQLite inside the write**, never from the values read while planning. The
statements carry `CASE WHEN transactions.locally_modified = 1 THEN <stored> ELSE <website> END`, and the
assignment pass carries `AND locally_modified = 0`. An edit committed between the download's read and its
write is therefore kept (PWA-192). Planning from the earlier read only decides which rows get a statement.

## 3. Conflicts, per entity

| Situation | Winner | What the person sees |
| --- | --- | --- |
| Website changes amount, date, text or lifecycle of a copy the person edited | website for those facts; the overlay stays | nothing: both are applied |
| Website changes category or kind of a copy the person edited | device | nothing (the device value stays) |
| Website changes an expense or a refund so that a device refund link no longer holds (kind no longer expense/refund, or refunds exceed the expense) | website facts are applied; the link is removed; the refund stays a refund without a target | event `refund_link_removed` |
| Website deletes a copy without device work | website: the copy, its tags and links are deleted | nothing |
| Website deletes a copy that carries device work (`locally_modified`, a note, any link, a recurring match, or it is already in the device trash) | both: the row leaves the ledger, but as a device entry in the trash (`remote_id` cleared, moved to the hidden manual statement), restorable | event `kept_in_trash` |
| Website deletes one leg of a transfer or card-payment pair made on the device | the pair is dissolved: link removed, both legs become income/expense by sign and leave the Transfers category; the deleted leg goes to the trash | events `transfer_unpaired`, `kept_in_trash` |
| Website deletes both legs of a device pair | the pair stays a pair, in the trash | `kept_in_trash` |
| Website sends a row with a status this build does not know | nobody: the stored copy is untouched, nothing is added | current issue `row_refused`; retried at every sync |
| Website sends a value this database cannot store, or SQLite refuses the row | nobody for that row; all other rows are applied | current issue `row_invalid` / `row_not_applied`; retried at every sync |
| Merchant, project or tag: same website id | website (name, note, archived) | nothing |
| Device row never linked, same name (any letter case) as a website row | adopted once: the device row gets the website id | nothing |
| Website renames to a name another device row holds | not applied; the row stays linked by id | current issue `dimension_name_conflict` |
| Website deletes a merchant, project or tag nothing on the device uses | website: deleted | nothing |
| Website deletes one that device work uses (a device entry, an edited copy, a budget, an account, a device tag rule) | device: the row stays as a device row; only untouched copies lose the assignment; **budgets are never deleted by a download** | event `dimension_kept` |
| Website deletes a dimension and creates another with the same name | the device row is linked to the new website row | nothing |
| Two website rows whose names differ only by letter case | cannot occur: Rails enforces case-insensitive uniqueness per user; if it did, the second is a `dimension_name_conflict` | |

Why the refund link is removed rather than the website fact refused: freezing website amounts on linked rows
would stop settlement and amount corrections from arriving, and the frozen row would disagree with the bank.
Why the trash rather than keeping the row live: the website removed the money from the ledger (a duplicate
statement, a deleted account); keeping it live would overstate spending on the device. The trash keeps the
person's work recoverable, and a restored row is an ordinary device entry that no later download touches.

### How the refund rules survive a download (PWA-191)

Triggers `transactions_refund_expense_guard` and `transactions_refund_update_guard` (migrations 0008/0009)
test every UPDATE against the rows as they are at that instant. A download that changes an expense and its
refund together is valid at the end and invalid half-way; one that lowers an expense below its refunds is
invalid at the end. Either used to abort the whole download, and every later one. `refundLinkSuspension`
(`webSyncApply.ts`) parks every confirmed refund link that touches a website copy as `suggested` for the
duration of the transaction (the triggers only consider `confirmed` links), writes the website's values,
then checks each parked link once against the final values: links that no longer hold are deleted with a
notice, the others are confirmed again. Nothing outside the transaction can see the parked state. A refund in the device trash counts at its amount in that check: restoring it is refused when its link no
longer fits, so such a link is removed with a notice rather than kept. It runs
only when the download updates at least one existing copy.

### Known gap: a website trash-then-restore of an edited copy

When the website moves a copy to its trash, the copy is absent from the download, so a copy with device work goes
to the device trash as a device entry (`remote_id` cleared). If the website later restores the row, it arrives
as a new website copy: the device then holds the edited row in its trash and an unedited live copy. Nothing is
lost (the edit is in the trash) and nothing is double-counted while the trashed row stays there, but restoring
it would count the money twice, and the edit does not follow the row back. Re-attaching needs the device to
remember the website id it cleared (a column or a map) and a rule for which side wins when the row returns, or
explicit website tombstones (§9). Reserved for the Fable session: it is a multi-device conflict-semantics choice
with several plausible long-lived answers (WS03 pre-Fable triage).

## 4. Atomicity and failure containment

- One download's data merge is **one SQLite transaction** (`execute_all`, `BEGIN IMMEDIATE`): categories,
  statements, rows, removals, relation repairs, rules and the notes of what it did. A crash leaves the book
  exactly as it was. The dimension merge and the assignment pass are two further transactions; each is
  idempotent and keyed by website ids, so a crash between them is repaired by the next run.
- **No single row can abort a download.** Rows are checked before planning (`webRowProblem`); the row
  statements use `INSERT OR IGNORE` / `UPDATE OR IGNORE`, and `verification()` compares what was expected
  with what is stored, inside the same transaction. Trigger aborts are avoided by §3's suspension. A row that
  was not applied is listed with its website id and reason.
- **The server version is recorded only when every website row was applied** (and every website merchant, project
  and tag name: a `dimension_name_conflict` is retried the same way). Otherwise
  `markWebChecked(..., { forgetVersion: true })` drops it, so the next automatic sync downloads again instead
  of answering "up to date". The device never claims a version it does not hold.
- **Visibility.** `settings.web_sync_report` (JSON, read with `readReport`) holds `current`: what the latest
  download could not apply (replaced by each download, at most 200 listed, `currentTotal` exact), and
  `events`: one-time changes a download made to device work, kept until dismissed (`dismissEvents`, newest
  200). The notes are written by the download's own transaction (`settings.web_sync_pending_notes`) and
  folded into the report afterwards, also after a crash. Both keys are device state: not backed up, removed
  by "delete all data" (`dataManifest.ts`).

## 5. Bounded batching

The native batch command refuses more than 100,000 statements (`transaction.rs` `MAX_STATEMENTS`) and SQLite
refuses more than 32,766 bound values per statement. The merge therefore never emits a statement per row:

| Work | Statements |
| --- | --- |
| new rows | 1 per 100 rows (1,300 values) |
| changed rows | 2 per 200 rows (1,801 values) |
| removed rows | 1 per 5,000 ids (one JSON value) plus 14 set-based statements in total |
| tag/merchant/project assignments | 1 per 500 rows, 2 per 2,000 retagged rows; 2 reads in total |
| rules | 1 per 200 |

`test/webSyncScale.test.ts` applies 100,000 new rows, then 160,000 changes, then 100,000 removals under the
native limits and asserts the largest batch.

## 6. Constraints that must match

A value valid on one side must be storable on the other. `test/schemaConstraintParity.test.ts` reads
`db/schema.rb`, the Rails models and the effective SQLite schema and fails when a listed pair drifts
(lengths, enum sets, nullability). Tag names are 60 characters on both sides since SQLite migration 0038
(`tags` rebuilt; ids, references, indexes and history triggers kept). A website value the device still cannot
store is never truncated or coerced: the row is reported (§4).

## 7. Uploads: idempotency, conflicts, quarantine

| Path | Idempotency key | Conflict rule | Quarantine |
| --- | --- | --- | --- |
| Loan allocation (`loanAllocationQueue.ts`, outbox in `settings`) | `client_key` (UUID) bound by the server to the whole intent; a replay answers `replayed: true`; same key with a different split is 409 | first writer wins; a second device's command becomes `conflict` (discard only) | 401/408/425/429/offline stop the run and count no attempt. 5xx or an unreadable reply counts one, backs off 30 s doubling to 15 min, and does not block other commands. After 5 attempts the command is `held`: skipped, visible, re-sendable with the same key, or discardable |
| Shared account classification (`accountClassificationCache.ts`, one pending change per kind) | create: `uuid`; other changes: revision | on a 4xx (except 401/408/425/429) the client re-reads the list; if it already shows the intent the change is done (a lost reply), otherwise it is a `conflict` with its reason until discarded | 5xx/network: stays pending |
| Settlement review, recurring matches, tag rules | none (online only); revision-checked | stale revision → 409, never a duplicate; the client re-reads the page after a failed command | not queued |
| Module preferences | `mutation_id` + `device_id`, per-item revisions | server merges per item | n/a |
| Cloud database rename/delete | naturally idempotent | last writer wins | n/a |
| Statement transfer | file `sha256` (workstream 05) | see WS05 | see WS05 |

Rules every upload path follows: a retry after a lost reply must end in the same state as one delivery and
must not be shown as a conflict; a permanently failing item is set aside with a visible reason and never
blocks other items or disappears silently; authentication, rate-limit and offline failures are not attempts.
Known gap: creating a tag rule has no key, so a retry after a lost reply is refused as `duplicate_rule` (no
duplicate is created, an error is shown).

## 8. Durable progress

- Position: `settings.web_sync_version` is the fingerprint of the last download that applied every row.
  `web_sync_checked_at` is the last check. A download interrupted at any point leaves the previous version in
  place, so the next sync starts again; because every phase is idempotent this is correct, but it downloads
  the pages again.
- Outboxes are rows of the book itself, written in the same transaction as the local change they describe,
  so a queued command survives a kill and is replayed with its key.
- **Not yet built: resuming an interrupted download.** Design: a device table `web_sync_staging(after_id
  INTEGER PRIMARY KEY, version TEXT NOT NULL, body TEXT NOT NULL, fetched_at TEXT NOT NULL)` holding the raw
  `/transactions` pages. A page is reused only when the server fingerprint at resume time equals the staged
  `version`: the fingerprint identifies the content, so staged pages are then exactly the pages the server
  would send again; any other fingerprint discards the staging. Cleared after a download that applied every
  row. It needs a new SQLite migration (0039 is taken by settlement reversal memory) and an entry in `dataManifest.ts` (device state, not backed up, cleared
  by "delete all data"); see the workstream record for why it was not landed.

## 9. What needs a server change feed (FT-6)

The fingerprint includes an order-independent aggregate of each table's row IDs and update timestamps
along with counts, newest timestamps and tag-assignment pairs. A change stamped by a slower clock still
changes the fingerprint when the edited row's timestamp changes, even if the table's newest timestamp
stays the same (PWA-200). Each tracked table supplies its count, newest timestamp and aggregate together.
Updating to this fingerprint format causes one full download for an existing device.

Two limitations still require a server-side change counter:

1. **Cost.** Any change downloads and re-diffs the whole ledger (PWA-077). A delta needs "everything after
   cursor C", which needs a per-user monotonic sequence written in the same transaction as every finance
   write, including bulk and raw-SQL writers.
2. **Explicit tombstones.** Deletion is inferred from absence in a complete download. That is sound only
   because pagination refuses truncated or looping sequences; a delta cannot infer absence.

Required from the server, in this order: (a) a per-user change sequence plus an epoch that changes when the
writer identity changes (the write-fence epoch), so a cursor from another epoch forces a full download
instead of silently missing changes; (b) tombstones for hard-deleted rows with a retention period, and
"cursor too old → full download"; (c) `GET …/finance/changes?cursor=` returning upserts and tombstones in
sequence order with the next cursor. The device side is ready for it: `applyWebDownload`'s removal step takes
a list of row ids and does not care whether they came from absence or from tombstones, and every rule in §2
to §5 is independent of the transport. The building block exists in code (Task 01 `finance_change_log`,
default off, owner decision D8); enabling it and the standby topology are not this workstream's to decide.

Until then the full download stays, with its fingerprint. Old apps keep working against a server that adds
the feed, because `GET …/finance` and `…/transactions` do not change.

## 10. Rejected alternatives

- **Mark the refunded expense `locally_modified` when a refund is linked.** Freezes the website's category
  and kind for that row for ever, and does not help with the amount, which is always written.
- **Check the refund rules before writing, row by row.** Order-dependent: a valid download fails half-way.
- **Hard-delete every copy the website deleted.** Destroys device work with no way back.
- **Keep deleted copies live as device entries.** Overstates spending for money the website removed.
- **Soft-delete with `remote_id` kept.** A restored row would be removed again by the next download.
- **A flag for name-adopted dimensions.** Use is what matters, not origin: a website-created tag the person
  put on device entries deserves the same protection, and needs no migration.
- **One transaction per row, or bisecting a failed batch.** Loses the all-or-nothing download for the common
  case; `OR IGNORE` plus verification contains a bad row without it.
- **`updated_since` deltas on the existing endpoint.** Misses tag assignments, deletions and skewed clocks.

## 11. Contracts other workstreams must keep

- WS05 (transfer): a statement uploaded from the device comes back in the next download as a website copy
  with the same file hash; `applyWebDownload` skips a statement whose hash a local statement already has
  (`skippedDuplicates`). Do not change `statements.sha256` semantics without changing that rule.
- WS10 (backup, deletion): `web_sync_report` and `web_sync_pending_notes` are device state. A restore must
  drop `web_sync_version` (it already does), so the restored book downloads again. Rows kept in the trash by
  a download are ordinary device entries in the manual statement and travel with a backup.
- WS06 (budgets): a download never deletes or edits `budgets`. A project the website deleted keeps its
  device budget and stays as a device project.
- `FinanceStore#applyWebData` must delegate to `applyWebDownload`; nothing else may write website copies.
