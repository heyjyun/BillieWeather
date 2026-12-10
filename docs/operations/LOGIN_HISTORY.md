# Login History and access audit

Owner requirement (2026-12-01): record every sign-in independently, show it to administrators, and keep sign-in
records and IP addresses for **five years**. Privacy Policy v1.1 §1.7, §8 and §10 describe this to users.

## Data

| Table | Holds | Never holds |
| --- | --- | --- |
| `login_events` | event UUID, user id, email (for failures: the address entered), time (UTC), IP (inet, IPv4/IPv6), method, success/failure + short reason, device type, OS, browser, client platform, `user_sessions.id`, request id, source (`live`/`recovered`) + evidence note | passwords, codes, Google assertions, session secrets or their digests, cookies, the raw User-Agent |
| `login_history_access_events` | who viewed or exported the page, when, from which IP, with which filters, how many rows | |

`request_id` is unique, so a retried write cannot duplicate an event, and a later sign-in never touches an earlier
row. `user_session_id` is not unique: re-authenticating the same person keeps the browser's session
(`BillieReplacePreviousSession`), and each such sign-in is its own event, as in Devise's counter. Recovery skips any
session row that already has an event. Rows go with the account (`ON DELETE CASCADE`).

## Recording (`app/services/login_events/recorder.rb`)

| Path | Hook |
| --- | --- |
| Website success, every method (password, Google, One Tap, remember-me, password reset, demo, Demo Data Studio) | `LoginEvents::Trackable` wraps `User#update_tracked_fields!`, the call Devise's trackable hook makes once per sign-in, so the history and `sign_in_count` count the same events |
| Website wrong password / locked / unknown address | Warden `before_failure`, only for `POST /users/sign_in` |
| App password, app Google (success and failure) | `ClientApi::V1::SessionsController` |
| Confirming an irreversible action (docs/architecture/account-reauthentication.md) | `RecentAuthentication.audit` (`password_reauth`, success and failure) and `GoogleReauthentication` (`google_reauth`, success and `identity_mismatch`) |

Confirmations are history rows but not sign-ins: they open no session and Devise does not count them, so
`LoginEvent.successful`, the Latest and View More pages and the per-account summary leave them out
(`LoginEvent.sign_ins`). Search and export show them.

A failed history write is logged (class name only) and never blocks a sign-in. Identity API never signs anyone in
(it hands Rails a single-use assertion), so it needs no hook.

**Client IP**: `request.remote_ip`. In Production the Cloudflare Worker sends the verified client address in
`x-billie-client-ip`, and `BillieOriginGuard` makes that `REMOTE_ADDR` and drops every client-supplied forwarding
header (only requests carrying the origin secret are served). Without the guard, Rails' default trusted-proxy rules apply.
A link-local address (169.254.0.0/16, fe80::/10) is the hosting front end, not a client, and is stored as no IP.

**Platform**: requests to `/api/client/...` are the app; everything else is `web`. Device/OS/browser come from
`LoginEvents::UserAgent` (coarse labels only). Some app requests reach the server with no User-Agent (the 06:09Z
2026-12-01 desktop sign-in did), so the app also sends `X-Billie-Client-Platform` (`macos`, `windows`, `linux`, `ios`,
`android` or `unknown`, from its web view: `clientPlatform()` in `clients/universal/src/services/account.ts`).
Only those values are accepted, only on app paths (the website ignores the header), and an operating system named in
the User-Agent wins. Like the User-Agent it is self-reported: a coarse label for the history, never an access
decision. The Stable app sends it once it is rebuilt from a commit that includes the header; until then its sign-ins
still fall back to the User-Agent and can show `unknown`.

## Administrator pages

Access: an ordinary signed-in session of an account whose `finance_owner_uid` is listed in `BILLIE_ADMIN_OWNER_IDS`
(owner policy 2026-12-01, final: no two-factor or other extra step; the same `User#developer?` gate as Support Admin,
Demo Data Studio, Avo and Sidekiq). Signed-out visitors are sent to sign in; every other account gets 404.
Production lists admin@billieweather.com (user 9) by its `finance_owner_uid`. Every page answers `no-store`, and every
view and export writes a `login_history_access_events` row.

