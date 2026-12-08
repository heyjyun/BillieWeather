# Protection plan for `finance_receipts.ocr_text` (Stage H10)

Date: 2026-12-08. Status: **plan only. No diff in this document has been applied.** Related: `OCR_THREAT_MODEL.md`
(S1, S7, S9, S11). Paths are relative to the repository root.

## 1. Review of the current state

### What the column holds
`finance_receipts.ocr_text` is a `text` column (`db/schema.rb:2055`) with no encryption and no length constraint in
the database. The value is the recognized text of one receipt: device lines joined with newlines, Shortcut text,
a PDF text layer, or the output of the optional server OCR, cut to `MAX_TEXT = 20_000` characters
(`app/services/finance/receipt_ingestion.rb:14, 51-53, 125-143`). It routinely contains the merchant name and address,
purchased items, totals, a card's last four digits, sometimes a full card number or loyalty ID, and the cashier name.
`extraction` (jsonb, `schema.rb:2056`) holds the parsed fields and line items and is the structured form of the same data.

### Who can read it
A search of `app/`, `lib/` and `config/` for `ocr_text` finds exactly three places:
1. the write, `app/services/finance/receipt_ingestion.rb:53`;
2. the admin account-transfer field list, `app/services/official_account_sync/catalog.rb:32` (read through the model when exporting; scoped to one user at `dataset.rb:14-17`; encrypted with a per-archive AES key wrapped by RSA-OAEP and signed, `archive.rb:54-78`);
3. a DOM data attribute unrelated to the column (`app/views/finance/shared/_browser_ocr.html.erb:21`).

No controller action, serializer, view, policy, job, AI tool or export renders it. The receipt JSON returned to the
app (`app/controllers/client_api/v1/receipts_controller.rb:105-123`) lists id, uuid, status, merchant, date, time,
total, currency, issues and match, and omits `ocr_text` and `extraction`. The receipt page (`app/views/finance/receipts/show.html.erb`)
does not print them. Access control in front of the row is correct: `current_user.finance_receipts.find` (`receipts_controller.rb:114`),
`Receipt.where(user_id: current_user.id)` (`client_api/v1/receipts_controller.rb:33`), file download from the scoped record (`receipts_controller.rb:72-79`).

Everyone else with access is infrastructure: anyone who can read the Production database, a backup, a replica or a
Neon point-in-time branch can read every user's receipt text in clear.

### Is it logged?
- Request parameters: `filter_parameters` contains `:ocr_text`, `:extraction`, `:browser_document`, `:file`, `:total`, `:merchant`, ... (`config/initializers/filter_parameter_logging.rb:6-25`) but **not `lines` and not `text`**. Ran against the real initializer: a body `{"receipt":{"lines":[{"text":"CANARY MERCHANT 48.60"}]},"text":"CANARY SHORTCUT"}` is logged unchanged, while `fields.merchant`, `fields.total`, `file_base64` and `browser_document` become `[FILTERED]`. This is the one real leak (finding F1) and step 1 closes it.
- SQL bind values: `Finance::Receipt.filter_attributes` covers `ocr_text` and `extraction` (`test/integration/finance_browser_ocr_test.rb:45-52`).
- Application code: no `Rails.logger` call touches receipts (the only two are `app/jobs/account_security_delivery_job.rb:9` and `app/jobs/finance/budget_maintenance_job.rb:38`).
- Sentry: not installed; its hook would use the same filter (`config/initializers/sentry.rb:12-16`).

### Retention
None. Rows live as long as the user (`User has_many :finance_receipts, dependent: :destroy`, `app/models/user.rb:69`).
Dismissed and duplicate receipts keep their text.

### What the app actually needs it for
Nothing at runtime. `ReceiptParser` receives the lines in memory (`receipt_ingestion.rb:125-143`); the stored copy is not
re-read by matching, reconciliation, duplicate detection (these use `sha256`, date, total, receipt number) or display. Plausible
future uses: re-parsing with a better parser (H3 to H8 engines), and support debugging. Both can use the original file,
which is also stored (`has_one_attached :file`, `receipt.rb:30`) or can be re-scanned on the device.

### Recommendation in one sentence
Close the log leak now, stop persisting what is not needed (minimize, then make storing optional), encrypt what remains
with the Active Record encryption stack that already runs in this app, and add retention and tenant-isolation tests.

