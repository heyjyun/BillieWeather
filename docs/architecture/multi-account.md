# Multi-Account 1.0: several signed-in people on one device

Status: implemented on `main` (Development only). Owner mission brief 2026-12-06, session `claude-f37a7472`.

Multi-account means several **BillieWeather users** (separate `users` rows, separate passwords or Google
identities, separate financial data) signed in on the same browser or Mac app at once, with a switcher like
Google's. It is not about financial accounts, ledgers (`Finance::Book`), Bullet Train teams or Demo Studio
workspaces. Nothing here combines or shares data between users.

## 1. What already existed (audit, 2026-12-06)

| Piece | Where | Relevance |
| --- | --- | --- |
| Every sign-in is one server-side `UserSession` row (`kind` web/app), digest-only, 30-day lifetime, 14-day idle, password fingerprint checked on every request | `app/models/user_session.rb` | Each remembered account is simply one more independent `UserSession`. No new table, no new identity system |
| Web cookie holds `[user.to_key, salt, web_secret]` | `User.serialize_into_session`, `config/initializers/user_sessions.rb` | The active account is still exactly this entry |
| Apps send `Authorization: Bearer bwa_…` (one `UserSession kind=app` per token) | `ClientApi::SessionToken`, `ClientApi::V1::BaseController` | The server is already stateless per request; multi-account on the Mac app is client-side storage of several tokens |
| Identity API (`services/identity-api`) | registration + Google flows only | Unchanged. Sign-in, sessions and revocation live in Rails |
| 2FA | removed by owner spec 2026-12-02 (`two_factor_authentication_enabled? = false`) | Nothing to preserve; every added account goes through the normal sign-in (password or Google) and the usual lockout |
| Public registration | closed (`BILLIE_PUBLIC_REGISTRATION=closed`, Identity `REGISTRATION_ENABLED=false`) | "Add another account" only signs in. It never links to sign-up while registration is closed |
| Finance data | scoped by `user_id` (`Finance::Book belongs_to :user`, …) | Switching the authenticated user switches all data. Teams are a locale fallback only |
| Jobs | all take explicit ids (`book_id`, `user_id`, …); none read `Current.*` or the session | A switch cannot re-own a running job (§7) |
| ActionCable | connection identified by Warden user; **no channels exist** | Nothing streams account data; reconnect on full page load is enough |
| Mac app local ledgers | already partitioned per owner (`billie.databases:<ownerKey>`, `settings.owner_account_id`, guarded writes); `Gate` remounts `FinanceProvider`/`ModulesProvider` keyed by owner | A switch is a remount with a different token; another account's SQLite file is never opened |

## 2. Web (Rails) design

### 2.1 Storage

* **Active account**: unchanged Warden session entry in the `_billieweather_session` cookie.
* **Device account list**: a separate cookie (`__Host-billie_accounts` on HTTPS, so a sibling subdomain cannot plant
  one; `_billie_accounts` on plain-HTTP Development), **encrypted** (`cookies.encrypted`, AES-256-GCM with
  `secret_key_base`), `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, `path=/`. Value:
  `{"v":1,"n":"<nonce>","a":[{"u":<user_id>,"s":"<web secret>","r":<remembered>},…]}` in most-recently-used order.
  Each `s` is the secret of that account's own `UserSession kind=web` row; only its digest is on the server. No
  passwords, emails or names. ≈ 80 bytes per entry, max 10 (`DeviceAccounts.limit`, env `BILLIE_MULTI_ACCOUNT_LIMIT`,
  clamped 1..10).
* **Lifetime follows "Remember me"** (security review 2026-12-06): `r` is true when that sign-in ticked Remember me
  (or came back through the remember-me cookie). The list is a browser-session cookie unless it holds a remembered
  entry (then 30 days). A second browser-session cookie `_billie_accounts_live` holds the list's nonce; when it is
  missing (the browser was closed, or the list came from another browser) every entry without `r` is revoked on the
  server and dropped. So closing the browser on a shared computer signs out everyone who did not choose Remember me,
  exactly like the single-account session did before.
* Nothing goes into `localStorage`/`sessionStorage`; the browser JS never sees a secret.

`DeviceAccounts` (`app/models/device_accounts.rb`) reads/writes that cookie and validates entries:
an entry is **usable** only when `UserSession.active_for(secret, kind: "web", user:)` returns a row and the user
is `active_for_authentication?` and not a platform agent. Otherwise it is shown as **signed out** (expired,
revoked, password changed, locked) and needs a fresh sign-in. Entries whose user no longer exists are dropped.

### 2.2 Lifecycle

| Action | Route | What happens |
| --- | --- | --- |
| Any sign-in (password, Google, One Tap) | Warden `after_set_user event: :authentication` | The new session's secret is added to the list (front). Same user already listed → the older secret is revoked (`replaced`) and the entry replaced: **no duplicates**. Over the limit → the least-recently-used non-active entry is revoked and dropped |
| Switch | `POST /users/accounts/switch` (`user_id`) | Target must be a usable entry **from the cookie** (a forged id without its secret finds nothing → 404/redirect). Then `reset_session` (new session id, **new CSRF token**, clears per-account session keys: manual workspace, tax year, demo context, …), write the target's Warden entry with its existing secret (no new session is issued), delete the remember-me cookie, record a `LoginEvent` (`account_switch`), full-page redirect. The previous account's session stays valid |
| Add another account | `POST /users/accounts/add` | Seeds the list with the current account, then `reset_session` and delete remember-me **without revoking** anything, set `session[:billie_adding_account]`, redirect to the normal sign-in page (with a Cancel back to the previous account). Normal sign-in rules (CSRF, lockout, closed registration, Google checks) apply unchanged. Refused when the list is full |
| Sign out of current account | existing `DELETE /users/sign_out` | Devise sign-out as before (revokes the session, `before_logout`); the entry is removed from the list. The sign-in page then shows the remaining accounts to choose from. Nobody is signed in automatically |
| Sign out of all accounts | `DELETE /users/accounts` | Revokes **this device's** session of every listed account (not other devices), deletes the list cookie, then the normal sign-out |
| Remove an account from this device | `DELETE /users/accounts/:user_id` | Revokes that account's device session and drops the entry. The current account → same as sign out of current. Never deletes the BillieWeather account or any data |
| Manage accounts | `GET /users/accounts` | Lists device accounts with status; re-authenticate (sign-in with email pre-filled), remove, sign out one, sign out all |
| Choose an account | the sign-in page when nobody is active | Lists listed accounts; usable ones switch in one click, signed-out ones pre-fill the email |

### 2.3 Tabs, late responses, live updates

* Switching rotates the CSRF token (`reset_session`). A form or `fetch` from a tab that still shows the previous
  account fails CSRF (`InvalidAuthenticityToken`) and never runs as the new account.
* Every signed-in page carries `<meta name="billie-account" content="<opaque per-session tag>">`. `public/billie.js`
  broadcasts on a `BroadcastChannel("billie-account")` (fallback: `storage` event) after a switch/sign-out; other
  tabs whose tag differs reload. JSON fetches from `public/billie*.js` send `X-Billie-Account`; the server answers
  `409 {"error":"account_changed"}` when it does not match (defence in depth on top of CSRF).
* The switch is a full navigation (`data-turbo=false`), so every in-flight request of the old page is abandoned
  with the page, and the ActionCable connection reconnects as the new user. There are no channels to rebind.
* Responses are `Cache-Control: no-store` on switch/manage endpoints; finance pages already are.
* A slow request that started before a switch must not write the previous session back (cookie store): every
  controller skips writing an unchanged session (`MultiAccountGuard#keep_concurrent_account_switch`, comparing with
  the pending CSRF token merged in, since Rails commits that after the controller). Code that writes to the session on
  plain reads defeats this and must not be added.
