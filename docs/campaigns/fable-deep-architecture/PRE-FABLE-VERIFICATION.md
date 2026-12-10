# Pre-Fable verification report

Independent Verification Lead `claude-b2962c5e-vl2`, running as model id **`claude-opus-5-5`** (Opus 5.5). Test tag
`fdv2` (the phase-1 export and databases of `claude-b2962c5e-vl`, model `claude-fable-5-2`, are reused where stated).
No product code is edited by this agent. Defects go below with a reproduction and the owning workstream.

Status: **STOPPED, handed over to Codex** (owner decision, 2026-12-10 ~14:45 CST). Section 8 is the handover.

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

### 3.1 Ops, release and push tooling (rows 1-14), verified by helper `claude-b2962c5e-vl2-a` (Opus, `claude-opus-5-5`)

Scripts in `patches/vl2/a/`; each takes an export path. Throwaway repositories only.

| Row | Verdict | Evidence |
| --- | --- | --- |
| 1 `main-commit` path normalisation (`0bd92ee8`) | **INCOMPLETE** | `row01_main_commit_paths.sh`: at `468f69e1` the wrapper committed a claimed file through 9 other spellings (`app/../app/x.rb`, `app//x.rb`, globs, `.`, `:(top)`/`:/`/`:(icase)` pathspec magic, an absolute path through the `/tmp` symlink); `36dc80ac` (campaign) refuses all of them. **Still open at HEAD:** a migration is committed without the `db/schema.rb` claim when named as a directory (`db/migrate`, `db`, `db/`, `db/migrate/`, or `migrate` from inside `db/`); the claims hook has no migration rule (VL2-2). |
| 2 `migrate` needs the regression (`edb1ba61`) | **CONFIRMED** | In `NEEDS_REGRESSION` at HEAD; its test passes. |
| 3 destructive-migration classifier (`3d290f84`) | **INCOMPLETE** | `row03_migration_safety.py` (repo Ruby through `mise exec`): 59 of 65 destructive forms caught, including every splat/braced form. Missed: `add_column … null: false, default: nil`; `null: (false)`, `null: !true`, `null: CONST`; `add_column :t, :pk, :primary_key`; `add_column … if_not_exists: true` followed by a unique `add_index` on existing data. Unchanged at HEAD (VL2-3). |
| 4 build inputs (`822acb66`) | **CONFIRMED** | Both paths still in `build-release.sh` at HEAD. |
| 5 dirty tooling refused (`641fca8e`) | **INCOMPLETE** at `468f69e1`; fixed at HEAD by `24e2a292` | `row05_ignored_pyc.sh`: a gitignored `ops/__pycache__/infrastructure.cpython-313.pyc` with the source's mtime and size passed the clean check and ran when `release_db` was imported. At HEAD stages run from an export with no `__pycache__`, and extra files are flagged. Residual: read-only stages of commits from before the pinning still use the git-status check. |
| 6-7 push/commit secret scan (`d6709b22`) | **INCOMPLETE** | Phase 1 VL-4 (reused). |
| 8 pushed-blob size (`d6709b22`) | **CONFIRMED** | `row08_push_blob_size.sh`: added-then-deleted blob, one only on a merged side branch (non-ASCII path), one dropped in the merge, a different blob on an allowlisted path, 6.5 MB of zeros: all refused at both commits. Note: with `push.followTags`, annotated tag messages go out unscanned. |
| 9 allowlist strips only the match (`d6709b22`) | **CONFIRMED** | `row09_secret_guard_allow.sh`: fixture plus key on one line refused in staged, range and tree modes. At `468f69e1`, `tree` mode on macOS let a key through on a line with a Latin-1 or invalid UTF-8 byte (`sed: RE error: illegal byte sequence`); fixed at HEAD by `b7f12f57`. |
| 10-13 release classification, rollback target, recovery guidance, Stable backups (`1ad9ad45`) | **CONFIRMED** | Diff reviewed; `test_release_policy`, `test_deploy_prod`, `test_release_recovery`, `test_stable_backups` pass at `468f69e1` and at `24e2a292`/`85fe44a1`. |
| 14 Worker strips `X-Request-Id` (`88bb96b5`) | **INCOMPLETE** | `row14_worker_request_id.mjs`: case variants and duplicates are stripped, but `X_Request_Id` and `x-request_id` are forwarded; `row14_puma_underscore.rb` (Puma 8.1.2 + `ActionDispatch::RequestId`): `X_Request_Id: forged` becomes the request id. Not verified: whether Cloudflare and Google's front end pass underscore header names (needs a live check, not run). VL2-4. |

### 3.2 Rails and identity repairs (rows 15-34), verified by helper `claude-b2962c5e-vl2-b` (Opus, `claude-opus-5-5`)

Every target commit is in `468f69e1`, and `git diff 468f69e1 HEAD` over the files they touched is empty, so each verdict
holds at HEAD. Tests in `patches/vl2/b/` (Rails: copy to `test/vl2b/`; pytest: `services/identity-api/tests/`), DB
`untitled_application_testfdv2b`. Rows 16, 17, 19, 21, 24: section 3.5.