## 2. Ordered steps

Each step is independently shippable and independently reversible. Letters: **A** the owner has already delegated it
(code, tests, Development only), **O** needs an explicit owner instruction first (touches Production data, keys, a migration
or a Production deploy). Deploying any step to Production is **O** by project rule even when the code change is **A**.

### Step 1. Filter `lines` and `text` from logs (A, reversible; Production effect only on deploy)

```diff
--- a/config/initializers/filter_parameter_logging.rb
+++ b/config/initializers/filter_parameter_logging.rb
@@
   # The OCR request envelope and the persisted receipt fields also appear in SQL bind logging.
-  :browser_document, :ocr_text, :extraction, :total, :tax, :tip, :discount, :purchased_, :receipt_number, :payment_method, :card_last4
+  :browser_document, :ocr_text, :extraction, :total, :tax, :tip, :discount, :purchased_, :receipt_number, :payment_method, :card_last4,
+  # Recognized text sent by the apps (receipt.lines[].text) and by iOS Shortcuts (text). Anchored: "text" must not
+  # swallow keys such as "context".
+  :lines, /\Atext\z/
 ]
```

Verified separately (ran) with `ActiveSupport::ParameterFilter` on a list containing just these two entries: `receipt.lines`, top-level `lines` and top-level `text`
become `[FILTERED]`; `context` and `email_subject_text` are untouched. `:lines` is a substring match, so a key such as `headlines` would also be
filtered (harmless). `line_items` is not affected. The combination with the full existing list was not run. Test (new file, see step 8):

```ruby
test "OCR lines and Shortcut text are filtered from request logs" do
  filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
  out = filter.filter("receipt" => {"lines" => [{"text" => "CANARY"}], "client_request_id" => "x"}, "text" => "CANARY", "context" => "kept")
  assert_equal "[FILTERED]", out.dig("receipt", "lines")
  assert_equal "[FILTERED]", out["text"]
  assert_equal "kept", out["context"]
  assert_equal "x", out.dig("receipt", "client_request_id")
end
```

### Step 2. Minimize what is stored in new rows (A code; O to deploy)

Mask card-like digit runs and e-mail addresses before persisting. This changes only newly created rows; old rows are untouched
(they are handled in step 4). `extraction` keeps the parsed `cardLast4`, so nothing the product shows is lost.

```diff
+++ b/app/services/finance/ocr_text_redactor.rb
+module Finance
+  # What is kept of the recognized text. Runs of 13 to 19 digits (separated by single spaces or dashes) are payment-card-like:
+  # keep the last four. E-mail addresses are dropped. The text is never used for decisions, only kept for support and re-parsing.
+  module OcrTextRedactor
+    CARD = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/
+    EMAIL = /\S+@\S+\.\S+/
+
+    def self.call(text)
+      return nil if text.nil?
+      text.gsub(CARD) { |run| "[card ****#{run.delete("^0-9").last(4)}]" }.gsub(EMAIL, "[email]")
+    end
+  end
+end
```

```diff
--- a/app/services/finance/receipt_ingestion.rb
+++ b/app/services/finance/receipt_ingestion.rb
@@ def call
       attributes = normalize(extraction).merge(user: @user, source: @source, client_request_id: @client_request_id, filename: filename,
-        content_type: content_type, byte_size: bytes&.bytesize, sha256: sha256, extraction_engine: engine, ocr_text: ocr_text&.first(MAX_TEXT))
+        content_type: content_type, byte_size: bytes&.bytesize, sha256: sha256, extraction_engine: engine, ocr_text: stored_text(ocr_text))
@@ private
+    # Opt-out of storing the text at all (step 3). Default keeps today's behaviour.
+    def stored_text(text) = (ENV["BILLIE_STORE_OCR_TEXT"] == "0") ? nil : OcrTextRedactor.call(text)&.first(MAX_TEXT)
```

The regex is bounded (`{12,18}`), linear, and the fuzz suite should be extended with it (digit runs of 100 000 characters).

### Step 3. Make storing optional, default off after a trial (A code; O to change the Production setting)

`BILLIE_STORE_OCR_TEXT=0` (in the diff above) stops writes with no migration. Because nothing reads the column, this is the
strongest control: data that is not stored cannot leak. Rollback: unset the variable. Setting an environment variable on Cloud Run
is a Production configuration change: **O**.

