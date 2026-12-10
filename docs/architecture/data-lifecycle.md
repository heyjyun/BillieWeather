# Data lifecycle: ownership, backup, restore, deletion and retention

Status: in force from 2026-12-10 (Fable campaign WS10), committed together with the Rails manifest and its tests.
One rule is written but not yet in the app: D3 (section 5), see its note. This file is the contract. The two manifests named below
are the machine-readable form of it, and the tests named with each rule fail when code and contract disagree.

## 1. The two manifests

Every place that stores a person's data is classified in exactly one manifest. Nothing is covered "by default".

| Store | Manifest | Enforced by |
| --- | --- | --- |
| Local SQLite book (Mac app, browser preview): every table and every `settings` key | `clients/universal/src/services/dataManifest.ts` (`LOCAL_TABLES`, `SETTING_RULES`) | `clients/universal/test/dataManifest.test.ts` |
| Rails / PostgreSQL: every table in `db/schema.rb` | `config/data_lifecycle.yml` | `test/models/data_lifecycle_manifest_test.rb` |

**Adding a table or a settings key.** The manifest test fails and names it. Decide the fields below, add the entry,
and add the table to the ordered delete list the test names (`financialTables` in `store.ts` on the client;
`Finance::DataDeletion::MODELS` in Rails) when it is deleted with the person's data. Do not add an exception to the
test instead.

### 1.1 Local tables (`LOCAL_TABLES`)

One SQLite file is one book and belongs to one account (`settings.owner_account_id`), so the owner key is the file,
not a column. Per table:

| Field | Values | Meaning |
| --- | --- | --- |
| `class` | `book` / `history` / `staging` | Book data; the undo history of this device's copy; rows of an import in flight |
| `backup` | yes / no + reason | Written to backup files and restored. `BACKUP_TABLES` is the manifest filtered by this, in manifest order (parents first) |
| `deletion` | `financial` / `history` / `by_key` | Emptied by "delete all data" with the financial tables, with the undo history, or key by key (`settings`) |
| `content` | `any` / `user_rows` / `never` + reason | Whether a row makes the database "hold content" (`hasContent`), which stops any other account from claiming the slot. `user_rows`: built-in defaults do not count |

The test does not only compare lists. It drops triggers and constraints in a scratch database, puts one synthetic row
in **every** table the migrations created, and checks what the code does: "delete all data" leaves no row anywhere,
a row in each content table alone makes the database occupied, and a backup holds exactly the `backup` tables. A
table added by a later migration is exercised without any change to the test.

### 1.2 Local settings keys (`SETTING_RULES`)

`settings` is a key-value table that holds book data, device state and queues side by side. That is where
`web_sync_skip` went wrong (nightly review row 38), so keys are classified one by one:

| Class | Travels in a backup or an opened copy | Examples |
| --- | --- | --- |
| `book` | yes | `currency`, `database_name`, `month_start_day`, `loan_repayment:*`, `budget_template:*`, `assistant.state.*` |
| `removal_record` | yes, and survives "delete all data" | `web_sync_skip` |
| `owner` | no: set from the signed-in account, verified on open | `owner_account_id` |
| `device` | no: a copy gets its own | `report_id`, `web_sync_version`, `reports_sync_cursor`, `last_synced_at` |
| `pending_cloud_write` | no: stays on the device that made it | `cloud_loan_allocation:*`, `assistant.pending.*` |
| `cloud_cache` | no: downloaded again | `website_*`, `baie_knowledge`, `tax_snapshot:*`, `assistant.remote.*` |
| `transient` | no | `audit_purge` |

Each rule also says whether the key is `content` and whether it `survivesDelete`. A key the manifest does not know
travels with a backup (losing book data is the worse mistake) and the test refuses it: it scans the client source
for settings keys and prefixes and fails for any without a rule.

### 1.3 Rails tables (`config/data_lifecycle.yml`)

See section 7.

### 1.4 Device storage outside SQLite

Not book data and not in a manifest; listed so the boundary is explicit.

| Store | Holds | Keyed by | Deleted when |
| --- | --- | --- | --- |
| System keychain (`session.rs`, `local_ai`) | Session tokens, developer AI credentials | account | sign-out |
| `localStorage` `billie.databases:*`, `billie.databases.declined:*`, `billie.snapshots.refused.*` | Which slots an account lists, declined or refused | owner key | never (slot numbers only) |
| `localStorage` view preferences (`billie.theme`, `billie.sidebar*`, `billie.*.view`, `billie.overview.*`, `billie.modules.*`, `billie.reports.preferences:<book>`) | Layout and view choices | device, owner or book | never (no financial values) |
| `localStorage` `billie.accounts.learned.v1:<tenant>` | Sentence shapes the Accounts assistant learned (names replaced by placeholders) | tenant | never. Not cleared by "delete all data": see open items |
| `sessionStorage` | Preview tokens, insights shown once | tab | tab close |
| `<slot>.db.pre-v<N>-<time>.bak` (+ `-wal`, `-shm`) | A byte copy of a slot's database before a migration (two newest per slot) | slot | pruned by age; deleted with the database's data (rule D3) |

