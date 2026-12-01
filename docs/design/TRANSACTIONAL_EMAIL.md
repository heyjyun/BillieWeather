# BillieWeather transactional email design

The canonical spec for every email BillieWeather sends. Rails (Devise and app mailers) and the Identity API
(services/identity-api) implement the same design. Machine-readable colors, fonts and envelope values live in
[transactional-email-tokens.json](transactional-email-tokens.json); each service has a test that compares its
inline colors with that file, so change the JSON and both implementations together.

Source of truth for colors: packages/design-tokens/src/tokens.ts (--bw-color-*): header_bg = sidebar, accent and button_bg = primary, button_text = text-on-primary, link = link. Emails cannot use CSS vars; inline the hex values.

## Sender / envelope
- From: `BillieWeather <noreply@billieweather.com>` (display name added in code when MAIL_FROM is a bare address; keep an existing name).
- Postmark MessageStream "outbound" (Transactional), TrackOpens false, TrackLinks "None", Tag per kind.
- Reply-To: none (noreply forwards to owner via Cloudflare). Footer points users to support@billieweather.com.
- Never put verification codes, tokens, passwords or financial data in the Subject or in logs.

## Tokens (light → dark)
Owner-approved yellow-and-black email design (2026-12-01, docs/design/BRAND_SYSTEM.md). It replaces the legacy plum header and pink button.

| role | light | dark (@media prefers-color-scheme: dark) |
|---|---|---|
| page bg | #F7F7F5 | #1C1E21 |
| card surface | #FFFFFF | #25282C |
| muted surface (code box, notice) | #F0F0ED | #303338 |
| border | #E4E5E0 | #383C41 |
| text | #202020 | #F3F3F3 |
| text muted | #666963 | #A8ADB3 |
| header band (= neutral sidebar surface) | #FFFFFF, text #202020, bottom border | #212327, text #F3F3F3 |
| logo tile (= primary, Sunshine Yellow) holding the brand-sun PNG | #F7D34D, sun #202020 | #F7D34D, sun #202020 |
| button bg / text | #F7D34D / #202020 | #F7D34D / #202020 |
| link | #765B08 | #F7D34D |
| security notice (warning) | bg #FCF1DE, text #8A570B, border #EFD9AE | bg #3E3120, text #E3A646 |
Font stack: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", "Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif. Code: ui-monospace, "SF Mono", Menlo, Consolas, monospace.

## Layout (table-based, inline styles + one <style> block for dark mode and mobile)
- <html lang="{locale}">, <meta name="color-scheme" content="light dark">, <meta name="supported-color-schemes" content="light dark">, viewport meta.
- Hidden preheader text (display:none; max-height:0; overflow:hidden) — one sentence summary per email.
- Outer table full width page bg, padding 32px 12px (16px 8px on <600px).
- Card max-width 560px, radius 12px, border 1px border color.
- Header band: white (dark: charcoal) with a 1px bottom border. Brand mark = a 28px Sunshine Yellow rounded tile (inline `background-color`, radius 7px) holding the brand sun as an image, then the "BillieWeather" wordmark in bold near-black (dark: near-white). Padding 18px 28px.
- Brand-mark image (since 2026-12-01; it replaces the U+2600 text sun, which some clients drew as a color emoji): `brand_mark_url` in the token JSON, `https://billieweather.com/email/billie-mark-v1.png`, a 56px PNG (2x) shown at 28×28 with `alt=""` (the wordmark beside it is the accessible name) and `display:block;border:0`. It is the only image. One static URL for every recipient with no query string, so it carries no tracking. The Production URL is used in every environment, because mail is read outside our network.
  - Fallback: when a client blocks images (Outlook desktop by default), the yellow tile still renders from its inline background color and the wordmark stays, so the header keeps the brand without a broken-image icon.
  - Why not alternatives: a CID inline attachment shows up as an attachment in several clients and would need attachment plumbing in two mailers; an SVG is not rendered by Gmail or Outlook; a data: URI is stripped by Gmail.
  - Changing the mark: edit `clients/universal/src-tauri/icons/email-mark.svg`, run `node clients/universal/scripts/generate-icons.mjs`, and bump the file name (`-v2`) in the JSON, `BillieEmailHelper::BRAND_MARK_URL` and the Identity API `BRAND_MARK_URL`, because mail proxies cache images indefinitely.