### Step 4. Field-level encryption with Active Record `encrypts` (A code on Development; O for keys, Production deploy and backfill)

The application already runs Active Record encryption for AI secrets and BAIE: `encrypts :secret` (`app/models/ai/connection.rb:11`),
`encrypts :normalized_input` (`app/models/billie_command/command_request.rb:15`), keys read at boot from environment variables
`AI_CREDENTIALS_PRIMARY_KEY`, `AI_CREDENTIALS_DETERMINISTIC_KEY`, `AI_CREDENTIALS_KEY_DERIVATION_SALT` (Development: `BILLIE_DEVELOPMENT_AI_CREDENTIALS_*`),
which Cloud Run injects from Google Secret Manager (`config/initializers/ai_credentials.rb:9-33`, `ops/cloud-run/README.md`). Local and test environments
derive disposable keys (`ai_credentials.rb:20-24`). No new secret is needed to start. Only when the keys exist is
`config.x.ai_credentials_available` true, so the declaration is guarded: without keys the column simply stays plaintext, as today
(an unguarded `encrypts` would raise `ActiveRecord::Encryption::Errors::Configuration` on write).

```diff
--- a/app/models/finance/receipt.rb
+++ b/app/models/finance/receipt.rb
@@
     has_one_attached :file, service: :private_database, dependent: :purge
+
+    # Recognized text is private and nothing reads it back (docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md).
+    # support_unencrypted_data lets rows written before encryption still load; they are encrypted by the backfill task.
+    # Non-deterministic: it is never searched. Compressed by default, which offsets the Base64 and JSON overhead.
+    encrypts :ocr_text, support_unencrypted_data: true if Rails.application.config.x.ai_credentials_available
```

Properties verified in the installed Active Record 8.1.4.1: `support_unencrypted_data` is a per-attribute option
(`activerecord-8.1.4.1/lib/active_record/encryption/scheme.rb:13, 48-49`); with `extend_queries` off it is not needed. The column is `text` without a
length constraint, so no schema migration is needed and `db/schema.rb` does not change. A new row grows by roughly 33 % to 40 % after
compression and encoding (20 000 characters at most, so about 28 KB).

Key management and rotation:
- The keys stay in Google Secret Manager and enter process memory only. Never write them in Git, docs or logs.
- Rotation: add the new key as primary and keep the old one in `config.active_record.encryption.previous` (Rails supports a list of previous keys), run the re-encrypt task, then retire the old secret version. Rotation affects the AI secrets, BAIE and `ocr_text` together because they share one key set. If the owner wants blast-radius separation, give `ocr_text` its own `key_provider`; that needs a new secret: **O** and not part of this plan's first pass.
- Losing the primary key makes `ocr_text` unreadable. That is acceptable because the app does not read it and the original file remains. It would also make AI credentials unreadable, which is an existing property.

### Step 5. Backfill of existing rows (O: Production data; reversible)

Idempotent, batched, resumable, never prints values. Run first on Development.

```diff
+++ b/lib/tasks/ocr_text.rake
+namespace :ocr_text do
+  desc "Encrypt ocr_text on existing receipts (idempotent, batched). DRY_RUN=1 only counts."
+  task encrypt: :environment do
+    abort "Encryption keys are not available." unless Rails.application.config.x.ai_credentials_available
+    dry = ENV["DRY_RUN"] == "1"
+    scope = Finance::Receipt.where.not(ocr_text: nil)
+    done = 0
+    scope.find_each(batch_size: 200) do |receipt|
+      next if receipt.encrypted_attribute?(:ocr_text)
+      receipt.encrypt unless dry
+      done += 1
+    end
+    puts "#{dry ? "would encrypt" : "encrypted"} #{done} receipts"
+  end
+
+  desc "Reverse: write ocr_text back as plaintext. Only for rollback."
+  task decrypt: :environment do
+    Finance::Receipt.where.not(ocr_text: nil).find_each(batch_size: 200) { |receipt| receipt.decrypt }
+  end
+end
```

Rollback: step 4's flag off plus `ocr_text:decrypt`. `receipt.encrypt` and `decrypt` are Active Record's own methods (`ActiveRecord::Encryption::EncryptableRecord`); the task has not been run.
Before any Production run, a verified Neon branch or backup is required (existing backup rules in `docs/dual-mac/DATABASE_ISOLATION.md`).