| Page | Path | Reads |
| --- | --- | --- |
| **Latest sign-ins** (default) | `/supportadmin/login-history` | one row per account: its newest successful sign-in (Chicago date and time, UTC, platform), newest first, 50 accounts per page with server-side pagination and no cap on accounts. Exactly two `login_events` queries: `COUNT(DISTINCT user_id)` and one page of `DISTINCT ON (user_id)` rows. Audited as `view` with `{"view": "latest", "page": "<n>"}` |
| **View More** | `/supportadmin/login-history/users/:user_id/recent` | exactly the account's five most recent successful sign-ins, the latest included: Chicago and UTC time, IP address, platform, User-Agent details. One query (`LIMIT 5`). Audited as `view` with `{"view": "recent", "user": "<id>"}` |
| **Search and export** (explicitly requested) | `/supportadmin/login-history/search` | every recorded attempt, newest first: Chicago time by default (DST from the tz database) with a UTC switch, filters (user email or id, date range in the chosen zone, IP or CIDR, platform, status, source), 50 per page, the per-account summary (Devise's cumulative website counter next to the events on record), and the CSV link. Audited as `view` with its filters plus `"view": "search"` |
| CSV export | `/supportadmin/login-history/export` | the Search filters, formula cells neutralized. Audited as `export` |

**View More** is a native `<details>` toggle. The billie layout has no Turbo, so `public/billie-login-history.js`
requests the fragment the first time a row is opened and only then. It shows it in the row below, and **Show Less**
hides it again. Reopening reuses what was loaded. `test/system/admin_login_history_lazy_test.rb` measures this in a
real browser: no View More request on page load, one request and one `LIMIT 5` query on opening, none on reopening.
Before 2026-12-01 ~22Z the page used a lazy Turbo frame, which never loaded in this layout. The access table's CHECK
allows only `view`/`export`, so the page kind goes in `filters`. The five-row limit applies only to the display:
nothing is deleted because it is not shown, and retention below still decides deletion. The User-Agent column holds
the coarse labels recorded at sign-in (device type, operating system, browser). Privacy Policy v1.1 §1.7 promises that
the raw User-Agent string is never stored, so it is neither stored nor shown.

## Retention (`app/services/login_events/retention.rb`, run by `PrivacyRetention` / `rake billie:privacy:cleanup`)

| Setting | Default | Effect |
| --- | --- | --- |
| `BILLIE_LOGIN_HISTORY_RETENTION_YEARS` (1..10) | 5 | deletes login events and access-audit rows older than this |
| `BILLIE_LOGIN_IP_RETENTION_YEARS` (1..10, never above the history period) | 5 | clears IPs in login events and `users.current/last_sign_in_ip` older than this; the time stays |

The former 30-day clearing of `users.current/last_sign_in_ip` was removed. In Production `billie:privacy:cleanup`
runs daily as the Cloud Run job `billie-prod-privacy-retention`, started by Cloud Scheduler
(docs/operations/SCHEDULED_JOBS.md). With the five-year period the first sign-in record expires in December 2031.
The same task also removes per-request AI metadata after 90 days. It never deletes accounts, sessions, transactions
or other financial records. Sign-in retention runs first and independently, so a problem in the AI step cannot hold
back the five-year rule.

Encryption: TLS for every connection (HSTS on the website, `verify-full` to Neon); Neon encrypts data at rest (AES-256).

## Recovering earlier sign-ins (`app/services/login_events/recovery.rb`)

Sources examined on 2026-12-01 (read-only):

| Source | Result |
| --- | --- |
| Production `user_sessions` | one row per sign-in (who, website/app, exact time); ended rows kept 90 days. Complete for every current account. |
| Production `users` (Devise trackable) | counter plus time/IP of the last two website sign-ins; used to cross-check |
| Cloud Logging, `billie-prod-rails` stdout | `Started … for <client IP>`, `Processing by`, `Completed` per request id; 30-day bucket. The submitted address is filtered, so a line alone names no account |
| Cloud Logging, Cloud Run request log | User-Agent per request |
| Identity API logs and tables | no sign-ins (registration and Google flows only; `identity.oauth_flows` was empty) |
| Render | legacy host before Cloud Run. Every current account was created on 2026-12-01 and all its sign-ins are in Cloud Run logs; accounts Render served were removed in the 2026-11-28 reset, and deleted accounts' sign-ins are not restored |
| Cloudflare | the edge Worker (`ops/cloudflare/wrangler.toml`) enables no Workers Logs/observability and writes no logs, and the repository configures no Logpush job, so there is no per-request record to recover (the Cloudflare dashboard itself was not inspected) |

Procedure (Production data operation; owner instruction required):

```sh
bin/rails billie:login_history:windows OUT=$SCRATCH/windows.json          # times only
python3 ops/login-history/export_cloud_logging.py --windows $SCRATCH/windows.json --since <30 days ago, UTC> --out $SCRATCH/evidence.json
bin/rails billie:login_history:recover EVIDENCE=$SCRATCH/evidence.json    # dry run: counts only
bin/rails billie:login_history:recover EVIDENCE=$SCRATCH/evidence.json APPLY=1
rm -P $SCRATCH/evidence.json $SCRATCH/windows.json
```

Run the rake tasks with the Production owner URL in the process environment only (see AUTHORIZED_OPERATIONS.md).
A session row is joined to a log request only when exactly one sign-in request was in flight at that instant; other
rows keep their time and leave IP/device empty. Historical failed attempts cannot be attributed and are counted, not
imported. Re-running adds nothing.

### Production recovery run, 2026-12-01 (release a5a264e, after Rails 00013-pll went live)

`recover_prod.py a5a264e… --since 2026-11-01T00:00:00Z --apply`, run once. Evidence: 18 session rows, 1902 log entries,
203 requests. Result: **18 events imported** (`source = recovered`, all successful sign-ins), covering
2026-12-01 06:09:36Z to 19:16:37Z. All 18 matched exactly one sign-in request (0 ambiguous, 0 Devise-only). For every
account, recovered website events equal Devise's `sign_in_count`, so no current account has unavailable history.
One app sign-in (06:09Z) had been logged with the hosting front end's link-local address (it bypassed the edge
Worker); that IP was cleared (17 of 18 events carry an IP), and the recorder now never stores link-local addresses.
30 failed attempts in the logs cannot be attributed to an account (the address is filtered) and were not imported.
Sign-ins of deleted accounts are not restored.
