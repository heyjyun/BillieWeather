# OCR threat model (Stage H10)

Date: 2026-12-08. Scope: the whole OCR data lifecycle, from capture to deletion. Method: read of the code on branch
`ocr-h3-h10` plus the executed checks listed in section 4. Everything not marked "ran" below was read, not executed.
Evidence is given as `file:line` (paths relative to the repository root). Another session was editing
`packages/finance-core/src/docintel/` while this review ran; engine findings carry the time they were measured.

## 1. Data and actors

| Asset | Where it exists | Sensitivity |
| --- | --- | --- |
| Original image / PDF page | device memory, `finance_receipts` file in ActiveStorage service `private_database` | high (card numbers, names, addresses) |
| Recognized text lines | device memory, request body, `finance_receipts.ocr_text` (plaintext), `extraction` jsonb | high |
| Parsed fields (merchant, total, last four) | Rails columns, SQLite | high (financial) |
| OCR models (PP-OCRv6 ONNX, Tesseract data) | `clients/universal/ocr-models/` (git-ignored), app bundle | integrity matters, not secret |
| Capture token (`bwc_...`), session bearer token | Shortcut / app | grants receipt creation |

Actors: the owner of the data; another signed-in user (tenant); a person or malware that controls a document being
scanned (hostile document); a compromised WebView (XSS in the client); someone with read access to logs, database
backups or Production database; an operator with the admin transfer feature; an external AI provider.

Trust boundaries: (B1) document to recognizer (untrusted pixels), (B2) WebView to Rust/native over Tauri IPC,
(B3) device to server over HTTPS, (B4) Rails app to database / log sink / storage, (B5) client to an AI provider.

## 2. STRIDE per stage

Legend for the last column: R = reversible, O = needs owner authorization (Production data, keys, migration or
Production deploy), A = autonomous (code and tests on `main`, Development only).

### S1. Upload / capture (web form, app, iOS Shortcut)

Assets: file bytes, text lines, bearer or capture token. Boundaries: B3.

| STRIDE | Threat | Existing control (evidence) | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| S | Stolen capture token creates receipts | digest-only storage, 365-day life, max 5 active, revocable (`app/models/finance/capture_token.rb:6-48`) | none new | keep | - |
| T | Declared MIME type lies | first bytes decide type (`app/services/finance/receipt_ingestion.rb:111-118`) | none | keep | - |
| R | No record of who sent what | `AuditEvent.record!` on create without text (`receipt_ingestion.rb:68`) | none | keep | - |
| I | OCR text in request logs | `filter_parameters` has `browser_document`, `ocr_text`, `extraction`, `file` (`config/initializers/filter_parameter_logging.rb:24`) | **`receipt.lines[].text` and top-level `text` are NOT filtered; ran: they print in clear** (F1) | add `:lines` and `/\Atext\z/` to the filter list | A, R |
| D | Oversized or flood uploads | 30/min per IP (`app/controllers/client_api/v1/receipts_controller.rb:21`), body cap before parsing (`:15-19, :27`), 10 MB file cap, 400 lines x 500 chars, 20 000 chars text (`receipt_ingestion.rb:14-16, :125-130`) | rate limit is per IP not per token | add per-user limit | A, R |
| E | Capture token reaches other API | token only accepted by this controller (`client_api/v1/receipts_controller.rb:37-42`, `capture_token.rb:1-5`) | none | keep | - |

### S2. Local temp files on device and server

