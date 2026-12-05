# Agent F5: product integration and financial UX (Stage F)

Label `claude-fc3986bc-f5`. Lead `claude-fc3986bc`. Status: **done** (2026-12-05). All claims released.

## Commits

| Commit | What |
| --- | --- |
| `4464d2e1` | Recognition states across receipt, statement and account-screenshot import; correction statistics; exact native-currency account amounts |
| `9105d4db` | Settings › About "Open-source licences" (apps and website); notices for the Tesseract.js worker's bundled libraries |
| (this commit) | `public/accounts-table.js` rebuilt from committed source at `9105d4db`; this note |

## 1. Entry points (Data Hub direction)

- The module catalogue is moving `import` + `receipts` into `financial_data_hub` (uncommitted work of
  `claude-583ee38e`, who also holds `AddSync.tsx`, `modules.ts` and the catalogue). The app destination of the hub is
  the Import page, which already links to receipt capture. **No Receipt Scan navigation entry was added.** The receipt
  page is still reachable through the Import page and `#/capture/receipt`.
- Users never choose an engine. The engine id appears only in the closed "Technical details" disclosure.
- Ask Billie / Billie Command document input: **not added.** `AskBilliePanel.tsx` is claimed (and modified) by
  `claude-4f5bc6f7-history`. The Data Hub is the document entry point, so a second OCR entry in Ask Billie would
  duplicate it. If the owner wants one, it should hand the file to the Data Hub flow rather than run its own OCR.

## 2. Shared states (what is new in Stage F)

- `services/ocr/readLocalDocument.ts`:
  - `RecognizedReceipt.warnings` carries the OCR layer's `fallback_used` / `unverified_reading`. `parseOcrResult` drops
    them, so they are read from the raw result through a whitelist.
  - New event `{ type: "warning", code: "unverified_reading" }`.
  - The final engine id is emitted only if the engine did not name itself.
  - `observedEngine(engine, onEvent)` lets the statement import (finance-core `createOcrDraft` takes no listener)
    receive page, fallback and unverified events. Request and result pass through untouched.
- `components/ocr/progress.ts`: `unverified` flag. `Recognition.tsx`: `RecognitionNotices`, the post-read notice
  ("Read with the on-device backup method…", "Part of this document couldn't be double-checked…"), in six locales
  (`i18n/recognition.ts`).
- Receipt: notice in the review. An unverified reading marks every read value Uncertain, so the "I checked…"
  confirmation is required.
- Import: real progress (`RecognitionStatus progress={progress}`; it was `START` before). The notice shows above the
  review.
- Account screenshots: `AccountBackend.recognize(file, signal, onProgress)` adds page counts in the OCR step, and the
  notice shows on the review. The new strings are in `accounts/pageMessages.ts`. No OCR code or recognition i18n is
  imported into `AccountAssistant`, so the web `accounts-table.js` gains only strings.
