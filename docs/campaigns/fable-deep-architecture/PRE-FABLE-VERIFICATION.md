# Pre-Fable verification report

Independent Verification Lead `claude-b2962c5e-vl2`, running as model id **`claude-opus-5-5`** (Opus 5.5). Test tag
`fdv2` (the phase-1 export and databases of `claude-b2962c5e-vl`, model `claude-fable-5-2`, are reused where stated).
No product code is edited by this agent. Defects go below with a reproduction and the owning workstream.

Status: **IN PROGRESS**. Last update 2026-12-10 13:10 CST.

## 1. Baseline at `468f69e1` (completing phase 1)

Phase 1 (`VERIFICATION-REPORT.md`) ran every suite in the export `…/scratchpad/fdv/base` (and `…/fdv/opsbase` for the
ops tests) but stopped before filling in the Rails and identity rows and before classifying the failures. Its logs
(`…/scratchpad/fdv/logs/`) were read for this table; the reruns marked "vl2" were made by this agent. Load is the
1-minute load average on the 12-core machine.

| Suite | Tests | Fail | Err | Skip | Duration | Load | Source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rails full suite (`bin/rails test`, DB `untitled_application_testfdv`) | 4177 (1 032 720 assertions) | 0 | 0 | 5 | 51 min 50 s | 22 → 2 | phase-1 log `rails_full.log` |
| identity-api pytest (`bw_identity_fdv_test`) | 306 | 0 | 0 | 1 (`IDENTITY_RAILS_COMPAT` not set) | 7 min 14 s | — | phase-1 `identity2.log` |
| ops Python (`ops/test_*.py`, `ops/cloud-run`) | 220 (+41 subtests) | 0 | 0 | 0 | 21.6 s | 10 | phase 1 |
| ops shell (`ops/test_main_commit_claims_hook.sh`) | 1 script | 0 | 0 | 0 | 0.9 s | 14 | phase 1 |
| Cloudflare `node --test` (all files) | 69 | 0 | 0 | 1 | 0.2 s | 14 | phase 1 |
| Cloudflare + local-production pytest | 261 | 3 → **1** | 0 | 57 | 4 min | 50 → 132 | phase 1; vl2 rerun with history |
| billieforecast pytest | 55 | 0 | 0 | 3 | 3.7 s | 14 | phase 1 |
| Universal Client `tsc --noEmit` | pass | | | | 15 s | 10 | phase 1 |
| Universal Client vitest, run 1 (symlinked `node_modules`) | 4549 / 399 files | 1 | 0 | 25 | 508 s | 10 → 65 | phase 1 |
| Universal Client vitest, run 2 (cloned `node_modules`) | 4549 / 399 files | 12 (11 files) → **0** | 0 | 25 | 1354 s | 60 → 26 (peak ~67) | phase 1; vl2 rerun |
| `packages/*` tests | inside the vitest runs (`include: ../../packages/*/test/**`) | | | | | | |
| Native shell `cargo test --locked -j 3` (WS12 toolchain, rustc 1.94.0) | 73 (69 lib + 4 `vision_worker`) | 0 | 0 | 0 | 211 s with build | 46 → 84 | phase 1 |

### 1.1 Failures, classified

| Failure | Class | Evidence |
| --- | --- | --- |
| vitest run 2: 12 tests in 11 files (`docintel/learning/apply`, `learning/simulation`, `safety/safety`, `security/fuzz` "1 MB of letters" 5428 ms > 5000 ms, `featureLibrary`, `manualBookkeeping`, `manualMode` ×2, `reports/generalReport`, `sidebarLayout`, `transactionsList`, `universalImport` 20 000 rows "within time") | **Flaky under load** (wall-clock budgets and the 30 s test timeout) | vl2 reran exactly those 11 files alone in the same export at 13:06 with load 72: **169/169 passed**, 88 s (`fdv2/logs/vitest_rerun11.log`). Run 1 of the same sources at lower load had none of them. |
| vitest run 1: `test/ocr/browser.real.test.ts > scanned-statement.pdf` "Invalid workerSrc type" | **Environment** (export recipe) | Symlinked `clients/universal/node_modules`; passes with an APFS clone (phase-1 VL-5). |
| `ops/cloudflare/test_activate.py::test_config_has_no_secrets_and_points_at_run_app` | **Deterministic baseline** (test drift) | `5d25b7ee` added `PRIMARY_ORIGIN_ZONE`, `RAILS_PRIMARY_ORIGIN`, `IDENTITY_PRIMARY_ORIGIN` to `wrangler.toml` without updating the test. Fails identically in a full-history repository (`fdv2/opshist`). Owner: the local-first migration lead on the Production Mac (ops/cloudflare is theirs; not WS-owned here). |
| `ops/local-production/tests/test_migration_upgrade.py::test_dry_run_plan_with_migrations_changes_nothing`, `test_schema_compat.py::test_deploy_gate_refuses_new_migrations_it_cannot_confirm` | **Environment** | `opsbase` is a one-commit repository; both tests read Git history (`<sha>~1`, `rev-list --before`). In `fdv2/opshist` (full history of `468f69e1`) they pass: 47 passed, 1 failed (the drift above). |
| Rails: 5 skips | expected | 2 Bullet Train scaffolding skips, `BudgetLifecycleTest` (`custom_range` not persisted, documented), 2 `GitSyncGuardTest` (no `.git` in an export). |