Assets: image bytes. Boundaries: B2, B4.

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | Image left in a temp directory | macOS: bytes go over IPC and to the isolated worker on stdin, no file (`clients/universal/src-tauri/src/ocr.rs:34-58`, `src/ocr/vision_process.rs:232, 283-288, 351-352`). Mobile: base64 in memory (`plugins/billie-ocr/ios/Sources/OcrPlugin.swift:132`, `android/.../OcrPlugin.kt:284`). Server: `Tempfile.create` block form, deleted when the block ends (`app/services/finance/local_ocr.rb:33-41`); PDF read from `StringIO` (`receipt_ingestion.rb:151-160`) | Rack keeps multipart uploads in its own tempfiles until the request ends (framework default, not reviewed further). The Apple CLI reads a path argument (`ocr-apple/cli/main.swift:13`) but is only run by `LocalOcr` on its own tempfile. No temp-file sweeper at boot | document; optional startup sweep of `Dir.tmpdir/receipt*` on the server | A, R |
| I | Test scratch directories (`bw-vision-*`, `bw-prepare-*`) | only in `#[cfg(test)]`, removed in teardown (`vision_process.rs:409-420`, `preparation.rs:141-180`) | none | - | - |
| T | Env var `BILLIE_LOCAL_OCR_COMMAND` points at a hostile binary | needs operator control of the server environment; invoked with an argv array, no shell (`local_ocr.rb:82`) | none | keep disabled by default (it is: `local_ocr.rb:25-27`) | - |

### S3. On-device recognition (Apple Vision, PP-OCR ONNX worker, Tesseract, orchestrator)

Assets: pixels, model files. Boundaries: B1, B2.

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| T | Hostile image crashes or exhausts recognizer | image cap 40 MB (`ocr.rs:22, 39`), pixel-count refusal in Swift (`ocr-apple/BillieVisionOCR.swift:76-93`), worker process isolated, 2 workers, 8 pending, deadline, result cap 16 MB (`vision_process.rs:50-56, 284-294`) | mobile plugin command takes an unbounded base64 `String` (`plugins/billie-ocr/src/lib.rs:105-115`); Android has a pixel cap (`OcrPlugin.kt:295`), iOS not read | add a length check in the Rust plugin before crossing the bridge | A, R |
| T | Tampered model file | build: `fetch-models.mjs:33-41` verifies SHA-256 against `src/services/ocr/onnx/models/models.lock.json`; `ocrAssets.ts:41-53` ships a model only if the hash matches; manifest has SRI hashes (`ocrAssets.ts:185-197`); web service worker re-hashes every OCR asset on load (`clients/universal/public/ocr-sw.js:14, 48-77`). Ran: the four files in `ocr-models/` match the lock (section 4d) | the ONNX worker itself does not re-hash what it fetches (`onnx/worker.ts:13-17`); inside the desktop app only the bundle signature protects the files; ort wasm runtime is not in the lock file | optional runtime hash check in `workerCore` against the manifest; add `ort-wasm-simd-threaded.*` to the lock | A, R |
| I | Recognizer reaches the network | CSP `connect-src 'self' ipc:` (`tauri.conf.json:24`); engines refuse default CDN paths (`docs/qa/ocr/SECURITY_PRIVACY_AUDIT.md`, section "CSP compatibility") | none | keep | - |
| D | Hang in an engine | breaker, gate, deadlines in orchestrator; ONNX timeout code `onnx_timeout` (`railsOcrEngine.ts:20`) | not re-tested here | - | - |
| I | Stats written to localStorage | only counts, no text (`orchestrator/stats.ts:4, 221-228`) | none | keep | - |

### S4. Document understanding (`packages/finance-core/src/docintel`, safety layer, Dev shadow helper)

Assets: recognized text and coordinates. Boundary: the OCR result crosses a process boundary as JSON (B2, or Rails `JSON.parse` of the CLI output).

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| T | Crafted text changes a financial decision | H2 safety layer never authorizes a write: `ledgerWriteAuthorized: false` is a type literal (`src/docintel/safety/types.ts:187`). Ran: 522 hostile runs across analyze, assess and shadow, 0 authorizations (section 4a) | none | keep the literal type and the test | - |
| D | ReDoS, huge input | measured 17 pathological families, all linear on the final tree (section 4a) | no size cap in `analyzeFinancialDocument` (assess has `MAX_ASSESSED_ROWS`, `assess.ts:23`); it was super-linear in line count (F4), whitespace-quadratic (F3e) and threw on wrong-shaped JSON (F1e) at earlier moments of this review, all three gone in the final working tree, which is uncommitted work of another session | cap lines and total characters at the boundary (server already caps at 400 lines); keep the fuzz tests | A, R |
| T | Prototype pollution through keys in text | none needed; ran: `Object.prototype` unchanged after `__proto__`, `constructor` content and a JSON-parsed `__proto__` key | none | keep test | - |
| I | Shadow helper leaks text | `shadowFinancialSafety` returns codes, counts and ids only (`safety/shadow.ts:20-50`); helper is Dev-only (`clients/universal/src/services/ocr/shadowSafety.ts:16`, `import.meta.env.DEV`) and nothing calls it today (grep) | report fields `reasons`, `attention` are machine codes (read, not exhaustively verified) | if wired in, never serialize the `OcrResult` | - |