* Unsaved form drafts in `sessionStorage` are keyed by the account tag; drafts of another session are deleted when a
  page of a different session loads.

### 2.4 Admin

Admin is `User#developer?` evaluated on every request for whoever is active. Switching to an admin requires that
admin's own valid session; switching away drops admin immediately. `/supportadmin` still 404s for others.

## 3. Mac app (clients/universal + src-tauri) design

* Keychain service = bundle id as today (`com.billieweather.client` Stable, `….dev` Dev builds). Entry `session`
  keeps the **active** token (backward compatible: existing installs keep their sign-in). New entry `accounts`
  holds a JSON array `[{"key":"id:<ownerId>","token":"bwa_…"}]` (≤10, each token ≤4096) for every signed-in account
  including the active one. Tauri commands: `session_accounts_load`, `session_accounts_save`, `session_accounts_clear`.
  Browser preview (Vite :1420, Development only): `sessionStorage` as today.
* Non-secret display data in `localStorage["billie.accounts.v1"]`: key, email, nickname, last used, status.
* `useAccount` gains `accounts`, `switchAccount(key)`, `beginAddAccount()/cancelAddAccount()`,
  `removeAccount(key)`, `signOutAll()`. Signing in no longer revokes a *different* account's token; signing in
  as an account already listed revokes its older token (no duplicates).
* Switch: validate the target with `GET /api/client/v1/account`; 401 → mark signed out, drop its token, stay on the
  current account. Success → `saveToken` (epoch++, `SESSION_EVENT`) and `adopt` → `Gate` remounts the data tree keyed
  by the new owner, which drops all in-memory state and in-flight results of the previous tree. Components must use
  `getToken()` (owner-checked), never `loadToken()` directly.
* Restart: the active token is validated as today; others are validated when the account menu opens.
* Sign out all: revoke every token (`revokeToken`, digest fallback offline), clear both keychain entries.
* Stable and Dev never share entries (different services). Tests only ever touch `.dev` entries.

## 4. UI (both platforms)

Collapsed by default: avatar initial, display name, optional subtitle (email), small chevron, in the existing
sidebar bottom area. No extra avatars, icons or nav items. The Settings link stays where it is. Expanded menu:
"Switch account" (current with a check mark, others with avatar/name, "Signed out" when needed) and "Account
actions" (Add another account, Manage accounts, Sign out of current account, Sign out of all accounts). Keyboard:
Enter/Space/ArrowDown open, arrows move, Escape closes and returns focus, outside click closes; opens upward when
there is no room below; closes after a successful switch. Existing `bw-` tokens and menu styles only.

## 5. Security properties and tests

See `test/integration/multi_account_web_test.rb`, `test/integration/multi_account_security_test.rb`,
`clients/universal/test/multiAccount*.test.ts(x)` and `src-tauri/src/session.rs` tests. Covered: forged user ids,
switch to revoked/expired/password-changed/locked sessions, admin switching, duplicate prevention, limit, sign out
one vs all (other devices untouched), stale-tab CSRF, `X-Billie-Account` mismatch, per-account session keys cleared,
remember-me cookie not reviving another account, closed registration on the add-account page, single-account
regression.

## 6. Limits

* Remember-me ("keep me signed in") belongs to one account per browser; switching/adding deletes the remember-me
  cookie. After a browser restart the sign-in page shows the remembered accounts (one click each, plus "Sign out of
  all accounts"); accounts signed in without Remember me are gone.
* Accepted residual risk: on plain HTTP (Development only) the list cookie has no `__Host-` prefix.
* "Sign out other sessions" or a password change on another device makes that account show as signed out here,
  as intended.
* Cross-account aggregation and sharing are out of scope.