- Body padding 28px (20px on mobile). H1 22px/600. Paragraph 15px/22px. Muted 13px/20px.
- Verification code box: muted surface, radius 8px, 28px bold monospace, letter-spacing 6px, centered.
- Primary button: bulletproof (table cell with bg + <a> padded), radius 8px, 15px/600, min 44px tall; also print the raw URL below in muted small text for clients that strip buttons.
- Security notice box (password changed, email changed, 2FA off, new sign-in): warning palette, "If this wasn't you" guidance + link to reset password / contact support.
- Footer: 12px muted, "BillieWeather · billieweather.com · support@billieweather.com", one line "You're receiving this because of activity on your BillieWeather account." (transactional; no unsubscribe).
- Dark mode via @media (prefers-color-scheme: dark) with classes (.bw-bg, .bw-card, .bw-text, .bw-muted, .bw-btn, .bw-code, .bw-notice) using !important, plus [data-ogsc] variants for Outlook.com.
- Plain-text alternative for every email: same content, code on its own indented line, URLs bare, "-- " signature with BillieWeather + support address.

## Content set (all localized en, es, ja, ko, zh-CN, zh-TW; greeting uses nickname, neutral greeting if none)
- email verification (identity-api signup_code; subject "Verify your BillieWeather email" — NO code in subject)
- existing account notice (identity-api)
- welcome
- password reset
- password changed (security notice)
- email address changed (to old address, security notice)
- account unlock
- two-factor enabled / two-factor disabled / recovery codes regenerated (if that action exists)
- new sign-in alert only if a reliable hook exists without schema changes (otherwise document as follow-up)

## Rails implementation

- Layout: `app/views/layouts/billie_mailer.{html,text}.erb`, selected in `ApplicationMailer` (so Devise mail uses it
  too). Building blocks (button with raw-URL fallback, security notice, code box) are in
  `app/helpers/billie_email_helper.rb`, whose `BillieEmailHelper::TOKENS` must equal the JSON file
  (`test/mailers/billie_email_design_test.rb`).
- Each template sets `content_for :preheader`; the `<title>` is the message subject.
- Strings: `config/locales/billie_account_mail.*.yml` (all six languages; a parity test keeps them aligned).
  Welcome copy stays in `billie_personalization.*.yml`, which the apps share.
- Delivery: `BilliePostmarkDelivery` adds the `BillieWeather` display name to a bare `MAIL_FROM`, uses
  MessageStream `outbound`, and turns tracking off. End-to-end tests with stubbed HTTP:
  `test/integration/transactional_email_test.rb`.
- Preview locally: `/rails/mailers` in Development (`test/mailers/previews`).

## Rails account-security notices

Informational only: they never require or change two-step verification, and a delivery failure is logged (error
class only) without failing the change or sign-in that caused it (`AccountSecurityNotice`).

| Notice | Trigger (hook) |
|---|---|
| Two-step verification on / off | `otp_required_for_login` false→true / true→false (`Users::SecurityNotifications`, after commit) |
| Recovery codes regenerated | every backup code replaced while two-step is on; consuming one code at sign-in does not count |
| Google sign-in connected | `google_uid` set on an existing account (the Google link flow); new Google accounts get the welcome email |
| New sign-in | Devise trackable (`update_tracked_fields!`: web password, Google and remember-me sign-ins) from a browser without the signed `bw_known_accounts` cookie for that account. Not sent for an account's first sign-in or the sign-in that completes a password reset. Shows browser, OS and the Cloudflare `CF-IPCountry` country; never the IP |

`Users::SecurityNotifications` is included by `config/initializers/account_security_notifications.rb` because
`app/models/user.rb` belonged to another session; the equivalent is one line in User after `include Users::Base`.

Follow-ups:
- App (Tauri) password and Google sign-ins go through `ClientApi::V1::SessionsController` and the Identity API,
  which do not run Devise trackable, so they send no new-sign-in alert. Add a call to
  `AccountSecurityNotice.deliver(user, :new_sign_in, **details)` there (fire-and-forget) with a device signal that
  needs no migration, or store known devices in a table.
- Rails has no Google unlink action; add a `google_unlinked` notice when one exists.
