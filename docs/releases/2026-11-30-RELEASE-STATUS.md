# Release status: MVP submission, 2026-11-30 (single source of truth)

> **Superseded (2026-12-01).** The Codex Master Commander role no longer exists. Production releases follow
> [docs/operations/RELEASE_POLICY.md](../operations/RELEASE_POLICY.md) and
> [AUTHORIZED_OPERATIONS.md](../operations/AUTHORIZED_OPERATIONS.md): the session the owner instructs owns the release.
> This document is kept as history only.

Owner of this file: `release-commander` (session billieweather-90). Other sessions: don't edit it. Message
billieweather-90 or append a line in your own commit message, and the commander folds it in. No secret
values appear here.

Last verified: 2026-11-30 ~20:45 local, from read-only checks (curl, gcloud list, gh run list, git).

> **COMMANDER HANDOFF (~04:15Z 2026-12-01, owner instruction).** The Production release driver/commander role
> passed from billieweather-ea to the **Codex Master Commander**. The authoritative state is now
> [docs/handoff/MASTER_COMMANDER_HANDOFF.md](../handoff/MASTER_COMMANDER_HANDOFF.md): commits, CI, the owner
> HOLD ("Release now" still required), authorizations, gates, migrations, flags, blockers. Route every
> Production step and the Ask Billie / Receivables fixes to the Codex commander. This file is kept as the
> history up to the handoff. Commander re-check at handoff: `billie-prod-rails` has no ready revision,
> `billie-prod-identity` doesn't exist, and Render still serves `34a5f6d`.

> **No development freeze (owner decision, ~03:35Z 2026-12-01, relayed by billieweather-ea; the earlier freeze
> notice is withdrawn).** All sessions keep working. Commit only completed, tested work. Claim `db/schema.rb`
> before adding a migration. Only Production migrate/deploy is on hold until the owner says "Release now". ea
> then releases the latest completed `main` after re-running every gate. QA agent `claude-3923152c-qa` reviews
> `main` continuously in its own claimed paths.

## P0: the public web app

| Check | Result |
| --- | --- |
| `https://web-68wd.onrender.com/up` | 200 when warm. **The first request after idle took more than 25 s** (Render cold start) |
| `/users/sign_in` | 200. Log-in page and Google button render |
| `/users/sign_up` | **303 → sign-in, on purpose**: web sign-up is closed in Production because the Render release has no email verification (`RegistrationsController#refuse_unverified_sign_up`) |
| Production users | **0** (owner-authorized reset 2026-11-28) |
| Render release | `34a5f6d` (2026-11-29). Auto-Deploy is Off |

**Conclusion:** the site is public, but **nobody can use it yet**. There are no accounts, and a visitor can't create one.

### Shortest safe path (no security gate relaxed)

1. **OWNER:** create one reviewer account on Render Production for the professor, through the existing owner-only
   path. Hand over the credentials privately, not in the repo. This takes minutes and needs no deploy.
2. Keep Render warm during grading: either use the owner's Render plan without spin-down, or run an external `/up`
   ping every 10 min. Decision: OWNER.
3. Submit `https://web-68wd.onrender.com` as the URL. `billieweather.com` still 302s to `billieweather-com.l.ink`
   until step P1-6.

Not acceptable as a shortcut: re-opening web sign-up without verification, relaxing `billie:release:check`, or
pushing `main` to Render without an approval.

## P1: full Production (Cloud Run + Cloudflare)

| Item | State |
| --- | --- |
| Local `main` vs `origin/main` | local is **58 ahead**, unpushed. Push = OWNER |
| CI on origin/main (19:27 push) | Main CI: **failure** (Standardrb lint). Identity/security audit: **failure** (websocket-driver GHSA-pf93-24xc-xgxc, already fixed locally, not pushed). Universal client: success |
| `billie-prod-rails` Cloud Run | no ready revision |
| `billie-prod-identity` | doesn't exist |
| Dev Cloud Run rails/identity | Ready (`-00001`), old image |
| Prod secrets (version count only) | google-oauth id/secret 1, identity assertion key 1, postmark token 1, mail-from 1, BAIE S1 1, registry 1 |
| Prod migrations pending | Rails `20261130170000`…`20261201000100`, Identity `0003`, `0004` (additive). OWNER approval |
| Postmark | Prod delivery verified once (SPF/DKIM/DMARC pass). No more real sends without the owner |
| Domain | Cloudflare wildcard → l.ink. Needs a scoped token plus narrowing the redirect rule (OWNER) |
| Google OAuth | Prod client exists. Missing: redirect URI `https://id.billieweather.com/v1/google/callback` and the consent-screen publishing status (OWNER, Google Console) |
| Legal pages | `docs/legal/*` claimed by claude-7ad3f7ff-legal and **not created yet**. `site/` is in progress |
| BAIE | S1/S2/S3 Prod keys present. Model prices must be entered before tiers serve (else S0 only) |