### S5. Local SQLite

Assets: statements, import templates. There is **no receipt or OCR-text table in SQLite**: `clients/universal/src-tauri/migrations/*.sql` has `import_templates` (`0004_universal_import.sql:100-110`: name, institution, header fingerprint, mapping body) and `import_staging_rows` (`:53`, deleted when the statement commits, `:95`). Receipts live only in memory on the device until the person presses Send (`clients/universal/src/services/receiptUpload.ts:1-7`).

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | SQLite file read by another process | OS file permissions, per-app data folder, Dev identifier separate (`SECURITY_PRIVACY_AUDIT.md`) | SQLite is not encrypted at rest (not reviewed in depth; outside OCR) | out of scope for H10; FileVault is the control | - |
| T | Template poisoning (bank mapping) | templates keyed by fingerprint; mapping goes through normal validation | not reviewed | - | - |
| E | Compromised WebView reads files | capability `default.json` grants `fs:allow-read-file`, `fs:allow-write-file`, `fs:allow-stat` with no explicit scope entry and no `fs` scope in `tauri.conf.json`; Tauri's fs plugin then permits only paths the person picked in a dialog (runtime scope), per the capability description | the exact runtime behaviour was not executed; it relies on plugin defaults | add an explicit deny scope (`$HOME/**` except picked files is the default; make it explicit) and test it | A, R |

### S6. Sync to the server

Two different things exist and must not be confused:
1. **Explicit receipt Send** (`receiptUpload.ts`): one receipt, a button, own server, bearer token, `credentials: "omit"`, same `client_request_id` for retries. Sends text lines, reviewed fields, engine id and the image if it is at most 8 MB (`receiptUpload.ts:11-13, 44-60`).
2. **Official account sync** (admin Dev/Production transfer, `app/services/official_account_sync/*`): includes `ocr_text` and `extraction` in the dataset (`catalog.rb:32`), scoped to one user (`dataset.rb:14-17`), packed with a fresh AES key wrapped by RSA-OAEP of the peer environment and signed (`archive.rb:54-64`, `:74-78`).

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | Text sent without consent | send is manual and pinned by `clients/universal/test/privacy.test.ts` (per file header) | none | keep | - |
| I | Archive intercepted | hybrid encryption plus signature (`archive.rb:54-78`) | `ocr_text` has no business value in a transfer (never read by the app) | drop `ocr_text` from the transfer field list | A (code), R |
| S | Admin transfer used by non-admin | controller inherits `Admin::BaseController` (not read further) | not verified | confirm admin check | - |
| T | Another user's data in an archive | every table scoped by `user_id` (`dataset.rb:14-17`, `:84`) | no OCR-specific test | add test (section 5, plan file) | A |

### S7. Rails storage (`finance_receipts`)

Assets: `ocr_text` text column (`db/schema.rb:2055`), `extraction` jsonb (`:2056`), file in `private_database`. Boundary: B4.

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | Database dump, backup, or read-only DB access exposes OCR text | transport TLS and provider-level disk encryption (not verified here) | **`ocr_text` is plaintext (F2-storage)**. Written at `receipt_ingestion.rb:51-53` (limit 20 000 chars). No reader exists in `app/`: grep finds only the write and the sync catalog. The text is therefore stored but unused | stop storing it, or encrypt it (see `OCR_TEXT_PROTECTION_PLAN.md`) | steps 1-2 A; steps with data or keys O |
| I | Cross-tenant read | every controller query is scoped: `current_user.finance_receipts.find` (`app/controllers/finance/receipts_controller.rb:114`), `Receipt.where(user_id: current_user.id)` (`client_api/v1/receipts_controller.rb:33`), `User has_many :finance_receipts` | existing tests cover only the match-decision path (`test/integration/finance_receipt_decisions_test.rb:62-69`); no test for show/file/update of another user's receipt. **Could not run Rails tests: local test database does not exist** | add tests (written, not applied, in the plan) | A |
| I | File download across users | `file` action uses `@receipt` from the scoped finder, CSP `sandbox`, `nosniff`, content-type allowlist (`receipts_controller.rb:72-79`) | none | keep | - |
| T | Mass assignment of `ocr_text` | `EDITABLE` list excludes it (`app/models/finance/receipt.rb:23`), ingestion sets it directly | none | keep | - |
| R | Deletion | `User has_many :finance_receipts, dependent: :destroy` (`app/models/user.rb:69`); file `dependent: :purge` (`receipt.rb:30`) | no retention limit on `ocr_text` | retention step in the plan | O |

