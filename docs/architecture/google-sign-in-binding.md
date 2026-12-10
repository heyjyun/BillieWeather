# Google sign-in in the apps: binding a flow to the device that started it

Status: implemented on `main` (campaign workstream WS01, nightly review finding F1). Not yet released.
Owner instructions for rollout: [docs/infrastructure/GOOGLE_SIGN_IN.md](../infrastructure/GOOGLE_SIGN_IN.md).

## The defect this replaces

Until this change the identity service finished a Google flow by itself. The app sent a code challenge to
`POST /v1/google/flows`, opened the returned `accounts.google.com` URL in the system browser, and polled
`/status` with its verifier. Google redirected the browser to `{PUBLIC_URL}/v1/google/callback`, where the
service exchanged the code with a PKCE verifier **it** held, and then gave the result to whoever polled.

Nothing tied the browser that consented to the client that polled. An attacker could start a flow, send the
genuine Google URL to a victim, wait for the consent, and then:

1. call `/assertion` and exchange it at Rails `POST /api/client/v1/session/google` for a session on the victim's
   account (variant 1), or
2. call `/complete` and create an account under the victim's verified Gmail address with the attacker's
   password (variant 2).

This is device-code phishing without a device code. Both variants were reproduced at `8948051d`
(`services/identity-api/tests/test_google_binding.py`, first version, 2 failures).

## Design

One rule: **the authorization code is delivered to the device whose browser completed the consent, and it is
worth nothing without the PKCE verifier held by the client that started the flow.** The identity service is still
the OAuth client (it holds the Google client secret; the redirect URI is unchanged), but it can no longer redeem a
code on its own.

```
client (holds verifier V)            identity service                 Google              browser on the SAME device
  |-- POST /flows {S256(V), delivery} -->|                              |                          |
  |<-- flow_id, state, authorization_url |                              |                          |
  |-- open authorization_url --------------------------------------------------------------------->|
  |                                      |                              |<-- consent --------------|
  |                                      |<-- GET /callback?state&code (browser redirect) ---------|
  |                                      |-- hands the code back to this device (see table) ------>|
  |<-- code arrives at the client (loopback / app link / web page) ---------------------------------|
  |-- POST /flows/{id}/code {V, state, code} -->|                       |
  |                                      |-- token exchange (code, V, client secret) -->|
  |<-- status: outcome, email -----------|
```

- **PKCE is held by the client.** Google receives the client's own S256 challenge. Google's token endpoint accepts
  the code only with the matching verifier, so the service cannot exchange a code until the client presents both.
  The service stores no provider verifier for bound flows.
- **The callback never exchanges.** `GET /v1/google/callback` looks the flow up by `state` and forwards the browser,
  with the code, to the place the starting client registered (`delivery`). It learns nothing about the identity.
- **`POST /flows/{id}/code` is the binding check.** It requires the verifier, the `state` and the code, marks the
  flow redeemed (single use, row lock) and only then talks to Google. A flow becomes `verified` only here, so
  `/status` has no outcome and no email to reveal before it.
- **Nonce and state are unchanged in purpose.** The service generates both; only keyed digests of `state` are
  stored. The nonce is checked in the ID token. The client also compares the returned `state` with the one it got
  from `start` and silently drops anything else.

### Delivery per platform

| Platform | `delivery` | How the code returns | Standard | Residual risk |
| --- | --- | --- | --- | --- |
| macOS, Windows, Linux (Tauri) | `loopback` | callback answers `302 http://127.0.0.1:<port>/google/callback?state&code`; the shell listens there (`src-tauri/src/google_loopback.rs`) | RFC 8252 §7.3 | another program on the same computer could read the code, but not the verifier |
| iOS, Android (Tauri) | `app` | callback shows a page whose button opens `billieweather://google/callback?state&code` (`tauri-plugin-deep-link`) | RFC 8252 §7.1 | another app that registers the scheme can intercept the code (useless without the verifier; it can deny service). See "Claimed HTTPS links" |
| Browser (the web client, `npm run dev` preview) | `browser` | the tab POSTs to `/flows/{id}/begin`, which sets an HttpOnly cookie and redirects to Google; the callback requires that cookie and answers `302 <return_to>#google-callback?state&code` | OAuth 2.0 for browser-based apps (code + PKCE), plus a same-browser cookie | script injection on the web origin (as for any SPA) |

Why a relay through the service instead of a Google "Desktop app" client with a direct loopback redirect URI:

