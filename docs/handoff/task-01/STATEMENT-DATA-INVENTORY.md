# BillieWeather Statement Data Inventory

Purpose: facts about how statement, receipt and OCR data exist in BillieWeather today, for a later campaign that
designs a canonical "BillieWeather Financial Statement Format". This document proposes no schema and no
normalization architecture.

Snapshot: `main` at `bb2fd343` (2026-12-08). Read-only research; nothing was executed except `git` and `grep`.
Marking: **VERIFIED** = read in the cited file at the cited line. **ASSUMPTION** = inferred, not read or run.

Related documents (not repeated here): [FINANCIAL-MUTATION-INVENTORY.md](FINANCIAL-MUTATION-INVENTORY.md) (sections 3
statements, 4 OCR, 5 receipts), [DOCUMENT_INTELLIGENCE.md](../../architecture/ocr/DOCUMENT_INTELLIGENCE.md),
[OCR_PROGRAM.md](../../progress/OCR_PROGRAM.md), [OCR_STAGE_H1_REPORT_zh.md](../../progress/OCR_STAGE_H1_REPORT_zh.md),
[docs/handoff/ocr/](../ocr/).

## 0. Headline findings

1. **A canonical schema already exists in code**: "BillieWeather Financial Data Schema v1" (`CanonicalTransaction`,
   `Reconciliation`, `BalanceObservation`, `SourceRef`, `AccountRef`) in
   `packages/finance-core/src/universal/schema.ts:1-173`. It is used by the device apps (CSV/TSV/XLSX/OFX/OCR) only.
   The Rails website does not use it (`packages/finance-core/src/universal/README.md`, last line: "this pipeline is not
   used on the server yet"). VERIFIED. A future format must decide whether it extends, replaces or ignores it.
2. **There are three independent CSV statement parsers**, plus two PDF text extractors and one OCR table path:
   Rails `Finance::StatementImporter`; TS `packages/finance-core/src/importer.ts` (Rails parity, `parseStatement`);
   TS `universal/pipeline.ts` (`createDraft`). VERIFIED (sections 2, 5).
3. **The original statement file is never stored** (Rails or device). Only extracted rows, the file SHA-256 and a few
   statement-level fields survive. Receipt files ARE stored. VERIFIED (section 4).
4. **Row-level provenance is rich on the device and almost absent on the server.** The device keeps `source_ref`,
   `source_raw`, `parse_confidence`, `validation_status`, `balance_cents`, `bank_reference`. The cloud upload sends none of
   those, and Rails has no equivalent columns. VERIFIED (sections 1, 8).
5. **Docintel (OCR Stage H1) is not wired into any product flow** (commit `06927d90`; `git grep docintel` over
   `app`, `clients/universal/src` and `packages/finance-core/src/index.ts` on `main` returns nothing). VERIFIED.

## 1. Statement data models

### 1.1 Rails: `finance_statements` (`db/schema.rb:2475-2492`, model `app/models/finance/statement.rb`)

| Column | Type | Meaning / notes |
|---|---|---|
| `user_id` | bigint NOT NULL | owner |
| `filename` | string NOT NULL (<=255 by model) | original file name, basename only. For a reviewed PDF it is the PDF's name, not the generated CSV's (`statement_importer.rb:114-124`) |
| `currency` | string NOT NULL | one of `Profile::CURRENCIES` = USD CAD EUR GBP AUD NZD SGD HKD CNY JPY (`profile.rb:5`); must equal the user's profile currency (`statement_importer.rb:138`) |
| `sha256` | string NOT NULL, unique per user, `^[0-9a-f]{64}$` | SHA-256 of the uploaded bytes (for reviewed PDF: the PDF bytes' hash passed through as `source_sha256`); device uploads send their own (`finance_controller.rb:73-76`) |
| `transaction_count` | integer NOT NULL, >0 | rows inserted after duplicate skipping, not rows in the file (`statement_importer.rb:163`) |
| `closing_balance` | decimal(15,2) NULL | the printed/derived closing balance; see 6 |
| `closing_balance_on` | date NULL | date the closing balance applies to |
| `balance_observed_on` | date NULL | latest date the statement shows evidence for (max row date, or the PDF's confident period end) (`statement_importer.rb:155`, `pdf_statement_extractor.rb:223`) |
| `bank_account_id` | bigint NULL | resolved account; NULL means "unassigned" |
| `created_at`, `updated_at` | datetime | import time |

There is no column for: statement period start/end, opening balance, institution, account last4, source format, page
count, engine, import report, or per-statement warnings. Period start/end are derived at read time from the min/max of the
statement's row dates (`app/services/finance/database_overview.rb:9-55`). VERIFIED.

### 1.2 Rails: `finance_statement_drafts` (`db/schema.rb:2455-2473`, model `statement_draft.rb`)

A 30-minute review buffer for PDF text extraction. Columns: `filename`, `sha256`, `currency`, `rows` jsonb array of
`{"booked_on" ISO date string, "description", "amount" signed decimal string or ""}` (max 500 rows,
`statement_draft.rb:5,40-61`), `warnings` jsonb array of strings (<=1000, each <=500 chars), `expires_at`
(<=31 min ahead on create, `:69-73`), `closing_balance`, `closing_balance_on`, `balance_observed_on`, `bank_account_id`,
`account_identity` jsonb `{bank_name, account_key, account_last4, account_kind, account_name}`
(`pdf_statement_extractor.rb:112`). An empty `amount` means the sign or value was unclear and forces review
(`statement_draft.rb:34-36`). VERIFIED.

### 1.3 Rails: statement-linked columns on `finance_transactions` (`db/schema.rb:2566-2640`)

| Column | Type | Meaning / notes |
|---|---|---|
| `statement_id` | bigint NULL (FK with owner) | the source statement; NULL only for `entry_origin` in manual/recurring/receipt (CHECK `finance_transactions_statement_or_manual`, :2638) |
| `entry_origin` | string NOT NULL default `import` | `import` `manual` `web_copy` `upload` `recurring` `legacy` `receipt` (:2628). `upload` = device-sent statement, `import` = website file |
| `booked_on` | date NOT NULL | the single date kept per row. CSV: the chosen date column (priority list, `statement_importer.rb:32`). No separate posting date column |
| `occurred_at_time` | string(5) NULL | `HH:MM`; not filled by statement import (ASSUMPTION: used by manual/receipt entries) |
| `description` | string(500) NOT NULL | editable display description |
| `original_description` | string(500) NOT NULL, attr_readonly | the bank's text; set once (`transaction.rb:41,215`). The only raw-text field |
| `amount` | decimal(15,2) NOT NULL | signed, negative = money out of the account, in the statement/account currency; abs < 1e13 |
| `kind` | string NOT NULL | economic kind: expense income refund transfer card_payment opening_balance adjustment ignored (:2628-ish CHECK `finance_transactions_kind`); decided by `EntryClassifier`, not by sign alone |
| `category`, `category_source`, `category_confidence`, `category_model` | string / enum / int / string | `category_source` in user rule file auto region ai legacy. `file` = category column from the CSV; `rule` + model `baie-s0` for learned merchant knowledge (`import_plan.rb:46`) |
| `user_locked_fields` | jsonb array | fields a person edited and automation must not overwrite |
| `bank_account_id` | bigint NULL | account (copied from statement at import; `Statement#sync_transaction_account` moves unlocked rows when the statement is reassigned, `statement.rb:20-30`) |
| `bank_posting_status` | pending/posted/cancelled/reversed, default posted | pending rows are excluded from duplicate matching (`duplicate_detector.rb:32`) |
| `original_amount`, `original_currency`, `source_currency`, `settled_*`, `settlement_fx`, `confirmed_fx`, `settlement_status`, `reconciliation_status` | various | multi-currency lifecycle; not populated from statement rows by import (ASSUMPTION; see `docs/architecture/multi-currency-ledger.md`) |
| `superseded_by_id`, `reverses_transaction_id`, `deleted_at` | | receipt supersession, reversal, trash |
| `uuid` | uuid | stable cross-system id |

There is **no import hash, bank reference, running balance, page, line, row number, confidence, or raw-row column** on the
Rails transaction. VERIFIED by reading the full `create_table` (:2566-2615).

### 1.4 Rails: `finance_receipts` (`db/schema.rb:2044-2099`, model `receipt.rb`)

| Column | Type | Meaning |
|---|---|---|
| `source` | camera upload shortcut app email manual | capture channel |
| `status` | needs_review possible_duplicate duplicate pending_bank_match cash matched dismissed | workflow state |
| `client_request_id` | string(100), unique per user | idempotency key |
| `filename`, `content_type`, `byte_size` (<=10 MB), `sha256` (unique per user) | | the stored file's identity |
| `extraction_engine` | string(60) | OCR engine id, `pdf-text`, `device`, `device-text` (`receipt_ingestion.rb:132-143`) |
| `ocr_text` | text | recognized text, truncated to 20,000 chars |
| `extraction` | jsonb object | parser output `{version, fields: {name: {value, confidence, line}}, direction, lineItems, issues, taxIncluded, currenciesSeen}` (`receipt_parser.rb:1-13`, `receipt/parse.ts:48-70`) |
| `issues` | jsonb array | e.g. total_inferred, totals_inconsistent, date_ambiguous |
| `merchant_name`, `purchased_on`, `purchased_at_time`, `total`, `subtotal`, `tax`, `tip`, `discount`, `currency`, `direction`, `payment_method`, `card_last4`, `receipt_number`, `category` | normalized columns | authoritative only for fields in `confirmed_fields` (`receipt.rb:5-8,64-67`). Amounts are non-negative magnitudes (`total >= 0`, CHECK :2088); the sign is `direction` purchase/refund |
| `line_items` | jsonb array | up to 200 items `{description, quantity, unitPrice, amount, confidence, line, quantityCheck}` |
| `confirmed_fields`, `reviewed_at` | jsonb array, datetime | what a person confirmed |
| `bank_account_id`, `transaction_id` (unique), `duplicate_of_id` | FKs | account, recorded ledger entry, duplicate pointer |
| attached file | ActiveStorage `has_one_attached :file, service: :private_database` (`receipt.rb:30`) | the original image/PDF, bytes in PostgreSQL |

`finance_receipt_matches` (`db/schema.rb:2017-2042`): `receipt_id`, `transaction_id`, `status` suggested/confirmed/rejected,
`level` exact/probable/ambiguous/manual, `score` 0-100, `reasons` jsonb, `decided_by` user/auto. VERIFIED.

### 1.5 Rails: related tables

- `finance_bank_accounts` (`db/schema.rb:854`): `identity_key` (SHA-256 of `normalize(bank)|last4|kind`, unique per user),
  `bank_name`, `last4`, `kind` (cash/credit/unknown), `account_type`, `currency`, `opening_balance` decimal(15,2),
  `opening_balance_on`, `balance_pending`, `balance_snapshot`, `balance_source` (default manual statement_import bank_sync
  calculated), `statement_day`. Statement import creates accounts with `balance_pending = true`
  (`bank_account.rb:84-99`). VERIFIED.
- `finance_audit_events` (`db/schema.rb:837`): `actor`, `action`, `subject_type/id`, `batch_id`, `summary`, `changes_data`,
  `undo_data`. VERIFIED.
- `finance_transaction_links`: link_type includes `duplicate_of`, `pending_to_posted`, `refund_of`, `transfer`,
  `card_payment` (`db/schema.rb`, CHECK `finance_links_type`). Duplicate suggestions from import are stored here with
  `status: "suggested", decided_by: "auto"` (`import_plan.rb:81-84`). VERIFIED.

### 1.6 Device (Tauri SQLite, `clients/universal/src-tauri/migrations`)

`statements` (0001 + ALTERs in 0002, 0004, 0005, 0006, 0007; VERIFIED in those files):

| Column | Type | Meaning |
|---|---|---|
| `id`, `filename`, `currency`, `transaction_count` | | as Rails |
| `sha256` TEXT NOT NULL UNIQUE | | statement identity. For a multi-account file each account gets `SHA-256(fileHash + ":" + accountKey)` (`pipeline.ts:733-736`); for a staged commit `staging_key = sha256` |
| `source_sha256` | TEXT | the real file hash (0004:12) |
| `source_format` | TEXT | csv tsv xlsx ofx pdf_text pdf_scanned image (`schema.ts:19`) |
| `import_batch_id` | TEXT | marks a staged atomic commit (0004:11, trigger `statements_commit_staged`) |
| `account_key`, `institution`, `account_last4`, `account_kind` | TEXT | account evidence. `account_key` here is the plaintext `bank|last4|kind` (`schema.ts:167-171`), not Rails' SHA-256 |
| `closing_balance_cents` + `closing_balance_on`; `opening_balance_cents` + `opening_balance_on` | INTEGER cents / ISO TEXT | both balances (0001, 0004:18-19). Rails has no opening balance |
| `import_report` | TEXT JSON | `ImportReport` (`pipeline.ts:633-646`): format, sourceSha256, totalRows, accepted, skippedDuplicates, skippedByUser, rejected[{row,codes}], userConfirmed, edited, reconciliation {differenceMinor, runningBalanceBreaks}, conventions {dateOrder, decimal, currency, amountSign, encoding, delimiter}, templateId |
| `region`, `region_source`, `detected_region`, `region_confidence`, `region_evidence` | TEXT | optional country, user vs detected (0005, 0006) |
| `source` ('local'/'web'), `remote_id` | | copy from the website (0002) |
| `account_id` | FK | link to device `accounts` (0007) |

`transactions` (device): `booked_on`, `description`, `amount_cents` (fixed scale 2, sign = cash flow), `category`, `tax_review`,
`excluded`, plus 0004 columns `posted_on`, `normalized_merchant`, `currency`, `direction` (debit/credit/zero),
`balance_cents`, `bank_reference`, `account_key`, `category_source`, `pending`, `kind_hints` (comma string),
`source_ref` (e.g. `sheet:X page:2 row:14`, built at `pipeline.ts:~690`), `parse_confidence` 0-100 (lowest field
confidence), `validation_status` (legacy / verified / user_confirmed), `source_raw` (JSON of the original cells, truncated
to 4000 chars); 0007 adds `uuid`, `kind`, `account_id`, `original_description`, `entry_origin`, `merchant_id`, `note`,
`user_locked_fields`, `category_confidence`, `category_model`, etc.; 0017 adds the multi-currency columns. VERIFIED
(`0004_universal_import.sql:25-50,52-98`, `0007_ledger.sql:200-220`, `0010_editing_history.sql:292`,
`0017_multi_currency_ledger.sql:97`).

There is **no receipts table** on the device (grep of all migrations for "receipt" matches only the word in unrelated
text); a captured receipt exists only in app memory until the person presses "Send to BillieWeather web"
(`services/receiptUpload.ts:1-8`). VERIFIED.

### 1.7 Client TypeScript types

- `CanonicalTransaction`, `SourceRef`, `AccountRef`, `Reconciliation`, `BalanceObservation`, `Issue`/`IssueCode`
  (`packages/finance-core/src/universal/schema.ts:19-148`) - the canonical pre-storage record. Key fields: `amountMinor`
  (integer, signed, ISO 4217 minor unit), `currencyExponent`, `direction`, `balanceMinor`, `bankReference`, `pending`,
  `kindHints[]`, `confidence` per field (0..1), `issues[]`, `status` valid/needs_review/rejected, `raw`, `source`
  `{format, fileSha256, filename, sheet?, page?, row, box?}`.
- `PlannedRow`, `PlannedStatement`, `ImportReport` (`pipeline.ts:607-662`) - what is written.
- `PdfDraft`, `PdfDraftRow`, `ReviewedPdfRow` (`packages/finance-core/src/pdf.ts:41-62,262`) - text-PDF review.
- `StatementInventoryItem` (`clients/universal/src/services/store.ts:208`), `TransferStatement` (upload payload).
- `ReceiptExtraction` (`packages/finance-core/src/receipt/parse.ts:48`), `ReceiptSendInput` (`receiptUpload.ts:15`).
- `OcrResult`/`OcrPage`/`OcrLine` (`universal/ocr.ts:13-92`), docintel IR (section 3.2).

## 2. Normalization logic today

### 2.1 Rails `Finance::StatementImporter` (`app/services/finance/statement_importer.rb`, 407 lines)

| Topic | Behavior (all VERIFIED) |
|---|---|
| Accepted input | `.csv` and `.xlsx` only (`:103`); <=2 MB (`:30,111`); <=5,000 rows (`:31,261`); a PDF-derived import is a generated CSV with `source_sha256`/`source_filename` (`:114-124`) |
| Encoding | must be valid UTF-8, no NUL; BOM stripped (`:126-131`). No legacy-encoding handling on Rails |
| XLSX | `StatementWorkbook.csv` spawns `node lib/finance/statement-workbook.mjs` (8 s timeout, 128 MB), which requires exactly one visible non-empty sheet, <=5001 rows, <=2 MB CSV; date cells become ISO, error cells abort (`statement_workbook.rb:7-36`, `packages/finance-core/src/universal/statement-workbook.mts`) |
| Headers | lowercased, `_ - /` -> space (`:277`). Aliases (`:38-47`): date (`transaction date`, `date`, `post date`, `posting date`, `posted date`, `booked on`, `booking date` - priority order), description (`description`, `transaction description`, `details`, `memo`, `merchant`, `payee`, `name`), amount, debit/credit (`withdrawal(s)`, `money out`, `deposit(s)`, `money in`), category, currency, type. Two matches for one role -> error `one_column_only` (`:239`) |
| Required | date + description + (amount OR debit+credit); amount together with debit/credit is an error (`:244-250`) |
| Date | only `YYYY-MM-DD` or `M/D/YYYY` (month first); year 1900-2100 (`:344-357`). No DD/MM, no named months, no 2-digit years |
| Amount | `parse_money` (`:385-405`): `(x)` negative, optional `$£€¥` (symbol must be consistent with the profile currency), thousands commas, max 2 decimals, abs < 1e13. No European decimal comma |
| Sign convention | one `amount` column: taken as given (negative = out). With a `type` column: `debit/withdrawal/expense/dr` -> `-abs`, `credit/deposit/income/cr` -> `+abs`, blank -> as given, other -> error (`:307-319`). Debit/credit columns: `credit - debit`, each must be >= 0 and not both non-zero (`:320-327`). **No invert option for card exports that print charges as positive**; the account type is applied afterwards by `EntryClassifier` |
| Currency | one currency per user (profile). A `currency` column must equal it, else the file fails (`:303`). The statement's currency is the profile's; there is no currency detection from the file |
| Closing balance | from a balance column (`BALANCE_HEADERS`, `:36-37`): the cell on the latest-dated row; newest-first vs oldest-first inferred from first/last row dates (`:378-383`). `closing_balance_on` = that row's date. Parsing is lenient (`$`, parentheses, commas, `:365-374`) |
| Account identity | `StatementAccountIdentity.from_csv` over header-named columns (bank, account number, mask, kind, name) (`:273`) |
| Category | a `category` column value looked up via `Category.lookup`, else the `Categorizer` (`:329-333`) |
| Failure mode | any bad row aborts the whole file with a row-numbered message (e.g. `row_invalid_date`); there is no per-row reject list on the server (contrast device `rejected[]`) |

### 2.2 Other Rails import services

- `BatchStatementImport` (`batch_statement_import.rb`): up to 10 files / 10 MB / 25 s per request; sniffs `%PDF-` to choose
  PDF vs CSV/XLSX; a PDF whose draft is `auto_importable?` is imported without review, else returns a draft
  (`:72-96`). Each CSV file is its own transaction (`:59`).
- `ReviewedStatementImport` (`reviewed_statement_import.rb`): runs the batch inside a transaction that is rolled back, returns
  the first 10 rows per file plus an HMAC token (15 min) for a second confirm call (`:35-37`).
- `DraftImport` (`draft_import.rb`): turns the reviewed PDF rows into a 4-column CSV `Date,Description,Amount,Currency`
  and feeds it to `StatementImporter` with the PDF's hash and filename (`:17-27`). So **PDF/OCR rows reach the ledger as
  CSV text**, and the PDF's page/line/warnings are dropped. It also records counts of extracted-vs-reviewed rows to
  `LearningScope` (`:32-62`).
- `ImportPlan` (`import_plan.rb`): per row: re-categorize via `Ai::Router.classification` unless the category came from the
  file; `EntryClassifier.classify` -> `kind`; `DuplicateDetector`; `Transaction.insert_all!` in slices of 500 (bulk, no
  model callbacks) with `original_description`, `kind`, `entry_origin`, `category_source`, `bank_account_id`; then
  `TransactionLink` for review duplicates, `ReceiptReconciler#after_import`, `Settlements::Reconciler#after_import` (`:11-96`).
- `ImportBatch` (`import_batch.rb`): per-person shared context for many statements (Demo Data Studio, ~400 statements).
- `EntryClassifier` (`entry_classifier.rb`): delegates to `Domain.kind_for_categorized` (same rule as TS `kindForCategorized`);
  on a credit-type account money in is refund/repayment, never income (`import_plan.rb:4-5`).
- Follow-up after import (`statement_importer.rb:74-83`): `Categorizer.recategorize_uncategorized!`, `BalanceSync.call`,
  `TagRuleApplier.apply!`.
- Also after commit: `Statement` `after_create_commit` enqueues `StatementPostJob` for the default business book
  (`statement.rb:4-9`).

### 2.3 `Finance::StatementYearResolver` (79 lines)

Decides the year for `MM/DD` dates in PDFs. Uses lines matching period wording (`statement period`, `closing date`,
`through`, `ending`...) and the next line; dates in ISO, `M/D/YYYY`, or `Mon D, YYYY`; takes the **max** labelled date as
`end_date`, confident. Otherwise the latest plausible date in the document (<= today + 45 days, <= 20 years old) or today,
not confident. `year_for(m, d)` walks back up to 4 years and returns the first year whose date is <= end_date + 7 days
(`:42-49`). No start date is retained, and a statement spanning a year boundary relies on the walk-back. VERIFIED. TS twin:
`StatementYearResolver` re-exported in `pdf.ts:15`, and `universal/period.ts` for OCR (section 3).

### 2.4 `Finance::StatementAccountIdentity` (178 lines)

Evidence-only account identity. Banks recognized by a fixed list of 11 aliases (`:17-29`: Chase, Bank of America, Wells
Fargo, Capital One, Citibank, U.S. Bank, PNC, TD Bank, Ally, Discover, American Express); unknown banks accepted only from an
explicit CSV bank/institution column or "Bank: X" line. Only the last four digits are kept (`last_four`, `:139-145`); full
numbers are used in memory to detect conflicts. Kind is `cash`, `credit` or `unknown` by keyword. `account_key` =
`SHA256(normalize(bank)|last4|kind)`, nil unless bank, last4 and a known kind are all present and unambiguous (`:121-123`).
PDF inspection is bounded to the first 100 non-transaction lines for the bank, whole document for account labels
(`:71-92`). VERIFIED.

### 2.5 `TransactionCsv` and `StatementWorkbook`

- `TransactionCsv` (`transaction_csv.rb`): export only, see section 9.
- `StatementWorkbook` (`statement_workbook.rb`): XLSX -> CSV bridge via Node (above).

### 2.6 `MerchantIdentity` (`merchant_identity.rb`, 94 lines)

Port of `packages/finance-core/src/receipt/merchant.ts`; strips processor prefixes (`SQ *`), folds accents, matches an alias
table (`packages/finance-core/schema/merchant-aliases.json`), else key = first 3 non-noise tokens. `similarity(a,b)` 0..1 or
nil when either side has no identity. Used by the receipt reconciler and `ReconciliationReport#duplicate_charges`. **Note:**
statement duplicate detection uses a different function, `Categorizer.merchant_key` (`duplicate_detector.rb:68-72`), so there
are two merchant-normalization notions in the Rails import path. VERIFIED by reading both call sites; `Categorizer.merchant_key`
itself was not read (ASSUMPTION about its exact behavior).

### 2.7 Amount sign conventions, by source (VERIFIED unless noted)

| Source | Representation | Sign meaning |
|---|---|---|
| Rails `finance_transactions.amount` | decimal(15,2) | negative = money out of the account, positive = in; for credit accounts purchases are stored negative |
| Rails CSV `amount` | as printed | taken as given; `type` column overrides sign; no per-file invert |
| Rails CSV debit/credit | two non-negative columns | `credit - debit` |
| Rails PDF row `amount` | signed string `+12.34`/`-12.34` or `""` | parentheses, leading `-`, trailing `-`/`DR` = negative; leading `+`, trailing `CR`/`+` = positive; unsigned or multi-amount -> blank (`pdf_statement_extractor.rb:263-285`) |
| Rails statement `closing_balance` | decimal | for cash accounts the account balance; for card/loan statements the "balance owed" printed positive, while rows are negative (`reconciliation_report.rb:161-162`, `balance_sync.rb:95-96`) |
| Rails PDF closing balance regex | `ending|closing balance` only | `DR` or parentheses/minus = negative; `new balance` is deliberately not read (`pdf_statement_extractor.rb:31-33`) |
| Device `amount_cents` | integer, fixed scale 2 | negative = out (`schema.ts:9-11`); `direction` repeats it; 3-decimal currencies are refused at commit (`pipeline.ts` README) |
| Device universal import | `AmountSign` `as_is`/`invert` convention chosen per file (`mapping.ts:23-25`); issue `sign_convention_unconfirmed` | explicit user-confirmed credit-card inversion |
| Receipt amounts | non-negative decimals + `direction` purchase/refund | magnitude + direction, not signed |
| OFX | `TRNAMT` signed | (ASSUMPTION: bank sign, mapped as-is; `ofx.ts` not read in detail) |
| Docintel `amount` | signed minor units, `sign` discriminator `debit_credit_columns/signed/from_balance/card_positive_is_charge/unproven` (`ir.ts:183`) | explicitly states that a balance chain proves amounts but not the account-holder direction (`DOCUMENT_INTELLIGENCE.md`, "The sign frame is wording") |

### 2.8 Date handling, by source

- Rails CSV: ISO or `M/D/YYYY`; one date per row (`booked_on`); no posting date retained.
- Rails PDF: `YYYY-MM-DD`, `M/D/YYYY` or yearless `M/D` (year via resolver); a second date token on the row is skipped and a
  warning added (`pdf_statement_extractor.rb:187-190`); the row's date is the first date.
- Device universal: per-column day/month order detection, unresolved -> user choice (`dates.ts:75-118`); `transactionDate` and
  `postingDate` both kept; yearless OCR dates via period resolver (`period.ts:83-110`).
- Time of day: Rails receipts store `purchased_at_time` HH:MM; statement rows store none.
- Timezone: dates are plain calendar dates everywhere; "today" for plausibility uses `user.finance_today`
  (`receipt_ingestion.rb:124`). Not otherwise specified (ASSUMPTION).

### 2.9 Currency detection

- Rails statements: none. Currency comes from the profile; symbols and a `currency` column are validated against it.
  `$` is accepted for USD CAD AUD NZD SGD HKD; `¥` for JPY CNY (`statement_importer.rb:392`).
- Rails receipts: symbols (`US$ C$ A$ HK$ NT$ S$ MX$ € £ ₩ ₹ 円 元`) and ISO codes -> `currency`; `currenciesSeen` for
  multiple; `default_currency` option from the profile with `currency_assumed` issue (`receipt_parser.rb:30-36`,
  `receipt/parse.ts:66-70`).
- Device universal: `statementCurrency` (`normalize.ts:111`) from conventions, preamble and column values; rows in another
  currency are rejected, never converted (README); a device keeps one currency.
- Docintel: ISO code, symbol, printed precision, device currency only as a labelled fallback (`analyze.ts`).

## 3. OCR output contracts and how OCR becomes rows

### 3.1 Engine contract (shared by all engines)

`OcrResult` (`packages/finance-core/src/universal/ocr.ts:78-92`): `engine {id, version}`, `languages[]`, `pages[]`
(`page`, `width`, `height`, `rotation` 0/90/180/270, optional `skew`, `orientationUncertain`, `lines[]`
(`text`, pixel `x,y,width,height`, `confidence` 0..1 or null, `words[]`, optional `polygon`, `language`, `block`)),
`errors[]` (code decode_failed recognition_failed too_large cancelled unsupported_format engine_unavailable),
`unsupported[]`, optional `scriptVariants` (zh-Hans/zh-Hant). Contract v2 types live in `packages/finance-core/src/ocr/`
(`contract.ts`, `policy.ts`, `garbled.ts`). Engines: Apple Vision, ML Kit, Tesseract WASM, ONNX PP-OCR
(`clients/universal/src/services/ocr/`, `orchestrator/`, `onnx/`). Engine confidences are documented as uncalibrated
(`DOCUMENT_INTELLIGENCE.md`). VERIFIED.

### 3.2 Docintel (OCR Stage H1) - IR and acceptance rule (NOT wired into product flows)

`packages/finance-core/src/docintel/` (`ir.ts` 237 lines, `analyze.ts`, `layout.ts`, `lexical.ts`, `constraints.ts`,
`statement.ts`, `receipt.ts`, `bridge.ts`). Entry: `analyzeFinancialDocument(ocrResult, options)` -> `FinancialDocument`
(`ir.ts:~212-232`): `docType` (receipt invoice bank_statement card_statement transaction_screenshot unknown) with scored
`docTypeCandidates`; `pages[]` of `VisualRow`s of `Segment`s (text, box, engine, confidence, uncertainPage, de-skewed
centre); `engines`, `languages`; `currency: Field<string>`, `exponent`, `decimal`, `institution: Field<string>`;
`statement: StatementUnderstanding | null` (columns with roles, `header` found/inferred, `opening`/`closing: Field<number>`,
`periodStart/End`, `transactions: TransactionRecord[]`, `sign`, `repeatedHeaders`); `receipt: ReceiptUnderstanding | null`
(merchant, date, dueDate, number, total, subtotal, tax, tip, discount, taxIncluded, lineItems); `constraints[]`
(`code`, `holds`, `tested`, `held`, `differenceMinor`); `issues[]` (`DocIssueCode` list at `ir.ts:~147-153`); `accept: boolean`.

`Field<T>` (`ir.ts:~100-115`): `value`, `status` (proven read repaired ambiguous conflict missing), `alternatives[]`
(value, edit `cost`, `edits`, `consistent`), `evidence[]` (kind + code), `provenance[]` (segment id, page, box, the
recognized text, confidence, engine), `edits[]`, `confidence`. `TransactionRecord`: `id`, `page`, `rows[]`, `date`,
`postingDate`, `description`, `amount` (signed minor units), `balance`, `continuesAcrossPage`, `issues`, `accept`.

Acceptance rule (`DOCUMENT_INTELLIGENCE.md`, "The rule everything follows"): a value is accepted without a person only when
the document proves it: a running balance that adds up through the row, a receipt whose subtotal/tax/tip/discount make the
total, or a payment equal to the total. `repaired` OCR look-alike fixes are accepted only with `acceptRepairs` (off by
default). Confidence never grants acceptance. `document.accept` is true only when nothing needs a person.
Bridge: `statementToSourceTable` (`bridge.ts`) converts a statement to the `SourceTable` the universal pipeline consumes; values
that are not literal readings enter below the review line with the recognized text beside them.

Wiring status: `git grep -n docintel -- packages/finance-core/src/index.ts clients/universal/src app` on `main` returns no
matches; the package index does not export it (`DOCUMENT_INTELLIGENCE.md`, "Using it"). Commit `06927d90` "adds files only,
not exported from the package index and not called by any product flow". VERIFIED. The product OCR path is
`universal/ocr.ts` `layoutToTable` (x-anchored columns, per-cell confidence) -> `normalizeTable` -> `reconcile`.

### 3.3 Stage H2 (read-only look at `/Users/helloworld/Documents/Develop/BillieWeather-ocr-h1`, branch `ocr-stage-h2`)

`git log main..ocr-stage-h2` shows 3 commits (VERIFIED): `d3c6954b` freeze: financial safety layer
`packages/finance-core/src/docintel/safety` (evidence grades not probabilities, balance-chain and date-sequence witnesses,
bounded single-edit repair proposals, fail-closed decisions with `ledgerWriteAuthorized` always false, policy ladder);
`cc28ad2a` original blind result (381 cases: verified 61 units, 0 wrong, coverage 2.8 %; H1's own acceptance on the same
data was 85 wrong of 308); `6828eddc` integration and documents only: `shadowFinancialSafety` report beside the existing
flow, exported from finance-core, a Dev-gated client helper `clients/universal/src/services/ocr/shadowSafety.ts` "that
nothing calls yet", `docs/architecture/ocr/FINANCIAL_SAFETY.md`, `docs/progress/OCR_STAGE_H2_REPORT_zh.md`. Changed files:
38, ~18.5k insertions, almost all under `packages/finance-core/src/docintel/safety`, `test/docintel/{corpus,safety}`,
`tools/ocr-bench/results/`; `packages/finance-core/src/index.ts` +2 lines. So H2 adds a *safety assessment* (a verdict beside
the existing flow), not a new row format, and it is also not wired to any ledger write. The branch is not on `main`
(the owner's authorized worktree for OCR; not touched).

### 3.4 Receipt OCR contracts

- TS `packages/finance-core/src/receipt/` (`parse.ts` `parseReceiptText`, `merchant.ts`, `match.ts`) and Rails
  `ReceiptParser` / `MerchantIdentity` are ports of each other; both replay `fixtures/receipts/*.json`
  (`receipt_parser.rb:1-3`). Output = `ReceiptExtraction` (section 1.4). `ReceiptValidator` does the arithmetic
  (subtotal + tax - discount + tip = total, tax left out when `taxIncluded`) (`receipt.rb:86-100`).
- Rails `Finance::LocalOcr` (`local_ocr.rb`): optional, enabled only with `BILLIE_OCR_ENABLED=1` and
  `BILLIE_LOCAL_OCR_COMMAND` (a macOS Vision CLI); returns `{engine, lines:[{text, confidence}]}` after joining observations
  within half a line height; <=20 s, <=8 MB output; images jpeg/png/heic/heif/webp only. Default **off**.
- `ReceiptIngestion` (`receipt_ingestion.rb`): text priority = device `lines` > device `text` > PDF text layer (first 5
  pages, 8 s, confidence 0.98) > `LocalOcr` > "text_unavailable" with manual entry (`:123-147`).

### 3.5 How OCR output becomes rows

| Document | Where OCR runs | Route to rows |
|---|---|---|
| Statement photo / scanned PDF, device | on device (`ocrEngine.ts`; workflow flag `ocrWorkflowEnabled("scanned_pdf")`, `universalImport.ts:12`) | `createOcrDraft` (`pipeline.ts:104-143`): `parseOcrResult` -> `layoutToTable` -> same `setupTable`/`build` as CSV -> `normalizeTable` (OCR rows are `valid` only when balances prove them, else `ocr_unverified`) -> review -> `commitPlan` -> local SQLite via staged trigger. Optionally uploaded later with `cloudUpload.uploadStatement` (rows only) |
| Statement text PDF, device | `pdfText.ts` text layer | `extractPdfStatement` (`pdf.ts:107`) -> review -> `pdfDraftToStatement` -> `store.importStatement` (`importFile.ts:79-100`) |
| Statement PDF, website | server `pdf-reader` text layer (no OCR) | `PdfStatementExtractor` -> `StatementDraft` -> `DraftImport` -> CSV -> `StatementImporter` |
| Statement scan/photo, website | in the browser (`app/views/finance/shared/_browser_ocr.html.erb`, `browser_document` param) when `LocalOcr.enabled?`; the person reviews the text locally, then submits text | `PdfStatementExtractor#from_browser_text` (max 512 KB) -> same draft path (`statements_controller.rb:14-21`) |
| Receipt, device/Shortcut | on device or Shortcuts "Extract Text from Image" | `POST /api/client/v1/finance/receipts` -> `ReceiptIngestion` (`client_api/v1/receipts_controller.rb`); lines (<=400), optional file (<=8 MB sent), confirmed `fields` |
| Receipt, website | browser OCR or optional `LocalOcr` or typed | `Finance::ReceiptsController` -> `ReceiptIngestion` |

API endpoints touching statements: `POST/GET /api/client/v1/finance/statements`, `DELETE .../statements/:id`,
`GET .../transactions` (`config/routes.rb:329-338`). The statement upload payload carries `filename`, `currency`, `sha256`,
`closing_balance`, `closing_balance_on`, `account {institution,last4,kind}`, `categories[]`, and per-row
`booked_on, description, amount, category, tax_review, excluded, kind, original_description` only (`cloudUpload.ts:18-33`,
`finance_controller.rb:69-118`). Not sent: opening balance, `source_ref`, `source_raw`, `parse_confidence`, `validation_status`,
`bank_reference`, `balance_cents`, `posted_on`, `direction`, `pending`, `kind_hints`, `import_report`. VERIFIED.

## 4. Source document storage

| Item | Stored? | Evidence |
|---|---|---|
| Statement files (CSV/XLSX/PDF/image), Rails | **No.** Parsed in memory; only rows and a SHA-256 persist | `finance/data_deletion.rb:3-4` ("does not store uploaded statement files"); `Statement` has no attachment (`statement.rb`) |
| Statement files, device | No. Files stay in memory until confirm; drafts "live only in memory, never on disk" | `importFile.ts:1-4`, `universalImport.ts:1-5`; only `source_sha256` and `import_report` are written |
| Statement PDF draft rows | Yes, up to 30 min in `finance_statement_drafts` (rows, warnings, balances, account identity). Expired drafts are deleted when the same user starts another PDF review or visits a draft; **no scheduled purge job found** (`grep` of `app/jobs`, `lib/tasks`, `config` for StatementDraft: none) | `pdf_statement_extractor.rb:106-108`, `statements_controller.rb:35`, `statement_drafts_controller.rb:37-39` |
| Browser-OCR text | sent as `browser_document` text, parsed to a draft; text itself not stored (ASSUMPTION: only the derived rows are persisted; the Rails `StatementDraft` has no text column, verified) | `statement_draft.rb`, schema |
| Receipt original file | **Yes**, ActiveStorage service `private_database`: bytes in PostgreSQL (`private_storage_files`), no public URL, `dependent: :purge`; <=10 MB; image/jpeg png heic heif webp and application/pdf; type sniffed from magic bytes (`receipt_ingestion.rb:105-119`) | `receipt.rb:12,30`, `config/storage.yml:21-24` |
| Receipt recognized text | Yes, `ocr_text` (<=20,000 chars) and `extraction.fields.*.line` | `receipt_ingestion.rb:53` |
| Hashes | Statement: SHA-256 of file (unique per user). Receipt: SHA-256 of file (unique per user). Device: `source_sha256` + derived per-account hash. Bank account: SHA-256 identity key | schema; `pipeline.ts:733` |
| Retention / deletion | Statement deleted -> its transactions destroyed (`dependent: :destroy`, `statement.rb:13`); then `BalanceSync`. "Delete my financial data" purges receipt files first (`data_deletion.rb:3-8`). No time-based retention for receipts found (ASSUMPTION: kept until the person deletes) |
| Privacy | Only last 4 digits of account numbers are stored (`statement_account_identity.rb:139-145`, `statement_account_identity.rb:1-3`); device uploads refuse full numbers (`finance_controller.rb:137-143`); docintel issue vars are "numbers and codes only, never document text" (`ir.ts`). Device `source_raw` keeps the original cells (<=4000 chars) locally, which can contain unmasked values the bank printed (ASSUMPTION: no masking applied; `pipeline.ts:~700` just `JSON.stringify(row.raw)`) |

Consequence for a future format: today nothing can re-derive a statement's rows from the original file after import,
except receipts. VERIFIED.

## 5. Transaction extraction pipelines end to end

```
                       RAILS (website, app/services/finance)                      DEVICE (clients/universal + packages/finance-core)
                       -------------------------------------                      --------------------------------------------------
CSV   ----> StatementImporter#parse_rows (UTF-8 only,                 CSV/TSV --> detect.ts (encoding, delimiter) -> mapping.ts (aliases,
            alias headers, ISO or M/D/YYYY, per-file hard-fail)                   templates) -> normalize.ts (per-row issues) -> relations.ts
XLSX  ----> StatementWorkbook (node, 1 visible sheet) -> CSV text                 XLSX --> xlsx.ts (zip/XML limits) -> same table path
OFX/QFX     (not supported on Rails)                                              OFX  --> ofx.ts (1.x SGML, 2.x XML, QFX, multi-account)
PDF text -> PdfStatementExtractor (pdf-reader, <=20 pages,             PDF text --> pdfText.ts -> pdf.ts extractPdfStatement (Rails parity,
            date-prefixed lines only) -> StatementDraft (30 min)                   yearless dates, <=500 rows) -> PdfReview -> pdfDraftToStatement
            -> review UI -> DraftImport -> generated 4-col CSV                 
Image/scan  browser OCR (text) -> from_browser_text -> same draft              Image/scanned PDF --> OCR engine (device) -> OcrResult
OCR         (Rails never recognizes images except optional LocalOcr                -> layoutToTable -> normalizeTable -> reconcile (balances)
            for receipts)                                                          -> createOcrDraft review
                      |                                                                      |
                      v                                                                      v
          StatementImporter (single path)                                       commitPlan (confirm gate) -> staged rows ->
          -> ImportPlan: EntryClassifier + DuplicateDetector +                  trigger statements_commit_staged (atomic) -> SQLite
             categorization -> Statement.create! + Transaction.insert_all!      (statements + transactions + import_report)
          -> TransactionLink (suggested duplicates) -> Receipt/Settlement                       |
             reconcilers -> BalanceSync, TagRuleApplier, StatementPostJob                       v  (only on explicit "send")
                      ^                                                         cloudUpload.uploadStatement -> POST /api/client/v1/finance/statements
                      |                                                         -> ImportPlan (origin "upload", category_source "file") -> Statement
                      +--------------------------------------------------------------------------+
```

Row limits: Rails CSV 5,000, PDF 500 (draft), device import 20,000 (`pipeline.ts:34`), upload `MAX_UPLOAD_ROWS`
(`finance_controller.rb`, constant not read; ASSUMPTION). File limits: Rails 2 MB, device 10 MB (`detect.ts:8`).
VERIFIED unless noted.

Provider/API path: `Finance::Connect::ProviderAdapter` defines `sync_transactions(...) -> {transactions: [Hash], next_cursor,
has_more}` and `sync_balances -> {current_balance, available_balance, currency, as_of}`
(`connect/provider_adapter.rb:92-101`); only `mock_provider.rb` exists. The transaction Hash shape is not specified in the
contract. No provider transactions are ingested into `finance_transactions` by code read here. VERIFIED that no real provider
exists; ASSUMPTION about ingestion because `grep` found no plaid/teller/gocardless implementation.

## 6. Reconciliation of statements

| Mechanism | Where | What it checks |
|---|---|---|
| Statement closing balance capture | `statement_importer.rb:153,378-383`; `pdf_statement_extractor.rb:230-242`; device `commitPlan` (`pipeline.ts:~705`) | Rails keeps one `closing_balance` + date. PDF: only `ending/closing balance` lines; if several different values are found -> nil. Device keeps the closing balance only when it is a printed statement closing or the running balance has no breaks |
| `BalanceSync.summary` | `balance_sync.rb:59-117` | per account, takes the newest-dated statement's closing balance; status per account: `known`, `missing_balance`, `missing_date`, `future_date`, `unknown_kind`, `excluded_credit` (card balances reported separately as owed, `credit_total`). Writes the profile's `current_balance` with `balance_source = "statement"` unless the source is `manual` (`:44-52`); profile total only when all statement currencies equal the profile currency (`:103-104`) |
| Statement vs ledger | `BalanceSync.reconciliation_evidence` (`:121-129`) | for each `known` account, ledger balance as of the statement date (opening balance + live rows, `ledger_balances` `:134-148`) compared with the statement closing balance; mismatches returned |
| Statement continuity | `ReconciliationReport#balance_checks` (`reconciliation_report.rb:139-168`) | for adjacent statements of one account with both closing balances: `previous.closing + rows dated in (previous_date, current_date] = current.closing`; liabilities flip sign of movements; reports `difference`. "Not enough data" otherwise. States "consistent" or the difference, never "fully reconciled" (`:10-12`) |
| Statement's own rows vs its balances | **Rails: no.** There is no opening balance and no check that opening + sum(rows) = closing within one statement. **Device: yes** - `reconcile` (`relations.ts:94-150`) gives `opening`, `closing`, `netMinor`, `differenceMinor`, `runningBalanceBreaks`, `balanceVerified`, and OCR rows depend on it | `schema.ts:125-148` |
| Receipt vs bank | `ReceiptReconciler`, `ReceiptMatch`, `ReconciliationReport#amount_mismatches` etc. | see FINANCIAL-MUTATION-INVENTORY.md section 1.4; verification states verified / auto_matched / amount_mismatch / foreign_currency (`receipt.rb:122-136`) |
| Other discrepancy lists | `ReconciliationReport` | duplicate charges (same account+amount+merchant within 2 days, `:85-100`), missing receipts for tax-review expenses, refunds without purchase, transfers counted as spending, suspect income |
| Account opening balance | `finance_bank_accounts.opening_balance(_on)`, `balance_pending`, `balance_snapshot` | statement import creates accounts with `balance_pending = true`, i.e. the opening balance is unknown until the person captures it (`bank_account.rb:90-92`) |

Gaps (VERIFIED by absence): no statement period start/end columns; no opening balance on the Rails statement; no statement
total debits/credits; no per-statement "row count in the document vs imported" (only `transaction_count` after dedupe).

## 7. Duplicate detection

| Layer | Rule | Evidence |
|---|---|---|
| File | same SHA-256 per user: unique index `index_finance_statements_on_user_id_and_sha256`; a re-upload fills in missing account/closing balance instead of importing (`refresh_missing_details`), else "statement_duplicate" | `schema.rb:2489`; `statement_importer.rb:146-151,209-227` |
| PDF draft | `Statement.exists?(sha256)` before extracting; existing active draft reused | `batch_statement_import.rb:73-79`, `pdf_statement_extractor.rb:67-69` |
| Row, Rails | `DuplicateDetector` (Ruby port of `packages/finance-core/src/ledger/dedupe.ts`; both replay `fixtures/dedupe-cases.json`): account-scoped; `duplicate` = same bank `reference` (**always nil on Rails**, `duplicate_detector.rb:37`, `import_plan.rb:106`) or exact `date + amount + NFKC-lowercased-collapsed description` with occurrence counting (two identical purchases both kept); `review` = a match against a row whose account is unknown, or same merchant (`Categorizer.merchant_key`) written differently on same date and amount. Compared against live non-receipt rows, `settlement_status = not_required`, not pending, not superseded, and on an `original_description` basis | `duplicate_detector.rb:1-90` |
| Row, device | same `detectDuplicates`, with `bankReference` (OFX FITID etc.); a match caused by one side having no account is never automatic; a bank id repeated inside one file is `repeated_bank_reference_in_file` | `relations.ts:36-66` |
| Review links | suggested duplicates inserted as `TransactionLink(duplicate_of, suggested, auto)` | `import_plan.rb:81-84` |
| Cross-statement overlap | duplicates are skipped silently (counted in `plan.skipped`); the statement's `transaction_count` is the kept count; all-duplicates -> error `statement_all_duplicates` | `statement_importer.rb:158-161` |
| Overlap across formats | a PDF and a CSV of the same month dedupe by row content only (`statement_importer.rb:156-157`), but their statement hashes differ, so both statements exist, one with fewer rows |
| Receipt files | unique `(user_id, sha256)` and `(user_id, client_request_id)`; re-photographed copy: `ReceiptMatcher.duplicate` over receipts within +-1 day or same receipt number (limit 200) -> status `duplicate`/`possible_duplicate` + `duplicate_of_id` | `schema.rb:2084,2083`; `receipt_ingestion.rb:186-197` |
| Receipt vs bank row | `ReceiptReconciler#after_import` runs inside the import; exact match -> receipt-origin entry `superseded_by_id` = the bank row (kept, not live); a bank row is never edited or superseded; `finance_receipt_matches` unique one confirmed per transaction; undo restores | `import_plan.rb:85-89`, `receipt_reconciler.rb:15-17,94-106`, `schema.rb:2032`, CHECK `finance_transactions_superseded_receipt_only` (:2639) |
| Settlement | foreign-currency purchases recorded earlier get the bank row attached as settlement instead of a second expense (`Settlements::Reconciler#after_import`) | `import_plan.rb:90-93` |
| Unique indexes on transactions | recurring once per rule/day/account; one reversal per original. **No unique index on any statement-row identity** (no import row hash) | `schema.rb:2597-2600` |

An earlier inventory (FINANCIAL-MUTATION-INVENTORY.md, "Statement Import", Duplicate Detection) says duplicate detection is
"only TypeScript ... called by Rails via JSON schema match". That is not what the code does: the Ruby port
`app/services/finance/duplicate_detector.rb` runs in-process. VERIFIED.

## 8. Financial provenance

What records where a row came from, by layer:

| Facet | Rails | Device |
|---|---|---|
| Source file identity | `statements.filename`, `sha256`, `created_at` | `statements.filename`, `sha256`, `source_sha256`, `source_format`, `imported_at`, `import_batch_id` |
| Row location (page/sheet/row) | **none** | `transactions.source_ref` ("sheet:X page:N row:R") |
| Original row content | `original_description` only | `source_raw` JSON of all cells (<=4000 chars) + `original_description` |
| OCR confidence | none (PDF `warnings` are text in a 30-min draft) | `parse_confidence` 0-100 (lowest field), `validation_status`; `import_report.reconciliation` |
| OCR box / engine | none on statements; receipts store `extraction_engine` and per-field `line` index | `SourceRef.box` exists in the in-memory type but `PlannedRow.sourceRef` is flattened to page/row text, so box is not persisted (VERIFIED `pipeline.ts:~690` builds `sheet/page/row` only); OCR engine kept only in `OcrDraftInfo` (memory) |
| Who/what decided category | `category_source`, `category_confidence`, `category_model`, `user_locked_fields` | `category_source`, `category_confidence`, `category_model` |
| Who decided kind | `kind` (+ `user_locked_fields` 'kind'); no `kind_source` | `kind`, `kind_hints` |
| User edits at import | PDF: counts only (`extraction_confirmed/corrected` in `LearningScope`, `draft_import.rb:54-62`); the edited values simply become the row | `edited_by_user` issue, `import_report.edited`, `userConfirmed`, `validation_status = user_confirmed`; per-row `edits` live in the draft (memory) |
| Which decisions were made (date order, decimal, sign, template) | none | `import_report.conventions`, `templateId` |
| Audit events | **None for statement import**: `ImportPlan`, `StatementImporter`, `DraftImport`, the statement controllers and the client upload do not call `AuditEvent.record!` (grep of `app` for `AuditEvent.record` lists 28 files; none of them is a statement-import file). `ReceiptIngestion` and `ReceiptReconciler` do audit. The earlier inventory's "one audit per statement" is not supported by the code | `audit_events` table exists on device (0007:160) with actor `import`; ASSUMPTION that import writes an event there (not verified) |
| Statement -> row link | `finance_transactions.statement_id` (cascade delete) | `transactions.statement_id` |
| Cloud copy provenance | `entry_origin = "upload"` for device-sent rows; device rows copied down are `web_copy` (device 0007:47) | `entry_origin` import/web_copy; `statements.source` local/web, `remote_id` |
| Statement-level warnings | PDF `warnings[]` shown in review, discarded on import | `import_report` JSON persisted |

Gaps for a canonical format (VERIFIED absences): no persisted OCR box/engine/page per row; no server-side row reference to the
statement line; the server loses device provenance on upload; no `kind_source`; statement import is not audited on the
server; no record of which statement rows were skipped as duplicates (device `import_report.skippedDuplicates` is a count;
Rails only a transient notice).

## 9. Existing import formats and export formats

### 9.1 Import

| Format | Rails website | Device apps |
|---|---|---|
| CSV (UTF-8) | yes; 2 MB, 5,000 rows, headers per 2.1 | yes, via two parsers: `importer.ts` `parseStatement` (Rails parity) and universal `createDraft` (multi-encoding GB18030/Big5/Shift_JIS/EUC-KR/Windows-1252, delimiter detection, multilingual headers, templates) |
| TSV | no | yes (`SourceFormat "tsv"`) |
| XLSX | yes, single visible sheet via Node bridge | yes, `xlsx.ts` (multi-sheet, date styles, zip-bomb/XXE defences) |
| XLS (legacy) | no | detected `xls_legacy`, not parsed (ASSUMPTION: refused; `detect.ts:5`) |
| OFX / QFX | **no** (grep of `app lib` finds no OFX parser) | yes, `ofx.ts` (OFX 1.x SGML, 2.x XML, QFX, multi-account; full account numbers never leave the parser) |
| QIF, CAMT.053, MT940, MT942 | no (grep found none) | no |
| Text PDF | yes, `PdfStatementExtractor`: date-prefixed lines; DD/MM not supported (month first) | yes, `pdf.ts` |
| Scanned PDF / image | browser OCR text only (needs `LocalOcr.enabled?`) | yes, on-device engines, flag-gated |
| Bank-specific PDF layouts | none; only the 11-bank name list for identity (`BANK_ALIASES`) | none; `institutionReaders` is an empty frozen list (`universal/institution.ts:29`); header templates keyed by a fingerprint exist |
| Paste | n/a | `pasteImport.ts` (ASSUMPTION: pasted text into the same pipeline; not read) |
| Provider API | `Connect::ProviderAdapter` contract; only `MockProvider` | none |
| Device -> cloud | `POST /api/client/v1/finance/statements` (rows + closing balance + account), 1 statement/request | `cloudUpload.ts` |
| Receipt capture | upload, browser OCR, iOS Shortcut (capture token `bwc_`), app `POST .../finance/receipts` | `receiptUpload.ts` (manual "send") |

### 9.2 Export

| Export | Where | Fields |
|---|---|---|
| `TransactionCsv` (UTF-8 BOM, formula-escaped with leading `'`) | `transaction_csv.rb:11`; used by report export (`reports_controller.rb:26`) | `Date, Account, Merchant, Description, Category, Amount, Currency, Tax review, Excluded, Counted in totals` |
| Transactions page CSV | `finance/transactions_controller.rb:140-152` | `Date, Description, Amount, Currency, Category, Tax review, Excluded` (no BOM, same escape helper) |
| Excel report | `ExcelReport` (`excel_report.rb`), sheets `overview accounts categories transactions` (`report.rb:9`); money numeric, text typed as string with formula escaping; currency unit table for USD CAD EUR GBP AUD CNY (`excel_report.rb:9`) | report-specific |
| Sample CSV | `statements_controller.rb:95-108` | `Date, Description, Amount, Currency` |
| Device sync read APIs | `GET /api/client/v1/finance/statements` (`id, filename, currency, sha256, transaction_count, closing_balance, closing_balance_on, imported_at, period_start, period_end`), `GET .../transactions` (id, uuid, statement_id, booked_on, description, original_description, amount, category, kind, tax_review, excluded, merchant/project/tag ids, lifecycle/settlement fields) | `finance_controller.rb:173-206` |
| Account-deletion export | none found: `app/services/account_deletion.rb` has no export step (grep for "export/download" returns nothing). Financial data deletion has no download either (ASSUMPTION; `Finance::DataHub` page not read) |

Round-trip finding (VERIFIED by reading, not executed): the `TransactionCsv` export has both a `Merchant` and a `Description`
column; the importer's description aliases include both `description` and `merchant` (`statement_importer.rb:40`), and two
matching columns raise `one_column_only` (`:239`). So the app's own report CSV cannot be imported back into the Rails
importer without editing. Also `Account` collides with the account-number alias list in `StatementAccountIdentity::CSV_HEADERS[:number]`
(`statement_account_identity.rb:9`), which would feed account names into last-four detection (invalid values mark the identity
ambiguous, `:61,68`).

## 10. Inputs for a canonical format (facts only; no schema proposed)

### 10.1 Fields and semantics each source provides or lacks

Legend: P = provides, - = lacks, ~ = partial/derived.

| Field / semantic | Rails CSV/XLSX | Rails PDF | Device CSV/XLSX/OFX | Device text PDF | Device OCR | Docintel (unwired) | Receipt |
|---|---|---|---|---|---|---|---|
| Transaction date | P (1 date) | P (1st date; 2nd skipped) | P | P | P (yearless via period) | P with alternatives | purchased_on |
| Posting date | - | - (2nd date dropped with warning) | P | ~ | P | P | - |
| Time of day | - | - | - (ASSUMPTION) | - | - | - | P (HH:MM) |
| Description raw / normalized | raw only | raw (<=500, truncated with warning) | raw + normalizedMerchant | raw | raw | raw + provenance text | merchant_name |
| Amount (signed) | P decimal(15,2) | P string, blank if unclear | P minor units | P | P | P minor units | magnitude + direction |
| Currency per row | file-level only; validated | file-level | per row/file; foreign rows rejected | file-level | file or page-level | document-level Field | P |
| Running balance per row | read only for closing | - | P (`balanceMinor`) | - | P | P (`balance`) | - |
| Opening balance / date | - | - (skipped as "summary") | P | ~ | P | P | - |
| Closing balance / date | P (1) | P (`ending/closing`) | P | P | P | P | - |
| Statement period start/end | - (derived from rows) | used internally for the year only | ~ | ~ | ~ (`ocrStatementPeriod`) | P | - |
| Bank reference / FITID | - (detector input but nil) | - | P (OFX, ref column) | - | - | `reference` column role | receipt_number |
| Pending flag | - (column exists, not set by import) | - | P | - | - | - | - |
| Account identity | bank, last4, kind via headers; hashed key | same from text | institution, last4, kind, country; plaintext key | PDF identity | same | `institution` Field | bank_account, card_last4 |
| Source location | - | - | sheet/page/row | page/row | page/row (+box in memory) | segment ids, boxes, page | `line` index |
| Per-field confidence | - | - | per field 0..1 | - | per cell | status + confidence + alternatives | per field |
| Review status | - | warnings (text) | valid/needs_review/rejected + issues | same | same | `accept` + issues | needs_review ... |
| Row-level reconciliation proof | - | - | `balanceVerified[]`, `runningBalanceBreaks[]` | - | required for OCR rows | `constraints[]` | `reconciles?` arithmetic |
| Category / kind hints | category column | - | `kindHints`, category, categorySource | - | - | - | category |
| Line items | - | - | - | - | - | receipt only | P (<=200) |

### 10.2 Inconsistencies between sources (VERIFIED unless marked)

1. **Account key**: Rails `identity_key` = SHA-256 hex of `normalize(bank)|last4|kind` (`statement_account_identity.rb:121-123`);
   device `account_key` = plaintext `bank|last4|kind` (`schema.ts:167-171`). The same account therefore has different keys
   on the two sides, and kind vocabularies differ (Rails cash/credit/unknown, device checking/savings/credit_card/loan/unknown;
   bridged by `UPLOAD_ACCOUNT_KINDS`, `finance_controller.rb:121`).
2. **Sign for card exports**: Rails has no invert mode; device has `AmountSign invert`. A card CSV with positive charges
   imports with the wrong sign on Rails and is corrected only by account type/kind classification, not by sign (ASSUMPTION about
   the net effect; the import path read shows no sign flip).
3. **Dates**: Rails accepts only ISO or `M/D/YYYY`; device detects day/month order. A DD/MM file either fails with a row
   error (day > 12, month-first parse raises, `statement_importer.rb:352-356`) or, when both parts are <= 12 (`03/04/2024`),
   is read month-first silently (by reading the code, not executed).
4. **Currency**: Rails one currency per user and per file; device one per device, per-row foreign currency rejected; neither
   converts. Rails column `original_amount/original_currency` exist for later settlement, not filled by statement import.
5. **Balances**: Rails stores only closing; device stores opening and closing and per-row balances; docintel proves chains.
   Rails closing balance for cards is "amount owed" positive while rows are negative (`reconciliation_report.rb:161`);
   device `BalanceObservation.kind` distinguishes statement_closing / statement_opening / running_balance / derived, Rails does not.
6. **Statement identity/hash**: Rails `sha256` = file hash; for PDF-derived imports it is the PDF hash while the data came
   from CSV text; device multi-account files rewrite the hash as `SHA256(fileHash:accountKey)`. The upload sends the device's
   `sha256`, so the same source file can have two different statement hashes across devices and cloud.
7. **Duplicate key vs stored text**: duplicates compare `original_description`, which the device may store differently from
   Rails for the same row (`description` vs `originalDescription`); the Rails upload does fall back to `description` when
   `original_description` is absent (`finance_controller.rb:284-298`, `parse_row`). Bank reference is used on device, never on Rails.
8. **Two CSV exports** with different headers, neither safely re-importable (section 9.2).
9. **Amount precision**: Rails decimal(15,2), device integer cents at fixed scale 2 plus `currencyExponent`; JPY (exponent 0)
   and 3-decimal currencies are stored at scale 2 or refused (`pipeline.ts` README); receipts allow `0..13 digits, scale 2`.
10. **Merchant normalization**: three notions: `Categorizer.merchant_key` (duplicates, Rails), `MerchantIdentity` (receipts,
    reconciliation), device `normalizedMerchant`. Not verified whether the two Rails ones agree (ASSUMPTION they differ).
11. **PDF number handling**: Rails/TS PDF extractors require two decimals and `.` decimal mark (`NUMBER_TOKEN`
    `...\.\d{2}`, `pdf_statement_extractor.rb:29`); universal CSV path detects decimal separator; OCR path adds repairs
    (docintel) which are unwired.
12. **Docintel vs product OCR**: docintel's `Field.status` and `Provenance` have no counterpart in `CanonicalTransaction`
    (`confidence` per field + `issues`); the H1 bridge maps docintel into the universal `SourceTable`, losing alternatives.

### 10.3 Open questions (for the design campaign; not answered here)

1. Is `CanonicalTransaction` / Financial Data Schema v1 the starting point, or is "Statement Format" a different layer (a
   statement as a whole: period, opening/closing, account, totals, provenance) above it? v1 has `Reconciliation` for
   balances but no statement-level record type (`PlannedStatement` is the nearest, `pipeline.ts:649`).
2. Should the original file (or a normalized snapshot of it) be retained, given the current deliberate "not stored" policy
   (`data_deletion.rb:3-4`) and the receipt precedent (private database storage)? What would privacy, size and deletion require?
3. Should the Rails side adopt row-level provenance (page/row/confidence/source_raw) and opening balance and period? Rails
   schema changes need `db/schema.rb` coordination (AGENTS.md rule 5) and additive migrations only.
4. How do key/hash conventions unify (account key hash vs plaintext; statement hash for multi-account files; PDF hash vs CSV
   generated from it)?
5. Which sign convention is canonical for liabilities and for statement balances ("owed" positive vs negative)?
6. How should unproven OCR values be represented (docintel `Field.status`, alternatives) once H2's safety verdict exists?
   H2 has a "ledgerWriteAuthorized always false" policy (section 3.3).
7. Single-currency-per-user (Rails profile, device) vs multi-currency statements: where would a multi-currency statement
   live? (`original_amount`/`settled_*` columns exist only for the lifecycle, not for statements.)
8. Are bank-specific PDF readers wanted (`institutionReaders` is an empty extension point, `institution.ts`) or does the
   format stay template-free (H1 design stance, `DOCUMENT_INTELLIGENCE.md`, "Alternatives considered")?
9. Should statement import produce audit events on the server (currently none) and keep a record of rows skipped as duplicates?
10. How should exports relate to the canonical format so that an export can be re-imported (section 9.2 round-trip)?
11. Is the Rails/TS parser parity discipline (replay fixtures `packages/finance-core/fixtures/*`) the model to follow, given three
    CSV parsers exist today?

## 11. Evidence index (primary files)

Rails: `app/models/finance/{statement,statement_draft,receipt,receipt_match,transaction}.rb`;
`app/services/finance/{statement_importer,batch_statement_import,reviewed_statement_import,draft_import,import_plan,import_batch,statement_year_resolver,statement_account_identity,statement_workbook,transaction_csv,excel_report,entry_classifier,merchant_identity,pdf_statement_extractor,duplicate_detector,balance_sync,reconciliation_report,local_ocr,receipt_ingestion,receipt_parser,receipt_reconciler,data_deletion}.rb`;
`app/services/finance/connect/provider_adapter.rb`; controllers `app/controllers/finance/{statements,statement_drafts,transactions,reports}_controller.rb`,
`app/controllers/client_api/v1/{finance,receipts}_controller.rb`; `config/routes.rb:58-80,288-339`; `config/storage.yml:21-24`; `db/schema.rb` (lines cited).

TypeScript: `packages/finance-core/src/universal/*`, `packages/finance-core/src/{pdf,importer,statementYear}.ts`,
`packages/finance-core/src/ledger/dedupe.ts`, `packages/finance-core/src/receipt/*`, `packages/finance-core/src/docintel/*`,
`packages/finance-core/src/ocr/*`; `clients/universal/src/services/{importFile,universalImport,cloudUpload,receiptUpload,store,ocrEngine}.ts`,
`clients/universal/src/services/ocr/*`; `clients/universal/src-tauri/migrations/0001..0037`.

Not read in detail (ASSUMPTION boundaries): `Categorizer`, `ReceiptMatcher`/`ReceiptReconciler` internals, `ofx.ts` sign mapping,
`normalize.ts` internals, `pasteImport.ts`, `Finance::DataHub`, `Accounting::AutomaticPosting`, the `docintel` solver code.
