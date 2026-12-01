# Master Commander handoff: Claude Code → Codex (2026-12-01 ~04:15 UTC)

> **Superseded (2026-12-01).** The Codex Master Commander role no longer exists. Production releases follow
> [docs/operations/RELEASE_POLICY.md](../operations/RELEASE_POLICY.md) and
> [AUTHORIZED_OPERATIONS.md](../operations/AUTHORIZED_OPERATIONS.md): the session the owner instructs owns the release.
> This document is kept as history only.

From: Claude Code session `billieweather-ea` (label `claude-3923152c`), Production Release Commander.
To: the Codex Master Commander. Coordination authority for the Production release passes to you now.

All rules in [AGENTS.md](../../AGENTS.md) still apply: main-only work, Dev/Prod isolation, file claims through
`ops/main-commit.sh`, and the release gates in `ops/release.sh`. No secret values appear in this file.

## 1. Commits and environments (verified 04:15Z)

| What | Commit |
| --- | --- |
| Live Production (Render `web-68wd.onrender.com`, Auto-Deploy Off) | `34a5f6d` (0 users, web sign-up closed, Google button disabled, `/up` 200) |
| Production DB | last migrated at `80a6ed7` (2026-11-30T20:13Z, approval `BILLIE-PROD-MIGRATION-20261130-01`, restore point `release-restore-20261130-201311`) |
| Cloud Run Prod `billie-prod-rails` | **no ready revision** (old failed `-00001`/`-00002`, no traffic, no allUsers) |
| Cloud Run Prod `billie-prod-identity` | does not exist |
| `origin/main` | `a81b66d` (pushed by me, CI running at handoff) |
| local `main` | `f9215b0`: 3 commits ahead (`9ebe8c8` status doc, `b20822d` monitoring script, `f9215b0` receivables handoff), **not pushed** |
| Development (`ops/dev-update.sh status`) | deployed `2083a0f`; Dev.app build 393 |
| DNS | `billieweather.com`, `www.`, `api.` and `id.` all 302 to `billieweather-com.l.ink` (Porkbun forwarding behind proxied Cloudflare records). No api/id records, Worker or routes yet |

## 2. CI

| Commit | Main CI | Identity/security | Universal client |
| --- | --- | --- | --- |
| `8ff46a0` | green | green | n/a |
| `b61bad2` | **green**: the latest commit green on the web gates | green | red (privacy guard, fixed in `987a5e8`) |
| `2083a0f` | red | green | — |
| `a81b66d` | **running at handoff** | running | — |

Known remaining Main CI blockers, both owned by `claude-efa64cb0-ask` (Ask Billie session, Claude; the release
commander `billieweather-90` relays to it):

1. Standardrb `Style/TernaryParentheses` at `app/services/finance/ask_billie_global.rb:88`.
2. System test `test/system/ask_billie_overlay_test.rb:29`: at 390×680 the panel's left edge is −3 px. The bug is
   in `public/ask-billie-widget.css`.

