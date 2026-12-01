# Release status: MVP submission, 2026-11-30 (single source of truth)

Owner of this file: `release-commander` (session billieweather-90). Other sessions: don't edit it. Message
billieweather-90 or append a line in your own commit message, and the commander folds it in. No secret
values appear here.

Last verified: 2026-11-30 ~20:45 local, from read-only checks (curl, gcloud list, gh run list, git).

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
| E CI / security | **unassigned** | lint failures on origin/main |
| F Desktop | `claude-release-prep` | client release checklist |

Open conflict: the 2FA policy for official/developer accounts (billieweather-15 vs billieweather-9f). The owner must decide.