- The existing "Web application" client and its registered redirect URI keep working, so **no Google Cloud change
  is needed** and Development and Production are closed by a deploy, not by a console change.
- No Google client secret ships inside the apps (Google's desktop clients have a secret that the app must embed).
- One server contract for every platform; only the last hop differs.
- The security property is the same as a direct loopback redirect: the code reaches `127.0.0.1` of the machine the
  browser runs on. The service sees the code in transit, but it is the OAuth client and receives it at the token
  exchange anyway, and it cannot use it without the verifier.

A direct Desktop client remains possible later without changing the contract (the client would send its own
redirect URI); it is not required and not recommended.

### The loopback listener (desktop)

`google_loopback_start` binds `127.0.0.1:0` (IPv4 loopback only, system-chosen port, one flow at a time).
`google_loopback_wait(port, state)` answers only `GET /google/callback` with `Host: 127.0.0.1:<port>` and exactly
this flow's `state` (constant-time compare); every other request gets 404 and the wait continues, so a web page or
another program cannot end or feed the flow. The browser's connection stays open while the web view redeems the
code; `google_loopback_finish` then answers `302` to the service's result page (`page_url`), which names the
account. Each connection must deliver its request head within 3 seconds in total, so a local program
trickling bytes cannot hold the single-threaded listener. The listener closes after one return, on cancel, when a newer flow starts, or after 11 minutes.

### The web client

`return_to` must be an address on an origin this service already trusts for CORS (`CORS_ALLOWED_ORIGINS` plus the
website origin; https, or `http://localhost:<port>` outside production; never a `tauri` origin). The code travels
in the URL fragment, which browsers do not send to servers or in `Referer`. The verifier is kept in the tab's
`sessionStorage` for the round trip and removed on return.

The cookie (`__Host-bwg_<flow>` on https; HttpOnly, SameSite=Lax, 10 minutes) covers the case the client-side
`state` check cannot: without it, anyone who learns a Google URL could make *some* browser carry a code to the web
client. With it, the callback hands a code only to the browser that began the flow; any other browser gets a page
saying the sign-in was not started there, and the code is discarded. `begin` is a POST so that link previews and
images cannot begin a flow and so the read-only standby treats it as the write it is. `begin` also requires the request's `Origin` to
be the origin of the flow's `return_to`, so another site cannot auto-submit the form for a flow it started and plant
the cookie in a victim's browser (otherwise the 400 "expired" page; independent review M1).

### Result page

For `loopback` and `app`, `start` returns `page_url` (`/v1/google/flows/{id}/page?token=<HMAC of the flow id>`). It
shows the flow's state; once the flow is verified it names the BillieWeather account ("BillieWeather account:
a@example.org"). Before the binding check it names nothing. The legacy callback page also names the account.

### Assertion and Rails

Unchanged shape: a 60-second, single-use Ed25519 JWT (`identity_api/assertions.py`), exchanged once at Rails. Two
additions:

- claim `binding` = `loopback` / `app` / `browser` / `legacy` (how the flow was bound). Rails accepts its absence
  (older identity builds) and refuses unknown values.
- Rails now pins `iss` to this environment's identity origin (`ClientApi::GoogleAssertion.expected_issuers`:
  `IdentitySignUp.public_url`, or `BILLIE_IDENTITY_ASSERTION_ISSUERS`). Before, any non-empty issuer passed.

Replay protection: one assertion per flow (the flow becomes `completed`), `jti` remembered by Rails for 5 minutes
(longer than any assertion lives), `aud`, `env` and `exp`/`iat` checked as before.

## Server contract (`services/identity-api`)

| Endpoint | Body / query | Answer |
| --- | --- | --- |
| `POST /v1/google/flows` | `code_challenge`, `code_challenge_method: S256`, `locale?`, `delivery: loopback\|app\|browser`, `loopback_port` (loopback), `return_to` (browser) | 201 `flow_id`, `state`, `delivery`, `expires_at`, and `authorization_url` + `page_url` (loopback, app) or `begin_url` (browser). Without `delivery`: 426 `client_update_required` (legacy off) |
| `POST /v1/google/flows/{id}/begin` | form field `state`; top-level navigation | 303 to Google, sets the binding cookie. 400 page otherwise |
| `GET /v1/google/callback` | from Google | 302 to the loopback / web client, or a page (app hand-off, expired, not started here) |
| `POST /v1/google/flows/{id}/code` | `code_verifier`, `state`, `code` | 200 status body. 404 wrong verifier or state, 409 `code_already_redeemed` / `flow_not_ready` |
| `POST /v1/google/flows/{id}/status` | `code_verifier` | `status`, `expires_at`; after the binding check also `outcome`, `email`, `failure`, `sign_in_available` |
| `/complete`, `/link`, `/assertion`, `/cancel` | as before | as before; they need a `verified` flow, which only `/code` produces |
| `GET /v1/google/flows/{id}/page` | `token` | HTML result page |
| `GET /v1/config` | | `google: {deliveries: [...], sign_in: bool}`. `google_available` / `google_sign_in` are true only while the legacy flow is on |

