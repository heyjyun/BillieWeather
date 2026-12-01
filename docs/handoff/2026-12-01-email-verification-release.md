# Handoff: one-click email verification sign-up → Production (2026-12-01)

> **LIVE VERIFIED 2026-12-01 08:42Z.** Code shipped in release `5ef7e01` (Rails `billie-prod-rails-00008-wp4`, Identity
> `-00007-hm8`; Identity migration 0006 applied by release `361a393`). Public email registration opened at 08:38Z
> (`billie-prod-identity-00008-q9t`, `REGISTRATION_ENABLED=true`; rollback `update-traffic --to-revisions
> billie-prod-identity-00007-hm8=100`). Live check with `test@blackhole.postmarkapp.com`: Postmark Sent, link on
> `https://billieweather.com`, scanner-safe, signed in to the region step, policy version recorded. The account was then
> removed through account deletion, and its 3 Identity rows by a guarded delete, leaving zero residue; existing accounts and
> financial rows were unchanged. Audit: `~/BillieWeather-Releases/audit/5ef7e01…/registration-open.json`. Since this
> commit, Production Identity manifests keep `REGISTRATION_ENABLED=true` (close with `registration_closed`).
> Rails `-00009-22v` (release 9a1690b, client recolor) runs on top and did not change Identity. The steps below are history.

From: Claude session `claude-b9a93405` (billieweather-3b). To: the Production release commander (Codex) and the owner.
Design: [docs/architecture/email-verification.md](../architecture/email-verification.md).

## What is on `main`

| Area | Change |
| --- | --- |
| Identity | Link tokens replace typed codes. New endpoints: `/v1/registrations/verify`, `/{id}/status`, `/{id}/cancel`; `/{id}/confirmation` now answers 410. Templates `signup_link` in 6 languages. `WEB_ORIGIN` sets link targets and CORS; Production accepts only `https://billieweather.com`. Sign-up needs only an email and a password; the region is chosen at first sign-in. |
| Identity schema | **New additive migration `0006_registration_links`**: `link_digest`, `confirmed_at`, unique partial index. Applied to Neon `development` on 2026-12-01. **Not applied to Production.** |
| Rails | `/users/sign_up` is redesigned (`IdentitySignUp`). New page `/users/verify-email` (`EmailVerificationsController`). Assets `public/billie-auth.css`, `billie-verified-registration.js`, `billie-email-verification.js`. Locales in `billie_web_registration.yml` (6 languages). No Rails migration. |
| Apps (committed separately, see Follow-ups) | `Register.tsx`, `registration.ts`, `i18n/register.ts`: check-your-email screen, status polling, resend, change email. Desktop Stable is untouched; a Stable release needs its own owner approval. |

## Production steps (owner approval per action; not executed by this session)

1. **Legal**: v1.0 was approved and published on 2026-12-01 (`site/legal-approved.json`, `web_policy_version d6a95bef…`).
   Rails and Identity must both carry that `BILLIE_WEB_POLICY_VERSION`, otherwise the Production sign-up page will not render.
2. **Identity Production migration**: list `0006_registration_links` in the pending Identity migrations (with `0003`–`0005`) and run
   `release-migrate` under a **new** `BILLIE_RELEASE_APPROVAL`. The new Identity image is not ready until it is applied.
3. **Open registration deliberately**: since `6024638`, every Production Identity manifest keeps `REGISTRATION_ENABLED=false`
   unless the release passes `registration_open`. Public email sign-up opens only through that explicit release step.
4. **Deploy** Rails and Identity from the same REL commit. `deploy_prod.py` already adds `https://billieweather.com` to Identity CORS
   and sets the policy version. `WEB_ORIGIN` needs no setting (its Production default is the only accepted value).
5. **Routing**: `id.billieweather.com` → `billie-prod-identity` (Cloudflare plan); the website calls it from the browser.
6. **Postmark**: sending to outside addresses is still recorded as unverified. The owner said no more real test sends,
   so the live acceptance email needs an explicit owner OK (one send to an owner-controlled inbox).
7. Verify end to end before calling it LIVE: register → email → link → signed in → region step → Financial Overview.
   Then delete the test account (Rails account deletion plus the Identity rows; see the P1 grant issue in MASTER_COMMANDER_HANDOFF §9).

## Follow-ups

- Email palette: claude-ba53ffd9 (yellow design system) updates `docs/design/transactional-email-tokens.json` together with
  `email_templates.py` TOKENS and a white header (agreed 2026-12-01). The CTA is then yellow with dark text.
- Native apps have no region editor yet: new app accounts choose their region on the website (receipt upload asks for it).
- `clients/universal/test/privacy.test.ts` (claimed by claude-askbillie-unify) must list the new registration endpoints
  (`/status`, `/cancel` instead of `/confirmation`; 10 bodies; no `code` key). It was requested from that session.
