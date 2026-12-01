# Public website redesign release handoff

Prepared for release commander `billieweather-90` and driver `billieweather-ea` on November 30, 2026. The owner selected the current pinned candidate. The website workstream will commit the redesign on main after the commander lifts the release-path freeze. This verification record may travel independently of the application changes.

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

Full-page screenshots and the verified patch are in the shared workspace under `../ReleaseVerification/2026-11-30-public-redesign/`. The application paths are claimed by `codex-business-public`. The release driver retains control of Production publication.
