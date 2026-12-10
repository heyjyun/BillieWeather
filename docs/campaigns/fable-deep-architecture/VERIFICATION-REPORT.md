# Verification report: Fable deep architecture campaign

Verification lead `claude-b2962c5e-vl`, running as model id **`claude-fable-5-2`** (Fable 5.2). Test tag `fdv`.
This record is independent of the workstream files: every number below was measured by this agent, and every
verdict comes from a test this agent wrote. No product code was edited.

Status: **PHASE 1 IN PROGRESS** (baseline at `468f69e1`). Last update 2026-12-10 12:30 CST.

## 1. Phase 1 baseline at `468f69e1`

### 1.1 How the baseline was built

- Export: `git archive 468f69e1 | tar -x -C /private/tmp/claude-501/s/392641121415/scratchpad/fdv/base`. The live
  checkout was not used for any baseline number (twelve agents were editing it).
- Ruby 4.0.10 through `mise exec --`; Node 24.24.0 from `~/Library/Application Support/Gongchengsi/node/current/bin`
  with corepack shims (yarn 4.2.2) kept in the scratch directory; PostgreSQL 18 on `/tmp:5432`; `uv` with Python 3.13.
- Assets were built in the export as CI does: `yarn build && yarn build:css` (28 s). `node_modules` is a symlink to
  the checkout's.
- Rails test database: an export is not a Git checkout, so `config/database.yml` gives no directory suffix. The name
  was confirmed before the run with `bin/rails runner`: **`untitled_application_testfdv`** (`TEST_ENV_NUMBER=fdv`). It
  cannot collide with `untitled_application_test_BillieWeather*` (untagged and 0-6) or with the `fdNN` tags.
  The test helper has parallelisation commented out, so the Rails suite is one process.
- A second export, `…/fdv/opsbase`, is the same tree with `git init` and one commit. The ops tests need a Git
  repository (89 of them fail with "not a git repository" in a plain export), and initialising Git in the first export
  would have changed its Rails database name.
- Rust: WS12's isolated toolchain (`rustc 1.94.0`) was ready. `cargo test` ran in the export with this agent's own
  `CARGO_TARGET_DIR` (`…/fdv/cargo-target`).

### 1.2 Results

Load is the 1-minute load average on this 12-core machine when the suite started and ended. It was far above the
core count for most of the phase because fourteen agents were running tests at once, so durations are not comparable
with the previous campaign's.

| Suite | Exact command (run in) | Tests | Fail | Err | Skip | Duration | Load start → end |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rails full suite | `TEST_ENV_NUMBER=fdv RAILS_ENV=test mise exec -- bin/rails test` (`base`) | RAILS_ROW |
| identity-api | `IDENTITY_TEST_DATABASE_URL=postgresql://localhost/bw_identity_fdv_test uv run --frozen pytest -q -rs` (`base/services/identity-api`) | IDENTITY_ROW |
| ops Python | `mise exec -- uv run --python 3.13 --with pytest pytest ops/test_*.py ops/cloud-run -q -rs` (`opsbase`) | 220 (+41 subtests) | 0 | 0 | 0 | 21.6 s | about 10 |
| ops shell | `bash ops/test_main_commit_claims_hook.sh` (`base`; it builds its own repository) | 1 script | 0 | 0 | 0 | 0.9 s | 14 |
| Cloudflare Worker and coordinator | `node --test worker.test.mjs coordinator.test.mjs` (`base/ops/cloudflare`) | 60 | 0 | 0 | 0 | 0.2 s | 14 |
| Cloudflare, all `node --test` files | `node --test` (`base/ops/cloudflare`; adds `site/headers.test.mjs`) | 69 | 0 | 0 | 1 | 0.2 s | 14 |
| Forecast service (`billieforecast`) | `uv run --frozen pytest -q -rs` (`base/billieforecast`) | 55 | 0 | 0 | 3 | 3.7 s | 14 |
| Universal Client `tsc --noEmit` | `npx tsc --noEmit` (`base/clients/universal`) | pass | | | | 15.2 s | 10 |
| Universal Client vitest, run 1 (symlinked `node_modules`) | `npx vitest run` (`base/clients/universal`) | 4549 in 399 files | 1 | 0 | 25 (6 files) | 508 s | 10 → 65 |
| Universal Client vitest, run 2 (cloned `node_modules`) | same | VITEST2_ROW |
| `packages/*` suites | included in the vitest runs above (`include: ../../packages/*/test/**`); the packages have no test script of their own | | | | | | |
| Native shell | `cargo test --locked -j 3` (`base/clients/universal/src-tauri`, own `CARGO_TARGET_DIR`) | 73 (69 lib, 4 `vision_worker`) | 0 | 0 | 0 | 211 s with the build | 46 → 84 |
| Migration tests | no separate suite: `test/integration/migration_rollback_safety_test.rb` and `test/services/finance/multi_currency/migration_test.rb` run in the Rails suite, `migration0007`/`migration0035` in vitest, `ops/test_migration_safety.py` in ops Python | | | | | | |
| Extra, not in the previous campaign: Cloudflare and local-production Python tests | `mise exec -- <base>/services/identity-api/.venv/bin/python -m pytest ops/cloudflare ops/local-production -q -rs -p no:cacheprovider` (`opsbase`) | 261 | 3 | 0 | 57 | 243 s | 50 → 132 |

