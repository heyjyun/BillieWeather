# Open questions for the owner (Privacy Policy and Terms of Service)

Every `[OWNER: ...]` placeholder in [PRIVACY_POLICY.md](PRIVACY_POLICY.md) and
[TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md) maps to an item below. Nothing here was guessed; each needs an
owner decision or fact. Evidence for the surrounding text is in
[DATA_PROCESSING_AUDIT.md](DATA_PROCESSING_AUDIT.md).

## Consolidated review request

Review both linked drafts together. Reply with the operator name and address, effective date, markets and eligibility, applicable legal and transfer terms, retention and contact commitments, fees and support-payment policy, and the risk-allocation choices below. Confirm the enabled services, providers and cleanup schedules for the intended release. The current drafts contain unresolved fields. Once those answers are incorporated, approve the exact final pair by revision before publication.

For a release with managed AI, verify age eligibility, permitted regions, active billing and treatment of submitted content. Google restricts use in applications likely to be accessed by minors and requires paid services for API clients offered in the EEA, Switzerland and UK. [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms)

## A. Legal identity and law (both documents)

1. **Legal entity name** that operates BillieWeather (company or individual).
2. **Registered / postal address** for the contact sections.
3. **Effective date** of each document.
4. **Governing law** and **dispute venue / method** (courts, arbitration, small claims).
5. **Minimum age** (for example 13, 16 or 18) and whether any countries are excluded.
6. **EU/UK representative or data protection officer**, if you serve users there and one is required.
7. **Legal bases for processing** (GDPR-style), if you need to state them.
8. **International transfer mechanism** for non-US users (for example Standard Contractual Clauses), if required.
9. **Response period** for privacy requests (for example 30 days).
10. Whether to have both documents reviewed by a lawyer in your jurisdiction (strongly recommended for sections 13-16 of the Terms).

## B. Facts to confirm before publishing (Privacy Policy)

11. **Hosting on the effective date**: Confirm the effective dynamic origin and continuing Render processing, if any, alongside Cloudflare public delivery. Update policy section 4.2 and the provider table.
12. **Gemini API tier and data use**: are the Production BAIE keys on a paid Gemini API tier, and does Google's applicable term allow it to use API content to improve its products? Replace the placeholder in policy section 2.3. If content could be used for training, consider moving to a paid tier or Vertex AI before launch.
13. **Two-factor authentication in Production**: the encryption keys it needs (`AI_CREDENTIALS_*`) are not in the Render env list. Confirm it works, or remove the 2FA bullet from policy section 10.
14. **Postmark and Google Sign-In on the live host**: the Render env audit lists neither `POSTMARK_API_TOKEN` nor `GOOGLE_CLIENT_ID`. Confirm both work in Production before publishing the sections that describe them.
15. **Neon encryption at rest** for your plan: confirm before adding any "encrypted at rest" statement. The policy currently makes none for financial data.
16. **Support mailbox provider**: Cloudflare forwards support@ to a personal Gmail. Confirm the provider to name (policy section 5) and whether you want to keep a personal mailbox for support.
17. **Legacy user AI keys**: are encrypted keys from the retired website AI Connections still in the Production `ai_connections` table? If yes, state how they are protected and when they will be deleted (policy section 2.6), or approve the cleanup release first.
18. **Disclosure / merger clause** in policy section 5: confirm you are comfortable with it.
19. **Mobile apps**: are iOS/Android builds publicly distributed? The policy mentions mobile OCR engines and device names; remove those mentions if only desktop apps are offered.

## C. Retention periods to decide

20. **Server log retention** (Render today, Cloud Logging later). No period is configured or documented.
21. **Support email retention.**
22. **AI usage records**: currently kept until account deletion and *not* removed by "Delete my financial data". Decide whether to keep that, add a time limit, or delete them with financial data.
23. **Verification and demo cleanup**: confirm the deployed schedule for expired registration, verification and demo records. Demo accounts become eligible after 24 hours. **Backups**: confirm the stated 7-day Neon point-in-time window and 30-day daily dumps are what you want to promise.
24. **Sign-in IP addresses** (`current_sign_in_ip`, `last_sign_in_ip`): kept for the life of the account today. Decide whether that is acceptable.

## D. Operational issues that conflict with the drafts (fix before publishing)

25. **Deleted accounts still exist in copies**: users deleted on 2026-11-28 remain in three Neon rehearsal branches and an encrypted 11-25 dump stored with its key (`docs/infrastructure/README.md` cleanup proposal). Approve and run the cleanup so the deletion statements are true.
26. **Production backups on your personal MacBook** are unencrypted until GPG key setup, with an optional iCloud copy. Run `key-setup`, and decide whether the policy should say where backups are kept.
27. **BillieWeather AI is on by default** (each feature still asks for consent). Decide whether to keep opt-out, or make it opt-in, which is simpler to defend under GDPR-style rules.
28. **Ask Billie wording**: in-code comments describe a narrower data set than the agent tools actually send. The policy discloses the wider set; consider aligning the in-app consent text.

## E. Terms of Service decisions

29. **Fees**: confirm the Service is free. Add pricing, billing, renewal, cancellation and refund terms before any paid plan (the AI subscription code exists but no payment provider is active).
30. **Voluntary support**: confirm the legal and tax treatment of person-to-person support payments (Alipay, WeChat Pay, Zelle, Venmo) before turning on `SUPPORT_PAYMENTS_ENABLED`, and whether the "gift, non-refundable" wording is right.
31. **Liability cap** amount.
32. **Indemnity clause**: include or omit.
33. **Notice period** before discontinuing the Service (for example 30 days).
34. **Open-source licensing**: is any part of BillieWeather published under an open-source license (the repository contains an `MIT-LICENSE` file inherited from the template)? State it in Terms section 9 if so.
35. **Responsible disclosure**: is support@billieweather.com the right address for security reports, or should the Terms point to `SECURITY.md` or a separate address?
36. **Team sharing**: confirm that team invitations are a supported public feature; if not, remove the shared-team sentence from Terms section 4.
37. **Published addresses**: the application and site use `/privacy` and `/terms`. Verify those endpoints serve the approved pair at cutover.
