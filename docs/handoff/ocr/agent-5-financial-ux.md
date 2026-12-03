# Agent 5 — financial semantic intelligence and cross-platform UX

Label `claude-fc3986bc-a5`. Status and evidence are at the end; the audit below was written before any
code changed (2026-12-01, `main` at `246d66c`).

## 1. Audit of the existing workflows

Legend: **L** = a path where an unconfirmed or misclassified value could reach the ledger,
**P** = a privacy claim, **U** = a UX gap. Severity in brackets.

### 1.1 Receipt Scan (`pages/Receipt.tsx`, `services/receipt.ts`, `receiptUpload.ts`, `finance-core/src/receipt/`)

- Extracted: merchant, date, time, currency, total, subtotal, tax, tip, discount, payment method, card
  last four, receipt number, direction, line items (description, quantity, unit price, amount), issues.
  The parser is shared with Rails (`app/services/finance/receipt_parser.rb`) through
  `fixtures/receipts/parse-cases.json` (17 cases).
- Validation before this work: the parser cross-checks subtotal/tax/tip/discount against the total and lowers
  the total's confidence; the page requires a date, a positive total, an account, the book's currency, and a
  check box when merchant/date/total/currency are missing or below 0.8.
- Ledger writes: one `LedgerStore.createEntry` and only from `save()`, reached from the submit button (after
  the duplicate guard) or from "add anyway". Nothing is written while reading. **No unconfirmed write found.**
- Duplicate detection: `matchReceipt` against the local ledger (exact / probable / ambiguous); idempotency is
  an in-memory set of saved capture ids plus an in-flight flag; the website upload carries a stable
  `client_request_id`.
- **L1 [medium]** Subtotal and discount are extracted but never shown or editable, and "totals don't add up"
  is only a sentence in a list: the amount fields themselves are not marked, and a receipt whose arithmetic
  fails can be saved without the person acknowledging it when the OCR confidence of the total line is high
  (confidence 0.95 × 0.6 = 0.57 marks the total, but 1.0 × 0.6 on a PDF text layer with `textConfidence`
  0.9 → 0.54; the gate works only by accident of the multiplier, not by a rule).
- **L2 [medium]** OCR confidence is used as the gate (`certaintyOf` ≥ 0.8 → "Read from the receipt"). A
  confidently misread amount in a zero-decimal currency, a total that is not the sum, or two currencies on one
  receipt is presented as read. Confidence is engine-specific and uncalibrated.
- **L3 [low]** JPY/KRW amounts typed with decimals ("1200.50") are accepted by `amountCents`.
- **U1 [high]** A failed read discards everything: `reset()` runs first, the bytes are dropped in `catch`, the
  person must pick the file again, and there is no way to finish by hand.
- **U2** The only progress text is "Reading the receipt on this device…"; page counts are known
  (`onPage`) but not shown; Stop is a button only (no keyboard cancel); no preview of the document.
- **U3** The review names the engine in the main text ("Read on this device by apple-vision").
- **P1 [low]** "Nothing is uploaded unless you press Send to BillieWeather web" omits the AI category
  suggestion (`ReceiptSuggestion.tsx`), which sends the merchant name to the chosen AI route after its own
  two-step confirmation. Recognition itself is device-only by construction: `readLocalDocument` refuses any
  engine whose `info.location` is not `"device"`, and `registerOcrEngine` refuses to register one.
- `ReceiptSuggestion.tsx` has untranslated English strings (not changed here).

### 1.2 Account Screenshot Capture (`components/AccountCapture.tsx`, `public/account-assistant.mjs`, `public/account-capture.mjs`)

- Extracted: account type, institution, last four, "as of" date, currency, one amount (the balance).
- Confirmation: a review form with per-field origin; `createAccounts` requires `confirmed`, a UUID batch key
  (idempotent: the key is stored in `settings` in the same transaction) and refuses duplicates. **No
  unconfirmed write found.**
- **L4 [high, misclassification]** `proposeAccounts(text, true)` prefills the balance from any line matching
  a "current" label that is not on a short deny list. Reproduced on `246d66c`:
  - `招商银行 信用卡 / 可透支余额 ¥50,000.00` → owed 50000.00 (an overdraft/credit line read as debt);
  - `授信余额 50,000.00元`, `信用餘額 50,000.00元` → owed 50000.00 (remaining credit line read as debt);
  - `Santander tarjeta de crédito / Crédito: saldo actual 4.200,00 €` → **4.20** (European decimals read as
    thousands: a 1000× error, labelled "from the screenshot").
  The person still has to confirm, but the wrong figure arrives labelled as read from the image.
