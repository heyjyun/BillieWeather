# Email sign-up: the registering client proves the mailbox

Status: implemented on `main` (2026-12-10, Fable campaign WS04; it replaces the link-only rule of 2026-12-02).
Verifying the address and creating the account are two separate steps, and both belong to the client that
started the sign-up: the registration becomes verified only when that client itself proves control of the
mailbox, and the account is created only when that client then asks to finish ("Sign Up"). Following a link from
an email never advances a registration that another browser, app or person started. Google sign-in is out of
scope here (see [google-sign-in-binding.md](google-sign-in-binding.md)).

## Threat model

Two secrets exist for every registration, and they are held by different parties:

| Secret | Held by | Proves |
| --- | --- | --- |
| Registration secret (returned by `POST /v1/registrations`) | the client that registered | "I am the client that chose this password" |
| Link token, and the 8-digit code derived from it (emailed) | whoever reads the mailbox | "I control this mailbox" |

The account must be created only for someone who is both. Until 2026-12-10 the two proofs could be given by two
different parties: `verify` accepted the link token from anyone and marked the row verified, and `complete`
accepted the registration secret alone.

**Pre-account takeover (NIGHTLY_REVIEW F3), as it worked before.** An attacker registers the victim's address with
the attacker's password and keeps the secret. The victim receives a genuine BillieWeather email and follows its
link. The row is verified, the victim's own pending sign-ups are superseded, and the attacker completes the
account with a password only the attacker knows. Reproduced by
`services/identity-api/tests/test_registration_ownership.py::test_attack_...` (it failed on `8948051d`).

**The rule now.** A registration moves to `verified` only in a request that carries BOTH proofs:

- the link token together with the registration id and secret (the emailed link opened in the browser that
  started the sign-up, which kept `{id, secret}` in `localStorage`), or
- the registration secret together with the code (the person reads the code in the email, or on the link page
  opened anywhere, and types it into the client that started the sign-up).

`complete` additionally requires that such a proof was recorded (`verified_by` = `link` or `code`).

| Attacker action | Result |
| --- | --- |
| Registers the victim's address; the victim opens the link | Nothing is verified. The victim's page says where and when the sign-up was started and shows a code that is useless without the attacker's secret. `complete` answers 409 `not_verified`. |
| The victim has their own sign-up open in that browser and opens the attacker's link | The page sends the victim's id and secret with the attacker's token. They do not match the token's registration: nothing is verified, and the victim's own sign-up is untouched. |
| Guesses the code | 8 digits, five wrong tries per registration (a resend does not reset them), five registrations per address per hour: at most 25 guesses per hour against 10^8. The fifth wrong code ends the registration and erases its password hash. |
| Asks the victim for the code (phone, chat) | The only remaining path, and the same one every emailed code has. The email and the link page both say which device started the sign-up, that the code must never be shared, and that BillieWeather never asks for it. |
| Puts text in front of the victim through the device name | Not possible: the device is stored as two words from a fixed vocabulary (`identity_api/devices.py`); the User-Agent header and the client's hint are never stored or shown. |
| Uses an unverified registration to end the victim's own | Not possible: only a verified registration supersedes the other open ones for the address. |
| Uses up the address's five sign-ups per hour (PWA-220) | Still possible, and accepted: the owner's sign-up is delayed by up to an hour and they receive up to five emails. Removing the cap would let anyone send unlimited mail to the address. |
| Learns whether an address has an account | Not possible (see "Security properties"). |

Email security scanners that open links and run their JavaScript verify nothing: they do not hold the
registration secret. (The "one button press" protection is still used against an Identity service from before
this rule; see below.)

## Flow

