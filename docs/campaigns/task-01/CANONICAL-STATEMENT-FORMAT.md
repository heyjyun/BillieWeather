# Canonical BillieWeather Statement Format ("billie-statement/1")

Task 01, workstream G. Author session: `claude-eeacfe1b-stmt`. Date: 2026-12-08. Status: design plus a foundational Rails
component that is **not wired into any flow**. Nothing here changes a table, a migration, an importer, a controller or any
TypeScript file.

Marking: **VERIFIED** = read in the cited file (or executed in the cited test). **ASSUMPTION** = inferred, not read or run.
Inputs: [STATEMENT-DATA-INVENTORY.md](../../handoff/task-01/STATEMENT-DATA-INVENTORY.md) (sections 0, 1, 8, 9, 10),
[FABLE-ESCALATION-QUEUE.md](../../handoff/task-01/FABLE-ESCALATION-QUEUE.md) Q3 and Q10, and the code cited below.

## 1. Decisions in one table

| Question | Decision | Why (short) |
| --- | --- | --- |
| Extend or replace Schema v1? | **Extend.** The envelope wraps v1 `CanonicalTransaction` fields and adds a statement-level record plus the layers v1 collapses | v1 already exists, ships on every device, and has the right rules (exact amounts, never-guess, sign + direction, raw kept). A second schema would be a fourth statement representation (section 3) |
| Amount representation | **Exact decimal string with exactly `exponent` fraction digits** (`"-12.50"`, JPY `"-1500"`, KWD `"-1.234"`), exponent from `Finance::Fx::Registry::UNITS`. Never a JSON number | Section 4 |
| Account identity | **`key` = SHA-256 hex of `normalize(bank)\|last4\|kind` using the Rails recipe, with `key_scheme: "sha256-v1"`**; plaintext keys never appear in a document | Section 5 |
| Statement identity | file SHA-256 of the original bytes (`source.file_sha256`), independent of account/sheet splitting | Section 3.1 |
| Five layers | evidence, extracted, normalized, interpretation, corrections, as separate objects per row. Corrections win and are never overwritten by re-extraction | Section 2 |
| D6 (statement vs ledger after a back-dated correction) | Evidence is never rewritten; drift becomes a reconciliation finding | Section 12 |

## 2. The five layers

A statement row is not one value. Different parts of the system own different layers, and mixing them is how today's
representations lose information (section 6).

| Layer | Row key | Holds | Written by | Can be regenerated? |
| --- | --- | --- | --- | --- |
| 1 Original evidence | `evidence` | pointer into the original document (`source_ref`: sheet/page/row/box), the raw cells (`raw`), recognized text (`text`). The file itself is referenced by `statement.source.file_sha256`; the policy today is **not to store the file** (VERIFIED: `app/services/finance/data_deletion.rb:3-4`; inventory section 4) | OCR/reader | No (the file is gone); it is the only thing the others can be checked against |
| 2 Extracted values | `extracted` | what the reader took from the evidence, before interpretation: date(s), description exactly as printed, amount as signed by the reader, printed balance, bank reference, pending flag, per-field `confidence` 0..1, reader `issues` | OCR campaign (extraction and IR) | Yes, by re-running the reader on the file |
| 3 Normalized record | `normalized` | canonical values: ISO dates, signed exact decimal `amount` (negative = money out), `direction`, `balance`, `merchant`, normalized `description`, `duplicate_key`, `pending` | NLP/normalization + importers | Yes, from layer 2 |
| 4 AI/NLP interpretation | `interpretation` | `category`, `kind`, `kind_hints`, `category_source`, `confidence`, `model {id, version}`, `lexicon_version`. Never changes amounts or dates | NLP campaign | Yes, any time; stamped with the model and lexicon that produced it so a result can be audited or replayed |
| 5 User-confirmed corrections | `corrections` | `{field: {value, by: "user", at}}` for `transaction_date posting_date description merchant amount category kind` | the person | **No.** It is the person's decision (matches `user_locked_fields`, `app/models/finance/transaction.rb:152-156`) |

Precedence for the value that counts (`Row#effective`): correction, else normalized, else extracted (category/kind:
correction, else interpretation). Re-extraction and re-interpretation replace layers 2-4 and leave layer 5 untouched; if a
re-extracted value differs from a corrected one, that is a finding for a person, never an overwrite.

Layers 1 and 2 are why extraction can improve later without touching the ledger; layer 5 is why improving it cannot undo a
person's work.

## 3. Why extend Schema v1

VERIFIED (read in full): `packages/finance-core/src/universal/schema.ts` defines `SCHEMA_VERSION = 1` (`:17`), `SourceRef`
(`:68`), `AccountRef` (`:82`), `CanonicalTransaction` (`:94`), `BalanceObservation`, `Reconciliation` (`:132`),
`accountKey` (`:167`). Its header rules (exact integer minor units, negative = out with an explicit `direction`, original
values never replaced, non-`valid` rows never committed unless a person decided) are exactly the invariants this task needs.

What v1 lacks (VERIFIED by reading it): a statement-level record (it has `Reconciliation` for balances but no period, no
declared row count, no source parser/channel; `PlannedStatement` in `pipeline.ts` is the nearest, in memory); a place for AI
interpretation with model and lexicon version (`category` + `categorySource` only); a place for user corrections that is
separate from the value (`edited_by_user` is an issue code, `validationStatus` a flag); a hashed account key.