| Row | Verdict | Evidence |
| --- | --- | --- |
| 15 fenced streaming bodies | **CONFIRMED** (latent gap, WS08) | `vl2b_fenced_body_test.rb` 6/7: epoch restored after a mid-stream exception, `close` stays fenced, BodyProxy and fibers keep the epoch, a lazy write against a fence owned elsewhere raises `Fenced` with 0 rows; `ActionController::Live` threads copy the epoch. Gap: `FencedBody` hides `#call`, so a Rack 3 callable-only streaming body would break in write mode; no app code uses one. |
| 18 NUL/oversized passwords refused | **INCOMPLETE** (WS04) | `vl2b_nul_password_paths_test.rb`: app API, nested/overlong website passwords and account deletion are 4xx, but `PATCH /app/settings/password` and `PUT /users/password` (reset) with a NUL new password give 500 (`ArgumentError: string contains null byte`, `settings_controller.rb:80`). VL2-5. |
| 20 assertion not logged | **CONFIRMED** | `finance_parameter_logging_test` passes; no other path logs it. |
| 22 recurring-rule FK on deletion | **CONFIRMED** | `vl2b_recurring_rule_fk_paths_test.rb` 4/4 (DataDeletion, `User#destroy`, AccountDeletion with a linked rule). |
| 23 receivable dates in book time zone | **CONFIRMED** (minor residue, WS07) | `ReceivableCollectionEvent.record!` still defaults `effective_on` to UTC for match/recommendation events; only promise kinds are read by date, so no effect today. |
| 25 scheduled review | **CONFIRMED** | diff read; `scheduled_review_test` passes. |
| 26 commentary payload cap | **INCOMPLETE** (WS09) | `vl2b_commentary_payload_test.rb`: 16 KB cap holds, deep/multibyte/invalid UTF-8 input refused without 500. Defect: truncation re-serialises the whole payload per dropped row (quadratic): a crafted 2.2 MB body took 7.1 s and 10.6 s vs 0.03 s (machine swapping, load recorded in `fdv2/b/`); at 30/min/user this is CPU amplification. VL2-6. |
| 27 privacy retention partial failure | **CONFIRMED** (minor) | `vl2b_privacy_retention_partial_test.rb` 2/2; a non-ActiveRecord error (e.g. Timeout) still aborts the whole run. |
| 28 admin credit replay | **INCOMPLETE** (WS09) | `vl2b_admin_credit_replay_test.rb`: replays never re-issue and write one audit each. Defect: the audit is written after `adjust!` commits, outside its transaction; if `AuditEvent.record!` fails the balance moves (77→70) with 0 audits and the replay returns `replayed=true` and skips the audit for good. VL2-7. |
| 29 concurrent writers counted | **CONFIRMED** (by review) | test is weak (`update_all` branches count as success with 0 rows; threshold one half); not re-run. |
| 30 budget security | **CONFIRMED** | budget history/notifications tests 34 runs, 0 failures; `budgetSecurity.test.ts` 7/7. |
| 31 identity NUL/72-byte passwords | **CONFIRMED** | NUL refused anywhere (also after byte 72), 129+ chars `too_long`, multibyte truncates at 72 bytes like Ruby, NUL in Google link `verify_password` is False. |
| 32 policy version change mid-registration | **CONFIRMED** (note) | change before verify → `link_expired`, before complete → 410; app-started registrations record no acceptance, as designed. |
| 33 registration address lock | **REGRESSED** (WS04) | `test_vl2b_identity_races.py`: `complete()` takes the row `FOR UPDATE` and then the address advisory lock, `verify()` the reverse. With a 1 s widening sleep injected into `_load` by the test: (a) re-clicking the link while the client completes → `['DeadlockDetected','completed']`; (b) two verified registrations for one address completed at once → same. VL2-8. |
| 34 docstring | **CONFIRMED** | docstring only. |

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

### 4.2 Ops and CI commits, verified by helper `claude-b2962c5e-vl2-a`

| Commit | Verdict | Evidence |
| --- | --- | --- |
| `36dc80ac` claim/release path normalisation | **CONFIRMED** (row-1 residual VL2-2) | claims hook test passes; 9 bypass spellings refused. |
| `adafea7e` ops tests in CI | **CONFIRMED** | read-only token, `persist-credentials: false`; it knowingly leaves out `ops/cloudflare/test_*.py` because of the baseline `test_activate` drift (section 1.1). |
| `32626c1c` actions pinned, tokens read-only | **CONFIRMED** for its scope | every write grant has a reason; the O6 leftover workflows stay unpinned. Not verified: that each pinned SHA exists upstream (needs network: `git ls-remote https://github.com/<action>`). |
| `f888d8ad` Brakeman baseline | **CONFIRMED by review** | 40 entries, each with a note; Dangerous Send and `permit!` entries spot-checked (false positives). Brakeman itself not run (not installed; needs network). |
| `24e2a292` release stages from a git-archive export | **CONFIRMED** | 74 passed. |
| `b7f12f57` secret guard fails closed | **CONFIRMED** | `test_git_sync` 16 passed; claims hook ok. |
| `fe2b88b8` dev-update lock handover | **PROBLEM (transient, fixed later)** | left `test_migration_safety::DevUpdateWiringTest` red until `5f7d0016`. Separately: `reclaim()` with 4 racing runs can end with 2 builders (hypothesis from code reading, not reproduced); the `test_a_commit_cannot_loosen…` subtests fail on this machine because the mise shim falls back to Ruby 2.6 without a global mise Ruby (fragile test, passes with `MISE_RUBY_VERSION=4.0.10`). |
| `6118abb6` kernel lock for main-commit | **CONFIRMED** | lock test and claims hook test pass. |
| `85fe44a1` Production migration gate journal | **CONFIRMED** | 79 passed. A forged or stale journal cannot skip the regression or backup gates (`migrate_gates` and release.sh check them before the journal is read); another commit cannot resume (commit and backup sha256 in the file name, checked). Residuals: a resume skips the "Production changed since the backup" check for that commit and backup for good; the count-only check misses deletes outnumbered by inserts. |
| `5f7d0016` archive to a file before extracting | **CONFIRMED** | |
| `f5c7a77e` dev-update waits under load, freeze | **CONFIRMED** with notes | a freeze has no expiry and no alert (visible only in `status`); after `unfreeze` nothing builds until the next commit or a manual `run`. |
| `4ffe8524` tag-release read-only token | **CONFIRMED**, one claim in the message is wrong | the untrusted action itself sets the `tag` output, so it can still trigger the release and Docker jobs (`secrets: inherit`); they now get only a read-only token and no other secret is referenced. Low impact. |
| `da04d69f` agent-run completion | **CONFIRMED** | `test_agent_run.sh` 10/10. |