### 1.3 Failures, classified

FAILURES_SECTION

### 1.4 Differences from the previous campaign's numbers

DIFFERENCES_SECTION

### 1.5 Not run in phase 1

NOT_RUN_SECTION

## 2. Spot-verification of six earlier repairs

Each verdict comes from a new adversarial test written for this report, run against the export of `468f69e1` on the
separate database `untitled_application_testfdvs`. The repairs' own tests were not re-run for these verdicts. The
test files are kept in `docs/campaigns/fable-deep-architecture/patches/vl/` so they can be re-run:

```sh
# Rails (from a checkout or export; pick your own tag)
TEST_ENV_NUMBER=<tag> RAILS_ENV=test bundle exec ruby -Itest docs/campaigns/fable-deep-architecture/patches/vl/<file>_test.rb
# git-sync (throwaway repositories only; needs no network)
bash docs/campaigns/fable-deep-architecture/patches/vl/row06_07_git_sync.sh "$PWD"
```

| Row | Repair | Verdict | Evidence |
| --- | --- | --- | --- |
| 16 | Platform OAuth gate (`292f66f9`) | **Confirmed** | With the gate off, a real pre-existing grant could not be redeemed through eight spellings of the request (form, JSON, query string, array, upper case, trailing space, Basic auth, `.json`): 404 or 400 and no token. All seven authorization verbs and paths answer 404 signed in. Only the exact value `enabled` opens the gate. `client_credentials`, `password`, `refresh_token` and JWT-bearer grants answer 400. With the gate on, six crafted parameter sets never produced a silent code for a first authorization. One observation, see VL-3. |
| 17 | Sign-in timing and paranoid mode (`f6f9450a`) | **Confirmed** | Counting real `BCrypt::Engine.hash_secret` calls (below the layer the repair's test stubs): unknown, known, known with other case and spaces, locked and platform-agent addresses each cost exactly one, with the same status, body and headers. With production-cost bcrypt (cost 11), median process CPU time per request was 101 ms for a known address and 95 ms for an unknown one, against 90 ms for one bare comparison. On the website, unknown, known, locked, and locked with the right password give the same status, redirect and message; 22 wrong attempts on a real account (through the lock at 20) gave one distinct answer; the unlock and reset forms answer identically. Residual: about 6 ms of CPU for the failed-attempt write on a known address, behind a limit of 10 requests a minute per address. |
| 19 | Session revocation completeness (`511b799c`) | **Incomplete** | The rows are marked revoked, the app session and capture token stop working, the grant, remember-me and reset link are cleared. But the revoked platform OAuth token **still reads and writes through `/api/v1`**: see VL-1. Also VL-2. |
| 21 | Login History rewrite (`3dc0306e`) | **Confirmed** | Five later requests repeating the victim's `X-Request-Id` (wrong and right passwords, website and app API, another IP) each wrote their own row and left the first row's attributes identical. An attacker who seeds the id first cannot swallow the victim's later success: it gets its own row, linked to its session. Ids differing only after character 64, empty, 300-character and hostile ids each kept one row per attempt. A forged `billie-<uuid>` id repeated twice still gives two rows. |
| 24 | Settlement savepoint (`8a415a0d`) | **Confirmed** | A refusal raised *after* `attach!` had written the settlement, allocation, status cache and audit event leaves none of them, the entry's settlement state is as before, the other row still attaches, and the person can confirm the suggestion afterwards. A real PostgreSQL unique violation inside the attach (colliding fingerprint) does not poison the import: all three rows import and the row after the error attaches automatically. Importing the same file again is refused as a duplicate statement, not by the settlement error. |
| 6-7 | git-sync push scanning (`d6709b22`) | **Incomplete** | The repair's own claims hold under different mechanics: added-then-removed secret, forbidden file and 6.5 MB blob are refused; a secret that exists only on a merged side branch, or only in the merge commit, is refused; with a `git` shim that commits a secret when the scan starts, origin ends at the scanned commit. But eleven other ways of publishing a secret or a data file pass the scan: see VL-4. |

## 3. Defects found by verification

Product code is not edited by this agent. Each defect names the workstream that owns the code.

### VL-1 (HIGH) A revoked or expired platform OAuth token still authenticates `/api/v1`: owner WS04

- **Observed** at `468f69e1`: `[fdv r19] /api/v1 with a REVOKED token: GET user 200, PATCH team 200 (team name now
  "Renamed-by-revoked-token"); with an EXPIRED token: GET user 200`.
- **Cause**: `Api::Controllers::Base#current_user` (bullet_train-api 1.45.1, `app/controllers/concerns/api/controllers/base.rb:72`)
  takes the user from `doorkeeper_token[:resource_owner_id]`. `doorkeeper_token` only looks the token up; nothing
  calls `doorkeeper_authorize!` or `accessible?`, in the gem or in `app/`, `lib/` or `config/`.
- **Consequences**: row 19's Doorkeeper half has no effect at the endpoint (its test asserted only
  `oauth.reload.revoked?`). The O1 procedure must **delete** the `oauth_access_tokens` rows, or be run after this is
  fixed: revoking them changes nothing. Token expiry is not enforced either.
