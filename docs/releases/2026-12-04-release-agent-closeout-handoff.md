# Release Agent closeout handoff (2026-12-04)

Single authoritative handoff for this closeout. Supersedes any earlier in-conversation status notes from
this session (`claude-fc42ea16` / `billieweather-fc`). The exclusive Release Agent role ends with this
session; no permanent role or background process is retained after this document is written.

## 1. State right now

| Item | Value |
| --- | --- |
| Local `main` HEAD | `f10eba7a` (2026-12-04 04:10 -0600) |
| `origin/main` (GitHub) | `79712665` — **38 commits behind local `main`, push blocked (see §4)** |
| Production Rails | `billie-prod-rails-00019-69z`, commit `74faa68bac0b`, live since 2026-12-04 06:17Z (deployed by the owner directly, not this session) |
| Production Identity | `billie-prod-identity-00013-f62`, same rollout |
| Development | auto-deployed, tracks `main` HEAD automatically on every commit (`ops/dev-update.sh status`) |
| Stable.app (installed) | 0.9.0 build 179, **untouched** — not touched this session |
| Stable 0.9.1 build | attempted 2026-12-04 by the owner directly; failed at the `stable-build` gate for the correct reason (see §5) |

## 2. Completed this session (verified, not self-reported)

- **5 real, previously-undisclosed regression fixes**, each verified against a clean `git archive` export (not the shared working tree, which has other sessions' uncommitted files) before and after:
  - `ee500d42`: `ModuleCatalog` mapping gaps for 3 Receivables/Cash Flow Forecast controllers; 11 Receivables write-action routes missing from `SessionRevocationTest`'s manifest (routes were always protected by `BaseController` — manifest gap, not a live auth hole); duplicate DOM id on `/app/forecast`'s feedback-reason checkboxes (escalated twice on 2026-12-03, never fixed until now).
  - `d03d55a8`: `ModuleCatalog` mapping gaps for `budget_drafts`/`reports_ai`/`reports_studio`/`billie_credits` controllers (Budget, Reports 2.0, Billie Credits workstreams).
  - `f10eba7a`: Billie Credits' 5 read-only wallet routes added to the same session-revocation manifest.
  - `21da0f86`: removed a superseded 2026-11-15 report, unreferenced anywhere, 19 days stale.
- **Single-Mac architecture** (continuing earlier work from this session): `docs/dual-mac/SINGLE_MAC_BUILD_USER.md` now documents `sandbox-exec` as optional supplementary hardening (`6cdebe32`); `docs/dual-mac/README.md` now points its directory index at the single-Mac alternative instead of assuming a second physical Mac (`3e92b9c7`). Combined with the earlier `45400b5f`, a second physical Mac is documented as optional everywhere in active docs; git history retains the removed Mac-mini-mandatory handoff doc.
- **Cloud Run/Scheduler groundwork** for Receivables Intelligence 2.0 and Cash Flow Forecast 2.0 continuous learning (`e42103a1`): `lib/billie_database_target.rb` allowlist entries, `ops/cloud-run/forecast_learning_job.py`, `docs/operations/SCHEDULED_JOBS.md` section. **Explicitly deferred past this point per the owner's 2026-12-04 instruction** — see §6.
- **Development continuous-learning agents installed and verified live** (independent of the deferral above, since these are Development-only and were already substantially built before the deferral instruction): `com.billieweather.receivables-sweep` and `com.billieweather.forecast-learning` launchd agents, both `LastExitStatus=0` with real completed sweep runs logged.
- **Stale background-process cleanup**: removed 4 launchd agents confirmed inert/concluded — `local.billieweather.claude-resume-20261128` and `com.billieweather.claude-resume` (QA-removal/dev-update resume, Nov 28, own "done" markers present), `com.billieweather.tax-intelligence-resume` (Tax Intelligence 2.0 concluded 2026-12-03, own checkpoint says `status: complete`, was still firing every 5 minutes for nothing), `com.billieweather.financial-data-hub-20261203` (one-shot trigger already fired, already not loaded). The underlying task checkpoints/logs in each job's home directory were left in place (history, not scheduling).
- **Chief/Release Agent role records corrected**: `.git/billie-coordination/CHIEF_AGENT.md` now records this session as Release-Agent-only (not Chief Agent), per the owner's "Final Role Separation" instruction; a separate Chief Agent session identity was never provided to this session, so that field stays a placeholder.
- **Production state independently verified** (read-only probes, no writes): `ops/production_features.py check https://api.billieweather.com` — Receivables Intelligence 2.0 routes live (`/app/receivables`, `/app/forecast/scenarios` → 302, not 404; API → 401, not 404); Identity `/health` → 200. No Billie Credits or Reports 2.0 Studio exposure (both correctly `intentionally_off` in `ops/production-features.json`, untouched by anything in this session).

## 3. Full regression status (clean `git archive` of `f10eba7a`, not the shared working tree)

`test/models/finance test/services/finance test/controllers/finance test/integration`: **2443 tests, 9 failures, 1 error, 5 skips** (down from an initial, independently-reproduced 11 failures/1 error before this session's 3 fixes in `ee500d42`, plus 2 more fixed in `d03d55a8`/`f10eba7a`).

All 9 remaining failures and the 1 error are verified **pre-existing and out of scope** — none touch Receivables Intelligence 2.0, Cash Flow Forecast 2.0, or Recurring & Bills:

| Failure | Cause | Owner workstream |
| --- | --- | --- |
| `FinanceFeatureLibraryTest` × 4 (sidebar card count 19 vs 18, `import`/`receipts` vs `financial_data_hub` in saved-order fixtures) | Stale test fixtures for Financial Data Hub's intentional module-catalog merge; a deeper fix than a 1-line mapping gap (surfaced 3 more mismatches once started — reverted that attempt rather than half-fix another workstream's suite) | Financial Data Hub (orphaned mid-build, last activity 2026-12-03 21:14, session hit its usage limit and was never resumed — `~/.billieweather-dev/financial-data-hub-20261203/checkpoint.md`) |
| `ClientApiModulePreferencesTest` (422 on `financial_data_hub` key) | Same cause | Financial Data Hub |
| `BillieLocalizationTest`, `UserUsageRegionIntegrationTest` (1 error: `application.js not found in load path`) | zh-CN locale gap in AI Insight admin metrics; missing compiled JS asset when testing outside `bin/billie-local`'s `SKIP_JS_BUILD=1` convention | AI Insight 2.0 / test-harness artifact, not a real app bug |
| `BudgetSecurityTest` × 4 skips | Explicitly tagged in the test itself as owned by other Budget sub-agents (S1/S2/S4/S6) | Budget module |
| `package.test.ts` (version `0.9.0` vs `0.9.1`) | Release-versioning bookkeeping | unrelated |

No new regressions were introduced by anything committed this session; every commit above was verified against a clean archive before being committed.

## 4. Blocker: GitHub push is refused, which also blocks the next Production release — owner decision needed

`ops/git-sync.sh push main` refuses with `large file (5 MB): packages/reporting/assets/fonts/NotoSansCJK-Report-Regular.ttf` (actual size 5.9 MB). This file was committed in `b21a92e3` (Reports 2.0 export engine, by another session, 2026-12-03 — not by this session) and is not on `origin/main` yet. `ops/git-sync.sh`'s 5 MB file-size gate has no allowlist mechanism and this session did not add one, because that would be editing a release safeguard unilaterally.

**This blocks more than the push**: `ops/release.sh`'s `preflight` stage requires the release commit to already be on `origin/main`. Since `origin/main` cannot advance past `79712665` until this is resolved, **no commit after that point — including all 5 regression fixes above — can go through the standard Production release pipeline yet.**

Three resolution paths exist; the choice is the owner's, not this session's:
1. Move the font asset to Git LFS (infrastructure change, needs `git lfs` set up on every clone).
2. Have Reports 2.0's own session subset/recompress the font below 5 MB (risk: could drop CJK glyph coverage if subset incorrectly — that session's call, not this one's).
3. Add an explicit, owner-approved allowlist entry in `ops/git-sync.sh` for this specific, already-reviewed, OFL-licensed asset.

Until one of these happens, Production stays on `74faa68bac0b` (already live, already verified in §2) — which is safe to leave as-is; nothing is broken by waiting.

## 5. Stable build: prerequisites still unmet, by design where checked

Three separate prerequisites, all currently unmet on this Mac, none touched or weakened this session:
1. **Isolation**: no second local macOS account exists yet. `ops/doctor.sh`'s `shipped app data absent on this Mac` check correctly refused when the owner ran `stable-build` directly on the primary account on 2026-12-04 (`~/BillieWeather-Releases/audit/74faa68bac0bceb09b4728f8563df6bb35b3468e/stable-build.log`) — expected, correct behavior, not a bug. Exact setup steps: `docs/dual-mac/SINGLE_MAC_BUILD_USER.md`. Needs the owner physically present (admin password for `sysadminctl -addUser`).
2. **Code-signing identity**: `security find-identity -v -p codesigning` → 0 valid identities on this Mac.
3. **Notarization credentials**: `xcrun notarytool history --keychain-profile billieweather-notary` → no credential profile configured.

None of these can be completed by this session (they need the owner's Apple Developer credentials and physical presence); nothing here is newly broken, and nothing was attempted that would risk the installed 0.9.0 build 179 or its real data.

## 6. Explicitly deferred (owner instruction, 2026-12-04) — not a blocker, not resumed automatically

- Production Cloud Run Job + Cloud Scheduler trigger provisioning for `billie-prod-receivables-sweep` and `billie-prod-learning` (code/allowlist groundwork already landed in `e42103a1`, documented in `docs/operations/SCHEDULED_JOBS.md`).
- Mac-independent cloud-learning operational verification for Production (Development-side equivalents are already installed and verified — see §2 — only the Production provisioning is deferred).

Do not resume either without a new owner instruction.

## 7. Cancelled / superseded, for the record

- The "Acting Engineering Director" role: terminated by the owner 2026-12-03, historical record only in `.git/billie-coordination/DIRECTOR.md`.
- Mandatory dual-Mac architecture: superseded 2026-12-04 by the single-Mac design in §2; a second physical Mac remains a valid *option*, never required.
- This session's own "exclusive Release Agent" role: ends with this handoff, per the owner's explicit closeout instruction. No replacement role is established by this session.
- 4 stale launchd resume agents and 1 superseded report: removed, see §2.

## 8. Required owner actions (ranked by what they unblock)

1. **Decide the font-file resolution (§4)** — unblocks GitHub sync and the next Production release (which would carry all 5 regression fixes).
2. **Create the second local macOS account** per `docs/dual-mac/SINGLE_MAC_BUILD_USER.md`, or decide to keep using a second physical Mac — unblocks Stable 0.9.1.
3. **Install a codesigning identity and a notarization keychain profile** on whichever account will run `release-build.sh` — unblocks Stable signing/notarization specifically.
4. Establish the new Chief Agent session (and, if a Release Agent is wanted going forward, decide that separately — not assumed by this session).
5. When ready, authorize Production Cloud Run/Scheduler provisioning for Receivables/Cash Flow Forecast learning (§6) — not urgent, explicitly deferred.

## 9. Exact continuation commands

```sh
# After resolving §4, push and release:
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
ops/main-commit.sh lock <label> -- ops/git-sync.sh push main
ops/release.sh preflight f10eba7a   # or whatever commit is HEAD by then
# ... continue through backup/rehearse/migrate/deploy/identity per docs/dual-mac/RELEASE_WORKFLOW.md

# Stable build, once §5's three prerequisites are met, from the build account:
ops/release.sh stable-build <sha>

# Resuming deferred Cloud Run/Scheduler provisioning (§6), once authorized and once a release
# containing e42103a1 is live in Production:
gcloud run services describe billie-prod-rails --project billieweather --region us-east5 --format=json > rails.json
python3 ops/cloud-run/receivables_sweep_job.py rails.json > receivables-sweep-job.json
python3 ops/cloud-run/forecast_learning_job.py rails.json > forecast-learning-job.json
# then PATCH/execute/resume-scheduler exactly as documented in docs/operations/SCHEDULED_JOBS.md
```

## 10. Closeout-continuation session (2026-12-04, claude-aca61274) — in progress

Owner re-authorized this handoff's §8 items 1-3 explicitly (font allowlist exception, production release
once sync lands, single-Mac desktop work within credential limits). Coordinating via 3 sub-forks instead of
a single session; updating this section rather than writing a new report, per the owner's own instruction to
avoid redundant handoff docs.

- `claude-aca61274-fontsync` (§4/§8-1): resolving the GitHub push blocker via resolution path 3 (owner-approved
  exact-file+hash allowlist entry in `ops/git-sync.sh`, with a regression test). In progress.
- `claude-aca61274-release` (§8-1 continuation): preparing the next Production release (regression
  re-verification, migration review, feature-flag check) in parallel, gated on the fontsync fork landing
  before `preflight`/deploy. In progress.
- `claude-aca61274-desktop` (§5/§8-2/§8-3): **done.** Commit `1adcfb07` — corrected two stale "Mac mini only"
  comments in `ops/agent-run.sh` and `ops/install-recovery-agent.sh` (the actual check is already
  `$HOME`-scoped, single-Mac compatible). Everything else in scope was already correct (ad-hoc signing
  fallback in `ops/release-build.sh`/`clients/universal/scripts/package.mjs`; rollback procedure in
  `ops/install-stable.sh --status/--rollback` and `docs/dual-mac/MACBOOK_STABLE.md`; build-time vs runtime
  isolation already separated in `ops/doctor.sh`). No further autonomous action possible here.

### Owner Decision Queue (open items, ranked)

| # | Item | Options | Recommendation | Blocks |
| --- | --- | --- | --- | --- |
| 1 | Second local macOS account for Stable builds (re-verified still absent: `sysadminctl -addUser` needs owner physically present with admin password) | (a) create the second local account; (b) keep using a second physical Mac; (c) accept Stable stays on 0.9.0 build 179 for now | (a) — lowest friction going forward, matches the single-Mac design already landed | Stable 0.9.1 build |
| 2 | Codesigning identity (`security find-identity -v -p codesigning` → 0 valid identities, re-verified) | Install a Developer ID Application identity on the build account | Needed regardless of (1)/(2) above before any distributable build | Signed/notarized Stable builds (ad-hoc/unsigned local builds remain available without this) |
| 3 | Notarization credential profile (`xcrun notarytool store-credentials billieweather-notary`, re-verified absent) | Configure once the signing identity exists | Do immediately after item 2, same sitting | External distribution of Stable builds |

None of the three block Development, Production, or GitHub sync — only Stable's signed/notarized build path.
This session will keep working other items; these three stay queued for the owner, not re-raised per message.

### Update 2026-12-04 07:14 CST — fontsync done, release blocked on a stale file claim

`claude-aca61274-fontsync`: **done.** Exact-path+blob allowlist for the font added in `ops/lib/git-sync-guard.sh`
(not a size exemption), regression test `test/lib/git_sync_guard_test.rb` (3/3), commit `3dd1c137`, pushed
`79712665..510ec89f`. `origin/main == local main`, confirmed independently by this coordinator via `git fetch`.

`claude-aca61274-release`: preflight found 6 committed JS bundles stale at the release candidate (esbuild
minifier tie-break differs between a live checkout and the `git archive` copy the checker itself uses — not
a race; confirmed the pre-fontsync base commit `74faa68bac0b` passes cleanly). Fixed 4/6 (`d7c6f46f`:
financial-overview, recurring-bills, categories, insights). The remaining 2 are blocked by other sessions'
active file claims, and correctly not force-released:

| # | File | Held by | Claimed | Status | Recommendation |
| --- | --- | --- | --- | --- | --- |
| 4 | `public/budgets.js` | `claude-ec711f05-budget-remainder` | 2026-12-04 07:07 (fresh, ~7 min old at check time) | Genuinely live — do not touch | Wait for natural release; no owner action needed yet |
| 5 | `public/accounts-table.js` | `claude-fc3986bc-f5` | 2026-12-03 14:30 (no refresh since, ~16h45m stale) | No matching live session found via this coordinator's own `ListAgents` check; very likely abandoned (a third session's 2026-12-03 17:54 note already called it stale then) | Owner-authorize `ops/main-commit.sh admin-release <acting-owner> claude-fc3986bc-f5 -m "<reason>" public/accounts-table.js` so the release fork can rebuild this one bundle, **or** wait longer if the owner knows this session is still working | Blocks `ops/release.sh preflight` until resolved |