Not run at the baseline (by rule or no tooling): `npx vite build` (CONTRIBUTING lists it; build output only), any app
bundle, live services, `IDENTITY_RAILS_COMPAT=1` (needs a Rails schema in the identity database).

## 2. OCR browser test flake (`test/ocr/browser.real.test.ts`)

**Root cause (test infrastructure, not a product defect): the file's `afterAll` runs under Vitest's default 10 s hook
limit, but closing the browser under load regularly takes longer, up to Playwright's own 30 s graceful-close
fallback.** All 13 tests pass; the *file* then fails with `Hook timed out in 10000ms` at `afterAll` (line 105). That
is exactly the nightly review's "fails at file level, under load only; alone it passes 13/13".

Evidence (export `fdv2/ocr` of `468f69e1`, cloned `node_modules`, logs `fdv2/logs/ocr_*.log`, timings
`fdv2/logs/ocr_timing.tsv`). An instrumented copy (`browser.timing.test.ts`: same file, times `browser.close()` and
`server.close()`, hook limit raised to 300 s so the measurement itself cannot fail) and the unmodified file were run
alternately, alone, at ambient load (~72 on 12 cores, other agents) and with 24 extra busy-loop processes:

| Run | Load (1 min) | `browser.close()` | `server.close()` | Result |
| --- | --- | --- | --- | --- |
| timing copy, ambient | 72 | 291 ms | 14 ms | 13/13 |
| unmodified file, ambient | 72-75 | (not instrumented) | | 13/13 tests passed, **file FAILED: afterAll hook timed out (10 000 ms)** |
| timing copy, +24 busy loops | 75-128 | **30 021 ms** | 5 ms | 13/13 |
| unmodified file, +24 busy loops | 128-136 | | | 13/13 tests passed, **file FAILED: afterAll hook timed out** |
| timing copy, `--pool=threads`, +24 | 136-142 | **12 054 ms** | 4 ms | 13/13 |
| unmodified file, `--hookTimeout=60000`, +24 | 142-127 | | | **13/13, file passed** |
| timing copy, +12 busy loops | 114 | **30 018 ms** | 2 ms | 13/13 |
| context closed first, then browser, +12 (2 runs) | 117-123 | `context.close()` 9 / 11 ms, then `browser.close()` **30 026 / 10 510 ms** | 2-3 ms | 13/13 |
| launch option `__testHookBrowserCloseTimeout: 150000`, +12 (2 runs) | 122 | **30 019 / 10 390 ms** | 2 ms | 13/13 (the internal option is not passed through the client API, so the 30 s cap still applied: whether Chrome would ever exit on its own is not determined) |
| timing copy, burners stopped | 93 | 121 ms | 4 ms | 13/13 |

Over nine instrumented closes: 121 and 291 ms when the burners were off; under added load 10.4, 10.5 and 12.1 s, or the
30.0 s cap (four times). Any value above 10 s fails the unmodified file.

- 30 021 ms is Playwright's cap, not a coincidence: `browser.close()` races a graceful exit against
  `DEFAULT_PLAYWRIGHT_TIMEOUT = 3e4` and then SIGKILLs the browser (`playwright-core` 1.65.0,
  `lib/coreBundle.js` `closeOrKill`). So the close is bounded at about 30 s plus the kill; a hook limit of 60-120 s
  always covers it. The browser here is Google Chrome (`channel: "chrome"`, 158.0.8127.108), whose shutdown is
  slower than Playwright's headless shell.
- The pool does not matter (forks and threads both slow); the Vite server always closes in under 20 ms; Tesseract
  workers are terminated after every recognition (`tesseractEngine.ts` `finally { worker.terminate() }`), and the
  tests themselves have 120-240 s limits and never came close. No isolation problem: the failure needs no other test.