Alternatives rejected:

- **Replace v1 / new unrelated schema**: a fourth statement representation next to three CSV parsers (inventory section 0.2)
  and two PDF extractors. It would fork device and server again.
- **Ignore v1 and define only a server table**: the device is where provenance exists (inventory section 8); a server-only
  design cannot carry it.
- **Extend by editing v1 in place with statement fields**: v1 is a row type; adding statement fields would overload it.

So: `billie-statement/1` is a **new envelope** that *contains* v1 information, field-for-field, and every v1 field has a
home (section 6). The TypeScript side then needs only additive, optional changes (section 13).

## 3.1 Envelope: statement level

JSON object `{schema, statement, rows, extensions}`. Unknown keys are rejected at every level except `extensions`.
Types: `string`, `decimal` (exact decimal string, section 4), `date` (ISO `YYYY-MM-DD`), `int`, `object`, `array`.

| Field | Type | Req | Layer | Notes |
| --- | --- | --- | --- | --- |
| `schema` | string | yes | envelope | constant `"billie-statement/1"` |
| `statement.currency` | string | yes | normalized | ISO 4217 code known to `Fx::Registry::UNITS` (`app/services/finance/fx/registry.rb:8`). One currency per document; a multi-currency statement is several documents (inventory question 7) |
| `statement.institution` | object `{name}` | no | extracted | object so a BIC/country can be added later |
| `statement.account` | object | no | normalized | `{key, key_scheme, last4, kind, type}`; section 5 |
| `statement.account.key` | string (64 hex) | no | normalized | present only when bank, last4 and kind are all known and unambiguous (same rule as `statement_account_identity.rb:121-123`) |
| `statement.account.key_scheme` | string | with `key` | | `"sha256-v1"` |
| `statement.account.last4` | string `\d{4}` | no | extracted | never a full number (VERIFIED refused on upload: `finance_controller.rb:137-143`) |
| `statement.account.kind` | `cash\|credit\|unknown` | no | normalized | the Rails identity vocabulary; it is part of the hashed key |
| `statement.account.type` | string | no | normalized | finer type (`checking`, `savings`, `credit_card`, `loan`, ...; Rails `Domain::ACCOUNT_TYPES`, device `AccountKind`) |
| `statement.period.start` / `.end` | date | no | extracted | the period the document covers, as printed. Today stored nowhere on Rails (VERIFIED: `finance_statements` has no period columns, `db/schema.rb:2475-2492` per inventory 1.1) |
| `statement.opening_balance` / `closing_balance` | object `{amount: decimal, on: date, sign_frame}` | no | extracted | `sign_frame`: `account` (default: negative = owed on a card, the same frame as the rows) or `owed_positive` (the printed "balance owed", how Rails stores card statement balances: `reconciliation_report.rb:161-162`, `balance_sync.rb:95-96`, inventory 2.7). Checks convert `owed_positive` by negation |
| `statement.row_order` | `oldest_first\|newest_first` | no | extracted | document order of `rows`; running-balance checks walk chronologically |
| `statement.declared_row_count` | int >= 0 | no | extracted | rows the source itself states/contains before duplicate skipping; lets "rows in the file vs imported" be checked (a gap in Rails today, inventory section 6) |
| `statement.source.file_sha256` | string (64 hex) | yes if `source` | evidence | SHA-256 of the original file bytes. For a multi-account file, the *file* hash, not `SHA256(file:accountKey)` (device `pipeline.ts:733-736`, inventory 1.6, 10.2 item 6) |
| `statement.source.file_name` | string <=255 | no | evidence | basename |
| `statement.source.format` | `csv tsv xlsx ofx pdf_text pdf_scanned image` | no | evidence | v1 `SourceFormat` (`schema.ts:19`) |
| `statement.source.parser` | `{id, version}` | no | extracted | which reader and version produced layer 2 (for re-extraction and bug triage). Neither side records it today |
| `statement.source.channel` | `website_upload device_upload browser_ocr device_ocr api manual` | no | evidence | how it reached us |
| `statement.reconciliation` | `{status, difference, checked_by}` | no | derived | what the *producer* asserted (`unchecked reconciled difference not_checkable`). Consumers recompute (section 9); this is a hint, never trusted |
| `extensions` | object | no | n/a | the only place for fields outside the contract; preserved verbatim by `from_h`/`to_h` |

## 3.2 Envelope: row level (`rows[]`)

Each row is `{evidence, extracted, normalized, interpretation, corrections, extensions}`. `normalized` is required; the
others are optional. Row order is document order.