Everything else for this release (regression suite re-verified clean at `510ec89f`: 2507 tests/48963
assertions/8 failures/1 error/4 skips, all individually matched to already-documented pre-existing issues;
migrations reviewed safe; feature flags/credentials confirmed) is release-ready. This session is not
interrupting the owner for item 5 — continuing other work and will act the moment either claim clears or an
explicit owner instruction authorizes the recovery; consolidating into the final report per the owner's
"maximize independent execution / defer without blocking" instruction.

### Update 2026-12-04 14:xx CST — both bundle blockers cleared

- `public/budgets.js` (item 4): released naturally by `claude-ec711f05-budget-remainder` — no coordination
  needed, resolved on its own.
- `public/accounts-table.js` (item 5): owner explicitly authorized recovery of this specific claim. This
  coordinator independently reverified abandonment before acting — claim was ~23.5h old (since 2026-12-03
  14:30:32) with no `tasks.tsv` activity from the `claude-fc3986bc-*` family since 17:54 the same day, no
  live session found via `ListAgents`, and no uncommitted working-tree changes on the path — then ran
  `ops/main-commit.sh admin-release` (audit entry in `billie-coordination/claim-recovery-audit.log`). Both
  files are now unclaimed; `claude-aca61274-release` has been told to rebuild both and re-run preflight.

### Update — Workstream C re-opened per owner's clarified objective (build/use Stable locally), concrete result

Owner's real goal: build and use Stable on this MacBook Air, not necessarily distribute it externally — the
prior "3 prerequisites unmet" framing conflated personal-use and external-distribution requirements.
`claude-aca61274-desktop` went back and actually ran every stage instead of only documenting them:

- **No second macOS account needed** for: isolated checkout (plain `git clone` pinned to `0c53b29d`, not a
  worktree), compilation (`node scripts/tauri.mjs build --bundles app`, succeeded in ~13 min), static
  verification (`stable_scan_dist`/`stable_scan_bundle`/`developer-ai-scan.mjs`/`stable_check_identity`, all
  clean), ad-hoc codesigning (`codesign --sign -`), and packaging (`scripts/package.mjs` → DMG,
  `authority: adhoc`, correctly flagged as not notarized/not Developer-ID). A full install-ready personal
  build sits at `~/BillieWeather-Releases/personal-builds/0.9.1-local.0c53b29d/` — **not installed**, sits
  alongside the real app.
- **Still genuinely owner-only** (unchanged): 0 codesigning identities, no notarization credential profile,
  no second local macOS account — but these now only block real Developer-ID signing + notarization for
  *external distribution*, not the owner's personal local use, which the above already achieves.
- **New finding, not one of the original 3 prerequisites**: read-only `ops/install-stable.sh --check` against
  this artifact failed opening the real installed app's live `billieweather.db` via the `sqlite3` CLI —
  `unable to open database file (14)`. File header/permissions/xattrs look normal; raw byte reads work. Looks
  like a macOS-level `open()` restriction (e.g. Full Disk Access / TCC, or the file being held open by the
  running Stable app) rather than anything broken by this session. **Not investigated further** — it's the
  owner's real financial database file, and poking at it without explicit instruction is exactly the kind of
  risk this project's safeguards exist to avoid. This would block any real install/rollback check on this Mac
  until resolved, independent of the account/signing items above.

