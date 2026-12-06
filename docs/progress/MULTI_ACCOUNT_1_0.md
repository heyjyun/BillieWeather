# Multi-Account 1.0 — mission ledger and release readiness

Owner mission brief 2026-12-06. Lead session `claude-f37a7472`; Mac app sub-session `claude-f37a7472-native`.
Architecture and API contract: [docs/architecture/multi-account.md](../architecture/multi-account.md).
Mac app details: [MULTI_ACCOUNT_1_0_NATIVE.md](MULTI_ACCOUNT_1_0_NATIVE.md).

## Status

| Area | IMPLEMENTED | TESTED | DEPLOYED (Development) | LIVE VERIFIED | Production |
| --- | --- | --- | --- | --- | --- |
| Web (Rails) switching, add, manage, sign out one/all, chooser | yes | yes (integration + E2E + system) | all commits incl. phone fixes 6a51e9ba/cdfc8214 | Dev :3000 **two-account** E2E 29/29 (2026-12-06, 95dc18a2); disposable-server E2E 31/31 | release authorized by the owner 2026-12-06 via ops/release.sh (billieweather-a6) |
| Web security hardening (remember-me-bound list, __Host-, late-response, drafts) | yes | yes | queued with 4565a87d | E2E (disposable server) | not deployed |
| Mac app (keychain `accounts`, switch, add, manage, chooser) | yes | Vitest + cargo test | Dev.app build 1448 (ddbaceca) installed by the pipeline | **not** verified in the running Dev.app (owner manual acceptance) | Stable build not made — owner instruction required |

No database migration, no Identity API change, no new service, no paid resource.

## Commits

| Commit | What |
| --- | --- |
| 3fe9ca41 | Web: DeviceAccounts, MultiAccountsController, Warden hooks, MultiAccountGuard, selector, chooser, manage page, 6 locales, contract doc, tests |
| 4ceb2f73 | Mac app: Rust keychain `accounts` entry + `session_accounts_*` commands |
| f2ba89ba | Mac app: storage layer, useAccount (switch/add/remove/sign out all), owner-checked tokens, insightSuggestion fix |
| 85879f1c | Mac app: account menu, chooser, add-account page, Manage accounts, 6 locales |
| ddbaceca | Mac app progress doc |
| 4565a87d | Web hardening from the independent security review and isolation audit |
| 182cc52d | Web polish from the real-browser E2E run |

## Required test matrix → evidence

Web tests: `test/integration/multi_account_web_test.rb` (W), `test/integration/multi_account_security_test.rb` (S),
E2E script results (E: headless Chrome against a disposable server; D: against Development :3000).
Mac app tests: `clients/universal/test/multiAccount*.test.ts(x)` (N), `src-tauri/src/session.rs` (R).

| Requirement | Web | Mac app |
| --- | --- | --- |
| Existing single-account login | W (compact selector, legacy browser without list cookie), D 15/15, quick_login_removal, system authentication | N (migration from the single `session` entry) |
| Add a second account / multiple accounts | W, E | N |
| Switch repeatedly | W (7 switches, no new sessions), E | N |
| Duplicate prevention | W (older session revoked "replaced") | N (older token revoked) |
| Expired credentials | S (expired, idle) | N (401 → signed out, stays on current) |
| Revoked credentials | S (revoked elsewhere, password changed, locked), W (restart with revoked entry) | N |
| Standard ↔ admin | S, E (200 ↔ 404) | n/a (admin UI is web-only) |
| Application restart / browser restart | W (remembered only), E (no Remember me → nothing offered) | N (restart restores only valid sessions) |
| Browser refresh | W/E (every check reloads full pages) | n/a |
| Multiple tabs | S (CSRF rotation, 409 tag), E (stale notice + 409) | n/a (single window) |
| Network interruption during switch | — (server-side switch is one request; a failed request leaves the session unchanged) | N (network failure keeps the current account) |
| Concurrent background jobs | audit: every job takes explicit ids (no Current/session) | n/a (no client job queue crosses owners; loan queue asserts owner) |
| In-flight requests during switch | S (late response cannot restore the old session) | N (epoch guard, insightSuggestion keyed by token) |
| WebSocket connections | audit: no ActionCable channels; full navigation reconnects | none in the client |
| Individual logout | W, S (other devices untouched), E | N |
| All-account logout | W, E, chooser button | N |
| Remove a remembered account | W | N |
| Cross-account cache isolation | audit (Rails.cache keys include user id; no fragment caching; no-store) | N + existing owner partitioning |
| Cross-account AI memory isolation | audit (assistant messages, learning, feedback, command turns scoped by user) | getToken owner check |
| Cross-account financial data isolation | S (transactions page) | existing per-owner ledger files |
| Registration restrictions | W, S (no sign-up link on add-account page; closed registration unchanged) | N |
| Web and native UI consistency | same menu structure, labels and actions; screenshots in the E2E run | — |

Latest runs (2026-12-06): W+S 33 runs, 359 assertions, 0 failures. Regression suites (sessions, Google, demo studio,
admin, registration, i18n, controllers) 521 runs: the only failures were old `.bw-user` selectors (updated) and one
Demo Studio consistency flake that passed on 2/2 reruns. Mac app: Vitest multiAccount 31/31, cargo session 9/9;
full client Vitest (lead re-run after the last Mac app commit): 3585 passed, 13 skipped, 1 failed — `test/ocrOnnx/pipeline.test.ts`
(REC_BASE_WIDTH padding), which belongs to another session's uncommitted OCR Stage F work, not this mission.