| Field | Type | Req | Layer | v1 counterpart |
| --- | --- | --- | --- | --- |
| `evidence.source_ref` | object `{sheet, page, row, box}` | no | 1 | `SourceRef` (`schema.ts:68`) minus the file-level fields that moved to `statement.source` |
| `evidence.raw` | object string -> string | no | 1 | `raw` |
| `evidence.text` | string <=4000 | no | 1 | OCR line text / docintel `Provenance.text` |
| `extracted.transaction_date` | date | no | 2 | `transactionDate` as read |
| `extracted.posting_date` | date | no | 2 | `postingDate` |
| `extracted.description` | string <=500 | no | 2 | `originalDescription` (also the Rails `original_description`; duplicate matching is based on it, `duplicate_detector.rb:56-72`) |
| `extracted.amount` | decimal | no | 2 | `amountMinor` as signed by the reader, before account-direction normalization |
| `extracted.currency` | string | no | 2 | per-row currency; must equal the statement currency (a foreign row is a separate document or a finding, as in v1's `foreign_currency_row`) |
| `extracted.balance` | decimal | no | 2 | `balanceMinor` (running balance as printed) |
| `extracted.bank_reference` | string <=100 | no | 2 | `bankReference` (OFX FITID, reference column) |
| `extracted.pending` | bool | no | 2 | `pending` |
| `extracted.confidence` | object field -> number 0..1 | no | 2 | `confidence` (uncalibrated engine values; docintel `Field.confidence`) |
| `extracted.issues` | string[] | no | 2 | `issues[].code` (`IssueCode`) |
| `normalized.transaction_date` | date or null | yes (nullable) | 3 | `transactionDate` |
| `normalized.posting_date` | date | no | 3 | `postingDate` |
| `normalized.description` | string | no | 3 | the editable display description |
| `normalized.merchant` | string | no | 3 | `normalizedMerchant` |
| `normalized.amount` | decimal or null | yes (nullable) | 3 | `amountMinor`/`currencyExponent`. null = unreadable, never guessed |
| `normalized.direction` | `debit credit zero` | no | 3 | `direction`; if present it must agree with the sign (`direction_conflict`) |
| `normalized.balance` | decimal | no | 3 | `balanceMinor` |
| `normalized.pending` | bool | no | 3 | `pending` |
| `normalized.duplicate_key` | string | no | 3 | derived `date\|amount\|description_key`; see below |
| `interpretation.category` | string | no | 4 | `category` |
| `interpretation.kind` | `Domain::TRANSACTION_KINDS` | no | 4 | the Rails `kind` (device `kind`); hints in `kind_hints` |
| `interpretation.kind_hints` | string[] | no | 4 | `kindHints` |
| `interpretation.category_source` | `Domain::CATEGORY_SOURCES` | no | 4 | `categorySource` |
| `interpretation.confidence` | number 0..1 | no | 4 | Rails `category_confidence` is 0-100 (adapter divides by 100) |
| `interpretation.model` | `{id, version?}` | no | 4 | Rails `category_model` (e.g. `baie-s0`); no counterpart in v1 |
| `interpretation.lexicon_version` | string | no | 4 | NLP lexicon (for example `2026.12.10`); no counterpart today |
| `corrections.<field>` | `{value, by: "user", at?}` | no | 5 | v1 `edited_by_user` issue + `validationStatus: user_confirmed` (flags only; the value itself was lost) |
| `extensions` | object | no | n/a | row-level extension point (the adapter puts Rails ids here) |

**Duplicate key.** `"<date>|<amount>|<description_key>"` over the effective date and amount and the *extracted* (bank)
description, `description_key` = NFKC, lower case, collapsed spaces. This is `Finance::DuplicateDetector.description_key`
(`duplicate_detector.rb:16-18`) and `key_for` (`:86`), so a canonical document and the importer agree on what a repeat is.
Equal keys are not errors (two identical coffees exist, `duplicate_import_test.rb`); occurrence counting stays the matcher's job.

**Merchant identity.** Three notions exist today (`Categorizer.merchant_key`, `MerchantIdentity`, device `normalizedMerchant`;
inventory 2.6, 10.2 item 10). The envelope carries one string, `normalized.merchant`, and says nothing about how it is
computed; that is for the NLP owner to unify.

## 4. Amount representation: decimal string, not minor units

v1 uses `amountMinor` (integer) + `currencyExponent`. The envelope uses a decimal string at the currency's exact precision.

Reasons (all VERIFIED unless marked):

1. **0/2/3-decimal currencies.** `Fx::Registry::UNITS` carries JPY 0, USD 2, KWD/BHD 3, CLF 4 (`packages/finance-core/schema/currencies.json`
   read through `registry.rb:8`). `"-1500"`, `"-12.50"` and `"-1.234"` are self-describing; `1500` as a bare integer is a
   hazard when two components disagree on the exponent. Today they do: the device stores every currency at scale 2 and
   refuses 3-decimal ones (inventory 2.7, 10.2 item 9), Rails stores `numeric(15,2)` and cannot hold `1.234`
   (Q5 in the escalation queue). A decimal string exposes that mismatch as a validation error (`amount_scale`) instead of a
   silent 100x error.
2. **Rails is decimal already.** Every Rails money column is `decimal`/`numeric` (`finance_transactions.amount` decimal(15,2),
   `closing_balance`), the importer reads `BigDecimal` and `Fx::Registry.decimal` rejects `Float`. An integer minor-unit
   wire format would force a conversion at every Rails boundary; a string maps to `BigDecimal(string)` exactly.
3. **JSON safety.** Strings avoid IEEE-754 double parsing in any consumer (JavaScript `JSON.parse` of a large integer or of
   `12.30`). Integers <= 2^53 would be safe today (limit 1e13 x 10^3 = 1e16 > 2^53 ~ 9.0e15 for 3-decimal currencies, so not
   even that is guaranteed).
4. **Canonical form is unique.** Exactly `exponent` fraction digits, no `+`, no exponent notation, no `-0`. Equality of
   strings is equality of values within one currency, so hashing and `duplicate_key` are stable.
5. **v1 compatibility is lossless.** `amountMinor = decimal * 10^exponent` and back; `currencyExponent` is implied by
   `statement.currency`. `Finance::StatementDocument.format_amount` and the TS `toStorageCents`-style helpers convert.

Costs, accepted: a string needs parsing before arithmetic (the Rails class does it with `BigDecimal`, exact); devices
need a helper that formats at the *currency's* exponent (today `centsToDecimalString` always uses 2 digits, VERIFIED
`clients/universal/src/services/cloudUpload.ts` uses it for amounts, per inventory 3.5).