### S8. Server-side OCR (`app/services/finance/local_ocr.rb`)

Off unless `BILLIE_OCR_ENABLED=1` and `BILLIE_LOCAL_OCR_COMMAND` is an executable (`local_ocr.rb:22-31`). Nothing is sent to a third party (header comment, `:3-5`).

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| D | Slow or huge engine output | timeout 20 s, output cap 8 MB, stderr cap 64 KB, own process group killed on timeout (`:13-16, :81-110`) | none | keep | - |
| E | Command injection | argv array, no shell; arguments are fixed languages plus a Tempfile path (`:33-41`) | none | keep | - |
| I | Image left on disk | removed by `Tempfile.create` block (`:33-41`) | none | keep | - |

### S9. Logs and telemetry

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | OCR text in Rails request log | see S1; SQL bind values filtered through `Receipt.filter_attributes` for `ocr_text` and `extraction` (`test/integration/finance_browser_ocr_test.rb:45-52`) | **F1: unfiltered `lines` and `text` parameters.** Ran with a stand-alone `ActiveSupport::ParameterFilter` loaded from the real initializer: `{"receipt"=>{"lines"=>[{"text"=>"CANARY..."}]}, "text"=>"CANARY..."}` stays in clear | add `:lines`, `/\Atext\z/` (verified to give `[FILTERED]` for both) | A, R |
| I | Sentry | `before_send` filters with the same list (`config/initializers/sentry.rb:12-16`); the gem is not installed (comment `:3`) | inherits F1 | same fix | A |
| I | Client logging | none: no `console.*` in `src/services/ocr*`, `receipt*`, `railsOcr.ts`, `docintel`; no `println!`, `tracing`, `NSLog`, `os_log`, `Log.*` in `src-tauri/src/ocr*`, `ocr-apple`, `plugins/billie-ocr`. Only `fetch-models.mjs` (build script) prints file names. The Swift CLI prints OCR JSON to stdout by design (`ocr-apple/cli/main.swift:14-17`) and `LocalOcr` reads it | none | keep | - |
| I | Rails app code logs | `Rails.logger` appears only in `app/jobs/account_security_delivery_job.rb:9` and `app/jobs/finance/budget_maintenance_job.rb:38`, neither with receipt data; none in receipt or OCR services | none | keep | - |
| I | Production log level | `RAILS_LOG_LEVEL` default `info`, STDOUT (`config/environments/production.rb:37-41`) | at `debug`, SQL would log, but binds are filtered | keep default | - |

### S10. AI features: can OCR text reach an external AI provider?

Finding: **no path was found that sends OCR text or file bytes to any AI provider.** Evidence:
- Server: the AI tools read only counts of receipts awaiting review: `app/services/ai/financial_reads.rb:19, 280` (`Finance::Receipt.awaiting_review_for(@user).count`). `ai/tools.rb:24` only names the tool. `ocr_text` has no reader outside ingestion and the sync catalog (grep of `app/` and `lib/`).
- Client: the only receipt-related AI call is `components/ReceiptSuggestion.tsx:19-37`, used at `pages/Receipt.tsx:402`. It sends the **merchant label** after `cleanForAi` (drops e-mails, strips every digit run, strips symbols, cut to 80 characters, `packages/finance-core/src/categories.ts:16, 62-72`), after `sensitive()` rejection of credential-like text (`services/ai/sensitive.ts:20-22`), after a per-call destination preview the person confirms (`featureTasks.ts:20-27, 36-39`). Direction and category names are the only other fields.
- Managed server AI versus custom provider: routing in `services/ai/router.ts:223-229` states classification and receipt fields never carry amounts or the ledger.
- Residual risk: the merchant label is OCR-derived and may hold a name or address fragment that survives `cleanForAi`. The person sees the exact text before sending (`ReceiptSuggestion.tsx` renders `text`). Acceptable; document it.

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | OCR text sent to provider | minimization plus preview (above) | a future feature could pass `ocr_text` | add a test that no AI payload builder references `ocr_text`, `lines` or `file` | A |