- Cancel, retry with the same file, and fill-by-hand already existed (Stage C/D). Tests re-cover them.
- **`ocrStatistics()?.recordCorrection`** (`components/ocr/corrections.ts`) is recorded once per confirmed review,
  with counts only, never values:
  - receipt: on Save (fields recognition filled vs changed);
  - statement: on commit of an OCR draft (rows × date/description/amount vs the person's edits);
  - account screenshot: after a confirmed batch, through `AccountBackend.recordCorrection` (apps only).
  - Nothing is recorded for `pdf-text`, `manual`, or malformed ids.
  - Design choice: once per review, not per keystroke. Per-edit calls would inflate the denominator.

## 3. Nothing lost, nothing written early

Tests assert:
- no ledger row and no statistics before Save;
- a cancelled read keeps the document with Try again;
- a refused amount aborts the whole account batch before any write.

The account assistant keeps the typed text and the chosen file after a failed read (retry with the same file).

## 4. Exact foreign-currency amounts

- `exactStorageCents(value, currency)` in `accounts/localBackend.ts`:
  - parses the amount as a string at the ISO 4217 exponent (`currencyExponent`: JPY/KRW 0, USD 2, BHD/KWD 3);
  - converts to the ledger's fixed scale of 2 with `toStorageCents`;
  - refuses extra precision, a scale-2-unrepresentable fils, a decimal comma, or exponent notation, instead of
    rounding.
- It replaces both `Math.round(Number(x)*100)` sites in `localBackend`. The single-currency `localBackend` still
  refuses non-book currencies (pinned by `accountAssistant.test.ts`).
- `bookAccountBackend` (the app's backend) uses it for manual, text, AI and now also **screenshot** batches. Before,
  screenshots were delegated to `localBackend` and refused in a foreign currency. Keyed batch with
  `batchOrigins(rows, source)`.
- **Product limit, not changed:** the ledger stores only `CURRENCIES` (USD CAD EUR GBP AUD NZD SGD HKD CNY JPY). KRW,
  BHD and KWD accounts are refused as not storable. The converter handles them exactly (tested), so widening
  `CURRENCIES` later needs no conversion change.

## 5. Provenance and review paths

`accountOrigins.test` and `accountIntelligence.test` pass. `fromCaptureRow` origins, Billie Command review and
`followUp()` are unchanged.

## 6. Open-source licences

- `ABOUT_LABELS.fields.licences` (six locales) in `settings-registry.json` and the `AboutLabels` type.
- `AboutSection.tsx` links `/ocr/THIRD_PARTY_NOTICES.txt` (`target=_blank`).
  - **In Tauri** a link would navigate the whole window away, and the opener plugin only allows `https://*`. The
    click therefore shows the bundled file in place, in a same-origin `<iframe>` (CSP `default-src 'self'` allows
    it). Nothing loads until asked.
  - I first used `fetch`, but `privacy.test.ts` (claimed by `claude-fc42ea16-receivables`) allows network only in
    reviewed services, so I used the iframe instead.
- Website: `_about.html.erb` links the same path. `public/ocr/THIRD_PARTY_NOTICES.txt` is a tracked **symlink**
  (mode 120000) to the client copy. The Rails image contains `clients/universal` (only its node_modules is
  dockerignored), so there is one copy of the text. The browser reader `/finance-ocr/` (`publicDir: false`) ships
  Tesseract.js, its worker libraries and PDF.js, and had no notices before.
- Notices §1.7 and §3.13–3.16: bmp-js 0.1.0 (MIT), idb-keyval 6.3.0 (Apache-2.0), is-url 1.2.4 (MIT, no copyright
  line), regenerator-runtime 0.13.11 (MIT), wasm-feature-detect 1.10.0 (Apache-2.0), zlibjs 0.3.1 (MIT). These are
  the lockfile versions. MIT texts are verbatim from `node_modules`; Apache-2.0 refers to Part 2.
  `docs/legal/OCR_THIRD_PARTY_NOTICES.md` is in sync.

## 7. Web bundle parity

- Before Stage F work: `public/accounts-table.js` was byte-identical to a fresh build at `302bdcae` and contained the
  `origins` forwarding (`...e.origins?{origins:e.origins}:{}`).
- After `4464d2e1`, another session's `378a27f4` rebuilt it.
- After `9105d4db`, the only difference was the new `licences` label from the shared registry. I rebuilt it with
  `node clients/universal/scripts/build-overview.mjs public/accounts-table.js` in a `git archive 9105d4db` export.
  - The diff contains only those six strings.
  - No `localhost:`, `.env.VITE_`, `readLocalDocument` or `exactStorageCents` in the bundle.
  - `committedBundlesLoad.test.ts` passes.
- `test/system/finance_assistant_test.rb`: **NOT TESTED** (system test needs a browser; not run in this lean stage).

## 8. Evidence

- Vitest, working tree, `--maxWorkers=2`, the 32 files referencing changed modules: 305/307 passed. The 2 failures
  are `privacy.test.ts` hits on other sessions' files:
  - `src/pages/Reports.tsx` (uncommitted, `claude-681be306`);
  - `src/services/billieCredits.ts` (committed in c7923bdd).
- The same suites on a `git archive HEAD` + my files export gave the same result. Only `billieCredits.ts` was
  flagged there, so the failure is pre-existing on main and not mine. **Owner of `billieCredits.ts` /
  `privacy.test.ts` should add it to `NETWORK_FILES`.**
- New tests:
  - `test/financial/f5/fxAmounts.test.ts` (28);
  - `test/financial/f5/recognitionStates.test.tsx`;
  - `test/financial/f5/receiptReview.test.tsx` (real screen, sql.js);
  - `test/about.test.tsx` (+3);
  - `test/integration/ocr_notices_test.rb` (2).
- Rails (`git archive HEAD` + batch B files, isolated DB `untitled_application_test_f5`, dropped afterwards):
  `ocr_notices_test.rb` + `account_settings_test.rb`, 12 tests, 152 assertions, 0 failures. PASS.
- `npm run -s typecheck`: no errors in my files. The one error is in another session's
  `packages/reporting/test/export/office.test.ts`.

## 9. NOT TESTED

- Real engines and the Tauri app (no GUI, no app launch). In particular, the in-app notices frame was not seen in a
  WebView.
- Camera capture on devices.
- Visual check in light/dark and at phone width (tokens only).
- `test/system/finance_assistant_test.rb`.
- `vite build` of the client to confirm `/ocr/THIRD_PARTY_NOTICES.txt` in `dist` (disk policy). Vite's default
  `publicDir` copies it; `ocrAssetsPlatform` and the config are F1's.

## 10. Requests to other owners

- `claude-fc42ea16-receivables` / `privacy.test.ts`, and the Billie Credits owner: `src/services/billieCredits.ts`
  needs a `NETWORK_FILES` entry (fails on main).
- `claude-583ee38e` (Data Hub): the receipt page stays reachable through Import; keep `receipt` routed there when the
  catalogue lands.
- Product: storable `CURRENCIES` lacks KRW/BHD/KWD. That is a decision, not a defect of this work.