- **L5 [medium]** Lines with OCR confidence below 0.65 are silently dropped before parsing: confidence is used
  as proof that a line does not exist. A dropped "Credit limit" label leaves its amount without a label.
- Stacked layouts (label on one line, amount on the next — what most banking apps show) yield no amount.
- **U4** Every failure, including a cancelled or failed read, shows "Local screenshot recognition is
  unavailable here"; there is no progress, cancel or retry.
- `AccountCapture.tsx` and `src/accounts/` are claimed by `claude-94defd`: not edited. See §4.

### 1.3 Statement Import and Scanned PDF Import (`pages/Import.tsx`, `services/universalImport.ts`, `importFile.ts`, `finance-core/src/universal/`, `finance-core/src/pdf.ts`)

- Extracted (canonical schema v1): transaction and posting dates, description, signed amount in minor units,
  debit/credit columns, running balance, currency, account reference (institution + last four), bank
  reference, page/row/box provenance.
- Validation: per-row issues with severity; `commitPlan` refuses while a convention is unconfirmed or a row is
  undecided; OCR rows are marked `ocr_unverified` unless the statement's own balances prove them
  (`balanceVerified`); missing pages need an explicit acknowledgement; `store.commitImport` is one transaction;
  file hash and account-scoped duplicate detection with occurrence counting. **No unconfirmed write found**
  on the Import page (it always uses `previewPdfFile`, never the auto-importing `importFile`, which has no
  caller in `src/`).
- PDFs: `findScannedPages` → text pages keep the text extraction, only pages under 8 characters are rendered
  and recognised; page numbers survive into `source.page` and `sourceRef`.
- **L6 [low]** A row repeated across a page break of an OCR'd statement is only recognised when the statement
  has a balance column (`markRepeatedRows` needs a balance). Without one, overlapping photos produce the same
  row twice. Both copies are `ocr_unverified`, so a person sees them, but nothing says "this is the same line".
- **U5 [high]** A file that fails to read is reported in one concatenated error and dropped; retry means
  choosing it again. The page limit of the picker is the only progress shown.
- **U6** Engine id and version are in the main review text.
- **P2** "Read on this device. Nothing is uploaded." (`ImportPreview`) holds for the import pipeline (no
  network use; `test/privacy.test.ts` pins it). It is shown for every format, which is correct.

### 1.4 Ask Billie document input

None: `AskBilliePanel.tsx` and `CommandCenter.tsx` have no file input and call no recognition code.

### 1.5 Rails equivalents (read only in this stage)

- `receipt_parser.rb` mirrors `parse.ts`; the new validation, tax-inclusive flag and item reconstruction in §2
  exist only in TypeScript. The shared fixture file is unchanged, so the Rails contract test is unaffected.