## 2. Ownership rules

- **O1. One file, one account.** A database is used only by the account recorded in it. Another account's database
  is never listed, opened, reported or deleted (`ownership()` in `databases.ts`).
- **O2. Content protects a slot.** Anything the manifest marks as content (tables and settings, including unsent
  commands) makes a database occupied. Before this change a book holding only personal budget templates, loan plans
  or an unsent assistant change was "empty" and another account could take it.
- **O3. Taking over an empty database wipes it first.** A database of another account that holds no content is free
  to take, but what that account left in it (website mirrors, preferences, sync positions) is deleted before the new
  owner is recorded.
- **O4. A backup names its account.** Format 2 stores `owner`: SHA-256 of `"billieweather-backup-owner\n" +
  owner key`, or null for a book made signed out. `restoreInto` refuses a backup whose owner is not the signed-in
  account or one of its aliases (`BackupError("other_account")`), before anything is written. The digest is under
  the file's checksum. It guards against mistakes; a plain backup file is readable by whoever holds it, which is
  what the optional passphrase is for.
  - A version 1 file names nobody and restores for whoever holds it, as it always did.
  - `allowOtherAccount` exists in the API for a support procedure and is offered by no screen.
- **O5. An opened copy is checked like a database.** A copy that records another account is emptied and refused. A
  copy from before owners were recorded opens only when the slot it was copied from is one of this account's
  databases now.
- **O6. A copy is a new device copy.** A restored backup and an opened copy both keep exactly what travels (section
  1.2) and get a new device identity. Unsent commands are not inherited: a copied pending command would be sent a
  second time, possibly for another book.

Tests: `dataLifecycle.test.ts` ("whose book a backup is", "what makes a database occupied"),
`snapshotOwnership.test.tsx`, `ownerBinding.test.tsx`.

## 3. Backup format

A backup is a JSON document (optionally wrapped in PBKDF2 + AES-GCM): `format`, `version`, `schemaVersion`,
`createdAt`, `book`, `owner` (version 2), `tables`, `manifest` (row counts and two money totals), `checksum`.

| `version` | Written by | Checksum covers |
| --- | --- | --- |
| 1 | builds up to `30cb76d6` | `JSON.stringify(tables)` |
| 2 | builds from `dd903ea9` | `JSON.stringify([tables, owner])` |

Rules for readers, in this order:

1. `version` greater than the build's own, or `schemaVersion` greater than the build's local schema: **"made by a
   newer version"**. Builds from before version 2 already did this, so they explain a version 2 file correctly
   (checked by running the pre-change code against a version 2 file; see WS10.md).