Rule: validation rejects JSON numbers (`amount_not_string`), non-canonical text (`amount_invalid`), wrong digit count
(`amount_scale`, which includes `-0.00`), and `|amount| >= 10^13` (`amount_range`, the Rails column limit).
Balances use the same rule. Confidence values are the only non-decimal numbers in the format.

## 5. Account identity: hashed on Rails, plaintext on the device

VERIFIED:

- Rails: `account_key = SHA256([normalize(bank), last4, kind].join("|"))` with
  `normalize(v) = v.strip.downcase.gsub(/[_\-\/]+/, " ").gsub(/\s+/, " ")` and `kind in cash|credit|unknown`
  (`app/services/finance/statement_account_identity.rb:121-123`, `:173-175`); stored as
  `finance_bank_accounts.identity_key` (unique per user, 64 hex; `bank_account.rb:29`). The key is `nil` unless bank, last4
  and a known kind are all present and unambiguous.
- Device: `accountKey = "<bank>|<last4>|<kind>"` plaintext with `normalize = NFKC, trim, lower case, collapse spaces`
  (`schema.ts:167-171`) and `kind in checking|savings|credit_card|loan|unknown`.

So the same account has two different keys **for three reasons**: hashed vs plaintext, a different `normalize` (the Rails one
turns `_ - /` into spaces and does not NFKC-fold; the device one does the reverse), and different kind vocabularies (the Rails
upload maps `checking/savings -> cash`, `credit_card/loan -> credit` in `UPLOAD_ACCOUNT_KINDS`, `finance_controller.rb:121`).

**Canonical form.** `statement.account.key` is the **Rails recipe**, hashed, with `key_scheme: "sha256-v1"`, and the kind
inside the hash is the Rails `cash|credit|unknown` value. Reasons: (1) it is what the database already stores and uses for
`BankAccount.resolve` and duplicate scoping, so adopting it migrates nothing; (2) a hash keeps a join key out of logs,
exports and sync payloads while the human-readable parts (`institution.name`, `last4`, `kind`, `type`) stay in their own
fields; only the last four digits ever exist (full numbers are refused/never kept); (3) the hash is an identifier, not a
secret: with a known bank name and four digits it is guessable, which is acceptable because those three values are
already stored as plain columns beside it.

Consequences for the device (proposal, section 13): compute the key with the Rails `normalize` and `cash/credit` mapping, then
SHA-256. A shared fixture (bank, last4, kind -> expected hex) replayed by both sides (the `dedupe-cases.json` pattern) prevents
drift. `key_scheme` allows a future keyed hash (HMAC with a per-user pepper) without breaking readers: unknown schemes are
rejected today (`account_key_scheme_invalid`), so a reader never mistakes one scheme for another.

## 6. Mapping from every existing representation

Legend: `->` maps to; "lost" = no equivalent field exists in that representation; **UPLOAD-LOST** = present on the device but
not sent / not stored by the server (verified in section 7).

### 6.1 Schema v1 `CanonicalTransaction` (`schema.ts:94`) and `Reconciliation` (`:132`)

| v1 field | Canonical |
| --- | --- |
| `schemaVersion` | envelope `schema` |
| `id` | position in `rows` (+ `evidence.source_ref.row`) |
| `source.format/fileSha256/filename` | `statement.source.format/file_sha256/file_name` |
| `source.sheet/page/row/box` | `rows[].evidence.source_ref` |
| `raw` | `evidence.raw` |
| `account.key/institution/last4/kind/country` | `statement.account.key` (hashed, Rails recipe) / `institution.name` / `last4` / `kind` (Rails vocab) + `type` (device vocab). `country`: not in v1 of the envelope (extension) |
| `transactionDate`, `postingDate` | `extracted.*` and `normalized.*` |
| `originalDescription` | `extracted.description` |
| `normalizedMerchant` | `normalized.merchant` |
| `amountMinor`, `currency`, `currencyExponent` | `normalized.amount` (decimal string) and `statement.currency` |
| `direction` | `normalized.direction` |
| `balanceMinor` | `extracted.balance` / `normalized.balance` |
| `bankReference` | `extracted.bank_reference` |
| `category`, `categorySource` | `interpretation.category/category_source` |
| `pending` | `extracted.pending` / `normalized.pending` |
| `kindHints` | `interpretation.kind_hints` |
| `confidence` | `extracted.confidence` |
| `issues` | `extracted.issues` (codes) |
| `status` (valid/needs_review/rejected) | derived from `issues` + checks; not stored (never trust a stored status) |
| `Reconciliation.opening/closing` | `statement.opening_balance/closing_balance` |
| `Reconciliation.netMinor/differenceMinor/runningBalanceBreaks/balanceVerified` | computed by `checks` (section 9); `statement.reconciliation` only records the producer's claim |