Storage: `identity.oauth_flows` gains `delivery`, `loopback_port`, `return_to`, `browser_digest`,
`code_redeemed_at` (migration `0008_google_flow_binding.sql`, additive; existing rows are `legacy`).

## Compatibility and the legacy switch

App builds from before this change send no `delivery`. That flow is unbound and is refused by default:

- `GOOGLE_LEGACY_POLLING_FLOW` (identity, default `false`). `true` restores the old flow for old builds, logs a
  warning at startup, and makes `/v1/config` report `google_available` / `google_sign_in` so old builds show their
  Google button. **While it is `true`, F1 is open.** Turning it off also ends flows started under it.
- With it off, old builds see `google_available: false` and hide the Google button; password sign-in is unaffected.
- A new client against an old service gets no `state` back and reports Google as unavailable instead of using the
  unbound flow. Deploy the service before shipping clients.

## Threat model

| Threat | Outcome |
| --- | --- |
| Attacker starts a flow and sends the Google URL to a victim (variant 1, variant 2) | The code is delivered on the victim's device: to `127.0.0.1` there, to the app there, or to a browser without the cookie (discarded). The attacker holds a verifier and never a code. `/status` stays `started`; `/assertion`, `/complete`, `/link` answer 409 |
| Attacker lures the victim into *beginning* the attacker's web flow | The cookie is in the victim's browser, so the code returns to the web client in the victim's browser, which has no flow with that `state` and drops it |
| Attacker injects a code into his own flow (stolen or bought code) | Google refuses the exchange: the code belongs to another PKCE challenge |
| Code seen by a third party without the verifier (local program, scheme hijack, proxy log) | `/code` answers 404 without asking Google |
| Replayed callback, replayed `/code`, concurrent `/code` | The code is handed out once per flow state and exchanged once (row lock, `code_redeemed_at`) |
| A web page probes or feeds the loopback port | Needs the unguessable `state`, the exact `Host`, and gains nothing: a code it supplies is redeemed under the app's own verifier and refused by Google |
| Open redirect through `return_to` or the loopback port | `return_to` is origin-allowlisted; the loopback target is always `127.0.0.1` |
| Assertion replay or cross-environment use | `jti` single use, 60 s lifetime, `aud`, `env`, pinned `iss` |
| Victim is talked into copying the failed `http://127.0.0.1:...` address (it contains the code) back to the attacker | **Not closed by any redirect-based native flow.** The attacker holds the verifier, so the pasted code completes his flow. The address bar shows a connection error, not instructions; treat requests to "paste the address" as phishing in user-facing help |
| Malware on the victim's device | Out of scope: it can read the app's session directly |

## Claimed HTTPS links (mobile, not implemented)

Universal Links (iOS) and App Links (Android) would replace the `billieweather://` hand-off and remove the scheme
interception risk. They need owner-held facts this repository does not contain: the Apple Team ID and an
Associated Domains entitlement, the Android signing certificate fingerprint, and
`/.well-known/apple-app-site-association` / `assetlinks.json` on the identity host. The server contract already
fits: the hand-off page's button would point at an `https://id…/v1/google/app/...` address claimed by the app, and
the client code path (`carryAppLink` in `src/services/googleFlow.ts`) would parse the same `state` / `code` pair.
The mobile path as implemented is covered by service tests only; it has not run on a device.

## Tests

- `services/identity-api/tests/test_google_binding.py`: both attack variants for every delivery (refused), the
  three legitimate flows end to end against a MOCKED Google that enforces PKCE, replay, cross-flow injection,
  concurrency, `status` before binding, destination validation, the cookie, the legacy switch.
- `clients/universal/src-tauri/src/google_loopback.rs` (`cargo test google_loopback`): request parsing, a real
  listener round trip, cancel, timeout, header injection.
- `clients/universal/test/googleFlow.test.ts`, `test/googleSignIn.test.tsx`: the client side.
- `test/integration/client_api_google_session_test.rb`: issuer pinning and the `binding` claim.