### Step 6. Remove `ocr_text` and `extraction` from the admin transfer (A, reversible)

The transfer list is explicit (`catalog.rb:32`). The app never reads the text, and `extraction` is re-derivable from the file.

```diff
--- a/app/services/official_account_sync/catalog.rb
+++ b/app/services/official_account_sync/catalog.rb
-      "receipts" => entry(Finance::Receipt, "uuid", "uuid source status filename content_type byte_size sha256 extraction_engine ocr_text extraction issues merchant_name ...
+      "receipts" => entry(Finance::Receipt, "uuid", "uuid source status filename content_type byte_size sha256 extraction_engine issues merchant_name ...
```

Check `test/services/official_account_sync_test.rb` for field-list assertions before applying. Old archives that contain the two fields would be rejected or ignored depending on `dataset.rb` handling of unknown fields (not read): test first.

### Step 7. Retention (O: deletes Production data)

Purge the text once it has served its purpose: receipts that are `matched`, `cash` or `dismissed` for more than N days (suggest 90). A pure
data-minimisation job that only nulls one column:

```diff
+++ b/app/jobs/finance/ocr_text_retention_job.rb
+module Finance
+  class OcrTextRetentionJob < ApplicationJob
+    RETENTION = 90.days
+    def perform
+      Receipt.where.not(ocr_text: nil).where(status: %w[matched cash dismissed duplicate]).where(updated_at: ...RETENTION.ago)
+        .in_batches(of: 500) { |batch| batch.update_all(ocr_text: nil) }
+    end
+  end
+end
```

`update_all` bypasses callbacks and audit; acceptable for a column purge, but it is irreversible for the nulled text (the file and `extraction` remain).
The schedule entry (e.g. in the existing job scheduler) and the retention period are owner decisions.

### Step 8. Tenant isolation and logging tests (A; written here, not added)

The Rails test database does not exist on this Mac (`ActiveRecord::NoDatabaseError` from `bin/rails test`), so these files were not added and have
not been run. Proposed `test/integration/ocr_security_receipt_isolation_test.rb`, in the style of `finance_receipt_decisions_test.rb`
(`create(:onboarded_user, usage_region: "US")`, `sign_in`):

```ruby
require "test_helper"

class OcrSecurityReceiptIsolationTest < ActionDispatch::IntegrationTest
  setup do
    @owner = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    @receipt = Finance::ReceiptIngestion.call(user: @owner, source: "app", lines: [{text: "SYNTHETIC CANARY 12.50", confidence: 0.9}], engine: "test").receipt
  end

  test "another user cannot open, edit or download the receipt" do
    sign_in @other
    get finance_receipt_path(@receipt)
    assert_response :not_found
    patch finance_receipt_path(@receipt), params: {receipt: {merchant_name: "x"}}
    assert_response :not_found
    get file_finance_receipt_path(@receipt)
    assert_response :not_found
    assert_nil @receipt.reload.merchant_name.presence&.then { |name| name if name == "x" }
  end

  test "the client API shows nothing of another user's receipt and never returns ocr_text" do
    token = ClientApi::SessionToken.issue!(user: @other) rescue skip("session token helper differs")
    get "/api/client/v1/finance/receipts/#{@receipt.id}", headers: {"Authorization" => "Bearer #{token}"}
    assert_response :not_found
  end

  test "the owner's JSON never contains ocr_text" do
    # sign in as the owner through the same helper and assert the body does not include "SYNTHETIC CANARY"
  end

  test "a capture token created by another user cannot read this receipt" do
    _record, plaintext = Finance::CaptureToken.issue!(user: @other, name: "other")
    get "/api/client/v1/finance/receipts/#{@receipt.id}", headers: {"Authorization" => "Bearer #{plaintext}"}
    assert_response :not_found
  end

  test "the admin transfer for user A contains no receipt of user B" do
    # build OfficialAccountSync::Dataset.new(@other).scope("receipts") and assert it does not include @receipt
    assert_empty OfficialAccountSync::Dataset.new(@other).scope("receipts").where(id: @receipt.id)
  end

  test "ocr_text is encrypted at rest once the model declares it" do
    skip "enable after step 4" unless Finance::Receipt.encrypted_attributes.to_a.include?(:ocr_text)
    raw = Finance::Receipt.connection.select_value("SELECT ocr_text FROM finance_receipts WHERE id = #{@receipt.id.to_i}")
    refute_includes raw, "SYNTHETIC CANARY"
    assert_includes @receipt.reload.ocr_text, "SYNTHETIC CANARY"
  end
end
```