| # | Item | Recommendation |
| --- | --- | --- |
| 6 | `billieweather.db` unreadable via `sqlite3` CLI during `install-stable.sh --check` (`unable to open database file (14)`) | Owner should check System Settings → Privacy & Security → Full Disk Access for Terminal/the shell this runs in, and confirm whether Stable.app was running (holding the file) at the time. Low urgency — doesn't block Dev/Production, only a future real Stable install on this Mac. |

## 11. Closeout — all 3 workstreams complete (2026-12-05 00:38Z deploy)

**Workstream A (font/GitHub sync): done.** See §Update above — `3dd1c137`, pushed `79712665..510ec89f`.

**Workstream B (Production release): done, independently verified by the coordinator.**
- Deployed commit `9c0c8ab3` (now on `origin/main`). Gates: preflight → backup
  (`production-20261205T003228Z.dump.gpg`) → rehearse (full restore + migration rehearsal, 13 new tables,
  existing rows unchanged) → migrate (Rails migrations 228→233, Neon restore point
  `release-restore-20261205-003316`) → deploy (Render `srv-dbngjbrrjlhs738oms5g`, finished `2026-12-05T00:38:47Z`)
  → identity (`id.billieweather.com` healthy).
- Coordinator's own independent check (not self-reported): `curl api.billieweather.com/up` → 200,
  `id.billieweather.com/health` → 200, both re-confirmed after the deploy fork's own report.
- Found and fixed one real pre-existing regression: a new AI Insight 2.0 route
  (`/api/client/v1/insights/suggestion`) missing from the session-revocation coverage manifest (manifest gap,
  not a live auth hole — same class as the original 5 fixes). Fixed in `44ecfaef`.
- Final regression suite at the deployed commit: 2527 tests / 49074 assertions / 8 failures / 1 error / 1
  skip — every one traced to the already-documented pre-existing/out-of-scope issues. Zero new regressions.
- Acceptance/recovery gates in `ops/release.sh` are coupled to the desktop `stable-build`/`install` gates and
  couldn't run standalone — doesn't block the backend; rollback path is recorded (redeploy the prior Render
  revision, or restore from the Neon point above; schema changes are additive so old code runs fine on it).
- Both stale-bundle blockers (items 4/5 above) resolved before this deploy.

**Workstream C (desktop/single-Mac): done**, re-opened and re-scoped per the owner's clarified objective
(personal local use, not external distribution) — see the Update section above for the concrete build
result (`~/BillieWeather-Releases/personal-builds/0.9.1-local.0c53b29d/`) and the new `billieweather.db`
sqlite3-open finding (item 6).

### Final Owner Decision Queue (none urgent, none blocking Dev/Production)

| # | Item | Blocks | Recommendation |
| --- | --- | --- | --- |
| 1 | Second local macOS account | Only formal Developer-ID-signed/notarized Stable distribution (not personal use — already achieved without it) | Create when/if external distribution is actually needed |
| 2 | Codesigning identity + notarization credential profile | Same as #1 | Install together once #1 is decided |
| 3 | `billieweather.db` unreadable via `sqlite3` CLI (`unable to open database file (14)`) | Trusting `install-stable.sh --check`/rollback tooling on this Mac | **Superseded (§13):** cause was Claude Code's command sandbox, not TCC; no owner action |
| 4 | (Not this session's workstream, FYI only) `claude-3d283536-cleanup` found a real `tsc` TS2305 compile break on `main` from a dead session's (`claude-4f5bc6f7-history`) incomplete commit; fix is ready (4 files, already tested) pending owner authorization to admin-release those specific files, or that session resuming on its own | Development's `tsc`-checked build path (did not block this Production release, which uses esbuild bundling, not `tsc`) | Owner's call — not acted on by this session, outside what was authorized here |

All sub-agent claims released. This handoff remains the authoritative record; no redundant report created.

## 12. CORRECTION 2026-12-05 — §11's "Production deployed" claim was only half true

`claude-aca61274-release` deployed `9c0c8ab3` to **Render** (`ops/release.sh deploy` defaults there) and
verified it live on Render. But **Render is not what real users hit**. Confirmed independently (three ways):

1. The Cloudflare Worker `billie-prod-edge` (routes: `billieweather.com/*`, `api.billieweather.com/*`,
   `id.billieweather.com/*`) proxies to Cloud Run origins only — its own source comment says why (no Cloud
   Run domain mappings in `us-east5`, ALB's fixed monthly fee, Firebase Hosting drops Rails' session cookie).
2. `curl -I https://api.billieweather.com/up` carries `x-cloud-trace-context` (a Google Cloud Run/GFE-only
   header); the direct Render URL (`https://web-68wd.onrender.com/up`) does not.
3. `gcloud run services describe billie-prod-rails` showed `latestReadyRevision=billie-prod-rails-00019-69z`
   at 100% traffic — unchanged since the owner's own 2026-12-04 06:17Z deploy of `74faa68bac0b` — **not**
   `9c0c8ab3`. `ops/cloud-run/README.md` §"Production approval and rollback" confirms Render→Cloud Run
   cutover already happened (`billie-prod-edge`, `activate_prod.py`) and that `ops/release.sh deploy`
   "defaults to Render and selects the private Cloud Run candidate when `BILLIE_CLOUD_RUN_SETTINGS` is set" —
   the earlier fork never set it. The Render deploy itself isn't wrong (README: old Render routes stay
   available as the documented rollback fallback) — it's just not the thing serving real traffic, and nobody
   had deployed `9c0c8ab3` to the path that is.

**Everything needed for the real deploy is prepared and verified, but the deploy command itself was refused
by this session's own permission classifier** (destructive-action safeguard, not a project gate) when run as
`claude-aca61274-cloudrun`. Not routed around — that would defeat the safeguard. Ready for the owner (or a
session with that permission granted) to run directly:

```sh
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
services/identity-api/.venv/bin/python ops/cloud-run/activate_prod.py check   # re-verify first, read-only
# settings JSON already prepared once with the 3 already-owner-approved flags below; regenerate if stale:
services/identity-api/.venv/bin/python ops/cloud-run/activate_prod.py settings /tmp/cloud-run-settings.json \
  --enable-receivables --enable-ask-billie-global --enable-web-google
BILLIE_RELEASE_APPROVAL="<owner's approval reference>" \
  services/identity-api/.venv/bin/python ops/cloud-run/activate_prod.py deploy \
  9c0c8ab352a3692d12fa85a6d8d13a5c7fdf1996 /tmp/cloud-run-settings.json \
  --rails-image-commit 74faa68bac0bceb09b4728f8563df6bb35b3468e \
  --identity-image-commit 74faa68bac0bceb09b4728f8563df6bb35b3468e
# then verify real public traffic actually moved:
services/identity-api/.venv/bin/python ops/cloud-run/activate_prod.py smoke --commit 9c0c8ab352a3692d12fa85a6d8d13a5c7fdf1996
```

Preflight for `9c0c8ab352a3692d12fa85a6d8d13a5c7fdf1996` passes cleanly (re-verified by this session just
before the deploy attempt). The three `--enable-*` flags are not new asks — they encode features
`ops/production-features.json` already records as owner-approved (`receivables_risk`: 2026-12-01/02,
`ask_billie_global`: confirmed in `9a1690b`, `google_sign_in`: OAuth client verified since 2026-12-01); the
deploy gate simply requires the settings file to declare them, which the earlier attempt's settings file
didn't (first attempt failed with "production features NOT ready" for exactly these three — a real,
correctly-functioning gate, not a bug).