- Phase-1's separate `scanned-statement.pdf` failure ("Invalid workerSrc type") is unrelated: it comes from a
  symlinked `node_modules` (VL-5).
- WS12 reached the same diagnosis independently and committed **`3975e550`** at 13:40 (this file's `afterAll` gets
  120 s; every hook in the client suite gets a 30 s default). Verdict on that part of `3975e550`: **CONFIRMED** for
  this file (120 s > the 30 s cap + kill). **Residual (LOW, WS12):** the new global `hookTimeout: 30_000` equals
  Playwright's own 30 s cap, so any other hook that closes a browser still fails when the cap is hit (measured
  30 018-30 026 ms > 30 000 ms). The one such hook today is `test/ocr/railsBrowser.real.test.ts:78`
  (`afterAll(async () => { await browser?.close(); })`, opt-in: it runs only when a Rails origin is configured).
  Give it 90-120 s, or set the global hook limit to 60 s.

**Recommended fix** (WS12; not applied by this agent): `patches/vl2/ocr-browser-afterall.patch` (applies to
`468f69e1`): explicit `afterAll` limit of 90 s with the reason, and close the Vite server in a `finally` so a failing browser
close cannot leak the dev server into the rest of the run. Closing the browser context first was measured and does not
shorten the browser's exit, so it is not part of the patch. (`patches/vl/` named in the
task is claimed by the phase-1 label `claude-b2962c5e-vl`, so the patch is under this agent's `patches/vl2/`.)

## 3. Independent verification of the Opus nightly repairs (NIGHTLY_REVIEW.md §3 rows 1-38)

Verdicts: CONFIRMED (the stated defect is gone and adversarial variants hold), INCOMPLETE (the stated defect is
only partly gone, or a closely related path still shows it), REGRESSED (a later commit undid it). Adversarial tests
written for this report are in `patches/vl2/` (and `patches/vl/` for the phase-1 ones); each runs against an export
of `468f69e1`.

### 3.4 Universal Client (rows 35-38), verified by vl2

| Row | Repair | Verdict | Evidence |
| --- | --- | --- | --- |
| 35 | Report Studio tables are book data (`530b0829`) | **CONFIRMED** | `patches/vl2/row35_38_book_data.test.ts` (3/3 at `468f69e1`): a book holding only one `report_definitions` row counts as occupied, so another account cannot claim it; "delete all data" leaves 0 report definitions/snapshots/exports; an encrypted backup round trip restores the definition. At HEAD the lists are generated from `dataManifest.ts` (`dd903ea9`), whose test fails for any unclassified table. |
| 36 | Dimension sync: delete-and-recreate, swaps, over-long tags (`4ba8a979`) | **CONFIRMED** | `patches/vl2/row36_dimension_sync.test.ts` (5/5 at `468f69e1`): a three-way rotation keeps local ids and converges in one sync; a letter-case swap converges; delete-and-recreate combined with a swap in one download; a rename onto an unlinked local tag's name is skipped and counted, then lands once that tag is gone; a repeated download is a no-op. `65318669` later widened tags to 60 characters (section 4). |
| 37 | One failing loan-allocation command blocks the outbox (`78b22740`) | **INCOMPLETE** at `468f69e1`; completed by `9374bb23` | Code reading of `78b22740`: a 5xx still `throw`s out of `deliverCloudLoans`, so the commands behind it wait for up to `MAX_SERVER_ATTEMPTS` (5) runs, and after the fifth a command the website never refused becomes a `conflict` that can only be discarded (a valid split is lost unless the person re-enters it). The campaign commit `9374bb23` ("review of 78b22740") fixes both: later commands are delivered in the same run, server failures back off (`retry_at`) and end in a `held` state that can be re-sent with the same `client_key`. See section 4 for its verification. |
| 38 | Removed statements come back after restore or snapshot (`30cb76d6`) | **CONFIRMED** for the stated paths | Same test file: `web_sync_skip` survives an encrypted backup round trip; the snapshot path keeps it (`useFinance.tsx`, and `snapshotOwnership.test.tsx` passes at the baseline). Adjacent path not covered by the repair: "delete all data" at `468f69e1` still dropped `web_sync_skip`, so with download on the removed statements came back; `dd903ea9` (campaign) keeps it. |

### 3.5 Carried over from phase 1 (Fable verification lead, `claude-fable-5-2`)

