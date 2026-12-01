# Legal policies: decisions and remaining limitations

Status: **Version 1.0 of the [Privacy Policy](PRIVACY_POLICY.md) and [Terms of Service](TERMS_OF_SERVICE.md) is final.**
The owner decided the facts below and delegated the editorial and implementation decisions to the agent
session that finalized the documents. The approval is recorded in `site/legal-approved.json`. These documents
have **not** been reviewed by an attorney or external counsel, and nothing in the repository says otherwise.

## Owner decisions (2026-12-01 instruction)

| Item | Decision |
| --- | --- |
| Product | BillieWeather |
| Operator | Jyun Zhou, an independent individual operator |
| Contact | support@billieweather.com |
| Effective date | November 30, 2026 (owner-designated) |
| Publication date | December 1, 2026, the date the documents were first made publicly available. Both documents state that they never apply before a person accepts them or uses the Service after publication, so no retroactive consent is implied |
| Institution | No university or other institution operates, sponsors or endorses BillieWeather. Both documents say so |

## Editorial decisions made under the delegation

- **Correspondence address omitted.** The owner proposed a university building address. Its authorized use
  for this purpose could not be verified, so neither document lists it. Email is the stated contact and notice
  channel. No requirement for a postal address in these policies was identified for this US-only, free
  beta (this is an editorial assessment, not legal advice). Google's OAuth verification asks for a privacy
  policy link and support email, not a postal address.
  If an authorized address is obtained, add it to the contact sections, publish a new version, and record
  the change here.
- **Governing law:** Illinois, preserving mandatory consumer protections and access to courts with
  jurisdiction. No arbitration, exclusive venue or indemnity.
- **Eligibility:** US only, adults 18 and over.
- **Liability cap:** the greater of US $100 and fees paid in the prior 12 months (no fees exist in the beta).
- **Discontinuation notice target:** 30 days, with legal and emergency exceptions.
- **Privacy requests:** answered within 30 days or sooner when the law requires.
- **Language:** the policies are published in English only. The accepted version is a fingerprint of the
  exact English text (`app/services/web_policy.rb`). Localized pages and registration forms link to the
  English documents with localized link labels and `hreflang="en"`. Translations, if added later, are
  courtesy copies and must be published as a new version together with the English text.
- **AI wording:** real-data AI is described as off by default, opt-in only, and possibly unavailable during
  the beta. This stays accurate whether or not the Production switch is opened. The Gemini paragraph reflects
  the billing-enabled Production project for the BAIE keys.
- **Security wording** lists only implemented controls and states that there is no certification or
  independent audit.

## Versioning rules

- Any change to either document changes the policy fingerprint. A website registration is accepted only
  against the fingerprint the Production deployment carries (`BILLIE_WEB_POLICY_VERSION`, computed by
  `ops/cloud-run/deploy_prod.py` from the committed documents and `site/legal-approved.json`).
- For a new version: update the version line and dates, update `site/legal-approved.json`, republish the
  website, and redeploy Production so the new fingerprint is required. Significant changes need advance
  notice (Privacy Policy §13, Terms §17).

## Remaining limitations (not legal-text issues)

1. **Google sign-up does not yet store an acceptance record.** The Google sign-up form requires the
   acceptance box against the current fingerprint (`GoogleRegionsController#create`), but unlike email
   registration it does not persist the version and time. The Rails runtime role cannot write
   `identity.email_verifications`. A Rails column or a grant is needed. Public Google sign-in stays off in
   Production (`BILLIE_WEB_GOOGLE_VERIFIED`) until this is added and released.
2. **Resolved 2026-12-01 08:16Z:** Production Rails serves `/privacy` and `/terms` on `https://billieweather.com`
   (revision `billie-prod-rails-00006-fk8`, release `6024638`) with `BILLIE_WEB_POLICY_VERSION=d6a95bef…0528`. The
   website registration form states that creating an account accepts the Terms of Service and Privacy Policy (both
   linked), and Identity records the accepted version and time (verified live on 2026-12-01 08:42Z). Public email
   registration opened at 08:38Z (`billie-prod-identity-00008-q9t`, `REGISTRATION_ENABLED=true`).
3. **Operational retention targets** that the policy labels as targets are not enforced controls: AI usage
   metadata, support mailbox retention, and removal of identity records after account
   deletion. Historical recovery copies (Neon rehearsal branches, an earlier dump, and unencrypted local
   backups) can hold deleted records. The policy discloses this. The cleanup proposal is in the operator's
   release audit directory (`legal-beta-review/recovery-copy-inventory.md`).
4. **Google OAuth consent screen** still has to list the homepage, privacy and terms URLs and be published
   (Google Cloud Console, owner account).

## Version 1.1 (2026-12-01): login history and five-year sign-in retention

- **Decision:** owner instruction of 2026-12-01 ("Mandatory Update: Five-Year Login History and IP Retention"): keep
  login history and sign-in IP addresses for five years for security auditing, unauthorized-access investigations,
  fraud prevention and account protection. Implemented in `LoginEvents::Retention`, documented in
  `docs/operations/LOGIN_HISTORY.md`. Terms of Service unchanged (v1.0).
- **Changed text:** header, §1.7 (login history; the session record still holds no IP), §8 (five-year row and access
  log), §9 (account deletion removes login history), §10 (administrator-only access, logged).
- **Notice:** §13 promises notice before significant changes take effect. Accounts that existed before v1.1 have not
  been sent a notice by email; that outward communication is the owner's decision.
- **Not legal advice:** no attorney reviewed v1.1. Five years exceeds what many data-minimization regimes treat as
  necessary for sign-in IPs; the policy states the purpose, and deletion requests and legal limits still apply.

## Version 1.2 (2026-12-01): two-factor references removed

- **Decision:** owner final decision of 2026-12-01: no two-factor authentication for administrators or ordinary
  users; administrator pages use an ordinary signed-in session plus server-side authorization
  (`BILLIE_ADMIN_OWNER_IDS`). §1.7 (sign-in method examples) and §10 (who can open login history) updated.
- Editorial: no change to what is collected or how long it is kept, so no advance notice under §13 is needed.

