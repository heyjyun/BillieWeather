# Email sign-up with one-click verification

Status: implemented on `main` (2026-12-02). Verifying the address and creating the account are two
separate steps: following the emailed link only proves ownership, and the account is created later,
only when the registering client explicitly asks to finish ("Sign Up"), never automatically. This
replaces an earlier version of this flow where the link itself created the account and the
registering tab signed in on its own a moment later — that auto-login-on-verify behavior is gone.
Google sign-in is unchanged and out of scope; it has no extra BillieWeather verification step.

## Flow

1. **Sign-up form.** The form asks for an email address and a password and nothing else, with a
   "Verify Email" button next to the email field — not a form submit. It is the website
   `/users/sign_up` (`app/views/devise/registrations/verified.html.erb`) or the app's Create Account
   screen (`clients/universal/src/pages/Register.tsx`); one implementation of this page serves the
   website and every Universal Client target (macOS, Windows, iOS, Android) alike. Clicking "Verify
   Email" posts to the Identity service: `POST /v1/registrations {email, password, locale[,
   accepted_policy_version]}`.
   - Identity stores a pending registration with the bcrypt hash, the HMAC digest of a registration secret,
     and the HMAC digest of a link token. The plain token and secret are never stored.
   - It emails `{WEB_ORIGIN}/users/verify-email#token=<43 chars>`.
   - It returns `202 {registration_id, registration_secret, resend_available_at, ...}`.
   - No Rails user exists yet.
2. **Waiting inline.** The form stays on screen (it is never replaced by a separate "Check your
   email" page). Next to the email field it shows the destination and, inline, offers:
   - Resend email: 60 s cooldown, 5 sends in total. Each send gets a new token, so only the newest link works,
     and each link is valid for 24 hours from its own send. Resending stops once the address is verified.
   - Change email: edit the email field directly. This cancels the pending (or already-verified)
     registration (`POST .../cancel`) and requires a fresh "Verify Email" click for the new address.

   The registering client polls `POST .../status` with its secret, in the background, without a manual refresh.
3. **The link.** `/users/verify-email` (`EmailVerificationsController`, `public/billie-email-verification.js`)
   reads the token from the URL **fragment**, so it never reaches a server log, proxy, CDN or Referer header.
   It also removes the token from the address bar at once. It then posts `POST /v1/registrations/verify {token}`.
   In one transaction, Identity:
   - locks the row by its unique digest;
   - moves the registration from `pending` to `verified` and records `verified_at`;
   - supersedes every other pending attempt for the address.

   No `users`/`teams`/`memberships` rows are created here, and nobody is signed in. Replays get
   `409 link_used`. The link page tells the person they can return to the original tab to finish
   signing up.
4. **Verified, inline.** The registering tab/app's status poll sees `verified` and shows a green
   checkmark next to the email field with "Email verified successfully" — still without creating
   anything. The Sign Up button, disabled until now (and until the password passes validation), becomes
   enabled. Nothing is created or signed in automatically; the person must press Sign Up themselves.
5. **Complete.** Pressing Sign Up calls `POST /v1/registrations/{id}/complete {registration_secret}`.
   Only valid once `verified`; in one transaction Identity creates `users`, `teams` and `memberships`
   exactly as before, with no Country / Region (`usage_region` NULL, `usage_region_pending`; the
   region is optional, see [optional-region.md](optional-region.md)), records the address as verified,
   moves the registration to `confirmed`, erases the password hash, and supersedes any other
   `pending`/`verified` attempt for the address. Concurrent "Sign Up" clicks for the same address still
   create exactly one account (serialized by the same per-email advisory lock `verify`/`register` use).
6. **Session.** Only now does the tab or app sign in, with the password it still holds in memory,
   through the existing Rails endpoints: Devise `POST /users/sign_in` on the web, and
   `POST /api/client/v1/session` in the apps. Rails therefore issues and rotates the session exactly as for
   any sign-in. The new user then lands on the Financial Overview; no region step blocks it. If the page was reloaded, the password is gone. "Get started" then follows an existing
   session in this browser (`/users/session_status`) or opens the sign-in page, which is the minimum
   remaining step.

## Why the link page sometimes asks for one button press

Mail security scanners (Microsoft Safe Links, Mimecast, Proofpoint and others) open every link in an email,
and some run its JavaScript. If loading the link proved ownership on a scanner's behalf, a sign-up started
for someone else's address could reach the "verified" state without them ever seeing the email. So:

- Loading the page changes nothing. Identity only verifies on a `POST` with a JSON body, and `GET` returns 405.
- When **this browser** started the registration, the page posts automatically, so the user gets the full
  one-click experience. The sign-up page leaves `{id, secret, email}` in `localStorage` (never the password).
  A scanner's fresh browser profile never has that marker.
- When there is no marker, the page shows one button, "Verify email". This covers another device,
  another browser, or a scanner. Scanners do not press buttons.

## Security properties

- Tokens are `secrets.token_urlsafe(32)` (256 bits). They are stored only as HMAC-SHA256 digests under the
  per-environment `TOKEN_HMAC_KEY`, and the digest is unique. They are single use (consumed by `verify`,
  exactly once) and expire after 24 hours.
- Clicking a link never signs anyone in, and never creates an account. A session needs the password and a
  separate, explicit "Sign Up" action from the registering client holding the registration secret — a link
  cannot be exchanged for a session or a completed account by itself.
- This blocks pre-account-takeover. If someone signs up with another person's address and that person clicks
  the link, it only proves that address received the email; it does not create an account, and the clicker
  never holds the registration secret needed to complete one. Only the original registering client can finish
  sign-up, with the password it chose.
- Enumeration-safe. An address that already has an account gets the identical `202` response and a "you already
  have an account" notice email with no link. Its status stays `pending`.
- Rate limits (per IP, shared across instances in Production):
  - `register_ip` 10/10 min and `register_email` 5/h;
  - `verify_ip` 30/10 min;
  - `resend_ip` 10/10 min plus the per-registration cooldown and cap;
  - `status_ip` 600/10 min.
- Development and Production isolation:
  - links point to the environment's own website (`WEB_ORIGIN`, which must be `https://billieweather.com` in
    Production; Identity refuses to start otherwise);
  - tokens exist only in that environment's database under its own HMAC key;
  - the website's Identity origin comes from `IdentitySignUp.public_url`, which uses https in Production.
