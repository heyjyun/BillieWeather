# Brand system acceptance, 2026-12-01

Final acceptance of the BillieWeather brand system (BRAND_SYSTEM.md) on Development and Production. Evidence:
`ReleaseVerification/2026-12-01-brand-system-final/` next to the repository (screenshots, JSON result matrices,
and the harness scripts that produced them). All checks ran in headless Chrome; no desktop app was launched
and the Stable app was not touched.

## What changed in this round

| Commit | Change |
| --- | --- |
| `9f71670` | Chart CVD: `viz3`/`viz4` re-stepped so every adjacent categorical pair is ≥ ΔE 8 (OKLab × 100, Machado protan/deutan); closest pair 9.0 light, 9.2 dark (was 7.7). Enforced by `packages/design-tokens/test/tokens.test.ts`. Email brand mark: a static 56 px PNG (`/email/billie-mark-v1.png`) on the yellow tile in the Rails and Identity emails, replacing the text glyph. Icon pipeline: `clients/universal/scripts/generate-icons.mjs` drives `tauri icon` from the `primary` token (Android adaptive background, sun-only foreground, full-bleed iOS), no manual step; `clients/universal/test/brandIcons.test.ts`. Token fixes: overview tooltip shadow, Register dev notice |
| `3c44fc9` | Universal client: the AI/Manual mode switch shares the width at ≤ 600 px, so Spanish "Contabilidad manual" no longer pushes the page 26 px sideways |
| `8f613a7` | WebApp: the Explore Demo banner is a text block, so "Demo" no longer stacks one letter per line on phones |

## Production

Production runs `05c1475` (Rails `billie-prod-rails-00011-dwb`, Identity `billie-prod-identity-00009-jl8`, both
100 % traffic), released by the combined release that carried `246d66c`. It contains `9f71670` and `3c44fc9`.
`8f613a7` is on `main` and ships with the next Production release (see Limitations).

| Check | Result |
| --- | --- |
| Website: `/`, `/about`, `/features`, `/download`, `/privacy`, `/terms` × en, es, ja, ko, zh-CN, zh-TW × 390, 768, 1024, 1440 px × light, dark | 288 loads: all 200, `lang` matches, 0 horizontal overflow, 0 page errors, 0 failed first-party requests |
| Live tokens (`/billie-tokens.css`) | `viz-3` `#2F8A5C`/`#3D9872`, `viz-4` `#B58E05`/`#BB9018` (light/dark); `/financial-overview.css` fallback `#b58e05` |
| Signed-in WebApp, one synthetic Explore Demo account (`POST /demo`): `/app`, insights, transactions, accounts, reports, forecast, settings, settings/account; en light/dark × 1440/390; five other locales × 1440/390 light; every locale dark 390 on `/app` | 118 loads: all 200, signed in, `lang` matches, 0 overflow, 0 page errors, 0 failed requests. Visual review found the demo-banner wrap fixed in `8f613a7` |
| Email brand mark `GET https://billieweather.com/email/billie-mark-v1.png` | 200 `image/png`, 1393 bytes |
| Emails: 6 Rails (new sign-in, two-factor enabled, reset password, password changed, user welcome, welcome) and 4 Identity (signup link, existing account; en and zh-TW), light, dark, images blocked | Mark loads from Production at 56 px natural size in light and dark; with images blocked the 28 px yellow tile remains. One image per email, `alt=""` |

The demo account is synthetic and is deleted by `billie:demo:cleanup` within a day. No real or official account was used.

## Development

Universal client on the Vite preview (`:1420`), signed in as the dev acceptance account with a synthetic CSV
(16 transactions) in browser memory: Financial Overview, AI Insight, Settings and the Ask Billie panel in
light/dark × 1280/390 px, 0 overflow, 0 page errors, charts in categorical order. All six locales at 390 px in
light and dark after `3c44fc9`: 0 overflow, correct `lang`.

## Tests

| Suite | Result |
| --- | --- |
| Client Vitest (committed `main` + change, scratch `git archive` export) | 1559 passed, 0 failed |
| Design tokens + brand icons | 17 passed |
| Rails email (`billie_email_design_test`, `transactional_email_test`) | 13 runs, 0 failures |
| Identity `test_email_templates.py` | 58 passed |

## Limitations

- `8f613a7` (demo banner) is not in Production yet. It only affects Explore Demo accounts, and `HEAD` also
  carries another session's Demo Data Studio import (`ca72cdf`), so it waits for the next owner-scheduled release.
- The phone module strip in the WebApp scrolls horizontally; at 390 px the edge of the next item shows as a
  narrow sliver. Working behavior; a fade edge would read better (navigation UX, not a token issue).
- Mail clients that block images (Outlook by default) show only the yellow tile until images are allowed.
  The PNG is served `Cache-Control: private, no-store` by Rails' static file server; that does not identify
  recipients (one URL for everyone, no query string).
- Non-adjacent chart series pairs can fall below ΔE 8 for CVD; legends and direct labels carry identity.
- `public/financial-overview.js` differs from a rebuild of committed sources (pre-existing drift, unrelated to
  the CSS changes here). The real-engine Apple Vision OCR test does not load outside the working tree.
- Native shells (macOS, iOS, Android, Windows) were not launched, per AGENTS.md; their icons are verified by
  `brandIcons.test.ts`. Desktop Stable was not modified, built or installed.
