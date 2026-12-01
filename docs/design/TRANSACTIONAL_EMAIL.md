# BillieWeather transactional email design

The canonical spec for every email BillieWeather sends. Rails (Devise and app mailers) and the Identity API
(services/identity-api) implement the same design. Machine-readable colors, fonts and envelope values live in
[transactional-email-tokens.json](transactional-email-tokens.json); each service has a test that compares its
inline colors with that file, so change the JSON and both implementations together.

Source of truth for colors: packages/design-tokens/dist/tokens.css (--bw-color-*). Emails cannot use CSS vars; inline the hex values.

## Sender / envelope
- From: `BillieWeather <noreply@billieweather.com>` (display name added in code when MAIL_FROM is a bare address; keep an existing name).
- Postmark MessageStream "outbound" (Transactional), TrackOpens false, TrackLinks "None", Tag per kind.
- Reply-To: none (noreply forwards to owner via Cloudflare). Footer points users to support@billieweather.com.
- Never put verification codes, tokens, passwords or financial data in the Subject or in logs.

## Tokens (light → dark)
| role | light | dark (@media prefers-color-scheme: dark) |
|---|---|---|
| page bg | #F8F7FA | #17131C |
| card surface | #FFFFFF | #211B28 |
| muted surface (code box, notice) | #F4F2F7 | #2A2332 |
| border | #E6E2EC | #3A3144 |
| text | #24202B | #EDEAF1 |
| text muted | #6B6576 | #A69FB2 |
| header band (brand plum, = sidebar) | #2C1938, text #F1EAF6 | #1E1127, text #F1EAF6 |
| accent dot / wordmark accent | #E458A3 | #F07FBE |
| button bg / link | #C2357F, button text #FFFFFF | #F07FBE, button text #17131C |
| security notice (warning) | bg #FDF4E1, text #8A5A00, border #F0DBAE | bg #352A14, text #E8B04A |
Font stack: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "PingFang TC", "Hiragino Sans", "Microsoft YaHei", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK SC", sans-serif. Code: ui-monospace, "SF Mono", Menlo, Consolas, monospace.

## Layout (table-based, inline styles + one <style> block for dark mode and mobile)
- <html lang="{locale}">, <meta name="color-scheme" content="light dark">, <meta name="supported-color-schemes" content="light dark">, viewport meta.
- Hidden preheader text (display:none; max-height:0; overflow:hidden) — one sentence summary per email.
- Outer table full width page bg, padding 32px 12px (16px 8px on <600px).
- Card max-width 560px, radius 12px, border 1px border color.
- Header band: plum background, wordmark "Billie" + "Weather" text (no remote images — no image dependency, avoids tracking/blocked images), small accent dot ●. Height ~56px, padding 20px 28px.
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