Route helper names (`file_finance_receipt_path`), the token factory and sign-in helper must be confirmed against `config/routes.rb` and
`test/test_helper.rb` when the test database is available; the second and third tests are sketches and are marked as such in the code.

### Step 9. Drop the column (O, last, optional, not reversible without a backup)

After one release with `BILLIE_STORE_OCR_TEXT=0` shows that nothing needs it, a migration `remove_column :finance_receipts, :ocr_text` completes the minimization.
It touches `db/schema.rb`, must be claimed per `AGENTS.md`, and removes Production data: needs an explicit owner instruction. Until then steps 1 to 6 give most of the protection.

## 3. Order and dependencies

| Order | Step | Class | Needs | Rollback |
| --- | --- | --- | --- | --- |
| 1 | Parameter filter | A | nothing | revert the line |
| 2 | Redact new rows | A | nothing | revert the diff |
| 3 | Store flag | A code, O setting | owner sets the variable | unset the variable |
| 4 | `encrypts` with `support_unencrypted_data` | A code, O deploy | keys already present | remove the line (reads of encrypted rows then fail: decrypt first) |
| 5 | Backfill | O | verified backup | `ocr_text:decrypt` |
| 6 | Remove from transfer | A | check sync tests | restore the list |
| 7 | Retention | O | owner chooses period | not reversible for purged text |
| 8 | Tests | A | local test database | delete files |
| 9 | Drop column | O | migration claim, backup | restore from backup |

Important rollback note for step 4: removing the `encrypts` line while encrypted rows exist makes the raw payload appear as the
text. Always run `ocr_text:decrypt` before removing the declaration, or keep the declaration and only turn off new writes with step 3.

## 4. Status of the steps, 2026-12-08 (campaign claude-852f5f73, workstream E)

Synthetic tests only; nothing deployed, no Production setting changed, no existing row touched. Tests: `test/integration/ocr_privacy_controls_test.rb`.

