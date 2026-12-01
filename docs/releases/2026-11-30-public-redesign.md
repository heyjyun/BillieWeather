# Public website redesign release handoff

## Production publication

The informational redesign is live on the apex and www redirects to it. Cloudflare serves commit `a90c6374607e97758ed696d644b5b36d3d816133` in Worker version `256e416c-3ecf-4823-9a8f-9c8dcc0c3b30` at 100% of traffic, deployment `457177b9-9810-4766-94fd-3cfd37367ef8`. The previous website version for rollback is `01b80b7f-2209-4ea9-afa3-fdb9e045ecad`. The website release used the existing routes and bindings.

All 30 public pages matched the committed HTML served over HTTPS. Chromium passed 180 page, viewport and theme combinations. WebKit passed 36 mobile checks. All 15 axe WCAG A/AA scans passed. The live checks exercised page navigation, the sample dashboard, locale switching, the account availability notice and membership navigation. Screenshots and browser results are in `../ReleaseVerification/2026-11-30-public-website-production/`.

The account and identity workstream owns public activation. The sign-in link explains the current closure. The public account paths returned 404. The private Rails sign-in form returned 200 and the signed-out account endpoint returned 401. Private Identity health and configuration both returned 200. Public email and Google sign-in journeys remain pending the account rollout and the operator and policy decisions in `docs/legal/OPEN_QUESTIONS.md`.

## Original redesign handoff

Implementation commit `6f44120` followed the commander's release of the temporary freeze. Verification handoff `c518bca` recorded the pre-release test results below.

## Candidate contents

The Rails public pages and Cloudflare static site share new business-focused copy, a labeled sample dashboard and a six-feature overview in English, Spanish, Japanese, Korean, Simplified Chinese and Traditional Chinese. Receivables Risk Analysis is labeled Coming Soon. Membership recognition, benefits, sign-in and the guest demo continue to use the Rails routes. The static site's Explore Demo link opens the Rails control that starts the guest session.

The workstream contains public views, marketing styles, locale catalogs, static-site source and a matching integration assertion. It has no migration, authentication change, infrastructure change, legal policy edit or Stable binary.

## Verification

| Check | Observed result |
| --- | --- |
| Isolated Rails snapshot based on `d612ac4` and the 31 claimed changes | 138 tests, 28,430 assertions, zero failures, errors or skips |
| Chromium at 320, 390, 768 and 1440 CSS pixels across two entry points, six languages, three pages and two themes | 288 checks passed with no missing text or horizontal page overflow |
| axe WCAG 2.0/2.1 A and AA scans | Zero violations in 30 desktop and mobile scans |
| WebKit mobile | 36 page, language and theme combinations passed |
| Keyboard and navigation | Skip link, theme persistence, language switching, support dialog, features, About and download links exercised |
| Static release assets | 23 documents built including the 404 page. Local link/anchor checks, the Cloudflare CSP gate and all seven header tests passed |

Full-page screenshots and the verified patch are in the shared workspace under `../ReleaseVerification/2026-11-30-public-redesign/`.