### 6.2 Docintel IR (`packages/finance-core/src/docintel/ir.ts`; unwired, inventory 3.2)

| IR | Canonical |
| --- | --- |
| `FinancialDocument.currency: Field<string>`, `exponent`, `institution: Field<string>` | `statement.currency`, `institution.name`; the `Field` metadata (status, alternatives) is **not** carried (section 13 proposes an optional `extracted.field_status`) |
| `StatementUnderstanding.opening/closing: Field<number>` (signed minor units) | `opening_balance` / `closing_balance` (decimal string) |
| `periodStart/periodEnd` | `statement.period.start/end` |
| `sign` (`debit_credit_columns/signed/from_balance/card_positive_is_charge/unproven`) | not a field; becomes an `extracted.issues` entry (`sign_convention_unconfirmed`) when `unproven`; the *convention chosen* belongs in `statement.source.parser` options (extension) |
| `TransactionRecord.date/postingDate/description/amount/balance` | `extracted.*` (the recognized text and `Provenance` boxes -> `evidence.text`, `evidence.source_ref.box`) |
| `TransactionRecord.page/rows/continuesAcrossPage` | `evidence.source_ref.page/row`; `continuesAcrossPage` extension |
| `TransactionRecord.issues`, `accept` | `extracted.issues`; `accept` is not stored (derived) |
| `constraints[]` | recomputed by `checks`, not stored |
| `sections[]` (several tables in one document) | one document per section (currency/sub-account) |
| `ReceiptUnderstanding` | out of scope (receipts keep `finance_receipts`) |

### 6.3 The three CSV parsers' output

| Parser | Output | Canonical |
| --- | --- | --- |
| Rails `Finance::StatementImporter#parse_row` (`statement_importer.rb:~299-336`) | Hash `{booked_on, description, amount (BigDecimal), category, tax_review, excluded, file_category}` | `booked_on -> normalized.transaction_date`; `description -> extracted.description` (and normalized); `amount -> normalized.amount`; `file_category -> interpretation.category_source "file"`; `tax_review/excluded`: ledger flags, not statement data (extension). Not read: posting date, balance column (only the closing balance of the latest row, `:153`), reference, source row number |
| TS `packages/finance-core/src/importer.ts` `parseStatement` (Rails parity) | same shape as Rails (ASSUMPTION: not re-read in this task; inventory section 0.2) | same as Rails |
| TS `universal/pipeline.ts` `createDraft` -> `PlannedStatement`/`PlannedRow` | v1 `CanonicalTransaction` + `ImportReport` | section 6.1; `ImportReport.conventions/templateId/rejected/skippedDuplicates` -> `statement.source.parser` options + extension; `declared_row_count = totalRows` |

### 6.4 `StatementDraft.rows` jsonb (`app/models/finance/statement_draft.rb`; inventory 1.2)

`{booked_on, description, amount}` (amount `""` = unclear) -> `extracted.transaction_date/description/amount`; `""` ->
`normalized.amount: null` + issue `amount_unreadable`. Draft `warnings[]` -> `extracted.issues` (or a statement-level extension);
`closing_balance/closing_balance_on` -> `closing_balance`; `account_identity {bank_name, account_key, account_last4, account_kind}` ->
`statement.account` (+ `institution.name`). Lifetime 30 minutes; the draft is not evidence storage.

### 6.5 `finance_statements` / `finance_transactions` columns

