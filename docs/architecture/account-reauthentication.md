# Recent reauthentication for irreversible actions

Fable campaign WS04, 2026-12-10. Code: `app/services/recent_authentication.rb`,
`app/controllers/concerns/google_reauthentication.rb`, `app/services/account_deletion.rb`.
Tests: `test/integration/sensitive_action_reauthentication_test.rb`.

## Rule

A live session (or app token) plus the typed email address does not authorize an irreversible action. The person
proves again, at that moment, that they hold one of the account's sign-in methods.

| Action | Endpoint | Purpose |
| --- | --- | --- |
| Delete my account | `DELETE /users` | `account_deletion` |
| Delete my financial data (website) | `DELETE /app/financial_data` | `financial_data_deletion` |
| Delete the cloud database (apps) | `DELETE /api/client/v1/finance?confirm=delete` | `financial_data_deletion` |

Accepted proofs:

- **Password**: the current password, sent with the request. Accepted for every account when it is correct. A
  password generated for a Google account was never shown to anyone, so accepting a correct one weakens nothing.
  A wrong one counts toward the Devise lockout (20 attempts), as on the sign-in page.
- **Google**, only for an account with a `google_uid`:
  - website: a confirmation recorded on this browser's `user_sessions` row (`reauth_purpose`,
    `reauth_verified_at`), valid 10 minutes, for one purpose, used once (one conditional `UPDATE`);
  - apps: a single-use identity assertion (`ClientApi::GoogleAssertion`) for the same user id and `google_uid`,
    sent as `google_assertion`. This assertion uses the `billieweather-reauth` audience and an explicit
    action purpose. The app sign-in flow continues to use `billieweather-client-session`.

An account with both a known password and Google may use either: both already sign in to the whole account, so
neither is the weaker one. Explore Demo accounts (synthetic data, no sign-in method) are exempt.

## Password provenance: `users.password_chosen_at`

`timestamp(6) without time zone`, UTC, nullable. Non-NULL: a person chose or typed this password. NULL: not known.

- Set by: the reset form and change-password forms (`User#reset_password`, `#update_with_password`), the invitation
  sign-up form, and any correct password check (`User#valid_password?`: website and app sign-in, confirmations).
- Cleared by: any other change of `encrypted_password` made through the model (a generated password).
- **No backfill.** Nothing reliable says how an older row got its password. NULL only decides what the form
  offers; the server never accepts less than a real proof:

| `password_chosen_at` | `google_uid` | Form offers | Server accepts |
| --- | --- | --- | --- |
| set | none | password | password |
| set | set | password or Google | password or Google |
| NULL | set | Google (password field too when Google is not configured) | Google or password |
| NULL | none | password | password |

Identity API contract (it writes `users` with SQL, so no Rails callback runs): set `password_chosen_at = now() at
time zone 'utc'` in the same statement that stores a password the person typed (registration with a chosen
password, password reset); write NULL when it stores a generated password.

## Website Google confirmation

The Settings dialog posts to the ordinary Google start, `POST /users/auth/google_oauth2?reauth=<purpose>`
(CSRF-protected). OmniAuth returns the request parameters with the verified identity (`omniauth.params`).
`GoogleSignInCompletion#complete_google_sign_in` hands over to `GoogleReauthentication` when someone is signed in
and the purpose is known. It runs `GoogleSignIn` with sign-up off, requires the result to be the signed-in account
and the verified `sub` to equal its `google_uid`, then records the confirmation. It never signs in, switches,
creates or links an account. Any other outcome records nothing and returns to Settings with a message.

Contract for the Google sign-in owner (WS01): keep that one-line hand-over at the top of
`complete_google_sign_in`, keep `auth["uid"]` the verified `sub`, and keep `GoogleSignIn#call` returning only the
account whose `google_uid` equals it (or raising). For the apps, Rails verifies the dedicated confirmation with `ClientApi::GoogleAssertion.verify_reauthentication!`
before consuming the assertion. Identity advertises `google_reauthentication` in `GET /v1/config` when its
provider and signer are ready. A bound native flow can request `reauth_purpose: financial_data_deletion` at
creation. Identity stores it for the lifetime of that flow. Only a previously linked Google identity can
complete it, and the signed response carries the stored purpose. Existing sign-in flows retain their request
and response fields. Rails advertises `google_reauthentication.purposes` in the authenticated account
summary for a linked account when its verifier is configured. The Data page offers the native confirmation
when both services advertise the purpose and Identity advertises that device's callback delivery. After the
person types the usual confirmation phrase, the app opens Google in the system browser. The return only
prepares the proof. The final Delete permanently action obtains and immediately sends the single-use
assertion. If the person cancels, the app stops the callback and asks Identity to cancel the flow.
Password confirmation and the link to the website's Privacy & data settings remain available.

Account deletion checks team, integration and platform-agent blockers before it uses the confirmation.
A refused password attempt still updates the sign-in attempt counter.

## Limits

- Google is asked with `prompt=select_account`. It proves the browser holds a Google session for the linked
  identity, not that the Google password was typed again (Google offers no reliable `max_age`/`auth_time`).
  This stops a copied cookie or token; it does not stop someone at an unlocked computer signed in to Google.
- The app preview in a plain browser uses the website fallback. Older service versions that lack either capability also use that fallback.
- Apps built before this change send no proof and are refused (403) until rebuilt.

## Alternatives rejected

- Backfill `password_chosen_at` from `created_at` for rows without Google: a guess; and it would not have fixed
  rows that have Google and a real password.
- A provenance enum: same information as the timestamp, without the time.
- An emailed deletion link: proves the mailbox, not presence; depends on mail delivery (suspended at times).
- Confirmation kept in the cookie session: the cookie store can be replayed, so single use could not be enforced.
- "Signed in during the last N minutes" as proof: not bound to a purpose; a cookie copied right after sign-in
  would qualify.