- No password, secret, token or address is logged (tested). Identity responses send `Referrer-Policy:
  no-referrer` and `Cache-Control: no-store`, and so does the link page. The link page also sends `noindex`.
- Password rules are length only (8–128 characters) plus the breached-password check that Devise also applies.

## Endpoints (Identity)

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/v1/config` | | `verification: "link"`, `resend_interval` |
| POST | `/v1/registrations` | email, password, locale, [accepted_policy_version] | 202 pending / 201 created (Development bypass) |
| POST | `/v1/registrations/verify` | token | 201 `{status: verified, email}` (proves ownership only); 404 `invalid_link`; 409 `link_used` / `email_taken`; 410 `link_expired` / `link_replaced` |
| POST | `/v1/registrations/{id}/status` | registration_secret | `pending` / `verified` / `completed` / `expired` |
| POST | `/v1/registrations/{id}/complete` | registration_secret | 201 `{status: completed, email}` — creates the account; only valid once `verified`; 409 `not_verified` / `already_completed` / `email_taken`; 410 `registration_expired` |
| POST | `/v1/registrations/{id}/resend` | registration_secret | 202; 429 `resend_too_soon` / `resend_limit`; 409 `already_confirmed` once verified |
| POST | `/v1/registrations/{id}/cancel` | registration_secret | 204; invalidates a `pending` or `verified` registration alike |
| POST | `/v1/registrations/{id}/confirmation` | | 410 `verification_method_changed` (typed codes retired) |

Schema: additive migrations `services/identity-api/identity_api/migrations/0006_registration_links.sql`
(`link_digest`, `confirmed_at`, unique partial index) and `0007_registration_verify_complete_split.sql`
(`verified_at`, widened `status` check constraint to add `verified`). `confirmed`/`confirmed_at` keep
their original meaning ("the account was created"); only the step that sets them moved from `verify()`
to `complete()`. Production needs its own approved Identity `release-migrate` for each.

## Where it is shown

- **Production website:** shown only on the official site with approved, published policies
  (`IdentitySignUp.available?`). The Devise form never creates an ordinary account there; addressed team
  invitations keep the Devise flow.
- **Development website:** shown by default. `BILLIE_WEB_SIGN_UP=devise` brings back the plain form.
  Development Identity may skip verification (`EMAIL_VERIFICATION_REQUIRED=false`); it then answers 201 and
  the page signs in at once.
- **Apps (macOS, Windows, iOS, Android — every Universal Client target):** the same flow, from the same
  `Register.tsx`/`registration.ts` as the website's Tauri-rendered build. The link opens in the system
  browser and the app continues by polling.
- **Region:** optional everywhere. A new account starts with none, and every feature, receipt upload included,
  works without it. It can be set or cleared later in Settings → Account on the website.