1. **Sign-up form.** An email address and a password, with a "Verify Email" button next to the email field. It
   is the website `/users/sign_up` (`app/views/devise/registrations/verified.html.erb`,
   `public/billie-verified-registration.js`) or the app's Create Account screen
   (`clients/universal/src/pages/Register.tsx`, `services/registration.ts`). "Verify Email" posts
   `POST /v1/registrations {email, password, locale[, accepted_policy_version][, client: "app"]}`.
   - Identity stores a pending registration: the bcrypt hash, the HMAC digests of the registration secret, of the
     link token and of the code, and a coarse label of the starting device (`chrome/windows`,
     `billie_app/ios`, ...). The token, the code and the secret are never stored.
   - It sends one email with the link `{WEB_ORIGIN}/users/verify-email#token=<43 chars>`, the code
     (`1234 5678`), the starting device and the starting time in UTC.
   - It returns `202 {registration_id, registration_secret, resend_available_at, resends_remaining,
     code_attempts_remaining, verification: "link_code", ...}`. No Rails user exists yet.
2. **Waiting inline.** The form stays on screen and offers, next to the email field:
   - a field for the 8-digit code;
   - Resend email: 60 s cooldown, 5 sends in total. Each send has a new token and a new code, only the newest
     work, and each is valid for 24 hours from its own send. Wrong codes already typed stay counted;
   - Change email: cancels the registration (`POST .../cancel`).

   The client also polls `POST .../status` with its secret, so a link opened in the same browser is noticed.
3. **The link.** `/users/verify-email` (`EmailVerificationsController`, `public/billie-email-verification.js`)
   reads the token from the URL **fragment**, so it never reaches a server log, proxy, CDN or Referer header, and
   removes it from the address bar at once. It posts `POST /v1/registrations/verify`:
   - **This browser started the sign-up** (it holds `{id, secret}`): the body is `{token, registration_id,
     registration_secret}`. Identity checks that all three belong to one registration and, in one transaction
     under the address lock, moves it to `verified` (`verified_by = link`) and supersedes the other open
     attempts for the address. Answer `201 {status: "verified"}`. Replays get `409 link_used`.
   - **Anywhere else** (another device or browser, the system browser next to the app, a scanner, or a link
     from a sign-up somebody else started): the body is `{token}`, or carries an id and secret of a different
     registration. Nothing changes. Answer `200 {status: "code_required", code, started: {device, at},
     others: [{device, at}, ...], expires_at}`. The page shows the code, "This sign-up was started from Chrome
     on Windows on <local time>", the other sign-ups waiting for the address (device and time each, newest
     first, at most ten), and the warnings. It offers no button that could finish anything.
4. **The code.** The person types the code into the client that started the sign-up:
   `POST /v1/registrations/{id}/verify-code {registration_secret, code}` → `verified` (`verified_by = code`).
5. **Verified, inline.** The registering client shows the checkmark and enables Sign Up. Nothing is created or
   signed in automatically.
6. **Complete.** Sign Up calls `POST /v1/registrations/{id}/complete {registration_secret}`. Valid only for a
   registration with a recorded proof; in one transaction under the address lock Identity creates `users`,
   `teams` and `memberships` (no Country / Region; `password_chosen_at` set, because a person chose this
   password), records the address as verified, moves the registration to `confirmed`, erases the password hash
   and supersedes any other open attempt. Concurrent clicks create exactly one account.
7. **Session.** The tab or app signs in with the password it still holds in memory, through the existing Rails
   endpoints (Devise `POST /users/sign_in` on the web, `POST /api/client/v1/session` in the apps).

### Several sign-ups for one address

Each registration has its own secret, link and code; a code typed into a different registration is simply wrong
there. The link page for any of them lists the others by device and time, so a person with two devices can tell
them apart and a person who started none of them can see that somebody else did. The first registration that is
verified ends the rest: their links answer `410 link_replaced` and their clients see `expired`.

### Locks and concurrency

Every step that ends or supersedes registrations of an address (`register`, `verify`, `verify-code`, `complete`)
takes `pg_advisory_xact_lock(hashtext('identity-signup:' || email))` first and the row lock second, in that order,
so they cannot wait on each other in a cycle. Tests: two registrations of one address confirming their codes at
once (exactly one verified, the other 410), the link and the code for one registration at once, twelve
simultaneous wrong codes (exactly five counted), four simultaneous completes (one account).