### S11. Deletion, export, backups

| STRIDE | Threat | Existing control | Gap | Recommended control | Fix class |
| --- | --- | --- | --- | --- | --- |
| I | Deleted account leaves OCR text | `dependent: :destroy` on receipts, purge of file (`user.rb:69`, `receipt.rb:30`) | database backups and Neon point-in-time history keep deleted text until they expire (not verified) | encrypt `ocr_text` so history is unreadable after key retirement | O |
| I | Export includes OCR text | official sync catalog (`catalog.rb:32`) | see S6 | remove from transfer | A |
| R | Receipt dismissed or duplicate keeps text forever | no retention rule | none | purge `ocr_text` after the receipt is reviewed (plan step 3) | O when applied to existing rows |

## 3. Findings, ranked

| ID | Severity | Finding | Evidence |
| --- | --- | --- | --- |
| F1 | High | OCR lines and Shortcut text are written to the request log in clear: `filter_parameters` has no `lines` or `text` | `config/initializers/filter_parameter_logging.rb:6-25`; ran `pf.rb` (stand-alone filter) 2026-12-08 |
| F2s | Medium | `finance_receipts.ocr_text` plaintext, never read by the app | `db/schema.rb:2055`, `receipt_ingestion.rb:51-53` |
| F3s | Medium | No test that user A cannot read, update or fetch the file of user B's receipt; Rails tests could not run here (no local test database) | `test/integration/finance_receipt_decisions_test.rb:62-69` is the only cross-user test |
| F4 | Medium (fixed in tree) | Engine time was super-linear with line count and has no input cap: committed engine 0.65 / 1.2 / 3.0 / 6.6 s at 2500 / 5000 / 10 000 / 20 000 lines; the 03:55 working tree 0.34 / 0.82 / 4.4 / 29.7 s at 625 / 1250 / 2500 / 5000 lines (x5 to x7 per doubling); the 04:05 tree is linear again (0.36 / 0.63 s at 1250 / 2500). The cap itself is still missing | test `H10-F2 regression` in `packages/finance-core/test/docintel/security/fuzz.test.ts` |
| F5 | Low | `ocr_text` and `extraction` travel in the admin account transfer though the app never uses them | `official_account_sync/catalog.rb:32` |
| F6 | Low | Model files are verified at build and, on web, by the service worker, but not by the ONNX worker; ONNX runtime wasm is not in the lock | `onnx/worker.ts:13-17`, `models.lock.json` |
| F7 | Low | Mobile plugin takes an unbounded base64 string; Rust side has no length check | `plugins/billie-ocr/src/lib.rs:105-115` |
| F8 | Low | Tauri `fs:allow-*` permissions rely on default runtime scope; not executed | `capabilities/default.json:23-25` |
| F9 | Low | Rate limit per IP only | `client_api/v1/receipts_controller.rb:21` |
| F1e | Low (fixed in tree) | Wrong-shaped OCR JSON (line without `words`, null line, non-string text) threw `TypeError` in `analyzeFinancialDocument` at 03:47-03:52; no longer at 03:58 after a concurrent uncommitted change | test `H10-F1 regression` |
| F3e | Low (fixed in tree) | Whitespace run between two tokens cost O(N^2) (16 000 spaces 470 ms) at 03:50; gone by 03:58. `lexical.ts:44` (`core`) is catastrophic on raw whitespace and relies on callers collapsing whitespace first (`lexical.ts:57, :166`) | test `H10-F3 regression` |