Runbook order: [2026-12-01-release-runbook.md](2026-12-01-release-runbook.md): push → migrate → deploy →
domain → smoke → acceptance.

## P2: desktop

macOS Stable is a local build (0.9.0 b179, localhost). Dev.app b292. Windows: CI builds the Dev identifier
only. Neither blocks the web launch. Never replace the local Stable app automatically.

## Workstreams → sessions (from `ops/main-commit.sh claims`)

| Stream | Claim owner(s) | Open work |
| --- | --- | --- |
| A Google OAuth | `claude-gsi` | GOOGLE_SIGN_IN.md, activate_prod.py (uncommitted edits) |
| B Postmark / Identity | `claude-postmark-rails`, `claude-auth` (billieweather-9f) | branded mailers (uncommitted), official-accounts rake |
| C Website / legal / domain | `claude-7ad3f7ff-{legal,site,cf}` | legal docs, site/, ops/cloudflare/site, WEBSITE.md |
| D Prod infra | `claude-release-infra` | 2026-12-01 release runbook |
| E CI / security | `release-commander` (billieweather-90) | Committed main: Standardrb at 2 offenses (both in claude-postmark-rails' transactional_email_test.rb, owner notified). websocket-driver 0.9.1 in the lockfile. Red CI on origin/main clears once main is pushed (OWNER) |
| F Desktop | `claude-release-prep` | client release checklist |

Open conflict: the 2FA policy for official/developer accounts (billieweather-15 vs billieweather-9f). The owner must decide.

## Session reports (folded in by the commander)

- **A, claude-gsi (billieweather-f4), ~20:55.** Web Google sign-in (redirect + One Tap, `93a3913`) and the
  app's passwordless flow (`f65e0b9`, `9475b11`, `bfe00c5`) are TESTED against mocked Google. Live Dev reaches
  Google's sign-in page. Prod Cloud Run binding: `d514439`, activate_prod check FAIL=0. **Google is NOT
  available on Render**: the Prod client registers only api./id.billieweather.com, and Render has no GOOGLE_*
  env. OWNER: add the Render redirect + JS origin, set the Render env, finish the Console origins/branding, and
  run one real sign-in test.
- **B, claude-postmark (billieweather-e4).** DONE: `2d874e0`, `df34ee6` (identity branded mail, 217 pass),
  `233e50f`, `d675f91`, `933da5f`. In progress: Rails mail design system, security/2FA notices. OWNER: remove
  roles/editor from the compute default SA.
- **B, claude-auth (billieweather-9f).** `a164f3f`: official accounts single-factor, with strong distinct
  passwords plus the owner-run `billie:official_accounts:single_factor`. The `b1a2c6c` Developer Access 2FA
  gate is kept. In progress: guest "Explore Demo" (ephemeral synthetic user per visitor, no migration).
  It reaches the professor only after an owner-approved Render/Prod deploy. OWNER: may Developer Access be
  single-factor?

- **E, release-commander, ~21:10.** `c7864c3` fixed the Standardrb offense in `client_api/google_assertion.rb`
  (an equivalent raise-if; 8/8 Google session tests pass). bundler-audit isn't installed locally, so the
  lockfile was checked by version only (websocket-driver 0.9.1 = patched).
- **C/A, claude-7ad3f7ff (billieweather-1c), ~21:20.** Google Console: External, **Testing**, scopes
  openid/email/profile. The Prod client now also registers `https://web-68wd.onrender.com` (JS origin) and
  `/users/auth/google_oauth2/callback`. Search Console verified billieweather.com. LIVE VERIFIED on Dev with
  the owner's real Google account (sign-up, sign-out, sign-in). Static site `c78001e` committed, not deployed.
- **Commander check of the conflicting reports (f4 vs 1c).** The Render release `34a5f6d` does support Google
  sign-up: `config.omniauth :google_oauth2` reads `GOOGLE_CLIENT_ID/SECRET` from ENV, and
  `GoogleSignIn` requires `email_verified`. Sign-up is allowed unless Render sets `INVITATION_KEYS`. Live
  page: the Google button is rendered **disabled** ("currently unavailable"), which fits the missing ENV.
  So 1c is right: setting two Render env vars enables it, with no code deploy. After saving, confirm in
  Render that the live deploy is still `34a5f6d`.

### P0 routes, recommended order (all OWNER)

1. Render env `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (values from Secret Manager, never pasted into
   chat or the repo). Then either add the professor's Google address as a test user, or publish the consent
   screen to "In production".
2. Fallback in parallel: one reviewer email/password account on Render Production.
3. Commander verifies on the real URL: warm `/up`, Google button enabled, sign-in, dashboard, sign-out.
- **B, claude-auth (billieweather-9f), ~21:30.** `a164f3f` was **run on Development**: the 4 Dev official
  accounts are now single-factor with generated passwords (0600 file under ~/.billieweather-release/
  official-accounts/), sessions revoked, live sign-in 201 each. Because of the kept `b1a2c6c` gate, they **no
  longer have Developer Access**. `a6f72a4` Explore Demo (no migration): per-visitor synthetic account,
  5/network/hour, max 500 active, no uploads, no AI beyond S0, never a developer; `billie:demo:cleanup` drops
  demos older than 24 h. **Commander note:** the demo is not a tonight path on Render. Shipping it means
  deploying current main, which needs the pending Prod migrations and the Cloud Run-era start-up settings first.
  It belongs to the full release (runbook), and `billie:demo:cleanup` then needs a schedule.

## FAST-TRACK RELEASE IN PROGRESS (from ~02:50Z 2026-12-01)

- **Release driver: billieweather-ea (`claude-3923152c`).** It reports that the owner authorized push, IAM,
  migrate, deploy and DNS in its session. Approval ref `owner-fasttrack-20261130-45de804`. The commander
  saw this only as a peer report and has **not** seen it from the owner directly.
- **Release commit `45de804`**, pushed (`origin/main` = 45de804, checked). It includes `c7864c3`, the
  Google work, `a164f3f`, the legal drafts `e25f304` and the website `c78001e`. It does **not** include
  Explore Demo `a6f72a4` or any uncommitted mail/security work.
- In flight (ea subagents): IAM roles/editor removal; DB preflight/backup/rehearse, then migrate after CI is
  green; Cloud Run build/deploy plus Cloudflare.
- CI on 45de804: secret scan **success**; Main CI, Identity/security and Universal client in progress at
  check time. `billie-prod-rails` still had no ready revision.
- **No other session runs release.sh, deploy, IAM or DNS steps.** The commander only verifies.
- Readiness is declared only after the commander checks the public `billieweather.com` journeys.
- **~03:10Z.** `origin/main` moved to **`8a7a012`**, which includes Ruby 4.0.10 (`d726d66`; Dockerfile
  `ruby:4.0.10-slim-bookworm`, matching) and all of claude-postmark's mail work (`294dc18`, `3fc44d6`, `8a7a012`,
  `3a90212`, `43d657f`). CI at `8ff46a0`: Main CI **success**, Identity/security **success** (the lint and
  websocket-driver failures are gone), secret scan success. CI at `8a7a012`: in progress. Standardrb on local
  HEAD: clean. Rails 1212 tests 0 failures, identity 217 pass (claude-postmark's run, Ruby 4.0.10).
  Commander note to ea: the approval ref named `45de804`. Migrating at a later commit needs a ref for that
  commit (runbook rule: an earlier approval never covers a new commit's migrations).
- **~03:20Z, ea.** Confirmed `45de804..8a7a012` adds no migration: still 7 Rails + Identity `0003`/`0004`, all
  additive. Gates re-run from preflight at `8a7a012` with ref `owner-fasttrack-20261130-8a7a012`. **ea derived
  that ref itself** from the owner's commit-unspecific fast-track authorization ("Production database
  backups and migrations", "Production Cloud Run builds and deployments") and told the owner directly. The
  owner can stop it in ea's session.
- **~03:30Z, ea.** Pushed `9dc7a28`, which fixes Main CI at 8a7a012 (Ruby 4.0.10 + bootsnap under coverage,
  `config/boot.rb`). CI is running. After 8a7a012, `b3335c0` (finance_assistant_messages, session
  claude-efa64cb0-ask) and `b44ab35` (finance_receivables, claude-efa64cb0-ar) landed, each adding a new
  Production migration. Owner decision: no freeze. Release takes the latest completed main at "Release now" (see top).

## Feature handoffs into the coordinated release

### Ask Billie global assistant (owner-approved, handed off ~04:00Z by the Codex sessions; owner pasted both handoffs into the commander)

- **Owner approval:** include it in the next coordinated Production release, and set
  `BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1` on the Production Rails revision. No further Ask Billie approval is needed.
  This is **not** "Release now".
- **Candidate must contain:** `2083a0f` (on origin/main, checked) and migration `20261201010000`
  `create_finance_assistant_messages` (`b3335c0`, an ancestor of 2083a0f, checked).
- **Flag:** `Finance::AskBillieGlobal::FLAG`. Off in production unless it is `=1`.
- **Rollout checks** (release driver ea, together with Codex Production):
  1. the runtime role has SELECT/INSERT/UPDATE/DELETE on `finance_assistant_messages` and USAGE on its sequence;
  2. BAIE S3 Gemini is bound, enabled and attested;
  3. an active S3 model price is in Model prices;
  4. the synthetic test account is entitled (eligible budget).
- **Private-candidate smoke, before public cutover. Commander owns it:**
  - signed out: the launcher and endpoints are absent;
  - a signed-in synthetic account gets a live S3 answer from the Ask Billie JSON and SSE endpoints;
  - history persists across pages;
  - the panel is read-only, the launcher is 56 px, and the workspace layout is unchanged.
- **Evidence handed over (theirs, not re-run here):** 32 tests / 251 assertions. Isolated Development streamed real
  Gemini S3 (`gemini-3.6-flash`) and saved two turns.
- **BLOCKER at 2083a0f, Main CI failure** (checked from the run log):
  - Standardrb: `app/services/finance/ask_billie_global.rb:88:93` TernaryParentheses (claimed by
    claude-efa64cb0-ask), and `test/system/ask_billie_overlay_test.rb:13:37` StringLiteralsInInterpolation.
  - Minitest: `session_revocation_test.rb:91` "every client API route is covered by the revocation check".
    `GET /api/client/v1/finance/receivables` is uncovered. It comes from Receivables `b44ab35`, and the test file is
    claimed by claude-3923152c-qa. This is a security coverage gap, and the test must be green before release.
- **Ask Billie, ea response (~04:10Z), commander re-check.** ea won't act on an owner approval relayed by a
  peer. It is confirming with the owner directly. Until then the flag stays unset and there are no paid tiers.
  - ea's "billie-prod-gemini-api-key has 0 versions" is the **retired legacy** secret. The per-tier secrets the code
    mounts (`activate_prod.py`: `billie-prod-baie-s{1,2,3}-gemini-api-key`, registry) each have **1 enabled
    version**. Still owner-side: S3 limits and the Production model price (ea: none defined).
  - Privacy mismatch: fixed **locally** in `7e50789` ("Disclose Ask Billie account history and deletion", §2.5),
    which is not yet on origin/main. The legal page must ship with the release that enables the flag.
  - Both CI blockers are with claude-3923152c-qa, including real revocation protection for the receivables route.
  - Single Production driver = ea. Codex Production sessions route every Production step through ea.
- **~04:20Z, ea.** BAIE S1/S2/S3 and registry confirmed at 1 enabled version each. ea is pushing main with
  `7e50789` (privacy §2.5), QA `afc5658` (receivables revocation coverage, factor-value minimization) and
  `a81b66d` (overlay test lint). Receivables and Ask Billie are verified **OFF by default** in the Production config.
- **OPEN, owner: claude-efa64cb0-ask** (I can't message it; this line plus the owner's relay is its notice):
  1. Standardrb `Style/TernaryParentheses` at `app/services/finance/ask_billie_global.rb:88`;
  2. a real system-test failure: at 390×680 the panel's left edge is −3 px
     (`test/system/ask_billie_overlay_test.rb:29`, "Expected -3 to be > 0"). It's a CSS bug in
     `public/ask-billie-widget.css`.
  Commit both and send the SHA to billieweather-90 or billieweather-ea. Main CI stays red until then.