- `account_capture.rb` (has another session's uncommitted changes) validates the confirmed batch; the label
  confusions of L4 come from the shared `public/account-capture.mjs`, which the Rails page also loads.
- `pdf_statement_extractor.rb` ↔ `finance-core/src/pdf.ts` (text PDFs). Rails has no canonical-schema OCR
  pipeline; `app/views/finance/accounts/_capture.html.erb` states honestly that screenshots are uploaded to
  the server when server OCR is on.

## 2. Implemented (shared core, `packages/finance-core`)

Exported from the package barrel (`export * from "./financial"`, added by the lead in `c1d3b87`).

- `src/financial/status.ts` — `FieldStatus` (`ok | needs_review | invalid`) with reasons; exact money at the
  ledger's scale with per-currency precision (`moneyAtScale2`: JPY/KRW refuse decimals); `OCR_REVIEW_HINT`
  (0.8) used only to *add* a review hint.
- `src/financial/receiptValidation.ts` — `validateReceipt` / `validateReceiptExtraction` / `receiptProven`:
  subtotal + tax − discount + tip = total exactly in the smallest unit (tax skipped when the receipt says it
  is included), named near misses (`tip_not_in_total`, `discount_not_in_total`), precision, sign, real
  calendar date, future/old dates, unknown currency, two currencies on one receipt, book-currency mismatch,
  line items vs subtotal, quantity × unit price. Parser doubts and OCR hints stop applying to a field once a
  person edits it; a high confidence never clears anything.
- `src/receipt/parse.ts` (improved, not replaced) — tax-inclusive receipts (`taxIncluded`: 内税, 含税, incl.
  VAT) accepted by the cross-check; `currenciesSeen`; line items whose quantity line sits under the
  description ("BANANAS" / "3 x 0.59 1.77"), suffix quantities (×2, 2個, 2개, pcs), `quantityCheck`.
  `fixtures/receipts/parse-cases.json` is unchanged and all 17 cases still pass, so the Rails contract test
  is unaffected; the new fields exist only in TypeScript (Rails parity is listed under §5).
- `src/financial/accountScreenshot.ts` — `readAccountScreenshot(lines)`: every amount is tied to its label
  (same line before/after, or the label stacked on the line above) and classified as current balance,
  available balance, statement balance, available credit, credit limit, outstanding debt, pending, market
  value, minimum payment or unknown, in en / zh-CN / zh-TW / ja / ko / es. On cards and loans "available"
  is available credit. The balance is chosen by account kind and is **never** a limit, available credit, a
  minimum payment, a pending or an unlabelled amount (`NEVER_BALANCE`). Screen arithmetic (balance +
  available = limit), European decimals, yen/won precision, masked identifiers (`•••• 1234`; a full number is
  dropped and noted), several accounts on one screen → no proposal.
- `src/financial/statementChecks.ts` — `markPageBoundaryRepeats` (a row repeated at the top of the next page
  of an OCR'd statement without balances is marked `repeated_row_in_file` for review; wired into
  `pipeline.ts` for OCR drafts only, so CSV/XLSX/OFX/text-PDF behaviour is unchanged) and
  `statementFieldChecks` (row issues → per-field status for the review screen).

Tests: `packages/finance-core/test/financial/` (accountScreenshot 28, receiptValidation 30, statementChecks 6),
including the limit-is-not-debt and available-credit-is-not-balance confusions in all six languages and a
"nothing committable before a decision" check on an OCR draft.

Reproduce: `cd clients/universal && npx vitest run --maxWorkers=2 ../../packages/finance-core/test`

## 3. Implemented (universal client)

- `src/components/ocr/` — the shared recognition experience: `RecognitionStatus` (live `role="status"`
  region, real page counts only — "Reading page 2 of 3…" when the reader knows them, never a percentage —,
  the automatic fallback shown as "Trying an alternative recognition method…", Cancel button and Escape),
  `RecognitionFailure` (keeps the document: Try again / Fill in by hand / Choose another document),
  `RecognitionDiagnostics` (engine, source and page count inside a closed "Technical details" disclosure;
  engines are never chosen by the person and no longer named in the main text), `CheckNote` (per-field
  financial status with reasons). Styles in `recognition.css`, tokens only (light/dark follow the tokens).
- `src/i18n/recognition.ts` — all copy in en, zh-CN, zh-TW, ja, ko, es (key/placeholder parity tested).
- `src/services/ocr/readLocalDocument.ts` — emits `RecognitionEvent`s (stage, page) and forwards the OCR
  layer's events (see §4); `RecognizedReceipt.pages`; `source: "manual"`.
- Receipt (`pages/Receipt.tsx`, `services/receipt.ts`): the chosen document stays in memory after a failed or
  cancelled read → retry without choosing it again, or fill in by hand (same review form, nothing marked as
  read, no "Send to web" for a typed receipt). Subtotal and discount are now visible and editable. Every money
  field shows the shared financial check (`checkReceipt` → `validateReceipt`): invalid values (negative tax,
  decimals in JPY/KRW, 31 November, unknown currency) block saving with the reason; needs-review findings
  (arithmetic mismatch, tip/discount not in the total, two currencies, low engine confidence on an unedited
  field) require the existing "I checked…" confirmation. The arithmetic line states the expected total.
  Fixes L1, L2, L3, U1, U2, U3, P1.
- Statement import (`pages/Import.tsx`, `components/ImportPreview.tsx`): a photo/scan whose recognition
  failed or was cancelled is kept in memory with Try again (no re-upload); refused files (too large,
  duplicate, wrong format) are reported as before. Shared status + Escape while reading. Engine moved into
  the diagnostics disclosure. Fixes U5, U6, and L6 via §2.
- Account screenshots (`services/accountScreenshot.ts`, one call in `accounts/AccountAssistant.tsx`): the
  balance of a screenshot proposal comes from `readAccountScreenshot`; institution/type/last four still come
  from `public/account-capture.mjs` (not edited: the website also loads it). Fixes L4 for the client;
  L5 (dropping lines under 0.65 confidence) no longer exists on `main` — the local backend has no
  screenshot recognition, only the web backend's server OCR.

Zero ledger writes before confirmation (tests): receipt — cancel, failure, retry, manual completion with an
invalid value, arithmetic mismatch (`test/receiptCapture.test.tsx`, 4 new tests, all assert the
transactions table is empty until Save); statement photo — failure and retry show the draft with 0
transactions (`receiptCapture.test.tsx`), OCR drafts refuse `commitPlan` before a decision
(`finance-core/test/financial/statementChecks.test.ts`); account screenshots — proposals are pure
(`test/financial/accountScreenshotService.test.ts`); the assistant's confirm-then-`createAccounts` path is
unchanged.

With OCR off (Production default): the receipt page still offers PDF only; the new failure panel, status and
manual completion also serve text PDFs; `ocrDeferral.test.ts` passes.

## 4. Event shape needed from Agent 4 (OCR layer)

Coded against an optional field, so it works today and lights up when the orchestrator supports it. The
financial layer passes a callback in the existing `OcrEngine.recognize` request object:

```ts
engine.recognize({ images, languages, signal, onEvent?: (event: unknown) => void })
// events the orchestrator (or any engine) may emit; anything else is ignored, no document text ever:
{ type: "fallback" }                                // switched to another engine/method for this request
{ type: "engine"; id: string; version?: string }    // id matches OCR_ENGINE_ID; diagnostics only
{ type: "page"; page: number; total: number }       // optional, when the engine reads several pages
```

Request: the orchestrator facade (`services/ocr/orchestrator/facade.ts`, uncommitted on 12-02) should accept
`onEvent` on the request and call it on fallback and when the engine that produced the result is known. Today
the facade drops the field, so the fallback status is covered by unit tests
(`test/financial/recognitionEvents.test.tsx`) rather than end to end.

## 5. Deliberately left for later

- **Rails parity** (read-only in this stage): `receipt_parser.rb` lacks `taxIncluded`, `currenciesSeen`,
  quantity lines and `quantityCheck`; no Ruby port of `validateReceipt` or `readAccountScreenshot`; the
  website's account screenshot path still uses `public/account-capture.mjs` amounts (L4 remains on the web
  until either the .mjs adopts the reader or Rails ports it). Shared fixtures for the new rules can be
  extracted from `packages/finance-core/test/financial/*.test.ts` when Rails is ported.