Ops suite at HEAD `2ccb1937` (helper a): pytest 252 passed / 3 failed (the env-fragile Ruby shim subtests above), shell tests pass, node 68/68.

### 4.3 Sonnet backlog commits (lead request: clean export, shown failing before the fix)

| Commit | Verdict | Evidence |
| --- | --- | --- |
| `03f9ba9e` `Finance::IsoDate` (PWA-005) | **REGRESSED (new defect VL2-1)** | Clean export of `03f9ba9e`, DB `untitled_application_testfdv2`, load 35-52 (`fdv2/logs/r03f9ba9e.log`). Own + adjacent (`iso_date_test`, `finance_budgets_controller_test`, `finance_tax_department_test`, `client_api_tax_test`, `categories_controller_test`): 50 tests, 0 failures. Own test at the parent: 2 errors (module absent), so it does fail before the fix. **But** `patches/vl2/iso_date_long_input_test.rb`: 3/3 ERROR at `03f9ba9e` (`ArgumentError: string length (210) exceeds the limit 128`), including `GET /finance/budgets?on=<long>` raising instead of falling back to today and `Finance::Domain.entry_problems` raising instead of reporting `date_invalid`; at the parent `03f9ba9e~1` the same two behaviours pass. Still at HEAD. |
| `5e72e57b` folded search, guarded page reads, Recurring aria-labels (PWA-070/149/150) | **CONFIRMED** for search folding and labels; **INCOMPLETE evidence** for the stale-read guards | Clean export, load 53-57 (`fdv2/logs/c5e72e57b.log`): own + `test/accounts`, `test/recurring`, `budgets`, `budgetsWeb`, `transactionsList`: 19 files, 113/113; tsc clean. The two new test files fail against the parent's `src` (`recurringA11y` label assertion; `searchFold` module absent). The `live` guards in `Transactions.tsx`/`Accounts.tsx` have no test that reproduces an out-of-order or failing read; code reading finds them correct. Observation (LOW, hypothesis): on a failed read `Accounts.tsx` now replaces the FX subledgers with empty maps, so a transient read error shows balances without their native-currency detail instead of the previous values. |

### 4.4 Server commits (identity, finance, forecast), verified by helper `claude-b2962c5e-vl2-c` (Opus, `claude-opus-5-5`)

Exports `fdv2/c/01fb7026` (ancestor of all the original commits) and `fdv2/c/66285ae4`. Probes in `patches/vl2/c/`.
Rails at `01fb7026` (17 files: receipts, recurring, forecast client, replay, email verification, locales, migration
rollback): 220 tests, 0 failures. Identity at `66285ae4`: 373 passed, 1 skipped. Google/email/sign-up Rails at
`66285ae4`: 24 tests, 0 failures. billieforecast at `03be4dcc`: 63 passed, 3 skipped.

| Commit | Verdict | Evidence |
| --- | --- | --- |
| `e6dd964e` sign-up code page (WS04) | **CONFIRMED** | page/locale suites pass; old identity compatible (`extra="ignore"`, falls back to link). |
| `42806550` code sign-up, client half (WS04) | **CONFIRMED** | code held in memory only and normalised; identity enforces. |
| `66285ae4` identity sign-up code (WS04) | **CONFIRMED** | `test_registration_code_probe.py`: right code after lockout → 410/429, no account; forged-secret guesses never consume the owner's attempts; after success a link opened elsewhere → 409 without the code. `FOR UPDATE` row locks, constant-time HMAC, 5 wrong codes per registration not reset by resend (~25 guesses/hour/address vs 10^8). Migration 0009 additive. Release note: Stable builds before `42806550` cannot finish email sign-up once this identity is deployed; ship the app first or accept it. |
| `37ab112d` Rails pins assertion `iss` (WS04) | **PROBLEM** | VL2-9. |
| `e681a454` migration (WS04) | **CONFIRMED** | additive; down/up clean. |
| `94830659` receivable payment idempotency (WS07) | **CONFIRMED** (operational note) | down/up clean. `ops/migration_safety.rb` classifies it **review** (unique partial index on existing table), so it stops the automatic Dev update until reviewed; safe in substance (new all-NULL column); not mentioned in WS07's record. |
| `c0ebef3c` (WS09), `6eef3936` (WS06) migrations | **CONFIRMED** | additive; after all four down/up cycles `db:schema:dump` equals the committed `schema.rb`. |
| `bbb441dc` receipts (WS07) | **CONFIRMED**, but PWA-101 not closed | VL2-10. |
| `aec92d62` receipt duplicates (WS07) | **CONFIRMED** (LOW parity defect) | VL2-11. |
| `01fb7026` (WS07) | **CONFIRMED** | read-only, not yet called by the forecast. |
| `03be4dcc` forecast cache/deadline (WS11) | **CONFIRMED** | `test_gate_probe.py`: cache key covers every model input, so a cross-user hit returns only what the user's own input computes; expired deadline → 503. Minor: a non-finite prediction is cached (identical requests keep failing until eviction); `/health` exposes hit/miss counters unauthenticated. |
| `11fa2dfc` classification replay (N-H3) | **CONFIRMED** | `classification_replay_cross_user_probe_test.rb`: another user's uuid is not replayed, no row created for the attacker. |

### 4.5 `75fd0e8d` Google sign-in bound to the starting device (F1, WS01), verified by vl2