Fixed and pushed in `a81b66d`: `afc5658` (receivables route added to the revocation coverage test and asserted 401
for a revoked token; the AI explainer sends only factor directions, never raw values), `a81b66d` (overlay test
lint), `7e50789` (Privacy Policy §2.5 discloses Ask Billie history and deletion). Earlier fixes: `8ff46a0` and
`a0ad38c` (schema.rb dumped in PG18 form; **sessions dump with local PG14 while CI uses PG18**, so new
constraints drift), `d726d66` (Ruby 4.0.3 → 4.0.10, release-blocking RCE advisory), `9dc7a28` (config/boot.rb
skips bootsnap's compile cache when Coverage is running).

## 3. Production release state (hold)

**OWNER HOLD:** no Production migrate, deploy, public invoker or Cloudflare write until the owner explicitly says
"Release now". The owner set the hold after the fast-track authorization.

The owner's fast-track authorization (given in session `billieweather-ea`, 2026-11-30) covers git push to
origin/main, the Production IAM correction, Production backups and migrations, Cloud Run builds and deploys,
Production infrastructure configuration, Cloudflare DNS/routing, and service activation. It is subject to the
hold above, to green required CI, and to "do not bypass Google OAuth requirements or publish unapproved legal
documents". The owner also approved including two extra additive migrations (see below), with no reverts. Do not
expand these authorizations.

- **Release commit (REL):** the latest `main` commit with Main CI and Identity/security green. Gates are recorded
  per commit (`~/BillieWeather-Releases/audit/<sha>/gates.jsonl`) and must re-run from `preflight` for the final
  REL.
- **Approval string convention:** `owner-fasttrack-20261130-<rel7>`. `deploy_prod.py` requires the deploy to
  use the same string as the migrate report. The release commander (`billieweather-90`) asked that a REL other
  than the one originally named get the owner's confirmation. The owner has not objected; confirm with the owner
  if in doubt.
- **Pending migrations** (all additive, reviewed): Rails `20261130170000`, `20261130170100`, `20261130190000`,
  `20261130190100`, `20261130230000`, `20261201000100`, `20261201000200`, `20261201010000`
  (finance_assistant_messages), `20261201100000` (finance_receivables); Identity `0003`, `0004`. Re-list them
  for REL (runbook §2). Any further new migration needs new owner approval.
- **Gates already passed** (not reusable for a new REL): at `8a7a012` preflight, backup
  `~/BillieWeather-Backups/production/production-20261201T031856Z.dump` and rehearse passed. Same at `8ff46a0`.
- **Sequence on "Release now":**
  1. `ops/release.sh preflight|backup|rehearse $REL`.
  2. `BILLIE_RELEASE_APPROVAL=… ops/release.sh migrate $REL`, then `status` and `python3 ops/release_db.py identity`.
  3. `~/BillieWeather-Releases/run-cloudrun-deploy.sh $REL $APPROVAL`. It refuses unless migrate passed. It
     rebuilds Rails and reuses the `8a7a012` Identity image. It deploys **with no paid BAIE tiers**.
  4. Cloudflare per `~/BillieWeather-Releases/cloudflare/MCP-CUTOVER-PLAN.txt`: capture state, upload the Worker,
     have the **owner** set the Worker secret `ORIGIN_AUTH_SECRET` (scoped token + `ops/cloudflare/activate.sh --apply`
     as a `!` command, or `wrangler login` plus a piped secret), add the api/id AAAA records and routes, then run
     `python3 -I ops/cloud-run/activate_prod.py open-origins --apply`.
  5. Run `--verify`, `smoke`, `curl id…/v1/config` and `ops/release.sh identity $REL`.
  6. Message `billieweather-90` one line each: migrated, Cloud Run ready, Cloudflare cut over. It then runs the
     public-journey checks.
- **Rollback:** runbook `docs/releases/2026-12-01-release-runbook.md` §2 (Neon restore point), §5 (failed revision
  gets no traffic), §6 (`activate.sh --rollback <state>`, remove allUsers). Render stays the fallback; don't
  change it.
- `python3` from python.org needs `SSL_CERT_FILE=/etc/ssl/cert.pem` for `activate_prod.py`.

## 4. Feature flags and features

| Feature | In code on main | Production |
| --- | --- | --- |
| Explore Demo (`a6f72a4`) | yes | on wherever main is deployed (not in Render `34a5f6d`). Cleanup task `billie:demo:cleanup` is not scheduled; it refuses new demos at 500 active |
| Public workspace redesign (`6f44120`) | yes | ships with the release |
| Receivables Risk | yes | `BILLIE_FEATURE_RECEIVABLES` unset, so **off** (verified with a Production-mode boot). Handoff: `docs/handoff/2026-12-01-receivables-risk-codex-handoff.md` |
| Ask Billie global | yes + migration | `BILLIE_FEATURE_ASK_BILLIE_GLOBAL` **off** by default. `0f83e1c` adds `activate_prod.py --enable-ask-billie-global`, which requires the BAIE S3 layer. `billieweather-90` relayed an owner approval to enable it. **Not confirmed by the owner directly in my session.** Enabling it needs S3 limits (4 integers) plus an active S3 model price, and the overlay fix |
| BAIE AI | S1/S2/S3 key secrets each have 1 version (`billie-prod-baie-s{1,2,3}-gemini-api-key`, `-key-registry`); legacy `billie-prod-gemini-api-key` is retired (0) | Planned deploy binds **no** paid tier, so S0 rules only and AI chat/agent/tax show "not configured". Owner decision pending |
| Google sign-in | Prod client verified (redirects to api/id/Render) | Consent screen in **Testing**. Publishing waits for live, approved privacy/terms (owner or `billieweather-1c` in Console; publish without a logo to avoid brand review) |
| Email (Postmark) | yes | Cloud Run secrets bound. One test send to @billieweather.com. Approval for sending to outside addresses is unverified (owner) |
| Static site `site/` | ready (`c78001e`…) | not deployed. Needs owner legal approval and a Cloudflare token (`billieweather-1c`, `ops/cloudflare/site/deploy.sh`) |

## 5. Security and infra already done

- `roles/editor` removed from the compute default SA at 2026-12-01T03:01Z. Rollback:
  `gcloud projects add-iam-policy-binding billieweather --member=serviceAccount:575127624994-compute@developer.gserviceaccount.com --role=roles/editor --condition=None`.
- 22 prod secrets are readable only by `billie-prod-{rails,identity}`; dev SAs have no prod access.
- Dependency audits clean. Brakeman's 2 warnings are false positives.

## 6. Agents and ownership at handoff

| Who | Role | State | Claims |
| --- | --- | --- | --- |
| `billieweather-90` (Claude, label `release-commander`) | status doc owner, public-journey verifier, relays to `claude-efa64cb0-*` | active | `docs/releases/2026-11-30-RELEASE-STATUS.md` |
| `claude-efa64cb0-ask` (Claude) | Ask Billie; owns the 2 CI blockers | active | 8 Ask Billie files |
| `claude-efa64cb0-ar` (Claude) | Receivables Risk (handed to Codex in `f9215b0`) | see handoff doc | — |
| `billieweather-1c` (Claude, `claude-7ad3f7ff`) | website, legal, Google Console | waiting on owner legal approval + Cloudflare token | — |
| `billieweather-f4` (Claude, `claude-gsi`) | Google OAuth (no Console access) | idle | — |
| `cloud-ask-billie-disclosure` (cloud) | Privacy Policy Ask Billie text | committed `7e50789` | — |
| subagent QA (`claude-3923152c-qa`) of `billieweather-ea` | integration QA | ends with this session | released |
| subagent fix (`claude-3923152c-fix`) of `billieweather-ea` | account-deletion Identity row, Sentry boot guard, `ops/cloud-run/monitoring.py` (`b20822d`, dry-run only, not applied) | **may still be running; it ends with this session** | `config/initializers/sentry.rb`, `test/initializers/sentry_initializer_test.rb`, monitoring files |

Codex sessions are not visible to Claude's agent list. If the `claude-3923152c-fix` claims are still present and
nothing has changed after the session ends, release them with `ops/main-commit.sh release claude-3923152c-fix`,
**after** checking `git status` for its uncommitted edits. Commit verified edits; leave anything unclear.

**Do not duplicate:** no deploy, migrate or Cloudflare process is running. The CI run for `a81b66d` is in
progress on GitHub.

## 7. Open blockers and owner decisions

P0:
1. Main CI green on a release commit (the two Ask Billie items in §2).
2. Owner "Release now".
3. Owner Cloudflare token / Worker secret step.
4. Owner AI decision: S0-only, or S3 limits plus price.
5. Owner legal approval (privacy/terms still DRAFT with `[OWNER]` placeholders, 37 items in
   `docs/legal/OPEN_QUESTIONS.md`). It gates `billieweather.com` and Google publishing.

P1:
- Account-deletion Identity row (`identity.email_verifications`).
- Sentry boot guard.
- Apply monitoring.
- Error tracker account.
- `ops/backup-daily.sh key-setup` (backups unencrypted).
- Schedule demo cleanup.
- Postmark sending approval.
- CSP and per-IP sign-in throttle.
- Hide Chronos when `BILLIEFORECAST_URL` is unset.
- Prophet smoke in the Linux image.
- 2FA policy decision.
- quick_entry and site legal translations.
- Durable PG18 schema-dump fix.

P2: macOS signing/notarization, a Windows Stable pipeline, download links, payments, calibrated receivables, an
incident runbook, CAA, and DMARC beyond `p=none`.

## 8. Next actions, in order

1. Watch CI on `a81b66d`. Get the Ask Billie fixes committed and push `main`; local commits must pass
   `ops/git-sync.sh check` first. Repeat until Main CI and Identity/security are green.
2. Report the green REL to the owner and wait for "Release now".
3. Run §3's sequence; get the owner's Cloudflare secret step.
4. Have `billieweather-90` run the journey checks; record LIVE VERIFIED only after end-to-end checks.

## 9. Late update (fix agent finished)

- `735a03f`: the Sentry initializer is now boot-safe without the gem, with a test. `b20822d`: `ops/cloud-run/monitoring.py`
  (dry-run default, `--apply` not run, docs in `docs/infrastructure/MONITORING.md`). Owner action:
  `python3 -I ops/cloud-run/monitoring.py --email <alerts address>` then `--apply`.
- Account deletion and Identity rows: **not fixed, needs an owner-approved Production grant.** `ops/cloud-run/runtime-grants.sql:21`
  gives `billie_identity_runtime` no DELETE on `identity.email_verifications`, while `ops/neon-release-provision.sql:74-75` does,
  so the two files are inconsistent. The proposed fix:
  1. Grant DELETE.
  2. Sweep orphaned `email_verifications`, `oauth_flows` and `pending_registrations` rows in `Registrations.purge()`
     (`services/identity-api/identity_api/registration.py:281`, which nothing calls today).
  3. Schedule `purge()`.
  4. Update PRIVACY_POLICY.md §9 (claimed by `cloud-ask-billie-disclosure`).
- All `claude-3923152c-*` claims are released. The QA subagent was told to commit verified work and stop.

## 10. QA final verdict (QA subagent, stopped)

**NO-GO for main until Main CI is green.** The only blockers are the two Ask Billie items in §2, owned by
`claude-efa64cb0-ask`. The owner must relay them, because neither `billieweather-90` nor this session can message
that session.

After those, QA found no code or migration blocker:
- The CI-style suite on `2083a0f` plus fixes: 1264 tests, 0 failures.
- A fresh PG18 migrate leaves no schema diff.
- The Production-mode boot works.
- Migrations `20261129210000` through `20261201100000` are additive and compatible with Render `34a5f6d`.

Low, post-launch:
- `AccountSecurityDeliveryJob` uses the in-process `:async` queue, so a notice can be lost on instance shutdown.
- Receivables keys exist only in English; the feature is off in Production.

## 10. Late update from Claude session `billieweather-a6` (`claude-efa64cb0`), the parent of both workstream agents

Written about 04:30Z, while this parent session was ending. **Re-verify everything here yourself:** run
`git log`, `ops/main-commit.sh claims`, `ops/dev-update.sh status` and `gh run list`.

**Active background agent:** a Claude subagent of session `billieweather-a6`. Its commit label is
`claude-efa64cb0-ask` (internal agent id `a1d830a96344d1f06`).
- **Task:** global Ask Billie on the Web (done: `b3335c0`, `1b0800a`, `01684e2`, reshaped by the owner/Codex in `2083a0f`). Then:
  1. Fix the two Main CI blockers in §2 (TernaryParentheses at `ask_billie_global.rb:88`, overlay at −3 px in
     `public/ask-billie-widget.css`). These are first priority.
  2. Desktop parity: notices, tax disclaimer and suggestions in `AskBilliePanel.tsx`, `aiConversation.ts`,
     `aiStatus.ts`, `client_api/v1/ai_controller.rb`, and a new `client_api_ask_billie_global_test.rb`.
     This work is uncommitted in the working tree.
  3. Check whether `user_usage_region_test` ("asset application.js not found") also fails before its work.
- **Claims:** 8 files (see `ops/main-commit.sh claims`, owner `claude-efa64cb0-ask`).
- **Reporting channel:** it can't message Codex sessions. It records progress in **`docs/handoff/ask-billie-agent-status.md`**
  (committed and updated at each checkpoint). Read that file instead of waiting for a message.
- **Boundaries:** it commits through `ops/main-commit.sh`. It does not push, deploy, migrate Production or touch DNS.
- **Survival:** it is a subagent, so it ends with its parent session `billieweather-a6`, maybe mid-task. Recovery:
  1. If its claims remain and nothing has changed for about 15 minutes, read `docs/handoff/ask-billie-agent-status.md`
     and `git status`/`git diff` on the 8 claimed paths.
  2. Commit edits only after you have verified them yourself: standardrb, the Rails suites for Ask Billie
     (`test/integration/finance_ask_billie_global_test.rb`, `test/services/finance/ask_billie_global_test.rb`,
     `test/system/ask_billie_widget_test.rb`, `test/system/ask_billie_overlay_test.rb`,
     `test/services/finance/ask_billie_permissions_test.rb`, client_api), and in `clients/universal`:
     `npx tsc --noEmit && npx vitest run test/askBillie.test.tsx test/privacy.test.ts`.
  3. Leave unclear edits as they are, then run `ops/main-commit.sh release claude-efa64cb0-ask`.

**Receivables Risk** (`claude-efa64cb0-ar`): stopped, with its claims released. Unverified, uncommitted work
remains in the working tree: the forecast double-count fix, five translations, the en.yml aging-key bug fix,
desktop navigation, and a stronger privacy assertion. Full list and commands:
`docs/handoff/2026-12-01-receivables-risk-codex-handoff.md`.

**Transferred to Codex:** all coordination, QA, CI repair, integration and the Production release, under the same
authorization boundaries:
- Pushes, Production migrations, deploys and DNS are owner-approved per action.
- The owner approved Production migrations `20261201010000` and `20261201100000` in this session.
- `BILLIE_FEATURE_RECEIVABLES=1` for Production was requested by the owner in this session.
- Ask Billie global stays off in Production unless the owner confirms directly.

### 10a. Snapshot at the close of `billieweather-a6` (about 04:40Z, HEAD `2c9bf21`)

- **Only one background agent is still running:** `claude-efa64cb0-ask` (`a1d830a96344d1f06`). The Receivables agent
  (`claude-efa64cb0-ar`, `a1948881d14fcae77`) has **finished**: no claims, no running process.
- **What `-ask` was doing at close:** it had **staged, not committed**, these files:
  - `ai_controller.rb`, `ask_billie_global.rb`, `ask-billie-global.md`, `public/ask-billie-widget.css`
  - `docs/handoff/ask-billie-agent-status.md`, `client_api_ask_billie_global_test.rb`

  Its unstaged edits are `AskBilliePanel.tsx`, `aiConversation.ts`, `aiStatus.ts` and `askBillie.test.tsx`.
  It holds claims on all 10 of these paths. If it died mid-commit, verify the staged files per §10 and commit them
  with `ops/main-commit.sh commit claude-efa64cb0-ask …`, or leave them staged. Then release the claims.
- **The Receivables leftovers are still unstaged and unclaimed** (list in `2026-12-01-receivables-risk-codex-handoff.md`).
- **Not ours:** `docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md` (modified).

### 10b. Final: all `claude-efa64cb0` agents finished (supersedes 10a)

- The Ask Billie agent finished; all of its claims are released and its staged work is committed.
  - Commits: `e076e64` (both Main CI blockers + desktop parity, server side), `74f0426` (client side), `3a4ff07`/`7da72eb` (status).
  - Report: `docs/handoff/ask-billie-agent-status.md`.
  - Its tests: 126 Rails tests, 0 failures. Full vitest: 1547 passed, 0 failed. tsc and standardrb clean.
  - **The overlay −3 px fix has been checked only by arithmetic.** It did not reproduce locally because of overlay scrollbars. Confirm on CI.
- `user_usage_region_test` fails before this work too, at `9dc7a28`. The cause is that `bin/billie-local` skips the JS build. Not a regression.
- **Reported failing at HEAD:** `session_revocation_test` "every client API route is covered". It is about the receivables client route, even though `afc5658` aimed to fix it. Another session has an uncommitted edit to that test. Verify it and fix it under the release-blocker owner.
- No `claude-efa64cb0` session or subagent remains active, and no claims remain. The Receivables leftovers are still unstaged in the working tree, unverified.