Rows 6-7 **INCOMPLETE** (VL-4: eleven ways past the push/commit secret scan), 16 **CONFIRMED**, 17 **CONFIRMED**,
19 **INCOMPLETE** (VL-1: a revoked or expired platform OAuth token still authenticates `/api/v1`), 21 **CONFIRMED**,
24 **CONFIRMED**. Evidence in `VERIFICATION-REPORT.md` §2-3; not repeated.

## 4. Verification of this campaign's commits (`468f69e1..HEAD`)

Method: each product commit exported alone (`git archive <sha>`, cloned `client/node_modules`), its own test files plus
the adjacent ones named below run there, `tsc --noEmit` for client commits, and the diff read for financial and
security regressions. Logs: `fdv2/logs/cc_<sha>.log` (client), helper logs under `fdv2/a`, `fdv2/b`, `fdv2/c`.
Load at the time of each client run was 34-106 (1-minute average, 12 cores; other agents and another project's jobs).
A Fable item leaves the queue only on a CONFIRMED verdict here.

### 4.1 Universal Client commits (vl2)

| Commit | Area | Verdict | Evidence |
| --- | --- | --- | --- |
| `6d2c30c5` budgets follow category rename/merge/remove (F4 device half, WS06) | budgets | **CONFIRMED** | Own + `test/budget*`, `categoryHierarchy`, finance-core `budgetCategoryRewrite`/`budgetRestatement`: 25 files, 370/370; tsc clean. Diff: no `DELETE FROM budgets` remains; a slot collision archives instead of deleting. Notes (LOW): the budget rows are read before the write transaction opens (single-writer device, acceptable); a corrupt `budget_plans.document` makes the rename throw (fails closed). |
| `dd903ea9` data manifest: backup/restore/deletion/ownership (WS10) | backup, ownership | **CONFIRMED** | Own + `dataTablesCoverage`, `webSync`, `snapshotOwnership`: 6 files, 77/77; tsc clean. Diff: v1 backups still restore; unknown table/column now "newer version"; the owner digest is unkeyed, so it guards against mistakes, not against a deliberate edit (the commit says so). Also fixes the row-38 adjacent path ("delete all data" keeps `web_sync_skip`). |
| `65318669` tags up to 60 characters; SQLite migration 0038 rebuilds `tags` | SQLite migration | **CONFIRMED** | Own (`migration0038TagLength`, `schemaConstraintParity`) + `webSync`: 46/46; tsc clean; native test `a_schema_37_book_with_tags_keeps_every_row_across_the_tags_rebuild` in the final `cargo test`. Diff: every table referencing `tags`/`tag_rules` (`transaction_tags`, `account_tags`, `tag_rules`, `tag_rule_suppressions`; checked in all 38 migrations) is copied aside with all columns and restored; no other FK targets them; the only triggers on them are history triggers gated on an open edit group; `sqlite_sequence` high-water mark kept. |
| `3fe826e7` migration0038 test independent of later migrations | test | **CONFIRMED** | 9/9 at its commit. |
| `42806550` app sign-up: 8-digit code typed into the starting client (F3, WS04) | identity | **CONFIRMED as a client half; F3 NOT closed by it** | `register`, `privacy`: 113/113; tsc clean. At this commit the identity service did not send `verification: "link_code"` (the server half was uncommitted WIP), so the client stayed in the old link mode: inert, not harmful. The server half landed in `66285ae4` (section 4.2). |
| `9e606b77` settlement / recurring-match failure reloads website state | settlement UI | **CONFIRMED** | `cloudReviewReload`: 2/2; tsc clean. |
| `8eddaf10` lost reply of a shared-classification change not shown as a conflict (N-H3, sync) | sync | **CONFIRMED** | `cloudAccountClassification`: 14/14; tsc clean. Diff: 401/408/425/429/5xx keep the change pending; other 4xx re-read before deciding. Note (LOW): a `merge` is judged "already applied" when the source row is gone and the target exists, which is also what a removal on another device looks like; the change is then dropped silently instead of shown. |
| `9374bb23` held loan splits, later splits still delivered (completes row 37) | loan allocations | **CONFIRMED** | `cloudLoanQueue`: 11/11; tsc clean. Replays keep the same `client_key`. |
| `40a2b4b3`, `8973e637` test hardening | tests | **CONFIRMED** | 6/6, 7/7. |
| `07b83a2c` command interpretation retries a lost reply with the same request id (WS09) | command/AI | **CONFIRMED as a client half** | `commandApi` + `test/command*`: 10 files, 112/112; tsc clean. Never a second provider call. At HEAD the server's committed duplicate handling answers `plan: nil, code: "duplicate_request"` (it does not return the stored plan or `pending: true`), so a retried lost reply ends as a failure message until the WS09 server half lands; no harm, no double charge. |
| `decf7c89` settlement reversal restores the prior lifecycle; SQLite 0039 (PWA-199 device half, WS07) | settlement, SQLite migration | **CONFIRMED** | Own + `test/history`, `backup`: 5 files, 112/112; tsc clean. Adversarial `patches/vl2/decf7c89_settlement_reversal.test.ts` 3/3: reversing the *final* allocation while an earlier partial remains leaves `partially_settled` (not settled); `final`/`prior_lifecycle` survive backup and restore and the restored book reverses to the remembered state; a tampered impossible `prior_lifecycle` falls back to awaiting the bank. Migration is additive (two nullable columns with CHECKs), history images backfilled. |
| `47ac267f` a trashed bank row is not brought back by an overlapping statement (PWA-030 device half) | import/dedupe | **CONFIRMED** | `universalImport`, finance-core `ledger`: 74/74; tsc clean. Removing a statement hard-deletes its rows, so a removed statement can still be imported again. |
| `3975e550` skipped-test reporter, hook limits (WS12) | tests | **CONFIRMED** (with the residual in section 2) | |

### 4.3 Sonnet backlog commits (lead request: clean export, shown failing before the fix)

| Commit | Verdict | Evidence |
| --- | --- | --- |
| `03f9ba9e` `Finance::IsoDate` (PWA-005) | **REGRESSED (new defect VL2-1)** | Clean export of `03f9ba9e`, DB `untitled_application_testfdv2`, load 35-52 (`fdv2/logs/r03f9ba9e.log`). Own + adjacent (`iso_date_test`, `finance_budgets_controller_test`, `finance_tax_department_test`, `client_api_tax_test`, `categories_controller_test`): 50 tests, 0 failures. Own test at the parent: 2 errors (module absent), so it does fail before the fix. **But** `patches/vl2/iso_date_long_input_test.rb`: 3/3 ERROR at `03f9ba9e` (`ArgumentError: string length (210) exceeds the limit 128`), including `GET /finance/budgets?on=<long>` raising instead of falling back to today and `Finance::Domain.entry_problems` raising instead of reporting `date_invalid`; at the parent `03f9ba9e~1` the same two behaviours pass. Still at HEAD. |
| `5e72e57b` folded search, guarded page reads, Recurring aria-labels (PWA-070/149/150) | **CONFIRMED** for search folding and labels; **INCOMPLETE evidence** for the stale-read guards | Clean export, load 53-57 (`fdv2/logs/c5e72e57b.log`): own + `test/accounts`, `test/recurring`, `budgets`, `budgetsWeb`, `transactionsList`: 19 files, 113/113; tsc clean. The two new test files fail against the parent's `src` (`recurringA11y` label assertion; `searchFold` module absent). The `live` guards in `Transactions.tsx`/`Accounts.tsx` have no test that reproduces an out-of-order or failing read; code reading finds them correct. Observation (LOW, hypothesis): on a failed read `Accounts.tsx` now replaces the FX subledgers with empty maps, so a transient read error shows balances without their native-currency detail instead of the previous values. |

## 5. Final HEAD comparison

Pending.

## 6. Defects found

### VL2-1 (MEDIUM, regression) `Finance::IsoDate` turns an over-long date parameter into a 500: owner: the Sonnet backlog (WS06/WS07 code paths)

- **Introduced by** `03f9ba9e`. `Date.iso8601` raises a plain `ArgumentError` ("string length (N) exceeds the limit
  128") for input over 128 characters; that is not a `Date::Error`. The code it replaced rescued `StandardError`;
  `IsoDate` rescues only `Date::Error, TypeError`.
- **Affected at HEAD**: `budgets_controller.rb:33` (`?on=`), `categories_controller.rb:378,382` (`date_from`,
  `date_to`), `Finance::Domain.entry_problems` (`domain.rb:184`, raised instead of `date_invalid`, so every caller that
  validates an entry date gets an exception), and `tax_overview_controller.rb:16,46` (probably caught by
  `rescue_tax_errors`, which handles `ArgumentError`; not run).
- **Reproduction**: `patches/vl2/iso_date_long_input_test.rb` (copy to `test/vl2/` in an export): 3 errors at
  `03f9ba9e` and HEAD; at `03f9ba9e~1` the budgets and Domain cases pass.
- **Suggested repair**: `rescue ArgumentError, TypeError` (Date::Error is a subclass), or return nil when
  `value.length > 128` before parsing; add the long-input case to `iso_date_test.rb`.


## 7. Resources left for cleanup

Pending.