**CONFIRMED** (server and client halves; device and mobile paths not run). Clean export of `75fd0e8d`, load 32-46
(`fdv2/logs/f1_75fd0e8d.log`): identity `test_google_binding.py`, `test_google.py`, `test_assertions.py` all pass
(MOCKED Google that enforces PKCE); client `googleFlow`, `googleSignIn`, `register`, `privacy`: 4 files, 152/152;
tsc clean. Adversarial `patches/vl2/test_vl2_f1_binding.py` 25/25: 10 hostile `return_to` values (userinfo, suffix
host, backslash, `javascript:`, scheme-relative, other port, own fragment, non-ASCII space, `tauri:`) refused;
out-of-range or non-integer loopback ports refused; `begin` from a missing, `null`, foreign or look-alike Origin
plants no cookie; a flow without `delivery` gets 426 while the legacy switch is off; the loopback redirect goes only
to `127.0.0.1:<port>`, and an attacker holding the verifier but guessing the code gets one refused Google exchange and
no identity. Two of my first expectations were wrong and were corrected, not product defects: a string port `"1420"`
is coerced to a valid int, and a wrong code answers 200 with a failed status (Google refuses it) instead of 404.
Rollout notes from the design doc stand: deploy identity before shipping clients; `GOOGLE_LEGACY_POLLING_FLOW=true`
reopens F1; the pasted-loopback-address phishing case is not closable; `cargo test google_loopback` not run here
(the final HEAD cargo run covers it). Depends on VL2-9 for the Rails half to accept assertions.

### 4.6 Late queue, stopped by the handover (helpers d, e, f and vl2)

Many runs below were still waiting for a test slot when the campaign was handed over. **NOT VERIFIED** means read
but not run; it is not a pass.