- **Reproduction**: `patches/vl/row16_19_oauth_revocation_test.rb`, tests `r19 MINIMAL…`, `r19 after a password
  change…`, `r19 sign out other sessions…` (all three fail at `468f69e1`).
- **Suggested repair**: in `Api::V1::ApplicationController`, refuse a bearer token unless `doorkeeper_token.accessible?`
  (401), before `current_user` is used.

### VL-2 (LOW, decision) Team API keys outlive the person's password change: owner WS04

A token provisioned for a `Platform::Application` belongs to the application's agent user, not to the person, so
`revoke_all!` does not touch it: `team API before=200 after password change=200`. The applications page
(`/account/teams/:id/platform/applications`) answers 200 for a signed-in person, so such keys can be made. Whether a
password change should end them is a product choice; today the commit message of `511b799c` reads as if all platform
tokens were covered.

### VL-3 (LOW) With the gate enabled, re-authorization is silent for anyone who already holds a live token: owner WS04

`[fdv r16] enabled + pre-existing live token: status=302 silent_code=true grants=1`. This is Doorkeeper's
matching-token shortcut. It matters only if `BILLIE_PLATFORM_OAUTH=enabled` is ever set while tokens issued silently
before `292f66f9` still exist: those people would be re-authorized without a consent screen. Deleting the old rows
(O1) removes the case.

### VL-4 (MEDIUM) Ways past the push and commit secret scan: owner WS12

All observed with `patches/vl/row06_07_git_sync.sh` against the `468f69e1` tooling; `gitleaks` is not installed on
this machine, so `secret-guard.sh` was the only scanner. `core.quotePath` is unset in this checkout (Git's default).

| # | Case | Result | Why |
| --- | --- | --- | --- |
| a | `Statements/招商银行.csv`, `账本.sqlite3`, `.env` inside `données/` | pushed; also accepted by `staged` (pre-commit) and `tree` (CI) | Git prints a non-ASCII path quoted and octal-escaped (`"Statements/\346…"`), so the `^`, `/` and `$` anchors of `FORBIDDEN` never match. The owner's real statement files are the likeliest files to have such names. Use `-z` or `-c core.quotePath=false`. |
| b | A secret that arrives as a type change (symlink replaced by a regular file) | pushed | `--diff-filter=ACMR` leaves out `T`. |
| c | A secret on a line that begins with `++ ` | pushed | The awk filter drops every diff line starting with `+++ ` as a file header. |
| d | A secret in a file with a NUL byte, or in a file marked `-diff` in `.gitattributes` | pushed | Git prints "Binary files differ"; there are no added lines to scan. |
| e | A secret in a commit message | pushed | Only patches are scanned. |
| f | A secret written into `ops/git-sync.allow` | pushed | Lines of the allowlist file are exempt from the content scan. |
| g | The same push adds `.*` to `ops/git-sync.allow` together with a key and a `.db` file | pushed | The allowlist of the pushed tip certifies itself; nothing reports that it changed in the range. |
| h | An **uncommitted** `.*` in `ops/git-sync.allow` at push time | pushed | The scan reads the working-tree allowlist, not the one in the scanned commit. |

Cases a, b, d and h are the ones an accident can reach. Cases c, e, f and g need intent or bad luck, and a second
scanner (gitleaks in CI) would catch e.

### VL-5 (LOW, test infrastructure) The export recipe in CONTRIBUTING.md breaks one browser test: owner WS12

With `clients/universal/node_modules` symlinked into an export, as CONTRIBUTING.md says,
`test/ocr/browser.real.test.ts > scanned-statement.pdf` fails every time with `Invalid workerSrc type` (the
`pdf.worker.min.mjs?url` import does not resolve to a string through the symlink). With an APFS clone instead
(`cp -c -R <checkout>/clients/universal/node_modules …`, 5 s and no extra disk space) all 13 tests pass. The same
sources pass 13/13 in the checkout.

## 4. What phase 2 needs from phase 1 (left in place on purpose)

CLEANUP_SECTION

## 5. Phase 2

Not started. The lead sends it.