## Why the link page sometimes asks for one button press

Only against an Identity service from before this rule (`GET /v1/config` answers `verification: "link"`). There,
posting the token verifies the registration whoever posts it, and some mail scanners open links and run their
JavaScript; so a browser without the `localStorage` marker gets one button, "Verify email", and nothing is
posted until it is pressed. Against the current service (`verification: "link_code"`) the same request verifies
nothing, so the page sends it at once and shows the code. The website can therefore be released before or after
Identity.

## Security properties

- Tokens are `secrets.token_urlsafe(32)` (256 bits). They are stored only as HMAC-SHA256 digests under the
  per-environment `TOKEN_HMAC_KEY`, and the digest is unique. They are single use (consumed by `verify`,
  exactly once) and expire after 24 hours.
- The code is the first 8 bytes of `HMAC-SHA256(TOKEN_HMAC_KEY, "signup-code-derive" || token)` reduced to 8
  digits. It is stored only as a second HMAC digest, changes with every resend, and is checked only for a caller
  that already presented the registration secret; an unknown or wrong secret answers 404 before any attempt is
  counted, so a stranger cannot use up a registration's tries.
- Clicking a link never signs anyone in, never creates an account, and never verifies a registration that this
  browser did not start. See "Threat model".
- Enumeration-safe. An address that already has an account gets the identical `202` response and a "you already
  have an account" notice email with no link and no code. Its status stays `pending`, and every code typed for it
  is refused exactly as a wrong code for a new address is: the same `invalid_code` answers with the same
  remaining attempts, then the same `too_many_attempts`
  (`test_an_address_with_an_account_is_indistinguishable_at_every_step`).
- Rate limits (per IP, shared across instances in Production):
  - `register_ip` 10/10 min and `register_email` 5/h;
  - `verify_ip` 30/10 min (the link and the code share it);
  - `resend_ip` 10/10 min plus the per-registration cooldown and cap;
  - `status_ip` 600/10 min.
- Development and Production isolation:
  - links point to the environment's own website (`WEB_ORIGIN`, which must be `https://billieweather.com` in
    Production; Identity refuses to start otherwise);
  - tokens exist only in that environment's database under its own HMAC key;
  - the website's Identity origin comes from `IdentitySignUp.public_url`, which uses https in Production.
- No password, secret, token, code or address is logged (tested). Identity responses send `Referrer-Policy:
  no-referrer` and `Cache-Control: no-store`, and so does the link page. The link page also sends `noindex`.
- Password rules are length only (8–128 characters) plus the breached-password check that Devise also applies.