Negative results (checked, nothing found): `ledgerWriteAuthorized` never true; no prototype pollution; no `console.*` or native
logging of OCR content; no temp image files left by Rust or the server; no AI path with OCR text; `npm audit` clean.

## 4. Executed verification

All results are also in `tools/ocr-bench/results/h10-security.json`.

a. **Fuzz and malformed input** (ran): `packages/finance-core/test/docintel/security/fuzz.test.ts`, seed `0x48313`,
   Node 24.15.0 via mise, vitest 4.1.12. Final run: 61 passed, 0 failed, 0 expected-fail, 0 skipped. 522 recorded runs of
   `analyzeFinancialDocument` + `assessFinancialDocument` + `analyzeAndAssess` + `shadowFinancialSafety`
   (5 document-type hints each): 0 throws on the final tree, 0 `ledgerWriteAuthorized: true`, slowest run 0.96 s, shadow `status: "ok"` every time.
   The three engine findings were observed on the shared working tree while another session edited `analyzeFinancialDocument`; the committed engine at HEAD was not re-run separately. Seventeen pathological families were measured at 2000/4000/8000/16000 characters; all linear (last doubling ratio 0.1 to 1.8).
b. **Logging** (read plus ran the parameter filter): section S9.
c. **Temp files** (read): S2.
d. **Model integrity** (ran SHA-256 of `clients/universal/ocr-models/*`, compared to `models.lock.json`): all four files match
   (det `090f04ab...`, rec `6f327246...`, cls `e47acedf...`, dict `f7aa897c...`).
e. **Tenant isolation**: `bin/rails test` could not run. Ruby 4.0.10 via mise works and `bundle` resolves, but the test
   database does not exist (`ActiveRecord::NoDatabaseError`, PostgreSQL adapter). Following the brief, no infrastructure
   was created and no Rails test file was added. The proposed tests are in `OCR_TEXT_PROTECTION_PLAN.md`, step 8.
f. **Dependency audit**: `npm audit` in `clients/universal`: 0 vulnerabilities (info 0, low 0, moderate 0, high 0, critical 0);
   onnxruntime-web 1.31.1, tesseract.js 7.0.0, pdfjs-dist 4.10.38, pdf-lib 1.17.1. Rails side: pdf-reader 2.16.0, rails 8.1.4.1, rack 3.2.9, ruby-vips 2.3.0 listed in `Gemfile.lock`.
   `cargo-audit` and `bundler-audit` are not installed; not run (installing `cargo-audit` compiles a toolchain for several minutes; owner may approve). Rust: tauri 2.12.5, tokio 1.54.1, png 0.18.1 per `Cargo.lock`.
g. **Tauri command surface** (read):
   - `ocr_recognize_image` takes raw bytes only (`ocr.rs:35-37`), no path, so no traversal. Size 1 byte to 40 MB (`:22, :39`). Languages header: at most 128 chars of `[A-Za-z0-9,-]` and page at least 1 (`:48`), job id required (`:47`). `ocr_cancel_image(job)` and `ocr_status`, `ocr_prepare`, `ocr_capabilities` take no data that is used as a path.
   - Plugin `plugin:billie-ocr|recognize(_job)` takes base64 `image: String`, page, languages (`plugins/billie-ocr/src/lib.rs:105-115`), no path.
   - A compromised WebView can therefore make the OCR commands read nothing from disk; it can only submit bytes it already holds, and cause up to 2 workers and 8 queued jobs of CPU (`vision_process.rs:54-56`). Wider exposure is the generic `fs:allow-read-file` plus `core:default` (F8).
   - CSP (`tauri.conf.json:24`): `script-src 'self' 'wasm-unsafe-eval'`, no remote scripts.

## 5. Owner authorization summary

Autonomous and reversible (code and tests on `main`, Development only): F1 filter fix, step 1-2 of the protection plan, tests, F5, F6, F7, F9.
Needs owner authorization: anything that migrates or rewrites existing `ocr_text` (encryption of existing rows, truncation, retention purge, schema migration), any change to encryption keys or Secret Manager, and any Production deploy. These are marked "O" in `OCR_TEXT_PROTECTION_PLAN.md`.