| Commit | Verdict | Basis |
| --- | --- | --- |
| `384746db` IsoDate fix | **CONFIRMED** | vl2 clean export (VL2-1 section). |
| `48032c45`, `336c0e21`, `4f7195b9` Billie Credits | **NOT VERIFIED** (no defect found by reading) | helper d: every ledger writer locks the wallet first; units released or refunded to a closed grant are revoked or expired in the same operation. Observations: a request key reused for a different feature reuses the first feature's settled hold (and its price); a first-attempt race during a tariff change raises `Errors::Conflict` (nothing is double-charged); `sweep!`'s "exhausted" is never set. Tests written, not run: `patches/vl2/d/credits_adversarial_test.rb`, `metering_race_test.rb`. |
| `b40cd4a7` deletion reauth | **NOT VERIFIED** (no bypass found by reading) | helper d: proofs are bound to purpose, session and a 10-minute window, and are single use. Gap: the app (`Data.tsx`, `cloudManage.ts`) sends only a password, so a Google-only account cannot erase cloud data from the app. This fails closed, but the commit's "or a fresh Google assertion" is not in the client. Low: `consume_google!` does not re-check the user or the Google link after recording the proof. The lead's cases (a proof for another action, a reused proof, a stale proof, another session, another user) are written, not run: `patches/vl2/d/reauth_adversarial_test.rb`. |
| `15efc62d` cross-tenant sweep | **INCOMPLETE** (coverage weaker than claimed) | helper d: it does not cover ids in request bodies (`/app/transactions/batch`, `reorder`, `recurring-matches`, `command/undo`) or `/api/v1`. Inconclusive routes count as passes (only ">100 conclusive" of ~255). A 3xx counts as a refusal, and only planted tables are compared. |
| `a632e7c1` backup decrypt probe | **CONFIRMED** | helper e: `patches/vl2/e/test_vl2e_backup_probe.py` 5/5. Ops suite 159 passed, 2 failed in `test_dev_update` (mise falls back to system Ruby 2.6 from a temp dir with no mise config; environment, as in 4.2). |
| `75e74783` TS budget engine | **PROBLEM (LOW, WS06)** | helper e: the TS side is exact (292/292, plus 6 adversarial in `budgetMinorUnits.vl2e.test.ts`). Rails at the commit and at HEAD still divides first (`(spent/elapsed*total).round(2)`), so 1002 sampled inputs differ by a cent (spent 0.01, day 12 of 30: Rails 0.02, TS 0.03). `varianceAnalysis.forecastEndOfPeriodMinor` still uses `Math.round` (-1.5 gives -1; Rails gives -2). Repro `patches/vl2/e/budget_forecast_parity_vl2e.rb`. An uncommitted live-tree change moves Rails to multiply first (not ours). VL2-12. |
| `824f9c7d` FK indexes | **PARTLY VERIFIED** | Classifier says additive; down/up and schema drift not run. A failed concurrent build with `if_not_exists` can leave an invalid index that a rerun skips. |
| `f9408598`, `f1e44cc2`, `53de9713`, `5a135c29` | **NOT VERIFIED** (read, no defect) | helper e. Tests written, not run: `private_file_delivery_vl2e_test.rb`, `forecast_snapshot_cap_vl2e_test.rb`. |
| `3d1818f9` Prophet cache | **INCOMPLETE** (no leak) | Keys are scoped per person and cover the model's inputs. But `CashFlowForecast` puts the exclusion digest and row stamp in the prefix, so excluding income refits spending too; the claimed saving does not hold there. `prophet_projector_vl2e_test.rb` not run. |
| `24bb221f` PDF date order + balances (PWA-098/105) | **PROBLEM (HIGH, money import; PDF/OCR import workstream)** | helper f, Ruby probe of the extractor outside Rails (`patches/vl2/f/probe_pdf.rb`); the Rails test `pdf_date_order_adversarial_test.rb` did not run. The date-spread rule silently picks the wrong order, with no warning, so these drafts auto-import: USD rows 01/05, 02/05, 03/05/2025 are read as May 1-3 (before: Jan 5, Feb 5, Mar 5); the GBP day-first mirror is also read as May 1-3. A month-first statement is now refused whenever any line holds a day-first date (a reference "25/09/2025", a footer "Printed 25/11/2025"). A statement with every sign inverted still "reconciles". VL2-13. |
| `7aa3b8f2` formatMoney (PWA-144) | **CONFIRMED with a LOW defect** | helper f: own test fails 4/6 at the parent and passes 6/6 at the commit; 18 money-asserting UI files (119 tests) pass; en output identical for 7 currencies over ~2,000 values. Defect: negative zero now shows a sign (`formatMoney(-0,"USD")` gives "-$0.00", `formatMoneyWhole(-40,"USD")` gives "-$0", `formatMoney(-40,"JPY")` gives "-¥0"). Fix: `signDisplay:"negative"`. tsc not run. |
| `935a28af` (PWA-143) | **NOT VERIFIED in Rails** | probe: new words and accented upper case work. Not accepted: a full-width space (U+3000) and decomposed accents (NFD). |
| `eb961d41` receivables FX (PWA-002), `71a20a51` (PWA-100), `337583ab` (PWA-157) | **NOT VERIFIED** (read, no defect) | `receivables_fx_adversarial_test.rb`, `quick_entry_adversarial_test.rb` written, not run. |
| `edf50896` platform OAuth gate, `a8bf0a5e` (VL2-9 fix), `5423c214` (VL2-5 fix), `985aa952` (VL2-8 regression test) | **NOT VERIFIED** (run stopped in the slot queue) | Ready to run: `patches/vl2/scripts/ws01.sh` (Rails: `vl2_api_v1_token_test.rb` covers revoked, expired, orphaned, cross-account and query-param tokens and an exact switch spelling, plus helper b's NUL-password test and helper c's issuer-case probe; identity: helper b's race test, `test_registration_lock_order.py`, F1 cases; `cargo test google_loopback`). Note on VL2-8: `985aa952` says the lock order was already fixed by `66285ae4`, so helper b's REGRESSED verdict holds at `468f69e1` and needs re-running at HEAD. |

## 5. Final HEAD comparison

**Not completed.** The full run at pinned `ef65faef` (`scripts/final_suites.sh`) was stopped by the handover partway
through the Rails suite: about 2,256 tests had passed with 0 failures (log `fdv2/logs/final_rails.log`). The vitest,
identity, forecast, ops and cargo suites at HEAD did not run. Note: the `yarn build` step exits 1 in an export
because `bin/theme` runs `bundle` outside `mise` (system Ruby 2.6); the builds it needs were present. Run the build
as `mise exec -- yarn build` to avoid this. Codex should run `scripts/final_suites.sh <HEAD>` and compare with section 1.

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
- **Fixed by `384746db`** (`rescue ArgumentError, TypeError`): CONFIRMED by vl2 in a clean export, load 25-32: my
  `iso_date_long_input_test.rb` + `iso_date_test` + `finance_budgets_controller_test`: 20 tests, 0 failures.
- **Original suggestion**: `rescue ArgumentError, TypeError` (Date::Error is a subclass), or return nil when
  `value.length > 128` before parsing; add the long-input case to `iso_date_test.rb`.


### VL2-2 (MEDIUM) A migration can be committed without the `db/schema.rb` claim by naming its directory: owner WS12

`ops/main-commit.sh commit <label> -m m db/migrate` (also `db`, `db/`, `db/migrate/`, or `migrate` from inside `db/`)
commits a new migration while another session holds `db/schema.rb`; the claims hook has no migration rule.
Reproduction: `patches/vl2/a/row01_main_commit_paths.sh <export> wrapper|hooks`. Repair: expand directory arguments
to the files they contain before the migration rule, and give the hook the same rule.

### VL2-3 (MEDIUM) Destructive-migration classifier misses six forms: owner WS12

`ops/migration_safety.rb` classifies as additive: `add_column … null: false, default: nil`; `null: (false)`,
`null: !true`, `null: CONST`; `add_column :t, :pk, :primary_key`; `add_column … if_not_exists: true` followed by a
unique `add_index` over existing rows. Each can fail or rewrite on populated tables and would be applied by
dev-update without review. Reproduction: `patches/vl2/a/row03_migration_safety.py`. Repair: treat any `null:` value
other than the literal `true` and any `:primary_key` type as destructive, and a unique index on an existing table as
needing review.

### VL2-4 (LOW-MEDIUM, needs a live check) The Worker forwards `X_Request_Id`, which Rails adopts: owner WS12 (Worker on the Production Mac: patch only)

Row 14's strip compares exact names case-insensitively; `X_Request_Id` / `x-request_id` pass, and Puma maps `_` to
`HTTP_X_REQUEST_ID`, so `ActionDispatch::RequestId` adopts the forged id (Login History rows and log tags). Whether
Cloudflare and Google's front end deliver underscore header names to the origin is not verified (live check).
Reproduction: `patches/vl2/a/row14_worker_request_id.mjs`, `row14_puma_underscore.rb`. Repair: strip any header whose
`_`→`-` normalised name is on the list, or drop `HTTP_X_REQUEST_ID` in Rails unless it came from the edge.

### VL2-5 (MEDIUM) A NUL in a new website password is a 500: owner WS04

`PATCH /app/settings/password` and `PUT /users/password` with a NUL byte in the new password raise
`ArgumentError: string contains null byte` (bcrypt via `User#password=`; `settings_controller.rb:80`). No secret leaks;
it is an unhandled 500 and an error-tracker entry. Reproduction: `patches/vl2/b/vl2b_nul_password_paths_test.rb`.
Repair: a `User` validation (or a guard before assignment) refusing control bytes, as row 18 did for the app API.

### VL2-6 (MEDIUM) Commentary payload truncation is quadratic: owner WS09

The 16 KB cap is enforced by dropping one row at a time and serialising the whole payload again each time. A 2.2 MB
crafted request took 7-11 s of CPU (0.03 s for a normal one). Reproduction:
`patches/vl2/b/vl2b_commentary_payload_test.rb`. Repair: refuse a body above a byte limit before parsing, or truncate
by accumulating row sizes once.

### VL2-7 (MEDIUM, audit) An admin credit adjustment can commit without its audit, and the replay never writes it: owner WS09

The audit write follows `adjust!`'s commit in a separate step; a failure there leaves the balance changed and no
audit, and the idempotent replay answers `replayed=true` without auditing. Reproduction:
`patches/vl2/b/vl2b_admin_credit_replay_test.rb`. Repair: write the audit inside the `adjust!` transaction.

### VL2-8 (HIGH, regression in a nightly repair) Identity registration `complete()` and `verify()` deadlock: owner WS04

Row 33 inverted the lock order: `complete()` locks the registration row, then the address advisory lock; `verify()`
takes them the other way. A re-clicked verification link during completion, or two verified registrations for one
address completed together, deadlock; PostgreSQL aborts one (`DeadlockDetected`, a 500 for that user). Reproduction:
`patches/vl2/b/test_vl2b_identity_races.py` (widens the window with a 1 s sleep in `_load`; a timing race, not
observed in the wild). Repair: take the advisory lock before `_load`'s `FOR UPDATE` in `complete()`.

### VL2-9 (HIGH if the precondition fails, otherwise latent) Rails compares the Google assertion issuer case-sensitively: owner WS04

`37ab112d` says the issuer is "compared case-insensitively", but `GoogleAssertion.expected_issuers` downcases only the
expected values; `claims["iss"]` (identity's `PUBLIC_URL`, trailing `/` stripped, case kept) is compared as received.
Any upper-case letter in the identity origin refuses every Google sign-in (401 `invalid_assertion`). Reproduction:
`patches/vl2/c/google_assertion_issuer_case_probe_test.rb` (2 failures at `66285ae4`). Repair: compare
`claims["iss"].to_s.downcase`. Production precondition (not live-verified): Rails sets no `BILLIE_IDENTITY_PUBLIC_URL`
on Cloud Run, so it expects `https://id.billieweather.com`; identity's `PUBLIC_URL` must be exactly that. The registered
Google redirect URI `https://id.billieweather.com/v1/google/callback` (`ops/google-oauth-store.sh`) is derived from the
same origin, which makes a match likely. Check before deploying `37ab112d`.

### VL2-10 (MEDIUM) PWA-101 auto-link currency gate still not applied: owner WS07

At `01fb7026` and HEAD, `receipt_reconciler.rb` still auto-links a "$" receipt in a CNY book to a bank entry
(`decided_by: "auto"`). Reproduction: `patches/vl2/c/receipt_autolink_currency_probe_test.rb` (WS07's own test). The fix
exists unapplied as `patches/ws07/PWA-101-receipt-reconciler-currency-gate.patch`.

### VL2-11 (LOW) finance-core `sameReceiptDay` accepts impossible dates: owner WS07

V8 `Date.parse("2026-02-30T00:00:00Z")` rolls over to 2 March; Ruby `Date.iso8601` rejects it, so the client calls
`same_receipt` where Rails says `possible`. Reproduction: `patches/vl2/c/receiptDuplicateDateProbe.test.ts`.

### VL2-12 (LOW) Rails budget forecast rounds differently from the TypeScript engine: owner WS06

See 4.6 `75e74783`. Repro `patches/vl2/e/budget_forecast_parity_vl2e.rb`.

### VL2-13 (HIGH) PDF statement date order guessed wrong without a warning, and month-first statements refused: owner the PDF/OCR import workstream (`24bb221f`)

See 4.6. Repro `patches/vl2/f/probe_pdf.rb` (runs without Rails), `pdf_date_order_adversarial_test.rb` (Rails, not run).
Owner decision ce51f6be made balances that add up a precondition of auto-import; that does not catch a consistent
mis-dating.

### VL2-14 (LOW) formatMoney shows "-$0.00" for negative zero: owner the formatMoney author (`7aa3b8f2`, PWA-144)

### Open defects at handover (owner)

- VL2-1 fixed (`384746db`, confirmed).
- Fix committed but not re-verified: VL2-5 (`5423c214`), VL2-8 (`66285ae4`/`985aa952`), VL2-9 (`a8bf0a5e`).
- Open: VL2-2 and VL2-3 (WS12), VL2-4 (WS12 Worker, needs a live check), VL2-6, VL2-7 (WS09), VL2-10, VL2-11 (WS07),
  VL2-12 (WS06), VL2-13 (PDF import), VL2-14 (PWA-144 author).
- Also open: the OCR residual (WS12), the `b40cd4a7` app Google-only gap (WS04), the `15efc62d` coverage gaps (sweep
  author), and phase-1 VL-1 (`edf50896` claims to fix it; not re-verified) and VL-4.

## 7. Resources left for cleanup

Scratch root `/private/tmp/claude-501/s/392641121415/scratchpad/` (temporary storage; anything needed is copied into
`patches/vl2/`).

| Resource | Reuse or drop |
| --- | --- |
| `fdv2/head` (export of `ef65faef`), DB `untitled_application_testfdv2` | reuse for a HEAD run only after re-exporting a newer HEAD; otherwise drop |
| `fdv2/opshist` (full-history repo at `468f69e1`) | reuse for ops tests that need history at the baseline |
| `fdv/base`, `fdv/opsbase` (phase-1 `468f69e1` exports), DBs `untitled_application_testfdv`, `untitled_application_testfdvs`, `bw_identity_fdv_test` | reuse as the baseline |
| `fdv/bin`, `fdv/corepack` (yarn shims), `fdv/cargo-target` | reuse (toolchain, see section 8) |
| `fdv2/ocr` (instrumented OCR copies), `fdv2/x_decf`, `fdv2/r03f`, `fdv2/c5e7`, `fdv2/c5e7tmp`, `fdv2/cc`, `fdv2/patchcheck`, `fdv2/f1`, `fdv2/ws01`, `fdv2/a`, `fdv2/b`, `fdv2/c/*`, `fdv2/d/b40`, `fdv2/e/*`, `fdv2/f/*` | drop |
| DBs `untitled_application_testfdv2b`, `untitled_application_testfdv2d` (b40cd4a7), `untitled_application_testfdv2e`, `bw_identity_fdv2e_test`, `untitled_application_testfdv2f` (24bb221f), `bw_identity_fdv2_test` | drop, or reuse `fdv2d`/`fdv2f` with their exports to run the queued helper tests |
| `fdv2/logs` | keep until the report is read; then drop |

## 8. Handover to Codex

**Making an export runnable** (never test in the live checkout; it holds other sessions' uncommitted work):

```
D=<scratch>/x; mkdir -p $D; git -C <repo> archive <sha> | tar -x -C $D
ln -s <repo>/node_modules $D/node_modules                                       # root JS deps
cp -c -R <repo>/clients/universal/node_modules $D/clients/universal/node_modules  # APFS clone; a symlink breaks the pdf.js worker
source patches/vl2/scripts/env.sh   # Node 24 + corepack yarn shims (fdv/bin), test-slot path
cd $D && mise exec -- yarn build && yarn build:css                              # Rails assets
TEST_ENV_NUMBER=<tag> RAILS_ENV=test mise exec -- bin/rails db:test:prepare     # DB = untitled_application_test<tag> (no .git in an export)
TEST_ENV_NUMBER=<tag> PARALLEL_WORKERS<=4 mise exec -- bin/rails test [files]
cd clients/universal && npx tsc --noEmit && npx vitest run [files]
createdb -h /tmp bw_identity_<tag>_test; cd services/identity-api && IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_<tag>_test uv run --frozen pytest
cd billieforecast && uv run --frozen pytest; cd ops/cloudflare && node --test
ops tests need history: git init a scratch repo, git fetch <repo> <full sha>, git reset --hard FETCH_HEAD (in the scratch repo only), then
  mise exec -- uv run --python 3.13 --with pytest pytest ops/test_*.py ops/cloud-run; for f in ops/test_*.sh; do bash $f; done
cargo: RUSTUP_HOME/CARGO_HOME under ~/.billieweather-dev/rust-toolchain, own CARGO_TARGET_DIR; cargo test --locked -j 3 (in clients/universal/src-tauri)
```

Wrap heavy runs in the shared `test-slot`. PostgreSQL 18 is on `/tmp:5432`. Ruby 4.0.10 runs via `mise`; ops tests that
shell out to `ruby` from a temp directory reach system Ruby 2.6 unless `MISE_RUBY_VERSION=4.0.10` is set. Load on this
Mac reached 25-83 during the run; rerun timing failures alone before classifying them.

**Runner scripts** (paths are this session's scratch; edit `S2`/`L` in `env.sh`): `patches/vl2/scripts/` holds
`final_suites.sh <sha>` (the full suites in order), `ws01.sh` (the queued WS01/WS04 verification), `f1.sh`,
`sonnet_backlog.sh` (the "fails at the parent" pattern: swap `app/` or `src/` from `<sha>~1` and rerun the new tests),
`client_commits.sh`, `fix384.sh`, `helper_a_run_commit_tests.sh`, and the OCR experiment (`ocr_exp*.sh`,
`ocr-browser.timing.test.ts`). Adversarial tests: `patches/vl2/*.{rb,ts,py}` and `a/`-`f/` (each file says where to copy it).

**Commits since `468f69e1` with no verdict at all**: the product commits not named in sections 3-4. At handover:

- `52f89e97` Identity README: identity.email_verifications is an audit record, not a gate, and why no unverified account ex
- `11c47e31` Transaction lifecycle: one choke point (Finance::Lifecycle) writes a ledger row's presence, settlement and rec
- `cb16a715` Standby write fence: a standby process denies writes by default unless the context holds an epoch, every reque
- `d20bbdb2` Website sends a strict Content-Security-Policy-Report-Only next to the enforced policy and logs reports at /cs
- `2d575644` main-commit and the claims hook: a Rails migration needs the db/schema.rb claim however it is named (db, db/, 
- `53a15934` Support Admin credit adjustment and its audit event commit in one transaction: an audit that cannot be written
- `e6c9dbb1` Universal Client website download follows docs/architecture/sync-contract.md: the person's edits are kept by r
- `5b0cf560` Universal Client: a notice under the sync status says which website rows a download could not apply and what i
- `8c81ad7d` Receivable payments are idempotent per client request id, amounts are stored exactly or refused, and invoice s
(HEAD at handover: `a9c9a079`; recompute with the loop in section 8 for later commits.)

Recompute: `for c in $(git log --format=%h 468f69e1..HEAD); do git show --name-only --format= $c | grep -qv '^docs/' && ! grep -q $c PRE-FABLE-VERIFICATION.md && git log -1 --oneline $c; done`.

## Codex verification on December 10

| Set | Evidence | Verdict |
| --- | --- | --- |
| CX-A01 | Isolated 115dd3a5, synthetic registration and simulated Google flows. Identity 30 passed, one warning. Rails 3 passed, 25 assertions. | Partial. Remaining identity paths and real device coverage open. |
| CX-A10 / B17 | Monthly USD/GBP examples silently changed dates before repair. Footer references aborted the draft. Rails e1073064 passed 149 tests. Client integration overlay matched Ruby on fixtures and passed Rails 23/105, Vitest 72/72 and tsc. | Repair verified, client d009abd7. |
| CX-B19 | Archive a6f6ab5e with exactly the LOW overlay, Node 24, tsc and seven Vitest files. | 51/51 passed, 020a8154. |
| CX-B10 | On 115dd3a5 four new commentary tests failed without the fix, including 719 JSON serializations for 720 rows. Five focused suites passed 39/39 with the WS09 overlay. On 56bb4695 plus overlay, a frozen-clock test selected the wrong request by timestamp; exact UUID fixed the test, 627/627 passed. | 56bb4695 and 8cc346a0 committed; separate BAIE suite outstanding. |

## 本轮独立验证

| 项目 | 提交或隔离导出 | 结果 |
| --- | --- | --- |
| B11 | a4788ff5 含 b83ffc6d，原生快照模块及客户端所有权 | 6 Rust + 6 Vitest 全部通过。 |
| A01（部分） | a4788ff5，身份设备、设置、邮件模板、schema、密码来源 | 104 项通过。模拟服务与本地 PostgreSQL。 |
| B06 | 8fc7c70e 加两个归属文件 | Rails 8 项、90 断言，Vitest 62 项通过。 |

| B01 | b9584266，独立目录、一次性数据库 | 并发/写入入口/发件箱 45 项、600 断言；批量 2,000 笔全部产生分录。 |
| B02、A01 部分 | 第 2 版传输、客户端导入和 Google 模拟登录 | 50 项传输客户端测试；组合 Rails 48 项、368 断言；另有 39 项 Google 客户端测试。 |
| B03、B09 | 41f153fe 干净导出 | 40 项、423 断言，覆盖分摊历史与分期跨日期估值；B01/B03 集成共 88 项。 |
| D01 | 812d403b 的验收补丁应用于 b9584266 | 两项目前预期失败，证明历史转账及还款各有 50 美元差额；设计通过复核，产品仍待实施。 |

### 第四轮 · 按运行范围记录结果

| 归档和层级 | 原始结果与后续检查 |
| --- | --- |
| e25c5403，Rails 常规清单 587 文件 | 4,069 项、1,070,663 断言；2 项失败、5 项跳过。OpenAPI 在有本机已有 Yarn 依赖的归档重跑 1/2 通过。浮动助手的只读语义修复于 9996a851，完整浮窗 24 项及相邻运行时组合 34/228 通过。 |
| 0b793ed4，Vitest 常规清单 381 文件 | 4,208 通过、51 失败、8 跳过。50 项为撤销后派生缓存版本变化，1 项为同步通知的旧复数文案。51f59806、5dad820d 上相应文件分别 83/83 和 1/1 通过。两轮结果分列，未把不同提交拼成一次全绿运行。 |
| Rust / Chromium | 36 个选定 Rust 测试通过；包括原生历史、迁移、事务和本机回环。最初按名称选择的若干基线测试混有负向输入，最终轮仅统计临时归档内的正常流程。原生文件选择器、钥匙串和供应商登录未实测。真实浏览器 OCR 13 项，临时 Rails 加 Chromium 3 项。 |
| 身份 / 预测 / 发布配置 | 身份服务模拟邮件和空环境配置共 18 项；独立预测服务 63 通过、3 跳过（无可选 torch）。Cloud Run 清单离线测试 13 项，Worker/协调器常规测试 11 项，使用合成配置和本地对象。 |
| 产品专项 | 1faafb03 修复第 2 版恢复时匹配目标收据的缺陷：基线待核变为已匹配，修后 21/134。a228a770 的独立去重及设备生命周期 32/212 + 86 Vitest。79e325a2 的四个维护入口 28/213，未修改调度。 |

综合运行使用同一台共享机器的限额测试槽。各日志和文件清单保存在本机恢复目录。历史漏洞复现、部署端与实体设备的不确定项分别保留；注册表的 VERIFIED 仅适用于该工作项记录的范围。

### 汇率发布选择与额度中断恢复

`4463a445` 在实际报价日期保存已接受快照。服务端按日及批量估值、分页归档和设备 SQLite 的正常选择优先级一致，显式引用的历史快照仍可重现。定向 31 Rails/1,756 断言、64 客户端及类型检查通过。另一个验证者在提交归档以临时 PG18 和真实 SQLite 独立通过 3 Rails/30 断言及 2 设备用例，涵盖旧日修正、空页、错误游标、中断重开和旧回包。旧二进制沿用旧排序。跨库切换造成服务器序列倒退时仍需协调设备游标。

三名工作代理曾报告额度耗尽。所有者通知恢复后，同一线程核对认领、实际进程、测试槽及恢复包，在原任务上继续；此前通过的测试保留。此为所有者通知触发的续作，未验证无人值守唤醒。

### 收尾补验

- A09 原先缺少真正 Git 对象库的两项字体测试，在 `66425153` 的归档及临时 Git、PG18 中通过 2/2，两份字体与 main 中的 blob 相同。
- 预测服务首次运行的三个跳过项，已用临时 CPU Torch 2.15.0、项目 Python 3.11.18 和模拟 Chronos 在离线模式分别跑通；没有下载模型。
- Chrome 实际执行财务助手、浮动面板和组件的系统验收，6 项、85 个断言通过。首次准备资产时 Development 的 ruby-vips 缺少系统库；另在 `66425153` 的干净归档、明确的 Rails test 环境下，从源码独立构建 Web OCR、JavaScript、应用和邮件 CSS 成功。临时 PostgreSQL、浏览器和依赖已回收。