- **Camera capture**: unchanged (`<input capture="environment">` on mobile WebViews, picker + drag-and-drop
  on desktop). Not verified on iOS/Android devices (no GUI automation allowed): NOT TESTED there.
- **Visual check** of the new panels in light/dark and at phone width: styles use tokens only, but no
  headless screenshot was taken in this stage (disk at ~5 GB; no browser download). NOT TESTED.
- Done in Stage C (§7): `ReceiptSuggestion.tsx` translated; per-field highlighting in `ImportPreview`.

## 6. Evidence

- Full client + packages suite on the working tree (2026-12-02): `cd clients/universal && npx vitest run
  --maxWorkers=2` → 156 files passed, 2 skipped; 1808 tests passed, 16 skipped. PASS.
- `npx tsc --noEmit -p clients/universal`: no errors in files I own; remaining errors are in other sessions'
  uncommitted files (`test/desktopOcr.test.ts`, `test/ocr-acceptance/browserNetwork.accept.ts`,
  `test/ocrOrchestrator/orchestrator.test.ts`).
- Commits: `2725bf5` (shared core), batch 2 (client) — see git log for `claude-fc3986bc-a5`.

## 7. Stage C (2026-12-02)

1. **Website account screenshots (live defect) — fixed.** `public/account-capture.mjs` is hand-written and
   shared by the website and the apps; Ruby does not classify amounts (`AccountCapture` only validates the
   confirmed batch, the screenshot endpoint only returns OCR lines). The reader is now generated from
   finance-core into `public/account-screenshot.mjs` (`node packages/finance-core/scripts/build-web.mjs`;
   freshness test `clients/universal/test/financial/webBuild.test.ts`), and `proposeAccounts(text, true)`
   takes the balance, currency and masked last four digits from it. Typed descriptions (no screenshot) are
   parsed exactly as before. The live web screenshot path is `/accounts-table.js` (React `AccountAssistant`
   + server OCR when `LocalOcr.available?`); it was rebuilt from a `git archive` of `c20578f` (accounts entry
   of `clients/universal/scripts/build-overview.mjs` only), so no uncommitted work is bundled. The legacy
   `[data-capture-options]` mount in `finance-assistant-web.mjs` is not rendered by any view; its 0.65
   confidence filter is dead code (not edited: file not claimed). Commits `c20578f`, `89a13cd`.
   **Correction `d765567` + rebuilt bundle `02812ff`:** `c20578f` shipped two regressions that the existing
   `financeAssistant.test.ts` / `accountSubtypes.test.ts` catch (I had not run them before committing): a
   statement balance beside a credit limit was proposed, and whole amounts gained ".00". Now amounts keep
   their printed form and these forms get the current balance only (`screenshotBalanceText(..,
   { currentOnly: true })`).