## Endpoints (Identity)

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/v1/config` | | `verification: "link_code"`, `resend_interval` |
| POST | `/v1/registrations` | email, password, locale, [accepted_policy_version], [client] | 202 pending / 201 created (Development bypass) |
| POST | `/v1/registrations/verify` | token, [registration_id, registration_secret] | 201 `{status: verified, email}` only with the id and secret of the same registration; otherwise 200 `{status: code_required, code, email, started, others, expires_at}` and the registration's state does not change (for a link emailed before codes existed, the code's digest is stored on this first view); 404 `invalid_link`; 409 `link_used`; 410 `link_expired` / `link_replaced` |
| POST | `/v1/registrations/{id}/verify-code` | registration_secret, code | 200 `{status: verified, email}` (idempotent once verified; `completed` once the account exists); 422 `invalid_code` + `attempts_remaining`; 422 `invalid` (not 8 digits, not counted); 429 `too_many_attempts` (the registration is ended); 410 `registration_expired`; 404 `not_found` |
| POST | `/v1/registrations/{id}/status` | registration_secret | `pending` (+ `code_attempts_remaining`) / `verified` / `completed` / `expired` |
| POST | `/v1/registrations/{id}/complete` | registration_secret | 201 `{status: completed, email}`: creates the account; only for a registration this client verified; 409 `not_verified` / `already_completed` / `email_taken`; 410 `registration_expired` |
| POST | `/v1/registrations/{id}/resend` | registration_secret | 202 (new link and new code); 429 `resend_too_soon` / `resend_limit`; 409 `already_confirmed` once verified |
| POST | `/v1/registrations/{id}/cancel` | registration_secret | 204; ends a `pending` or `verified` registration alike |
| POST | `/v1/registrations/{id}/confirmation` | | 410 `verification_method_changed` (the 2026-11 typed-code endpoint, which created the account; retired) |

Schema: additive migrations `services/identity-api/identity_api/migrations/0006_registration_links.sql`
(`link_digest`, `confirmed_at`, unique partial index) and `0007_registration_verify_complete_split.sql`
(`verified_at`, widened `status` check constraint to add `verified`). `confirmed`/`confirmed_at` keep
their original meaning ("the account was created"); only the step that sets them moved from `verify()`
to `complete()`. `0009_registration_client_proof.sql` adds `verified_by` (`link` / `code`; NULL = verified under the
old rule, treated as pending) and `client_label`; `code_digest` and `code_attempts` from 0001 are used again.
Production needs its own approved Identity `release-migrate` for each.

## Migration and compatibility

Everything is additive, and each piece can be released on its own. Recommended order: Identity migration 0009,
the Rails website, the Identity service, then the apps.

| Combination | Behaviour |
| --- | --- |
| New website, old Identity (`verification: "link"`) | Exactly the old flow: no code field, button for browsers without the marker. The extra `registration_id` / `registration_secret` fields are ignored by the old service. Still vulnerable until Identity is released. |
| Old website (cached scripts), new Identity | The old sign-up script requires `verification === "link"` and shows "temporarily unavailable" until the page is reloaded. Fails closed. |
| New Identity, new website, old installed app | The app can start a sign-up and its email arrives, but the app has no code field and the system browser is never "the browser that started it", so the registration cannot be verified. The link page says so ("No place to enter a code in the app? Update BillieWeather, or create your account on this website."). Google sign-up in the old app is unaffected. Fails closed. |
| New app, old Identity | The app shows no code field (config and the start answer say `link`) and works as before. |

Registrations in flight when the Identity service is released (they live at most 24 hours):

- **Pending, email already sent (no code in it).** The link still works: in the starting browser it verifies; anywhere
  else it shows a code, and that first view stores the code's digest in place of the old placeholder that nothing
  matched. A resend sends a new email with a code.
- **Verified by a link click under the old rule, not yet completed.** `verified_by` is NULL, and nothing says who
  clicked. Such a row is treated as pending everywhere: `complete` answers `not_verified`, `status` answers
  `pending`, and the registering client can finish with a new proof (the old link opened again, or a resend).
  There is deliberately no backfill: marking these rows as proven would keep the vulnerability open for exactly
  the registrations an attacker may have prepared before the release.
- **Completed accounts** are not touched. An account created through the old flaw before the release cannot be
  told apart from a genuine one by this service; the address owner can take it back with "Forgot your password?",
  which goes to the mailbox, and a reset signs every other session out.

Rollback: release the previous Identity service. Rows verified in the meantime keep `verified_by`, which the old
code ignores; the columns stay.

## Where it is shown

- **Production website:** shown only on the official site with approved, published policies
  (`IdentitySignUp.available?`). The Devise form never creates an ordinary account there; addressed team
  invitations keep the Devise flow.
- **Development website:** shown by default. `BILLIE_WEB_SIGN_UP=devise` brings back the plain form.
  Development Identity may skip verification (`EMAIL_VERIFICATION_REQUIRED=false`); it then answers 201 and
  the page signs in at once.
- **Apps (macOS, Windows, iOS, Android — every Universal Client target):** the same flow from
  `Register.tsx`/`registration.ts`. The link opens in the system browser, which did not start the sign-up, so
  the app is verified by the code: from the email directly, or from the page the link opens.
- **Region:** optional everywhere. A new account starts with none, and every feature, receipt upload included,
  works without it. It can be set or cleared later in Settings → Account on the website.