| Column | Canonical |
| --- | --- |
| `statements.filename`, `sha256`, `currency` | `source.file_name`, `source.file_sha256`, `currency` |
| `statements.closing_balance`, `closing_balance_on` | `closing_balance.amount/on` (+ `sign_frame owed_positive` for credit accounts) |
| `statements.balance_observed_on` | extension (`extensions.rails.balance_observed_on`); not an extracted fact |
| `statements.transaction_count` | extension; it counts rows after duplicate skipping, so it is **not** `declared_row_count` |
| `statements.bank_account_id` | `statement.account` (via the account's `identity_key`, `bank_name`, `last4`, `kind`, `account_type`) |
| `transactions.booked_on` | `normalized.transaction_date` |
| `transactions.original_description` (readonly) | `extracted.description` |
| `transactions.description` | `normalized.description`, or `corrections.description` when `user_locked_fields` includes `description` |
| `transactions.amount` | `normalized.amount` |
| `transactions.kind`, `category`, `category_source`, `category_confidence`, `category_model` | `interpretation.*`; `kind`/`category` in `user_locked_fields` -> `corrections` |
| `transactions.bank_posting_status` | `normalized.pending` (+ extension for cancelled/reversed) |
| `transactions.entry_origin` | `statement.source.channel` (`upload -> device_upload`, `import -> website_upload`) |
| `transactions.user_locked_fields` | which `corrections` exist (only `description category kind` are corrections of statement fields; `excluded merchant project account` are ledger decisions -> `extensions.rails.locked_fields`) |
| `transactions.id/uuid` | `rows[].extensions.rails` |

Not stored on the server, so the adapter cannot produce them (VERIFIED against `db/schema.rb` per inventory 1.3): opening
balance, period, source_ref, raw, bank reference, running balance, posting date, extraction confidence, parser, the
*pre-edit* value of an edited date or amount (`amount`, `booked_on` are not lockable: `Domain::LOCKED_FIELDS` is
`category kind description excluded merchant project account`).

### 6.6 Device upload payload (`clients/universal/src/services/cloudUpload.ts:18-33`; endpoint `finance_controller.rb:69-118`)

Sent: `filename, currency, sha256, closing_balance, closing_balance_on, account{institution,last4,kind}, categories[]`, rows
`{booked_on, description, amount, category, tax_review, excluded, kind, original_description}`. -> `source.file_name`, `currency`,
`source.file_sha256` (the device's, which for multi-account files is the *derived* hash), `closing_balance`, `account`,
rows' `normalized`/`extracted.description`/`interpretation`. Everything else in section 7 is not sent.

## 7. What is lost on device upload today (VERIFIED)

Server read: `create_statement` (`finance_controller.rb:69-118`), `parse_row` (`:284-298`), `upload_closing_balance`
(`:125-134`); client: `cloudUpload.ts:18-33`.

| Device has (inventory 1.6, 8) | Sent? | Stored by Rails? |
| --- | --- | --- |
| `source_ref` (sheet/page/row) | no | no column |
| `source_raw` (original cells) | no | no column |
| `parse_confidence`, `validation_status`, per-field `confidence`, `issues` | no | no column |
| `balance_cents` (running balance) | no | no column |
| `bank_reference` | no | no column; `duplicate_detector.rb`'s `reference` is always `nil` (`import_plan.rb`, `detector_row`: `reference: nil`) |
| `opening_balance_cents/on` | no | no column |
| `posted_on` / posting date, `direction`, `pending`, `kind_hints`, `normalized_merchant` | no | no column (posting status defaults) |
| `import_report` (conventions, template, rejected rows, skipped duplicates, reconciliation) | no | none |
| `source_format`, parser/engine, OCR engine, region | no | none |
| `source_sha256` (real file hash) | no: the derived per-account `sha256` is sent | `sha256` column holds whichever was sent, so the same file can have different hashes on device and server |
| account key (plaintext) | no: `{institution, last4, kind}` only (device kind mapped to cash/credit) | `identity_key` recomputed by Rails |
| amounts beyond 2 decimals | rejected: `amount != amount.round(2)` -> 422 (`:284-290`), closing balance likewise (`:130`) | n/a |
| 50,000 rows max (`MAX_UPLOAD_ROWS`, `:10`) | | |

Additionally lost on the Rails *website* path (VERIFIED, inventory 2.2): PDF/OCR rows become a generated 4-column CSV
(`draft_import.rb:17-27`), so page, line and warnings are dropped, and `ImportPlan` writes no audit event for statement import
(inventory section 8).

## 8. Versioning and forward compatibility

1. `schema` is `billie-statement/<major>`. A reader accepts exactly the majors it knows (`schema_unsupported` otherwise).
2. **Within a major, additions are optional fields only.** A writer must not emit a field a reader of that major does not
   know, unless it is under `extensions`. Because unknown envelope fields are rejected (strict writers), a new optional field
   is introduced as a minor in this document, readers are updated first, and only then do writers emit it.
   (`billie-statement/1` has no minor suffix yet; when the first additive field is needed the constant becomes
   `billie-statement/1.1` and readers accept `1` and `1.1`. This is the one deliberate cost of strictness: it forces the
   "readers first" order, which matches how Rails and device releases already roll out.)
3. Anything removed, retyped, renamed or given different semantics is a new major.
4. `extensions` is free-form, namespaced by owner (`extensions.rails`, `extensions.device`, `extensions.ocr`), preserved
   verbatim by every reader, never interpreted by another owner. Promoting an extension to a field is an additive change.
5. Interpretation (layer 4) carries its own versions (`model.version`, `lexicon_version`), so NLP can change without bumping
   the envelope. Parser version lives in `source.parser`.
6. Producers must not store derived judgments (`status`, `balanceVerified`, constraint results) as facts; `reconciliation`
   is a claim, and consumers recompute.
7. A reader of an old document must keep working forever for evidence: documents are evidence of what was extracted, so they
   are not migrated in place; a newer reader reads older majors it still supports, or the document is re-extracted from
   the file when the file exists.

## 9. Reconciliation checks the format enables

Implemented in `Finance::StatementDocument#checks` and `.continuity` (exact `BigDecimal`/decimal-string arithmetic, never Float; never
raises; structured findings `{code, severity, row, expected, actual, detail}`).

| Check | Code | Rule | Severity |
| --- | --- | --- | --- |
| Balance equation | `balance_equation_mismatch` / `balance_equation_not_checkable` | `opening + sum(effective amounts) = closing`, balances converted to the account sign frame. Not checkable if opening, closing or any amount is missing (reasons listed) | error / info |
| Unreadable amount | `amount_missing` | a row whose effective amount is null | review |
| Running-balance continuity | `running_balance_break` | walking chronologically (`row_order`), `previous + amount = printed balance`, starting from the opening balance; a row without a printed balance carries the computed one forward; an unreadable amount ends the chain | error |
| Row count | `row_count_mismatch` | `declared_row_count != rows.length` | error |
| Duplicate rows | `duplicate_key` | same date+amount+bank description (occurrence > 1) | info (two identical purchases are legitimate) |
| Stored key drift | `duplicate_key_mismatch` | `normalized.duplicate_key` differs from the recomputed key | review |
| Repeated bank reference | `repeated_bank_reference` | same reference twice in one document (device `repeated_bank_reference_in_file`) | review |
| Date outside period | `date_outside_period` | effective date outside `period` | review |
| Period continuity (across documents) | `period_gap`, `period_overlap`, `balance_discontinuity` | same account key and currency, sorted by period start: next start = previous end + 1 day (gap/overlap otherwise), previous closing = next opening | review / error |

These are the missing checks named in inventory section 6: Rails has no statement-internal check and no opening balance
(`reconciliation_report.rb:139-168` only checks adjacent *closing* balances against live rows, and cannot see the statement's
own arithmetic). `BalanceSync.reconciliation_evidence` (statement vs ledger) stays separate: it compares evidence with the
ledger, which is the Reconciliation Engine's concern (section 11).

Verified by the adapter test: a statement exported from the real `Finance::StatementImporter` yields
`balance_equation_not_checkable` (no opening balance stored), not a false pass.

## 10. What the server would store to keep provenance (proposal only; no migration created)

Principle: additive, nullable, no change to existing columns, no change to the original-file policy. Names are proposals for
the Rails owner of a future migration (claim `db/schema.rb` first, AGENTS.md rule 5).

`finance_statements` additions (all nullable):
`period_start date`, `period_end date`, `opening_balance decimal(15,2)`, `opening_balance_on date`,
`closing_balance_sign_frame string` (default `account`; backfill `owed_positive` for credit accounts), `declared_row_count integer`,
`source_format string(20)`, `source_channel string(20)`, `parser_id string(100)`, `parser_version string(50)`,
`source_sha256 string(64)` (the real file hash, distinct from the possibly derived `sha256`), `document_schema string(30)`.

New table `finance_statement_rows` (1:1 with `finance_transactions` by `transaction_id`, unique; nullable columns; kept out of the hot
ledger table): `statement_id`, `transaction_id`, `row_index integer` (document order), `source_ref jsonb` (sheet/page/row/box),
`raw jsonb` (<=4000 chars, same privacy limit as the device), `extracted jsonb` (the layer 2 values incl. `confidence`, `issues`),
`bank_reference string(100)` (+ partial unique index per account when present, and feed it to `DuplicateDetector`'s `reference`,
which is nil today), `running_balance decimal(15,2)`, `posting_date date`, `interpretation_model jsonb` (`{id, version, lexicon_version}`).

Corrections: keep `finance_transactions.user_locked_fields` as the "what was corrected" flag; store the *pre-correction* values
in `finance_statement_rows.extracted` so a correction no longer destroys evidence (`amount`/`booked_on` edits are not lockable
today, so an edited amount currently overwrites the only copy).

Also (outside the schema): audit one `AuditEvent` per statement import (none today, inventory section 8) and record rows skipped
as duplicates (count + keys) so `declared_row_count` can be compared with imported rows.

Not proposed: storing the original file. That is a privacy/retention decision for the owner (inventory open question 2); the
format works without it (layer 1 is a pointer and raw cells, layer 2 is the reader's output).

## 11. Recommended ownership

| Area | Owner | Notes |
| --- | --- | --- |
| Extraction and the OCR IR (docintel `FinancialDocument`), `evidence`, `extracted`, `source.parser` | OCR campaign | produces layers 1-2; owns confidence semantics and the safety verdict (H2) |
| Normalization, merchant identity, category/kind interpretation, `interpretation.model/lexicon_version` | NLP campaign | layers 3-4; unifies the three merchant notions |
| The envelope contract (this document, `Finance::StatementDocument`, the schema constant, versioning rules) and reconciliation invariants (section 9) | Task 01 | any change to field meaning goes through here |
| Matching of statements against the ledger, receipts, and each other (drift, back-dated corrections, adjustment suggestions) | a future Financial Reconciliation Engine | consumes documents and findings; `BalanceSync` and `ReconciliationReport` become its readers |
| Rails persistence of provenance (section 10) | Task 01 (migration owner) with the lead's sign-off | additive only |
| Device mapping `PlannedStatement -> document` and account-key parity fixture | OCR/NLP owner of `packages/finance-core/src/universal` (proposal below) | Task 01 does not edit TS in this task |

## 12. Owner decision D6: statement or ledger after a back-dated correction

Fact (VERIFIED in Q3): a back-dated entry before a statement cutoff moves the ledger but not the statement's closing balance;
`finance_statements.transaction_count` is not updated after deletions.

| Option | Behavior | Consequences |
| --- | --- | --- |
| **A. Statement wins** | the ledger is forced to the statement (rewrite/auto-adjust rows or refuse the correction) | repeats a bank error into the books; destroys the person's correction; silent mutation of money data; contradicts "user corrections win" (layer 5) |
| **B. Ledger wins** | the statement record follows the ledger (update closing balance/count) | destroys evidence: the statement no longer says what the bank said, so reconciliation can never detect a real discrepancy again |
| **C. Neither is rewritten (recommended)** | statement evidence is immutable; the ledger changes only by the person; the difference is computed and surfaced as a reconciliation finding with explicit resolutions (accept as intended, add an `adjustment` entry dated at the cutoff, re-import, or reopen the correction) | needs the statement-level facts this format adds (period, opening/closing) and a findings surface; no silent change; auditable |

**Recommendation: C.** Never rewrite statement evidence; surface drift as a reconciliation finding (`balance_equation_mismatch` on the
document, ledger-vs-statement drift in the Reconciliation Engine) and let the person choose the resolution. Safe default
until the owner decides otherwise.

## 13. Proposal for the OCR/NLP owner (additive TypeScript; not implemented here)

Addressed to the owner of `packages/finance-core/src/universal/*` and `clients/universal/src/services/universalImport.ts`/`cloudUpload.ts`.
Task 01 did not edit these files (they are claimed by another campaign). All of it is additive and optional; no existing
field, type or test needs to change.

1. **`schema.ts`** (additive optional fields; keep `SCHEMA_VERSION = 1` for rows): add to `CanonicalTransaction`
   `interpretation?: { model?: { id: string; version?: string }; lexiconVersion?: string }` and
   `extractedAmountMinor?: number | null` (the reader's amount before sign-convention normalization). Add a new exported type
   `StatementDocumentV1` mirroring section 3 (a plain type; no runtime). Compatibility: every existing producer omits them.
2. **`pipeline.ts`** (`PlannedStatement`, `ImportReport`): add optional `periodStart/periodEnd: IsoDate | null` (docintel
   already has them, `ir.ts` `periodStart/periodEnd`), `parser?: { id: string; version: string }`, `channel?`, `declaredRowCount?` (= `report.totalRows`).
   Compatibility: `PlannedStatement` is in-memory and built in one place; optional fields do not change `commitPlan`.
3. **New file `packages/finance-core/src/universal/statementDocument.ts`**: `toStatementDocument(statement: PlannedStatement): StatementDocumentV1`
   (a pure function). Required helpers: `minorToDecimalString(amountMinor, exponent)` (exact; **not** `centsToDecimalString`, which
   assumes scale 2), and `canonicalAccountKey(institution, last4, kind)` implementing section 5 exactly (Rails `normalize`,
   `checking|savings -> cash`, `credit_card|loan -> credit`, SHA-256 hex). Add a shared fixture
   `packages/finance-core/fixtures/statement-account-key-cases.json` replayed by TS and by a Rails test (`StatementAccountIdentity`).
4. **`cloudUpload.ts`** (later, when the server stores more): send the document as an *additional* optional key
   `statement_document` next to the current fields. Compatibility (ASSUMPTION, not tested): `create_statement` reads named keys
   from the payload (`finance_controller.rb:69-118`), so an unknown key is ignored by the current server; older servers keep
   working; the current payload stays authoritative until a server release consumes the new key.
5. **docintel -> document** (`bridge.ts` neighbour): map `Field<T>.status/alternatives` into an optional
   `extracted.field_status` (extension first, promoted to a field in a later minor if wanted); map `StatementUnderstanding.sign`
   `unproven` to `extracted.issues: ["sign_convention_unconfirmed"]`.

Everything above can be validated against `Finance::StatementDocument` by exporting a document JSON from a test and
checking `valid?` and `checks` in Rails (the Rails class is the executable form of this contract).

## 14. The Rails component (executable contract)

`app/services/finance/statement_document.rb` (`Finance::StatementDocument`), tests `test/services/finance/statement_document_test.rb`.

- Immutable: the object and its data are deep-frozen; `to_h` returns a copy; stable key order for known objects.
- `from_h` / `from_json` never raise on content; `errors` (`Error(code, path)`), `valid?`, `error_codes`.
- `checks`, `reconciliation_status`, `.continuity(documents)`: section 9.
- `from_statement(statement)`: read-only export (issues only SELECTs: verified in the test by recording every SQL statement and
  comparing row state). Absent fields stay absent; edited values appear under `corrections`; Rails ids live in `extensions.rails`;
  credit-account balances are labeled `owed_positive` rather than negated; a 2-decimal ledger amount in a 0-decimal currency
  is exported as is and fails `amount_scale` (it exposes Q5 instead of hiding it).
- Error codes: `schema_unsupported unknown_field statement_missing rows_missing rows_invalid currency_missing currency_unknown
  date_invalid amount_not_string amount_invalid amount_scale amount_range amount_missing direction_invalid direction_conflict
  row_currency_mismatch account_key_invalid account_key_scheme_invalid last4_invalid account_kind_invalid period_inverted
  file_sha256_invalid channel_invalid source_format_invalid parser_incomplete kind_invalid confidence_invalid
  correction_by_invalid normalized_missing extensions_invalid` and a few shape codes (see the class).

## 15. Not verified

- `packages/finance-core/src/importer.ts` output shape and `ofx.ts` sign mapping were not re-read (they follow the inventory).
- Whether an unknown key in the device upload payload is ignored by a deployed server (read the action; did not post a request).
- `format` for PDF-sourced Rails statements is not inferable (extension `.pdf` does not say text vs scanned), so the adapter
  omits it.
- That the `Finance::BankAccount#identity_key` always equals `StatementAccountIdentity`'s `account_key` (true for statement
  import, `bank_account.rb:88-90`; manual accounts may carry `nil`).
- The documented JPY/KWD behavior of device and server storage beyond what the inventory and the cited lines state.
- No end-to-end run against a device build; only Rails unit tests (23 tests) were run.