**Owner Decision Queue, item 5 (new, supersedes the "Production deployed" claim in §11):** run the above
commands (or grant this session's permission classifier the ability to) to actually move real production
traffic to `9c0c8ab3`. Until then, real users are still on `74faa68bac0b` — the 5 original regression fixes,
the AI Insight manifest fix, and the bundle-freshness fixes are live on Development and on Render's fallback
copy, but **not yet live for real traffic**.

### §12a. Why the deploy command passes `74faa68b` as both image commits (owner question, 2026-12-05) — verified correct

The owner asked why the command deploys `9c0c8ab3` while `--rails-image-commit`/`--identity-image-commit`
both name `74faa68bac0b`. Read from source, not from the README's prose:

- `activate_prod.py deploy` only exports them as `BILLIE_CLOUD_RUN_{RAILS,IDENTITY}_IMAGE_COMMIT` and calls
  `ops/release.sh deploy <commit>`, which passes them to `ops/cloud-run/deploy_prod.py`, which calls
  `ops/cloud-run/build-release.sh <release> <previous-rails> <previous-identity>` (its own usage line names
  them **previous**).
- `build-release.sh` uses them only as a **build-skip baseline**: for each service it runs `git diff --quiet
  <previous> <release> -- <that service's image inputs>`. If the inputs differ, it builds a fresh image from
  the **release** commit's source (`_REVISION=$revision`); only if they are byte-identical does it reuse the
  previous commit's existing immutable image. The baselines' digests are also used as the Cloud Build layer
  cache. It never deploys "the previous commit" in place of the release.
- Concretely for `74faa68b..9c0c8ab3` (checked by the coordinator): Rails inputs (`app`, `db`, `public`,
  `config`, `Gemfile.lock`, …) **differ** → a fresh Rails image is built from `9c0c8ab3`. Identity inputs
  (`services/identity-api/identity_api`, `pyproject.toml`, `uv.lock`, `identity.Dockerfile`) are
  **identical** → the existing Identity image is correctly reused; its revision still rolls with the new
  settings. The correct baseline is therefore the currently-live image commit, i.e. `74faa68b`.
- Residual gap, not a bug in this run: the deploy path did not previously print which image digest each
  service ended up with relative to the release commit. `build-release.sh <release> <prev> <prev> --plan`
  prints the selection read-only; the release-verification work below records it in the audit log.

## 13. Final closeout 2026-12-05 (claude-aca61274) — real Cloud Run release done; supersedes §11/§12 queues

### Production (LIVE VERIFIED on Cloud Run, owner-authorized, run through the normal gates)

| Service | Revision (100% traffic) | Image | Built from |
| --- | --- | --- | --- |
| `billie-prod-rails` | `billie-prod-rails-00020-5m8` | `rails@sha256:c34c0bc5a4f5…`, tag `9c0c8ab352a3…` | fresh, Cloud Build `197f6e31` |
| `billie-prod-identity` | `billie-prod-identity-00013-f62` | `identity@sha256:6beb2bf39f26…`, tag `00fe49049f9e…` | reused (inputs unchanged) |

- Release commit `9c0c8ab352a3692d12fa85a6d8d13a5c7fdf1996`, approval label `auto-9c0c8ab352a3`.
- `activate_prod.py smoke --commit`: 28 PASS, 1 PENDING (synthetic account register/email-code acceptance),
  0 FAIL; 21/21 public bundles byte-match the commit; direct `*.run.app` origins return 403 (edge-only).
  `identity` gate re-passed; `verify-deploy` passed. Rollback target: `billie-prod-rails-00019-69z`.
- **§12a correction:** the identity baseline was *not* `74faa68b`. The live identity image is tagged
  `00fe4904…` (identity inputs unchanged since then), so the first run failed closed with "Image not found";
  rerun with `--identity-image-commit 00fe4904…` succeeded. Rails baseline `74faa68b` was correct. 502af1a2
  now derives baselines from the live digest → tag, so this can't be guessed wrong again.
- Signed-in acceptance (demo account): all `/app/*` pages 200; `/app/categories` had a client JS error
  (`.every` on undefined, present since f97376d0, all users) — fixed on main, **not yet in Production**.

### Release infrastructure (502af1a2)

`ops/release.sh deploy` targets Cloud Run by default and fails closed; Render is only reachable through
`deploy-render-fallback`, which is never reported as a Production release. New `verify-deploy` stage checks
serving revision, traffic, image digest and commit (`ops/cloud-run/release_verify.py`). Regression tests:
`ops/cloud-run/test_release_verify.py`, `ops/test_release_targets.py` (88 pytest + 11 unittest pass). Render
service untouched.

### Fixes committed on main after 9c0c8ab3 (in Development, not Production)

- `cce2a3b5` + `b0fd0340` Categories page-data mapping (35 tests); `7de1651c` Categories stylesheet link.
- `4b7d935a` Billie Command manifest/bundle regenerated (82/82 Vitest).
- `099cb518` module catalog `budget_notifications` → `budgets` (59/59). Note: the commit also carried an
  unclaimed 2026-12-03 Financial Data Hub edit to `module_catalog_test.rb` (verified correct, logged).
- `8164c241` localization plural-form check; fixed English tax `scenario_create` copy ("1 planning scenario").
- `c7eb30e4` MACBOOK_STABLE.md: sqlite CANTOPEN (14) under `--check` is Claude Code's command sandbox.
- `be33218d` Stable upgrade test (schema-11 ledger → current chain).

### Regression (clean `git archive`, isolated test DB)

Full Rails suite at `8874816d`: 2532 tests, 2 failures, 0 errors, 1 skip (was 9 F + 1 E). Re-run of
affected files at `4b7d935a`: 131 tests, 1 failure. Remaining, each with its specific blocker:

1. `ClientApiModulePreferencesTest` — stale test still sends removed `import` module; fix is an unclaimed
   uncommitted 3-line edit in the shared tree (passes 20/20 when applied). Needs owner OK to commit it.
2. `BudgetLifecycleTest` skip — needs the non-additive
   `docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb`
   (header requests review). Needs owner sign-off.
3. `UserUsageRegionIntegrationTest` "application.js not found" — clean-archive runs must run `yarn build`
   and `yarn build:css` first (CI does); passes after. Procedure fix, no code bug.
4. Feedback models/routes are untracked, never committed — not a failure on main; needs that workstream's
   schema design.
`tsc --noEmit` (clients/universal) exit 0 at HEAD; fails at `9c0c8ab3` (TS2305 fix `93768f10` landed after),
which affects only a Stable build at that commit, not the web bundles.

### Reports Studio source/bundle mismatch — unresolved, owner decision

Uncommitted, unclaimed edits to `clients/universal/src/reports/deps.ts`, `download.ts`,
`packages/reporting/src/index.ts` (verified in scratch: build guard OK, tsc clean, 211/211 + 224/224). Reports
agent billieweather-f5 asked that they not be committed by others. Until resolved,
`ops/check_bundle_freshness.py` fails at every newer HEAD, so **no newer commit (including the Categories
hotfix) can pass preflight**.

### Stable personal build (not installed — owner installs)

`~/BillieWeather-Releases/personal-builds/0.9.1-local.93768f10/` — 0.9.1 build 1294, embedded commit
`93768f106bc8`, backend `9c0c8ab3`, DMG sha256 `4c1c76f3…`, ad-hoc signed. Rust 65+3 pass; Vitest 3279 pass /
17 fail (14 pre-existing, 3 flaky, 1 manifest fixed by 4b7d935a); migrations byte-identical superset; copies
of all three ledger slots upgrade 11→36 with integrity ok; install/rollback rehearsed in scratch. Installed
Stable 0.9.0 build 179 untouched. Owner, in a normal Terminal:

```sh
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
R=~/BillieWeather-Releases/personal-builds/0.9.1-local.93768f10
ops/install-stable.sh --status && ops/install-stable.sh --check "$R"
# quit BillieWeather, then:
ops/install-stable.sh "$R"          # rollback if needed: ops/install-stable.sh --rollback
```

Expect a fresh sign-in and possibly one keychain prompt.

### Owner Decision Queue (authoritative; replaces §10/§11/§12 queues)

1. Reports Studio edits: let billieweather-f5 commit them, or authorize commit → unblocks freshness/preflight.
2. Then authorize a Categories hotfix Production release (HEAD after #1).
3. Install the personal Stable build (commands above), when convenient.
4. Authorize committing the `ClientApiModulePreferencesTest` stale-test edit.
5. Review/approve the budget-period constraint migration.
6. Synthetic account acceptance (register/email code) — the one PENDING smoke item.
7. Deferred by instruction: second macOS account, Developer ID signing, notarization, Production continuous learning.

## 14. Categories hotfix release + personal Stable c4034493 (2026-12-05, claude-aca61274) — supersedes §13 queue

### Integration (owner-authorized recovery, 2026-12-05)

- Reports Studio: the files were re-claimed and finished by their owner (claude-db65ad4f / billieweather-f5), not
  recovered: `6d3be8b0` (source + `public/reports-studio.*` from a clean archive), `378a27f4` (five stale bundles).
- `69bba9a9`: the orphaned 3-line `client_api_module_preferences_test.rb` edit (verified unclaimed, unchanged
  mtime, exact diff; 20/20).
- `c4034493`: clean-archive test procedure builds assets (`yarn build && yarn build:css`) as CI does.
- `e0dc49e2`: git-sync large-file allowlist gains `public/reports-studio/fonts/NotoSansCJK-Report-Regular.ttf`
  — the identical blob `449ee32a` of the owner-authorized font (served copy from e28b6d04); test asserts every
  entry names that one blob. Pushed `9c0c8ab3..e0dc49e2`.

### Production (LIVE VERIFIED) — release `c4034493385908f89f6b597535ee6b91b54d8649`, approval `auto-c40344933859`

| Service | Revision (100%) | Image digest | Source |
| --- | --- | --- | --- |
| billie-prod-rails | `billie-prod-rails-00021-qj9` | `sha256:557495c217bcf548285d276b1210db45c852c34b401630fb3213a035b1070f7f` (tag `c4034493…`) | fresh, Cloud Build `0845ae87` |
| billie-prod-identity | `billie-prod-identity-00013-f62` | `sha256:6beb2bf39f26…` (tag `00fe4904…`) | reused, inputs unchanged |

Gates: preflight, backup (`production-20261205T154056Z.dump.gpg`), rehearse (application release, reused
verified evidence), migrate (no pending; 233 migrations, rows unchanged), deploy (baselines derived from
serving revisions; 30/30 bundles match), identity — all PASSED. Smoke 37 PASS / 1 PENDING (synthetic account
acceptance) / 0 FAIL. `gcloud` independently confirms revision, 100% traffic and digest ↔ tag. Signed-in demo
on billieweather.com: `/app`, `/app/categories`, `/app/insights`, `/app/reports`, `/app/transactions`,
`/app/budgets` all 200 with zero console/page errors; `#categories-app` renders, `/categories.css` linked, 200,
applied (`.cat-page` flex). Rollback: `billie-prod-rails-00020-5m8` (9c0c8ab3). Render untouched. `acceptance`
gate is sequenced after `install` (owner's Stable install). Owners of AI Insight 2.0 and Reports 2.0 confirmed
c4034493 OK to ship.

### Regression at exactly c4034493 (clean archive, assets built, PG18 scratch)

- Rails 3513 tests, 4 failures, 0 errors, 3 skips:
  `Baie::ToolContractsTest` (stale `config/baie/tool_contracts.json`, already stale in Prod since 6433ebde;
  `config/baie` claimed by inactive claude-4f5bc6f7-tools), `BudgetEntityRunnerTest` (eval fixture; owner
  claude-4f5bc6f7-entity, uncommitted edits), `FinanceInsightChatTest` (intended behavior change, test fixed in
  `feea4ae5` after the candidate), `GitSyncGuardTest` HEAD-blob (no `.git` in an archive; passes in checkout).
- tsc clean. Vitest 3363: 3347 pass / 10 fail — fixed on main after the candidate by `9e3f4a25` (runtime:
  `setBudgetView` recorded in undo history + native fixture) and `f6015638` (tests/timeouts); 2 remain, each
  fixed only by an orphaned unclaimed working-tree edit: `modules.test.ts` (Financial Data Hub, mtime 12-03
  11:12) and `tauri.conf.json` `wix.version` 0.9.0→0.9.1 (mtime 12-03 06:08; Windows-only).
- Budget migration `20261204010100_relax_budget_period_and_scope_constraints.rb` reviewed and rehearsed (not
  landed): strict superset, existing data valid, forward 0.02s; `down` fails once relaxed rows exist (atomic, no
  half-revert). Must land together with `financial-schema.json` `budget_periods` widening, the
  `FinanceBudgetsHomepageTest` update and only the `finance_budgets` hunks of schema.rb. `dev-update.sh` does
  not flag `remove_index`/`remove_check_constraint` (gate gap, not self-edited).

### Stable personal build (NOT installed)

`~/BillieWeather-Releases/personal-builds/0.9.1-local.c4034493/` — 0.9.1 build 1349, embedded + backend commit
`c4034493`, DMG sha256 `720a00c7cb116248d42167aeb925302c24e0c5e06d930b1aa93b8de4cdcc0272`, ad-hoc, schema 37
(1–36 byte-identical to 93768f10, new 0037_budget_view). Isolation scans, identity check (connect = api/id
billieweather.com only), codesign verify, cargo 65+4 (incl. schema-11 upgrade) pass. Known gap: 9e3f4a25 not
included. Isolated runtime: variant `com.billieweather.client.isolatedtest` (own data dir, WebKit, prefs,
keychain service, URL scheme) launched hidden twice; lock held, pre-migration backup made, lsof showed only
isolatedtest paths, no prompts, desktop undisturbed; stopped by PID, fully removed (LaunchServices, Library
folders, bundle). Limit: signed-out app opens no ledger and makes no network call, so in-app DB migration and
Production reachability are covered by tests, not by the run. Install/rollback rehearsed in scratch.

**`/Applications/BillieWeather.app` is absent** (found 2026-12-05 ~09:4x CST, before any launch; no agent touched
/Applications). Real data folder `~/Library/Application Support/com.billieweather.client` intact (mtime 02:54).
The original 0.9.0/179 build output remains at `clients/universal/src-tauri/target-stable-local/…`.

### Owner Decision Queue (authoritative)

1. Confirm whether you removed `/Applications/BillieWeather.app`; then install `0.9.1-local.c4034493`
   (`ops/install-stable.sh --status`, `--check "$R"`, install, `--rollback`), which also completes the
   `install`/`acceptance` gates.
2. Authorize committing the two orphaned edits (`clients/universal/test/modules.test.ts`,
   `clients/universal/src-tauri/tauri.conf.json` wix version) — note tauri.conf.json also carries OCR Stage F
   uncommitted edits; only the wix line would be taken.
3. Approve the budget constraint migration change set (owner: Budget 2.0 workstream), and decide whether
   dev-update.sh should also stop on `remove_index`/`remove_check_constraint`.
4. Recover `config/baie` from inactive claude-4f5bc6f7-tools to regenerate `tool_contracts.json`.
5. Synthetic account acceptance (register/email code) — the one PENDING smoke item.
6. Next release will carry 9e3f4a25 (undo for budget view) and later work.
7. Deferred by instruction: second macOS account, Developer ID, notarization, Production continuous learning.

## Intake from AI Insight 2.0 (2026-12-05, claude-e754da8a) — for the release owner queue

Added by the AI Insight 2.0 workstream at handoff. Append-only; the §14 queue above is unchanged.

- **Release-scan marker patch (owner review, release gate).** `docs/handoff/ai-insight-2/RELEASE_SCAN_MARKERS_PATCH.md`
  adds five Developer AI Ledger Access markers to `clients/universal/scripts/developer-ai-scan.mjs`
  (`ops/release-build.sh:76`). It was verified on real builds: 0 findings on a public build, all five found in a
  Dev build. It is not applied, because agents don't edit release gates.
- **Release-relevant behaviour since c4034493** (commits `672965b7`, `915ced22`):
  - Ask Billie's forecast read, BillieCommand `forecast.run` and Next Step use `CashFlowForecast.canonical`, the
    Forecast page's default engine with expected collections. Ask Billie can therefore quote Prophet figures
    where it used to quote linear ones. No migration, no flag.
  - The device-AI ledger switch now applies only to the summary conversations, which only exist in Dev builds.
- Already in §14: `config/baie` recovery (item 4) and `BudgetEntityRunnerTest`. Both are also registered as
  Budget D-7/D-8 in `docs/progress/BUDGET_MASTER_TASKS.md` (`1aacdc32`).

## Intake from the Admin / Demo Studio regression audit (2026-12-05, claude-b01a5ca5) — for the release owner queue

Append-only. Owner decision 2026-12-05: **Option A** — restore administrator access in the next official Production
release through `ops/release.sh`; no emergency revision. Audit: `docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md`.

- **What is broken live.** `BILLIE_ADMIN_OWNER_IDS` was hand-set on rails `00016-mjk` and dropped by the scripted
  v0.9.1 deploy (`00019-69z`, 2026-12-04 06:15Z). `00020`/`00021` (current) inherit it, so every admin page
  (Support Admin, Login History, Account Sync, Credits, Demo Data Studio, Avo, Sidekiq) answers 404 to admin@.
  Production data is intact. Read-only check on 2026-12-05: admin@ = user 9, and D1–D7 are all `ready` with
  consistency passed and no incomplete statements.
- **What the next release does automatically** (on `main` since this intake):
  - `activate_prod.py settings` always writes `admin_owner_ids` from `ops/cloud-run/admin_identities.json` "prod".
  - `production_features.py settings` (deploy gate) and `deploy_prod.py` refuse settings without that list.
  - `deploy_prod.py` refuses to drop any live variable unless it is authorized with `--remove-env rails:NAME=<ref>`.
- **Release owner actions.**
  - Regenerate the settings file with the current `activate_prod.py`; an older settings file is refused.
  - Expect the deploy to *add* `BILLIE_ADMIN_OWNER_IDS`. It removes nothing: the live and generated templates match
    otherwise (compared 2026-12-05).
  - Acceptance now also runs `ops/admin_access.py check`. It creates one synthetic Explore Demo account through
    `POST /demo`, the public flow (rate limit 5/h/IP; cleaned up within a day).
- **Post-release confirmation (owner, browser).** Sign in as admin@. The sidebar shows Demo Data Studio, the Studio
  lists D1–D7, and `/supportadmin` shows the full Admin navigation.

## 15. Engineering closeout 2026-12-05 evening (claude-aca61274) — supersedes the §14 queue

### Recoveries (owner-authorized 2026-12-05)

- `fd05877e` `clients/universal/test/modules.test.ts` (orphaned Financial Data Hub edit; unclaimed, mtime 12-03 11:12 unchanged, 3-line diff; 47/47).
- `706e19c0` `config/baie/tool_contracts.json` regenerated after `admin-release` of `claude-4f5bc6f7-tools`' `config/baie` claim (inactive since 12-04, nothing uncommitted); ToolContractsTest 10/10.
- **Not committed:** `clients/universal/src-tauri/tauri.conf.json` `wix.version` 0.9.0→0.9.1 — the on-disk diff is only that line (no OCR edits), but the Claude Code permission classifier denied the commit; not retried. Owner command below.

### Infrastructure

- `7aba3152` Development migration classifier: `ops/migration_safety.rb` (Prism parse, allowlist, fail closed) used by `ops/dev-update.sh` for pending migrations only. Stops on every drop/remove (index, check constraint, FK, reference), rename, change_column*, unique/partial unique index or constraint on existing columns, NOT NULL without default, raw SQL, data/model calls, helpers, unknown statements. 22 new tests. The budget migration now stops on all 4 statements. Of 234 committed migrations 158 would classify additive, 76 would stop (deliberately conservative; only pending ones are judged). Reviewed apply path: `bin/billie-dev-db db:migrate` then `ops/dev-update.sh run --force`. Dev deployed d83ae1af afterwards with no failure.
- `f0e1f742` Release gates: Web/backend chain preflight→backup→rehearse→migrate→deploy|verify-deploy→identity→acceptance→recovery no longer needs any Desktop gate; Desktop chain identity→stable-build→install→`stable-acceptance` (new, read-only, records the app rollback). Every post-deploy stage now requires the latest deploy record to be a verified Cloud Run Production release (stricter). 61/61 ops tests.
- For c4034493: `acceptance` PASSED and `recovery` PASSED (backend rollback → rails 00020-5m8 / identity 00013-f62; database → Neon restore point / verified backup). **The Web release c4034493 is complete.**

### Production account acceptance — BLOCKED by Postmark (owner action)

`96feae87` docs/releases/2026-12-05-account-acceptance.md; script kept as `d83ae1af` `ops/acceptance/account_acceptance.mjs`. One synthetic `@blackhole.postmarkapp.com` registration → Identity `POST /v1/registrations` 503 `mail_unavailable`; Identity log `mail_delivery_failed status=422 error_code=413` (Postmark: account not approved to send). Postmark server "BillieWeather Production" last accepted a message 2026-12-01 23:29Z. **Effect: every Production email sign-up, verification and password-reset email fails since ~12-01; Google sign-in unaffected.** The `acceptance` gate's "verified web sign-up 200" only loads the page, so it did not catch this. Leftover: one `pending_registrations` row (status failed, secrets already cleared), purged by `billie-prod-identity-retention` ~2026-12-14. `activate_prod.py` PENDING wording ("emailed code" → link) not edited: claimed by `claude-b01a5ca5`.

### Budget constraint change set (prepared, NOT landed) — `26f9732e`

`docs/handoff/budget-engine/PERIOD_RELAXATION_REVIEW.md`, `period-relaxation-changeset.patch` (applies to 96feae87), `migrations/budget_period_rollback_disposition.rb`. Migration renumbered `20261205100000` (the old 20261204010100 predates the schema version and would be silently marked applied); guarded `down` refuses while relaxed rows exist; schema.rb finance_budgets hunks from a real dump; `financial-schema.json` 9 period kinds; homepage test; `Finance::Budget.storable_periods` fixed to trust the live constraint (else a rolled-back DB 500s). Rollback: `plan` → `archive OUT.json` (locked transaction, side table + SHA-256 JSON, then delete) → `down` → later `up` + `restore`; rehearsed byte-identical restore of 6 tables. Budget tests 792: skip 1→0. Landing also needs rebuilt Web bundles (embed the schema JSON) and Dev-update review approval. Desktop SQLite needs no change.

### BudgetEntityRunnerTest

Stale eval runner, not a product defect: since 6433ebde `budget.allocate` on a simple budget first asks a method-switch question; the runner omits `method`. One-line runner fix → 10/10. Paths claimed by inactive `claude-4f5bc6f7-entity`; its uncommitted resolver/fixture edits predate 6433ebde and do not fix it. Needs owner authorization (admin-release of `app/services/billie_command/evals/budget_entity_runner.rb`).

### Stable

- `/Applications/BillieWeather.app` missing: unified log shows PureMac (com.puremac.app, newly launched 03:51 CST via a user launch) moved com.billieweather.client and com.billieweather.client.dev plus Xmind, calibre, Battle.net, Deskflow, BetterDisplay, bilibili etc. to the Trash at 04:05–04:11; Finder emptied the Trash at 04:07:14. No agent touched the path. Real data dir untouched (mtime 02:54:58). Only surviving 179 bundle: `clients/universal/src-tauri/target-stable-local/…` (codesign ok, but it points at localhost — the known 179 defect).
- New candidate `~/BillieWeather-Releases/personal-builds/0.9.1-local.631e020c/` — 0.9.1 build 1383, source 631e020c, backend c4034493 (no backend release needed: no route/controller/serializer/identity/db changes; 33 client API paths identical), schema 37, DMG sha256 `82299e0e545702b8d10dbc9ce0563ce14e5a8e00500dc1a66d540bb6f0596676`, ad-hoc. Includes 9e3f4a25 (budget view undo). All scans, identity check (Production origins only), codesign pass. Clean archive 631e020c: tsc clean, cargo 65+4, Vitest 3465 pass / 6 skip / 1 fail (`package.test.ts` wix version — the denied commit above).
- Isolated authenticated test (Development backend, synthetic dev account; variant `com.billieweather.client.isolatedtest` with own keychain/data/WebKit/scheme, localhost-only CSP): session restored, `GET /account` 200, ledger opened and migrated 37/37, integrity ok, bound to the account. Creating a transaction / budget view undo / Reports could not be driven non-intrusively (no tauri-driver on macOS, no test hooks); covered by Vitest/cargo only. Fully cleaned up; Dev session revoked.
- Install rehearsal with app absent: install OK, backup holds data only; `--rollback` of that backup refuses "no app in backup" → rollback = reinstall `0.9.1-local.c4034493` or manual data restore (INSTALL.md), both rehearsed.

### Another Production release?

Not needed now: c4034493→d83ae1af has no database, identity, route or controller changes and no Production defect fix; Stable 631e020c works against c4034493. If wanted later, `d83ae1af` is a coherent application-release candidate (bundle freshness passes, classify: application release). The blocking Production problem is Postmark, which no deploy fixes.

### Owner Decision Queue (authoritative)

1. **Postmark**: get the account approved / reinstated for the "BillieWeather Production" server (error 413). Then run `gcloud secrets versions access latest --secret=billie-prod-postmark-token --project=billieweather | node ops/acceptance/account_acceptance.mjs <outdir>`. Consider making the acceptance gate send one real blackhole email.
2. **wix version** (one line, denied for agents): `ops/main-commit.sh commit <your-label> -m "tauri.conf.json: wix.version 0.9.1 to match package.json" clients/universal/src-tauri/tauri.conf.json` (only that line is modified).
3. **Stable**: confirm the PureMac cleanup was intended; install `0.9.1-local.631e020c` (`ops/install-stable.sh --status`, `--check "$R"`, `"$R"`); then `ops/release.sh` desktop chain if you want it recorded.
4. **Budget change set**: approve landing `period-relaxation-changeset.patch` (+ bundle rebuild, Dev-update review apply).
5. **BudgetEntityRunner**: authorize admin-release of `budget_entity_runner.rb` for the one-line fix; decide on the abandoned resolver/fixture edits.
6. **AI Insight intake** (section above, from billieweather-1d): review `docs/handoff/ai-insight-2/RELEASE_SCAN_MARKERS_PATCH.md` (release-scan gate change); note Ask Billie/BillieCommand/Next Step now use `CashFlowForecast.canonical`.
7. Deferred by instruction: second macOS account, Developer ID, notarization, Production continuous learning.

### §15a. Correction: another Production release IS needed — admin access (prepared, not deployed)

`gcloud` on serving revision `billie-prod-rails-00021-qj9`: `BILLIE_ADMIN_OWNER_IDS` is **absent** (dropped by the
12-04 deploy at 00019-69z; see docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md). Admin pages and Demo Data Studio
still 404 in Production. The owner's earlier decision (Option A) is to restore it in the next official release; the
fix (`83528296`, `45befa47`) landed after c4034493, so the c4034493 release did not include it.

Prepared candidate **`5d5f3fe887027b6760acb338892e55314f3c6659`** (main HEAD): bundle freshness passes; classify =
application release (no database paths); `activate_prod.py settings` now reports "Administrator access — 1 reviewed
finance_owner_uid"; non-ops/docs changes since d83ae1af are admin navigation views/helpers/locales only;
`admin_feature_inventory_test` + locale completeness pass (the one locale failure is the untracked, never-committed
`billie_feedback.zh-CN.yml` in the working tree, absent from main); ops gate/classifier tests 61/61. Stable
0.9.1-local.631e020c stays compatible (no client API change). Not pushed (origin/main = e0dc49e2) and not deployed —
the 2026-12-05 evening instruction asked to prepare and identify, not deploy.

Owner action (queue item 0, ahead of the §15 list): authorize this release, then:
`ops/git-sync.sh push main` → `ops/release.sh preflight|backup|rehearse|migrate <sha>` → settings with
`activate_prod.py settings <file> --enable-receivables --enable-ask-billie-global --enable-web-google` →
`BILLIE_RELEASE_APPROVAL=auto-5d5f3fe88702 activate_prod.py deploy <sha> <file>` → `identity` → `acceptance`
(now also runs `ops/admin_access.py`) → `recovery`.

## 16. Private Beta release 2026-12-06 (claude-aca61274) — supersedes the §15/§15a queues

Owner directive "Private Beta Release, Admin Restoration and Final Engineering Integration" (2026-12-05). Postmark,
Brevo, domain migration and public email registration are **deferred by owner policy** (not verified, not blockers).

### Production — LIVE, all Web gates PASSED — release `27a8cba88379579640c770e4862bff08a7174820`, approval `auto-27a8cba88379`

| | revision | image | traffic |
|---|---|---|---|
| Rails | `billie-prod-rails-00022-4hx` | `rails@sha256:b3b773619e491e3c19d3f1fe5de98a7e6e7cfae9f5dc2c1a6a13f64707512df6` (Cloud Build f357762d, built at release) | 100% |
| Identity | `billie-prod-identity-00014-l4x` | `identity@sha256:1d280cbe1e484506915e88a5eb31e82212c7e6f7eab01b8605dec45c266f8c35` (Cloud Build f77157d2) | 100% |

- Gates: preflight, backup (`production-20261206T045317Z.dump.gpg`), rehearse (application release, reused verified
  recovery evidence), migrate (no pending; 233 migrations, rows unchanged), deploy (30 public bundles match), identity,
  acceptance, recovery — all PASSED. Render `web` untouched (fallback, Auto-Deploy off); Cloudflare routing untouched.
- Settings: `--enable-receivables --enable-ask-billie-global --enable-web-google --public-registration closed
  --mail-delivery suspended`; administrators from `ops/cloud-run/admin_identities.json`.
- Live config: Rails `BILLIE_PUBLIC_REGISTRATION=closed`, `BILLIE_MAIL_DELIVERY=suspended`, `BILLIE_ADMIN_OWNER_IDS`
  (1 reviewed id, protected); Identity `REGISTRATION_ENABLED=false`, `MAIL_DELIVERY=postmark` (unchanged — the identity
  gate requires it; Identity sends nothing while registration is closed).
- Scheduled jobs re-pointed from the live services (`scheduled_jobs.py`): fx, privacy-retention → rails b3b77361,
  identity-retention → identity 1d280cbe; fx executed once OK (billie-prod-fx-rhf5t). (They had been left on older
  digests at c4034493.) command-retention / insight-outcomes have their own renderers — not re-pointed.
- **Rollback:** `gcloud run services update-traffic … --to-revisions=` rails 00021-qj9 / identity 00013-f62 is
  possible (schema additive) **but would reopen public registration and drop the admin ids** — prefer roll-forward.
  Database: Neon restore point in the migrate report, or the verified backup.

### Acceptance — separated results (owner §4)

| Area | Result | Evidence |
|---|---|---|
| Public registration policy | **Closed — verified** | gate: Identity `/v1/config` registration_open=false, `POST /v1/registrations` 403 `registration_closed`, CSRF-valid `POST /users` 403 + closed page; browser: `/users/sign_up` in en/zh-CN/zh-TW/ja/ko/es at 1400px and 390px — Private Beta label, lock, disabled button, exact text, `mailto:yzhou63@chicagobooth.edu?subject=BillieWeather%20Trial%20Account%20Request`, Sign in link, no password form, no horizontal overflow |
| Existing-account authentication | Verified (synthetic) | demo session `/app`, transactions, budgets, reports, insights, categories all 200, 0 page errors; gate ordinary session `/app` 200 |
| Administrator authorization | Env + refusal verified; **positive admin sign-in needs the owner** | `ops/admin_access.py`: live revision carries the reviewed administrators, 1 admin identity exists; anonymous `/supportadmin*` 302, ordinary user `/supportadmin*` and `/demo-studio` 404. Agents do not use the owner's credentials. |
| Email service | **Suspended (deferred by owner policy)** | Rails `BILLIE_MAIL_DELIVERY=suspended` |
| Email-dependent functions | **Deferred** | email sign-up closed; `/users/password/new` → sign-in with "Password recovery is temporarily unavailable"; forgot-password link hidden |
| Trial-account provisioning | Procedure ready, tested in test DB | `docs/operations/PRIVATE_BETA_TRIAL_ACCOUNTS.md` (`billie:accounts:provision TARGET=production … BILLIE_ACCOUNT_PASSWORD_FILE`) |
| Production errors | none | Cloud Logging: 0 ERROR / 5xx on the new revisions in the first hour |

**Owner admin check (2 minutes):** sign in as the admin account at https://billieweather.com → sidebar shows Demo Data
Studio → `/demo-studio` 200, D1–D7 ready, no verification-email form → Support Admin navigation complete → switch into a
D workspace and back to Personal (do not reset).

### Commits in this release since c4034493 (beyond §15)

`5a6832a1` registration closure · `15a582ba` gates follow approved registration state (claude-7eb6d558, native
approval) · `a5e7373e` Google sign-up via invitation must match the invited address + Identity Google closed test +
trial procedure · `b3b755a0` reversible Rails mail suspension (default off) · `56abcde1` Demo Studio legacy emailed
binding answers honestly when mail is unavailable · `c4b6b123` Admin/Demo Studio functional inventory (audit §17: no
code regression; Demo Studio access never depended on email) · `0d16266b` BudgetEntityRunner `method=envelope`
(owner-authorized admin-release of the one path) · `c022ecd2` wix.version 0.9.1 · `3631063b` headless core-flow
Vitest (entry → budget change → undo → report) · `27a8cba8` Stable release scan also fails on 5 developer-AI ledger
markers (reviewed tightening of RELEASE_SCAN_MARKERS_PATCH.md). After the release: `d19f971b` .gitignore
packages/*/node_modules (billieweather-93), `eabbb942` budget change set refresh (docs only).

### Regression at 27a8cba8 (clean git-archive export, claude-7eb6d558)

Identity 246 passed / 1 skipped · ops Python 188/188 (the release-script tests need `git rev-parse` and pass in the
checkout) · Vitest 3467 passed / 6 skipped / 1 environment failure (OCR pdf worker under symlinked node_modules; 13/13 in
the checkout) · tsc clean · cargo 69 passed · Rails 3553 tests, 229380 assertions, 2 failures (git_sync_guard_test needs a git repo; 5/5 in the checkout), 0 errors, 3 skips. **No real defects, no stale expectations, no flakes.**

### Abandoned claude-4f5bc6f7 work (reviewed, NOT committed)

Entity resolver (+188), fixtures (+1460 lines), runner/test edits, fixed-asset/recurring handlers: all predate 6433ebde.
Overlay breaks receivable/transaction/tag/heldout entity tests (missing `dv_firm_acme_open` book, stale counts, held-out
split collision). Recommendation: land only as one reviewed change set after those are fixed. Other 4f5bc6f7 dirty
areas (feedback, history, learning, router, memory, security, nlp) out of scope; untracked Feedback models have no
migration (would break Demo Studio Reset if ever shipped without one — the release image is built from committed
source only).

### Budget 2.0 (prepared, NOT landed) — `eabbb942`

Patch refreshed on c022ecd2 (applies to HEAD), now 10 files incl. regenerated `tool_contracts.json` and a Web draft
period-picker fix. PG18 rehearsal on synthetic data: forward migrate, guarded down refused with relaxed rows,
plan/archive/down/up/restore byte-identical over 25 rows / 6 tables; 792 budget tests 0 skip (only the then-unfixed
runner failure, now fixed by 0d16266b); classifier stops it for review. Cross-platform: Desktop/Windows/Linux/mobile
(one Tauri codebase; Windows/Linux/mobile never built) support month/year by design; nothing syncs budgets Web→Desktop,
so no loss/crash; SQLite CHECK refuses others (test). Details: `docs/handoff/budget-engine/CROSS_PLATFORM_PERIODS.md`.

### Stable

`~/BillieWeather-Releases/personal-builds/0.9.1-local.631e020c/` re-verified (checksums, codesign, compat → Production
origins, `install-stable.sh --check` ready). No rebuild needed: only client change since is c022ecd2 (Windows MSI
version); no client-API change since c4034493. Desktop handles closed registration gracefully (localized
`registration_closed`, form disabled from `/v1/config`); sign-in unaffected. Not installed (owner installs).

### Owner Decision Queue (authoritative)

1. Admin positive check (above), signed in yourself.
2. Install Stable 0.9.1-local.631e020c (commands in §15 / INSTALL.md) after confirming the PureMac cleanup.
3. Demo accounts: `POST /demo` still creates synthetic guest accounts (5/h/IP) — keep (Explore Demo) or hide during beta?
4. Invitations: an existing trial user can invite any address, which can then register. Keep, or restrict invitations to administrators while closed?
5. Budget 2.0: approve as a separate database release (Dev apply by hand, bundles, full suite, Prod migration approval).
6. Abandoned 4f5bc6f7 entity work: assign a session to finish it or discard.
7. Identity `MAIL_DELIVERY=unavailable` for Private Beta would need a separate reviewed identity-gate change; not needed now.
8. Deferred: Postmark/email provider, domain/name, public registration, second macOS account, Developer ID, notarization, external distribution, Production continuous learning.

## 16a. Follow-up Private Beta release 2026-12-06 (claude-aca61274) — supersedes the §16 queue

### Production — LIVE, all gates PASSED (including the new `regression` gate) — `123f1a43cadd3380c8ed226ecade2f246d57b26b`, approval `auto-123f1a43cadd`

| | revision | image | traffic |
|---|---|---|---|
| Rails | `billie-prod-rails-00025-tlg` | `rails@sha256:3b480902703445c96332afc97755b08ccbe0cbfdc348c259ef97223c58b511e2` | 100% |
| Identity | `billie-prod-identity-00017-b4t` | `identity@sha256:5f0e7875d8fcec4e6999838b6c10d87c65b24ab612f593a5a7ae005c26c75361` | 100% |

- Why another release: P (`09c9ad72`) closes a real membership hole — any signed-in user could invite any address
  and that address could register while closed; plus `bfd1c225` (Identity Google sign-up refused right after Google)
  and `cac2728a` (rack 3.2.9 / oauth2 2.1.0 security advisories). Application-only (no database paths since 27a8cba8).
- Excluded on purpose (next release, a DATABASE release): BAIE recovery commits `e6e45f94` (book_key migration),
  `dd2d2c55` (4 feedback tables, flag on by default), `6d11df09`, `88f9c74c`, `c14f5e09`, `cdf725d1`, entity `925008c9`,
  and the Cloud Run sizing commits `4f85da0d`/`9198a331`.
- Gates: preflight; **regression** (clean export: Rails 3567 tests 0 failures 0 errors 3 skips; Identity 247 passed
  1 skipped; ops 198; Vitest 3511 passed 13 skipped; tsc 0; cargo 69); backup `production-20261206T065554Z.dump.gpg`
  (two earlier attempts refused because live usage changed row counts between backup and check — retried until a quiet
  window, as designed); rehearse; migrate (no pending); deploy (30 public bundles match); identity; acceptance; recovery.
- Scheduled jobs re-pointed again (fx, privacy-retention → 3b480902; identity-retention → 5f0e7875); fx ran OK
  (billie-prod-fx-hrph7).
- Browser: Sign Up Private Beta page 12/12 (6 locales × 1400/390 px) correct; demo session `/app`, transactions,
  budgets, reports, insights, categories 200, 0 page errors; demo user `/supportadmin`, `/demo-studio` 404;
  `/users/password/new` → "Password recovery is temporarily unavailable"; 0 ERROR/5xx on the new revisions.
- Admin: gate `ops/admin_access.py` passed (live admin ids, ordinary-user refusal). Logs show Demo Data Studio in use
  06:35–07:09Z (workspace switch `POST /demo-studio/context` 303, `demo-studio.css` loads) — consistent with the owner
  using it after the 27a8cba8 restore; the formal positive check stays the owner's.
- **Unreviewed by this session — Cloud Run resize.** At 06:41Z/06:55Z someone (owner's gcloud credentials, not a
  release-tool deploy) set Rails 4 vCPU/8 GiB, WEB_CONCURRENCY=4, concurrency 20 and Identity 2 vCPU/2 GiB (revisions
  00036/00039, 00024/00028). It matches commit `9198a331` "Cloud Run Level 3" (docs/operations/CLOUD_RUN_LEVEL3.md
  claims an owner instruction 2026-12-06). The 123f1a43 deploy carried that live sizing forward unchanged. Owner to confirm.
- Rollback (ops/cloud-run/rollback_check.py, ROLLBACK.md): previous compliant revisions are now 00039-wey / 00028-vim
  (same config, 27a8cba8 code — would lose P and bfd1c225); 00021-qj9/00013-f62 are REFUSED (no registration switch,
  no admin ids). Prefer roll-forward.

### Private Beta policy after 09c9ad72 (workstream P)

While registration is closed a NEW account needs an invitation that exists, is unaccepted, is < 14 days old, matches
the email, and was issued by an administrator (`developer?`) — enforced in `PublicRegistration`, so Devise, Google
callback, One Tap and region completion, and web- or API-created invitations are all covered. Existing accounts can
still be invited to and accept team invitations. Non-admin inviters of a new address see "needs a trial account first";
with mail suspended inviters see "email was not sent"; a Postmark failure can no longer 500 invitation creation.
Explore Demo kept (synthetic, `developer?` false, 404 on admin, cannot admit accounts). New owner tasks:
`billie:accounts:revoke TARGET=production EMAIL=… CONFIRM=…` and `BASE_URL=… billie:accounts:invitation_link
TARGET=production EMAIL=…` (docs/operations/PRIVATE_BETA_TRIAL_ACCOUNTS.md).

### Engineering since §16

- `925008c9` BAIE entity-resolution change set recovered (owner-authorized, dead claude-4f5bc6f7): 159 candidate cases
  that duplicated sealed held-out text removed (leak), floors fixed, two resolver over-match risks fixed (typo match on
  unchecked non-Latin text; dropped unmatched words like "refund"); `test/services/billie_command` 326 tests 0 failures on
  a clean archive; `baie:evaluate_entities` 220/220 and institution 139/142 (3 documented known-open). Open: the TypeScript
  `accountDescription.ts` mirror reads fewer currency words than Ruby (needs an accounts-table bundle rebuild).
- `4e05a52b` finance-core `periodBounds` fails closed for non month/year; `2e69f2da` Budget landing checklist (§7 of
  PERIOD_RELAXATION_REVIEW.md). Budget migration still NOT landed.
- Other sessions: billieweather-93 (BAIE recovery of the other 4f5bc6f7 groups + CI), billieweather-a3 (regression gate
  `595d8aa6`/`123f1a43`, rollback checker, Identity `bfd1c225`), billieweather-81 (OCR Stage F; Production OCR off).

### Stable

0.9.1-local.631e020c still the candidate (not installed). Client runtime changes since: `bfd1c225` (Google sign-up
refused earlier — the installed build already shows the localized message at submit), `4e05a52b` (only affects rows the
SQLite CHECK forbids), OCR Stage F engine work (Production OCR off). None materially changes macOS personal use, so no
rebuild; rebuild with the next database release.

### Owner Decision Queue (authoritative)

1. Confirm the Cloud Run Level 3 resize (4 vCPU/8 GiB Rails, 2 vCPU/2 GiB Identity) was your instruction — recommended: confirm or tell us to revert to Level 1/2 via the deploy tool.
2. Admin positive check signed in yourself (sidebar → Demo Data Studio, D1–D7, Support Admin nav).
3. Install Stable 0.9.1-local.631e020c after confirming the PureMac cleanup.
4. Next DATABASE release (BAIE feedback/history migrations, entity recovery, sizing commit) — recommended: approve once billieweather-93's QA passes; it needs backup/rehearse/migrate with the feedback flag reviewed.
5. Budget 2.0 migration — recommended: separate database release after item 4.
6. OCR OD-2 (PP-OCRv6 models in the Production Rails image) — owner decision queued by billieweather-81.
7. Deferred: Postmark/email provider, domain/name, public registration, second macOS account, Developer ID, notarization, external distribution, Production continuous learning.

## 16b. Release-owner handover (claude-aca61274, 2026-12-06) — workstream closed by owner instruction

Owner instruction (this session): finish the running regression, do **not** deploy, hand release integration,
candidate selection and deployment to another session, and close.

### Production (unchanged since §16a)

`123f1a43cadd3380c8ed226ecade2f246d57b26b` — rails `billie-prod-rails-00025-tlg` (`sha256:3b480902…11e2`), identity
`billie-prod-identity-00017-b4t` (`sha256:5f0e7875…5361`), 100% traffic; Cloud Run Level 3 sizing (Rails 4 vCPU/8 GiB,
concurrency 20; Identity 2 vCPU/2 GiB) — relayed by billieweather-23 as owner-confirmed; scheduled jobs on these
digests. Compliant rollback: 00039-wey / 00028-vim.

### Prepared candidate — NOT deployed: `25fe21b96d6f0755a1b17b95ed9fc84e3be68621` (on origin/main)

Database release (base 123f1a43): `20261204030000_add_book_key_to_finance_assistant_messages`,
`20261206010000_create_feedback_tables` (both classified additive by ops/migration_safety.rb; schema.rb version
2026_12_06_010000 contains both). Scope: BAIE recovery (history, feedback ON by default, learning/tools,
router/security, entity 925008c9 + QA fixes c14f5e09, cdf725d1), Multi-Account 1.0 fixes, Phase I perf, OCR Stage F
(Production OCR off: no BILLIE_OCR_ENABLED), tsc fix d14ebbed.

Gates recorded in `~/BillieWeather-Releases/audit/25fe21b9…/`: **preflight PASSED**; **backup PASSED**
(`production-20261206T185448Z.dump.gpg`, sha256 f1926d59…); **rehearse PASSED** (restore + migration on a scratch
copy: 3.66 s, new tables feedback_learning_signals/report_events/reports/tombstones, rows 36617→36619 = 2 migration
records, identity schema ok); **regression PASSED** (clean export: Rails 3685 tests, 238099 assertions, 0 failures, 0 errors, 3 skips; Identity 247 passed, 1 skipped; ops 199; Vitest 3684 passed, 13 skipped; tsc 0 errors; cargo 73). Not run: migrate, deploy, identity,
acceptance, recovery, job re-point.

Release requirements for the next release owner:
1. Backup/rehearse/migrate are refused when live usage changes row counts between steps — retry in a quiet window.
2. `SSL_CERT_FILE=services/identity-api/.venv/lib/python3.13/site-packages/certifi/cacert.pem` for activate_prod.py
   (system python fails TLS, reported only as "URLError").
3. Settings: `activate_prod.py settings F --enable-receivables --enable-ask-billie-global --enable-web-google
   --public-registration closed --mail-delivery suspended`; `production_features.py settings F`; deploy with
   `BILLIE_RELEASE_APPROVAL=auto-<sha12>` from the migrate report.
4. After deploy: identity, acceptance, recovery; re-point fx / privacy-retention / identity-retention jobs
   (`ops/cloud-run/scheduled_jobs.py`, PATCH, run fx once); notify billieweather-23 for the Worker asset-cache step
   (only after acceptance + recovery) and give it deploy start/end timestamps for its latency window.
5. Feedback is ON by default in Production (owner decision D01); kill switch `BILLIE_FEATURE_FEEDBACK=0`.
6. Main moved past 25fe21b9 (lint 9ad406b8 touching billie_command, OCR) — if the candidate changes, every gate
   (including regression) must be re-run for the new SHA.

### Open policy conflict — Explore Demo (no change made)

Conflicting owner instructions: this session received "disable public Explore Demo, administrator-only, server-side";
billieweather-a3 then relayed "keep it public"; billieweather-23 relayed "F1: admin-only" again. Status quo kept
(public guest demo, isolation unchanged). The reviewed implementation is preserved, not applied:
`/private/tmp/claude-501/-Users-jyunz-Documents-Developer-Developping-BillieWeather/aca61274-7b1c-4a6e-8f86-e0e55901b592/scratchpad/explore-demo-admin-only.patch`
(demo_controller 404 unless signed-in `developer?`, before the rate limit; ops/admin_access.py check 4 →
`check_demo_closed`, fail closed on any 2xx/3xx or reachable /app — **reduces live coverage** to signed-out refusal,
ordinary-user refusal then only in Rails tests; ops/test_admin_access.py 6/6). billieweather-a3 tested it on a clean
export: two test bugs to fix before landing (demo_mode_test.rb:71 compares Devise trackable columns;
multi_account_web_test.rb:277 uses undefined `login_as`). The scratch path is temporary — copy it if needed.

**RESOLVED 2026-12-06 (owner's final decision, Option A, given directly to claude-7eb6d558; supersedes all of the
above):** Explore Demo stays **public** to anonymous visitors (POST /demo guests, existing guest security); Demo Data
Studio (/demo-studio) stays **administrator-only**. F1 was withdrawn (the owner had confused Explore Demo with Demo
Data Studio). The owner ordered the administrator-only patch discarded: the scratch copy and
`~/BillieWeather-Releases/patches/2026-12-06-explore-demo-admin-only.patch` were deleted. Do not re-implement it.
`ops/admin_access.py` check 4 keeps its live ordinary-session check via POST /demo. Verified: HEAD 1fff6abf clean
export, demo/Demo Studio/admin inventory/multi-account/registration tests 112 runs 0 failures; live
`admin_access.py check` on billie-prod-rails-00025-tlg ok (anonymous demo signs in; demo account 404 on /demo-studio
and every /supportadmin page; anonymous /demo-studio 404).

### Neon credential exposure (documented; no rotation — owner deferral C/D)

Found by billieweather-23 (claude-9b2bd195) 2026-12-06; no secret values recorded here.
- Production `neondb_owner` (project sparkling-sun-34139417, endpoint ep-raspy-sound-bdlg3br7): password in 6 places in
  4 local Claude transcripts (2026-11-07 → 11-18). Not used by Cloud Run runtime (billie_rails_runtime /
  billie_identity_runtime); used by release tooling (backup/rehearse/migrate). Whether it was reset after 11-18 is
  unverified (Neon console only).
- Development `billie_development_owner` (project odd-firefly-71205607): 2 local transcripts (2026-12-02, 12-06);
  legitimate copies .env.local / services/identity-api/.env (0600, gitignored).
- Not in git history, not on GitHub, not in logs/backups. Readable by the local macOS user and its processes.
- Deferred, **not safe**: revoke both during the owner's database migration; then update the release tooling's owner
  connection and run `ops/neon-dev-env.sh` + `--check`. Optionally scrub the transcripts.

### Desktop Stable (no build by this session)

Requirements sent to the App sessions (billieweather-95 relays to the owner; no session currently claims the build;
owner: no Stable build until after personal Dev.app testing): include bfd1c225 (Register.tsx registration_closed after
Google), 4e05a52b (periodBounds fail closed), c022ecd2 (wix 0.9.1), 27a8cba8 (scan fails on 5 developer-AI ledger
markers), Multi-Account 4ceb2f73/f2ba89ba/85879f1c; build must pass ops/release-build.sh (registration_open = closed);
never localhost origins; keep real data dir/Keychain untouched. Last verified personal candidate
0.9.1-local.631e020c (not installed).

### Other workstreams

BAIE: billieweather-93 (recovery + CI, QA rounds; entity group done here as 925008c9, TS accountDescription.ts parity
open). OCR: billieweather-81 (gates preserved, Production OCR off; OD-2 owner decision). Regression/rollback gates:
billieweather-a3 (595d8aa6, rollback_check.py). Perf/Worker/region migration: billieweather-23. Multi-Account:
billieweather-95. Budget 2.0 migration: prepared, not landed (PERIOD_RELAXATION_REVIEW.md §7 checklist).