2. `ReceiptSuggestion.tsx` translated (`src/i18n/receiptSuggestion.ts`, six locales, parity-tested).
3. `ImportPreview`: date, description and amount cells carry `data-status` from `statementFieldChecks`
   (amount cell also reflects direction, currency and balance findings) with a screen-reader note; styles in
   `components/ocr/recognition.css`.
4. Rails receipts: ingestion never writes an amount to the ledger. `record!` is an explicit person action;
   the only automatic step is `ReceiptReconciler#process` linking an *exact*, unambiguous match to an existing
   bank entry when `receipt.confident?` (confidence ≥ 0.8 on merchant/date/total and no blocking parser issue
   such as `totals_inconsistent`). The bank row's amount stays authoritative and the link is undoable.
   **Follow-up (not done):** port `validateReceipt` to Ruby with shared fixtures and require it in
   `auto_link_allowed?`, so the auto-link gate rests on the receipt's arithmetic rather than on engine
   confidence.

Rails evidence (from a `git archive` of HEAD, local test DB): `test/integration/finance_accounts_assistant_test.rb`
9 runs, 0 failures — PASS. `test/services/finance/account_capture_test.rb` has 3 errors
(`AccountCapture::Invalid`) on HEAD; I changed no Ruby, and these errors are not caused by this work (likely
the shared test DB carrying other sessions' uncommitted migrations) — reported, NOT investigated further.
`receipt_contract_test.rb` and `receipt_reconciliation_test.rb` PASS.

Stage C Vitest evidence (working tree, `--maxWorkers=2`, after `02812ff`): 165 files passed, 1 failed, 2
skipped; 1936 tests passed, 1 failed. The failure is `packages/billie-commands/test/webBuild.test.ts`
(`public/billie-command.*` not fresh) — another session's uncommitted `packages/billie-commands` /
`public/billie-command.js` edits (claimed by `claude-8ddbd211`), not this work.

## 8. Stage D (2026-12-02)

1. **`account_capture_test.rb` errors — cause found and fixed (`ffbd11b`).** They reproduce on a clean
   `git archive HEAD` with a freshly created isolated database, but only between 00:00 and 12:00 UTC: the
   tests dated balances with `Date.current` (UTC) while `AccountCapture` refuses dates after
   `User#finance_today` (the person's own date since `4ac2d94`), and the factory user's zone is UTC−12. The
   product rule is right; the tests now use `@user.finance_today`, plus one test pinned at a fixed instant.
2. **`readLocalDocument` applies the shared OCR policy (`1e7f0a9`)**: `checkOcrImage` before any engine
   lookup and for rendered pages (`too_large`), page count from the PDF structure before text is read or a
   page rendered, against `checkOcrPageCount(count, documentType)` and the caller's limit (`unsupported`).
   New optional last parameter `documentType` (default `"generic"`). **Request to Agent 4:** pass
   `"receipt"` from `services/receipt.ts` (claimed by A4); today it passes the page limit 5, which has the
   same effect. Tests: `clients/universal/test/financial/documentPolicy.test.ts` (7).
3. **Ruby receipt validation in the auto-link gate.**
   - `app/services/finance/receipt_validator.rb` ports `validateReceipt`; shared fixture
     `packages/finance-core/fixtures/receipts/validate-cases.json` (35 cases) is replayed by
     `packages/finance-core/test/financial/receiptValidation.test.ts` and
     `test/services/finance/receipt_validator_test.rb`.
   - `receipt_parser.rb` now reports `taxIncluded` and accepts tax-inclusive sums, like `parse.ts`; two
     shared cases added to `parse-cases.json`.
   - `Receipt#confident?` now also requires `Receipt#reconciles?` (no invalid amount; when a subtotal is
     known, subtotal + tax − discount + tip is exactly the total). `ReceiptReconciler#auto_link_allowed?`
     calls `confident?`, so the gate is enforced there without editing `receipt_reconciler.rb`, which is
     claimed by `claude-6c7adf76`. The matcher's `confident:` input uses the same method, so an "exact"
     level also needs reconciling amounts. `test/services/finance/receipt_autolink_gate_test.rb` (5).
   - Behaviour change to note: a receipt printing a tip that is not in its total (which the parser accepts)
     is no longer linked automatically; the bank row is suggested and a person confirms.
   - Not ported to Ruby: `currenciesSeen`, quantity lines / `quantityCheck` (not needed by the gate).

Rails evidence (`git archive` of `d315b75b` + these files, freshly created isolated database
`untitled_application_test_a5clean`, dropped afterwards), all PASS:
account_capture 6 tests / 18 assertions; receipt_validator 36 / 116; receipt_autolink_gate 5 / 21;
receipt_contract 48 / 394; receipt_reconciliation 24 / 132; finance_receipt_decisions 4 / 55;
client_api_receipt_limits 3 / 7. 0 failures, 0 errors, 0 skips in each.
Vitest (targeted, working tree): 14 files, 211 tests passed. The full suite was not re-run by me in this
stage (the lead has Agent 4's full-suite count).
Reproduce: `TEST_ENV_NUMBER=_x RAILS_ENV=test bin/rails db:create db:schema:load && bin/rails test <files>`
from an export, then `bin/rails db:drop`.

## 9. On-device OCR for account screenshots in the apps (2026-12-02, replacement session)

Agent 4 found that `account_screenshot` had no client call site: `AccountBackend.recognize` existed only on the
website backend (server OCR). Now wired for the desktop/mobile apps:

- `clients/universal/src/accounts/screenshotOcr.ts` (new). `recognizeAccountScreenshot(file, signal?, options?)`
  reads the file with `readLocalDocument(bytes, name, () => ocrEngine("account_screenshot") ?? initOcrEngine("account_screenshot"),
  5, signal, onPage, onEvent, "account_screenshot")` (note: `onEvent` is the 7th parameter, the document type the 8th),
  and returns every recognised row as text, whatever its confidence. The assistant's existing
  `screenshotProposals` (finance-core `readAccountScreenshot`: never a limit or available credit as balance)
  makes the proposals, and the existing review → `createAccounts` step confirms. The module never touches the
  ledger. Errors map to `BackendError`: cancel → `aborted`, no on-device engine (or a non-device one) →
  `unavailable`, too large / unsupported / unreadable PDF → `invalid`, anything else → `failed`; a screen
  without text → `""` (the assistant says it did not understand).
- `accountScreenshotRecognizer()` returns `undefined` unless `ocrWorkflowEnabled("account_screenshot")`. With
  OCR off (Production default) the local backend therefore has no `recognize`, the assistant and
  `AccountsPage` show no screenshot affordance, and the OCR layer is never touched: behaviour unchanged.
- `backend.ts`: `recognize?(file, signal?)` — additive optional parameter; the web backend ignores it.
- Hook (`claude-e7c99098` released and then explicitly handed over AccountAssistant.tsx, localBackend.ts and
  backend.ts to this session, so applied here; the desktop page uses `bookAccountBackend`, which spreads
  `localBackend`, so `recognize` reaches it):
  `localBackend.ts` sets `recognize: accountScreenshotRecognizer()`; `AccountAssistant.tsx` passes
  `controller.signal` (the assistant's Cancel now stops a local read) and offers Try again with the same
  `File` after a failure (no re-pick). The exact patch was kept as
  `Patch for claude-e7c99098` below for the record.

Tests: `test/financial/accountScreenshotOcr.test.ts` (16, fake device engine: label-beside and stacked layouts,
limit / available credit / 可透支余额 / 授信余额 never a balance, empty screen, engine failure then retry with the
same file, page error = failure, cancel during and before a read, no/cloud engine, oversized/unsupported file
refused before engine lookup, ledger untouched by recognition + proposals, availability) and
`test/financial/accountScreenshotOcrOff.test.ts` (1: OCR off → recognizer undefined, direct call `unavailable`,
`ocrEngine`/`initOcrEngine` never touched). `ocrDeferral.test.ts` unchanged and passing.

Not done / NOT TESTED: real engines on a screenshot (no GUI, no installed app run); progress (`onPage`/`onEvent`)
is not yet shown by the assistant — it only has its own "ocr"/"identify" steps; `ocrStatistics()?.recordCorrection`
is not called from the review step. `test/receiptCapture.test.tsx` "reads a receipt on the device…" fails on a
pristine `git archive HEAD` too ('Coffee & tea' vs 'Food & dining', categories work) — not caused by this.

### Patch for claude-e7c99098

```diff
--- a/clients/universal/src/accounts/localBackend.ts
+++ b/clients/universal/src/accounts/localBackend.ts
@@ -9,6 +9,7 @@
 import { INSTITUTIONS, institutionDisplayName } from "../../../../packages/finance-core/src/institutions";
 import type { Account, AccountInput, UserInstitutionRow } from "../services/ledger";
 import type { CreditFacilityStore } from "../services/creditFacilities";
+import { accountScreenshotRecognizer } from "./screenshotOcr";
 
@@ -191,6 +192,8 @@
     },
+    // On-device OCR for account screenshots; undefined (no screenshot button) when OCR is off in this build.
+    recognize: accountScreenshotRecognizer(),
     refresh: options.refresh,
--- a/clients/universal/src/accounts/AccountAssistant.tsx
+++ b/clients/universal/src/accounts/AccountAssistant.tsx
-      const lines = await backend.recognize(selected);
+      const lines = await backend.recognize(selected, controller.signal);
-    } catch (error) { fail(error); } finally { end(); if (file.current) file.current.value = ""; }
+    } catch (error) { fail(error, () => void screenshot(selected)); } finally { end(); if (file.current) file.current.value = ""; }
```

## 10. Account origins handover (2026-12-03)

Commit `61c4b4e0` (its own commit, before the OCR commit):
`NewAccount.origins?: Record<string,string>`; `fromCaptureRow` forwards `row.origins`; `localBackend.createAccounts`
passes `batchOrigins(rows, source)` in the ledger batch context (only when a row has origins; a stated `"text"`
origin becomes `"screenshot"` for a screenshot batch, as `ledger.createAccounts` and Rails `AccountCapture`
accept only the source itself, `suggested`, `edited`, `unknown`). `bookAccountBackend.ts` (unclaimed) already
forwarded origins for its text path and delegates screenshots to `localBackend`. Billie Command review
(`9a89aab2`) and `followUp()` (`c9b1b84e`) are untouched; `test/accountIntelligence.test.tsx` passes.
Test: `test/accountOrigins.test.tsx` (5): assistant → createAccounts carries `edited/text/text` for name/currency/amount
after a name edit (the scenario of `test/system/finance_assistant_test.rb`), batchOrigins translation, origins stored
in the SQLite batch receipt for text and screenshot, unchanged receipt without origins.

**Regression at `10077120`, cause:** `d3da1978` made `web/accountsBackend.ts` send `r.origins`, but
`fromCaptureRow` dropped `CaptureRow.origins`, so the rebuilt `public/accounts-table.js` always sent `origins: {}`
and the audit event lost the reviewed provenance; `test/system/finance_assistant_test.rb` asserts
`["edited","text","text"]`. Fixed in source by `61c4b4e0`. **Still needed (not mine):** rebuild
`public/accounts-table.js` (claimed by `codex-release-artifacts`) from committed source and run the Rails system
test; not run here (NOT TESTED in Rails).

Note for the base-ledger integration (A4's native batch adapter): native manual and text foreign-currency accounts
need each account's own currency and exact integer minor-unit conversion (as `bookAccountBackend.legacyCents` does
with `decimalToMinor`/`toStorageCents`); `localBackend.createAccounts` still refuses non-book currencies and uses
`Math.round(Number(amount) * 100)`, which is only correct for the book currency at scale 2.