2. Wrong structure, wrong counts, wrong checksum: **"damaged"**.
3. Intact, but with a table or column this build does not have: **"made by a newer version"**. (Version 1 builds said
   "damaged" here: nightly review, "Backups and older builds". That case arises when a table joins the backup without
   a schema migration, as Report Studio's did.)
4. Older `version` or `schemaVersion`: restored. Tables the older build did not have stay empty; a book from before
   the category tree gets the categories it had.

Rules for writers:

- Adding a table, a column or a travelling settings key needs no version change: a migration raises `schemaVersion`,
  and rule 3 covers a table that joins without one.
- Bump `BACKUP_VERSION` only when an older reader could misread the file (a changed meaning, a changed checksum).
  Keep the old version in `READABLE_VERSIONS` and add a fixture.
- Never silently drop a table or a column on restore: row counts and totals would still match while financial
  evidence is lost. Refuse and explain instead.

Fixtures: `clients/universal/test/fixtures/backups/` holds version 1 files written by the last version 1 build
(current schema plain and encrypted, and schema 10). They are never regenerated; a new format adds files.

## 4. Removal rules: what stays removed

- **R1. Removal records are book data.** A record of something the person removed travels with every backup and
  copy, so a restore never brings the removed thing back from the website. Today: `web_sync_skip` (cloud statements
  removed from this book), trashed entries (`transactions.deleted_at`), deleted saved reports
  (`report_definitions.deleted_at`), `tag_rule_suppressions`.
- **R2. Removal records outlive "delete all data"** while the thing they suppress could come back on its own.
  `web_sync_skip` survives (website download stays on). Removing the database itself forgets it.
- **R3. A restore is a point in time.** A backup made before something was removed contains it, and restoring that
  backup (always into a new database, never over the current one) shows it again. That is what a backup is for; it
  is not resurrection. What a restore must never do is download or re-create something that was already removed
  when the backup was made.
- **R4. Permanently deleted rows are not in backups** (purged entries, removed statements): there is no row to copy.
- **R5. A new kind of removal** (a new tombstone column, a new skip list) is classified `removal_record` or lives in
  a `book` table, and gets a line in R1 and a test.

Tests: `dataLifecycle.test.ts` ("removed things stay removed"), `backup.test.ts`, `snapshotOwnership.test.tsx`.

## 5. Deletion rules (device)

- **D1. "Delete all data" is one transaction** over every `financial` table, the undo history and every settings key
  that does not `survivesDelete`, followed by `VACUUM`.
- **D2. What survives:** the owner, the database's name, whether website download is on, and `web_sync_skip` (R2).
  Removing a database that is not the last one keeps only the owner.
- **D3. Automatic copies go with the data.** The pre-migration copies of that slot are deleted first; if they
  cannot be deleted, nothing is deleted. Otherwise "Open as a new database" would bring everything back.
  *Not yet in the app:* written and tested (`snapshot.rs` `snapshot_delete`, `src/services/snapshots.ts`), held
  back until the native command is registered in `src-tauri/src/lib.rs` (see WS10.md).
- **D4. Not deleted on the device:** backup files the person saved elsewhere (theirs to keep or delete), and the
  cloud copy (deleted on the website: section 7).

## 6. Account switching

Signing in as another account opens only that account's databases (O1), takes a free or empty slot under O2 and O3,
and never moves data between accounts. Caches that live in a database are owner-bound and are not content
(`baie_knowledge`, `tax_snapshot:*`); they are wiped under O3 when the slot changes hands.

## 7. Rails / PostgreSQL

`config/data_lifecycle.yml` has one entry per table of `db/schema.rb`: `owner` (`user_id`, another owner column,
`via:<parent table>`, or `none` with a note when the table names a person), `class`, what "Delete my financial
data" (`Finance::DataDeletion`) and "Delete my account" (`AccountDeletion`) do to it, `retention` (a named policy
whose constant and value the test checks in code), `export`, and `files` for tables whose rows own Active Storage
attachments. Field list and vocabulary are at the top of the file.

Two tests keep it true:

- `test/models/data_lifecycle_manifest_test.rb` fails when a table exists without an entry or an entry names a
  table that does not exist, when an entry uses a value outside the vocabulary or keeps data without a
  `keep_reason`, when the tables `Finance::DataDeletion` reaches (its `MODELS`, `RELATED_MODELS`,
  `EXPLICIT_TABLES` and everything `ON DELETE CASCADE` reaches from them) differ from the tables declared
  `data_deletion: delete`, when a retention constant is missing or has another value, and when a model with
  attached files is not declared with its attachment name. **A migration that adds a table must add its line
  here in the same commit**, or the suite fails.
- `test/services/data_lifecycle_deletion_test.rb` writes a synthetic row for two people into every table straight
  from the schema (`test/support/data_lifecycle_seeder.rb`: values from column types, CHECK constraints and
  foreign keys, so a new table is covered without editing the test), runs both deletions for one of them and
  reads every table again: what the manifest says goes is gone, what it says stays is still there, the other
  person's rows are untouched, no column still holds the deleted person's id except operator records that say
  so, files go with the rows that own them, cached figures are cleared, and jobs queued before the deletion do
  nothing afterwards. Tables that cannot hold a row in the product (Bullet Train scaffolds) say so with
  `unseeded:`.

Rules:

- **R1. "Delete my financial data"** removes every `financial`, `derived` and `ai_content` table of the person, the
  receipt and asset files, and cached figures (`finance:insight_suggestion:<id>`, the forecast caches). Forecast
  snapshots are removed first (`RELATED_MODELS`): their assumptions point at entries, and with ON DELETE CASCADE
  from the snapshot the matched-entry pointer (PWA-013) can no longer stop the deletion. Kept, with the reason in
  the manifest: the login and workspace, sessions and tokens, preferences, device registry, credits ledger,
  feedback reports, AI usage metadata (90-day retention).
- **R2. "Delete my account"** removes every row whose owner is the person, then the person. Operator audit
  records may keep a numeric id (`note:` in the manifest); ids are never reused.
- **R3. No resurrection.** After the account is deleted, every credential it held is refused
  (`test/integration/deleted_account_sync_test.rb`), so a device still syncing cannot write rows back.
- **R4. Feedback files go with the report and with the account.** Destroying a report purges its files
  (`before_destroy :erase_attachments!, prepend: true`; without `prepend` the attachment rows went first and the
  bytes stayed). Feedback reports also cascade from `users`, which runs no callback, so `AccountDeletion` destroys
  them through the model before the user row goes.

## 8. Open items

Recorded in `docs/campaigns/fable-deep-architecture/workstreams/WS10.md` ("Remaining risks").