Final runs (2026-12-06, HEAD 35685201): Rails multi-account web + security + session_revocation + system
(multi_account_menu, authentication, ask_billie_overlay) 61 tests, 822 assertions, 0 failures; Vitest multiAccount 31/31;
cargo session 9/9. Development :3000 with two synthetic accounts: switching/tabs/sign-out/chooser/restart E2E 29/29;
cross-account isolation E2E 16/16 (B holds one synthetic statement + transaction with a unique marker: none of it appears
for A on transactions, search, overview, accounts, statements, categories or reports; B's transaction edit and PATCH answer
404 for A; B's row unchanged). CI on origin is green for these files (phone overflow and Linux-scrollbar fixes 6a51e9ba,
cdfc8214).

## Security review (independent agent, 2026-12-06)

No critical/high. MEDIUM-1 (persistent list defeated "Remember me" on shared computers) fixed in 4565a87d; LOW-1
(sign-out leaves others one click away) mitigated with the chooser's Sign out of all accounts and an explicit notice;
LOW-2 (planted list cookie) mitigated with `__Host-` on HTTPS and the live-marker purge; LOW-3 (orphaned sessions)
mitigated by revoking non-remembered entries on browser close. Isolation audit: drafts in sessionStorage and late
responses restoring the previous session fixed in 4565a87d; everything else in the brief's list verified scoped.

## Independent decisions

1. Reused `UserSession` (one row per account per device) instead of a new identity/session system or table.
2. Web list in an encrypted HttpOnly cookie, not server-side device records: no migration, works with the cookie store,
   nothing readable by page JavaScript.
3. A switch does `reset_session` (new session id + CSRF token, per-account state dropped) and reuses the target's own
   session; no new session is issued, and the remember-me cookie is removed.
4. Sign out of the current account never auto-switches; the sign-in page shows the chooser.
5. Persistence follows Remember me (security review): non-remembered accounts end with the browser.
6. Demo accounts and Demo Studio synthetic users are never listed and keep the old account block.
7. Re-authenticating a signed-out account parks the current one and opens sign-in with the email filled in.
8. Limit 10 (`BILLIE_MULTI_ACCOUNT_LIMIT`, clamped 1..10).
9. Mac app: active token stays in the existing `session` keychain entry (backward compatible); the list is a second
   entry in the same service, so Stable and Dev never share it.

## Production deployment checklist (requires an explicit owner instruction)

1. Candidate: a `main` commit at or after 182cc52d that passes the release regression (`ops/release.sh` stages).
2. No migrations, no Identity release-migrate, no new secrets. Optional env `BILLIE_MULTI_ACCOUNT_LIMIT` (default 10).
3. Deploy Rails with `ops/release.sh deploy` (Cloud Run). Identity unchanged.
4. Verify on Production with a disposable demo/test identity: sign-in page renders, `/users/accounts` 302 when
   signed out, Set-Cookie for the list uses `__Host-billie_accounts` with `Secure; HttpOnly; SameSite=Lax`.
5. Stable app: `ops/release-build.sh` only on owner instruction; the owner installs it.
6. Re-point scheduled jobs only if the release procedure requires it (no job code changed here).

## Rollback

* Web: roll forward preferred; rolling back to a revision before 3fe9ca41 is safe for data. The active Warden session
  keeps working (same cookie format), so people stay signed in as their current account. The list cookie is ignored;
  the other remembered sessions stay valid on the server until 14 days idle / 30 days, and end with "Sign out other
  sessions" or a password change. Note the Private Beta rollback caveat in the release handoff (older revisions may
  reopen registration): choose a revision at or after 27a8cba8.
* Mac app: an older app reads only the `session` entry, so it stays signed in as the active account; the `accounts`
  entry is ignored and left in the keychain (tokens remain valid server-side until they expire or are revoked).

## Owner manual acceptance (Development, 2026-12-06)

Accounts (synthetic, Development only; Production has none): A = `~/.billieweather-dev/dev-web-acceptance.json`,
B = `~/.billieweather-dev/dev-acceptance-b.json` (user 45, created with `billie:accounts:provision TARGET=development`;
password only in that 0600 file; holds one synthetic statement and transaction, description `MA-ISOLATION-B-…`, to
check that A never sees it). Keep both accounts for the owner's acceptance. Public registration stays closed.

Website (http://localhost:3000):
1. Sign in as A. The sidebar bottom shows one compact selector (avatar, name, email, chevron); Settings is unchanged.
2. Open it: "Switch account" (A checked) and "Account actions". Escape and an outside click close it.
3. Add another account → sign in as B (no sign-up link on that page). You land as B.
4. Switch to A and back from the menu: no password, the menu closes, each account sees only its own data.
5. With two tabs open, switch in one: the other shows "switched in another tab".
6. Manage accounts lists both; Sign out of current account → the sign-in page offers the remaining account.
7. Sign out of all accounts → nobody offered. Close the browser after a sign-in without "Remember me" → not offered.
8. Phone width (devtools, 390 px): selector is the avatar alone, the menu fits on screen.

Dev.app: repeat 1-4 and 6-7 (account menu at the sidebar bottom; Settings › Account › Manage accounts); quit and
reopen the app: the active account is restored and the other is still listed.

## Known limitations and open risks

* Mac app not exercised in the running Dev.app or against a real keychain (owner manual acceptance pending).
* Mac app phone/narrow bottom tab bar has no selector (Settings › Account has Manage accounts).
* A switch from a demo or Demo Studio synthetic session is not offered (by design).
* `X-Billie-Account` is added only to `fetch` requests; classic form posts rely on CSRF rotation (verified).
* On plain-HTTP Development the list cookie has no `__Host-` prefix.
* Accounts signed in before this release are listed from their next sign-in (or when they add an account).