| Step | State |
| --- | --- |
| 1 Parameter filter | Applied earlier (84f9e5aa), asserted by `finance_browser_ocr_test.rb` (parameter filter, SQL bind filter, and a request-log canary for the website and the client API). Sentry is not installed; its `before_send` would use the same filter. No ActiveJob receives OCR text. The Tauri client has no `console.*` calls that print OCR, receipt or statement text. |
| 2 Redact card digits and e-mail in new rows | Not done. It changes what new rows hold, so it is left as an owner decision together with step 3. |
| 3 Optional storage | Done as `BILLIE_OCR_TEXT_RETENTION` (`app/services/finance/ocr_text_retention.rb`): `keep` (default, today's behaviour, also for unknown values) or `structured_only` (parsed `extraction`, totals and line items are stored, `ocr_text` stays NULL). Affects new rows only; existing rows are never touched; setting it back restores the old behaviour. Setting it on Cloud Run is a Production configuration change that needs an owner instruction. |
| 6 Transfer catalog | Done behind `BILLIE_TRANSFER_RECEIPT_OCR_TEXT` (`OfficialAccountSync::Catalog`). Default (unset or `1`) is unchanged: `ocr_text` is exported. `0`: new archives omit it and an import ignores it. Both archive shapes (with and without the field) are always accepted, so archives made before and after the switch import on either side. Default left at "export" because the dual-environment transfer is a documented consumer and the owner has not decided. |
| 7 Retention job, 9 Drop column | Not done (delete Production data / migration). |
| Rate limits | Done. Client API receipt capture: 30 per minute per address (existing) plus 30 per minute per account (new). Website receipt upload and statement upload/preview: 30 per minute per account and 60 per minute per address, answered with 429 and `Retry-After: 60`. Counted in the Rails cache store (Postgres or Redis in Production), as every other `rate_limit` in the app. |

### Owner decisions

1. Set `BILLIE_OCR_TEXT_RETENTION=structured_only` in Production? (Recommended after a Development trial: nothing reads the column.)
2. Set `BILLIE_TRANSFER_RECEIPT_OCR_TEXT=0` in both environments? (Recommended together with decision 1; then flip the code default.)
3. Redact card-like digit runs and e-mail addresses in newly stored text (step 2), if text is kept.
4. Encryption of retained text and the backfill (plan below).
5. Retention period and schedule for old text (step 7), and whether to drop the column (step 9).

### Encryption of `ocr_text`: precise plan (not implemented; needs key material and a data rewrite)

Prerequisite: decisions 1 and 4. If decision 1 is "structured_only" and old text is purged (step 7), encryption only protects the transition and may be skipped.

1. **Keys.** Reuse the existing Active Record encryption key set (`AI_CREDENTIALS_PRIMARY_KEY`, `AI_CREDENTIALS_DETERMINISTIC_KEY`, `AI_CREDENTIALS_KEY_DERIVATION_SALT`) already mounted from Google Secret Manager into Cloud Run (`config/initializers/ai_credentials.rb`). No new secret is needed. For blast-radius separation, add a dedicated secret version `OCR_TEXT_PRIMARY_KEY` in Secret Manager (owner creates it; never in Git, docs or logs) and give the attribute its own `key_provider`. Development uses `BILLIE_DEVELOPMENT_AI_CREDENTIALS_*`; test derives disposable keys.
2. **Additive column.** Preferred: no column change. `encrypts :ocr_text, support_unencrypted_data: true` stores ciphertext in the same `text` column and still reads plaintext rows. If the owner wants a hard separation instead, add `ocr_text_ciphertext text` (additive migration; claim `db/schema.rb` first; never edit an existing migration) and write both.
3. **Dual read.** Declare `encrypts` only when `config.x.ai_credentials_available` is true. Reads work for plaintext and ciphertext rows. Ship this first, to Development, then Production, with no backfill. Roll back by removing the line only while no ciphertext row exists; otherwise run step 5's decrypt first.
4. **Backfill job.** `lib/tasks/ocr_text.rake` (section 2, step 5): idempotent, `find_each(batch_size: 200)`, skips rows already encrypted (`encrypted_attribute?`), `DRY_RUN=1` counts only, never prints values, resumable. Run on Development, then Production only after a verified Neon branch or backup and an explicit owner instruction. Verify afterwards: `SELECT count(*) FROM finance_receipts WHERE ocr_text IS NOT NULL AND ocr_text NOT LIKE '{"p":%'` is 0.
5. **Rollback.** `ocr_text:decrypt` writes plaintext back; then remove the declaration. Key loss makes retained text unreadable but loses no product feature (the file and `extraction` remain).
6. **Key rotation.** Add the new key as primary, keep the old in `config.active_record.encryption.previous`, run `receipt.encrypt` over all rows, retire the old secret version.
7. **Tests to add with the implementation.** Raw SQL read shows no canary; model read returns it; plaintext legacy row still loads; backfill idempotent and resumable; the transfer export still works (it reads through the model).

### Review notes (local SQLite, dependencies, mobile)

- The client's SQLite (`clients/universal/src-tauri/migrations`) has no OCR-text column. Text is recognized on the device and parsed into structured fields; only those are stored. Databases are per account slot (`billieweather.db`, `billieweather-2.db`, ...) under the app's own data directory, which differs per bundle identifier (Dev `com.billieweather.client.dev`, Stable `com.billieweather.client`; `src/variant.rs`). The Android plugin sets `allowBackup="false"`.
- `cargo audit --no-fetch` in `clients/universal/src-tauri` (advisory database as of 2026-12-08, 1629 advisories, 606 crates): 0 vulnerabilities, 7 warnings, all transitive and none in OCR code: unmaintained `chrono` (RUSTSEC-2026-0543), `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive` (Linux desktop stack), unsound `glib 0.18.5` (RUSTSEC-2024-0429, GTK, Linux only), yanked `pin-project-lite 0.2.17`. No action on macOS/iOS/Android builds.
- Swift: `swiftc -typecheck plugins/billie-ocr/ios/Sources/BillieVisionOCR.swift` passes with two warnings (a useless availability check at line 243 and the deprecated `VNRecognizeTextRequestRevision1` at 263). The plugin's Swift package cannot be built stand-alone (it needs the generated `.tauri/tauri-api`), and iOS builds are not run here. Neither Swift nor Kotlin OCR code prints recognized text. Kotlin: Gradle is not installed, so `OcrJobsTest.kt` was not run.
