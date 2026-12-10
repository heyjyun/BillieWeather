# Google Sign-in: Google Cloud configuration and secrets

Google project `billieweather` (number `575127624994`). Google sign-in reuses the existing BillieWeather
identity: Rails/Devise accounts (`users.google_uid`), the Rails session API, and the Identity API's
system-browser flow for the apps. There is no Firebase Auth and no second user store.

## How each surface signs in

| Surface | Flow | OAuth client used by |
| --- | --- | --- |
| Website (Production, Development) | "Sign in with Google" redirect (OmniAuth `google_oauth2`) plus Google Identity Services One Tap / FedCM, whose ID token is verified by Rails | Rails |
| macOS Dev, macOS Stable, Windows (shared `clients/universal`) | the app starts a flow at Identity (`/v1/google/flows`, PKCE held by the app + state + nonce) and opens Google in the **system browser**. Identity's callback forwards the browser, with the authorization code, to the app's listener on `127.0.0.1` on the same computer; the app redeems the code with its verifier (`/flows/{id}/code`). Identity then signs a 60-second, single-use Ed25519 assertion that Rails exchanges at `POST /api/client/v1/session/google` for the normal app session | Identity |
| iOS, Android (same codebase; not shipped yet) | as above, but the code returns through the `billieweather://google/callback` link | Identity |
| Universal Client in a browser (`npm run dev` preview) | as above, but the tab itself goes to Google through `POST /flows/{id}/begin` (HttpOnly cookie) and the code returns to the page that started | Identity |

The apps never contain a Google client secret or the assertion private key. Design and threat model:
[docs/architecture/google-sign-in-binding.md](../architecture/google-sign-in-binding.md).

## Device binding of the app flow (finding F1): what the owner has to do

The app flow used to be finishable by a consent given on any device (an attacker could start a flow, send someone
the genuine Google link, and receive a session for that person's account). The fix is in `main`; it takes effect
in an environment when that environment's Identity and Rails run a commit that contains it.

**Google Cloud Console: no change is required.** The client type stays "Web application" and the redirect URI
stays `{PUBLIC_URL}/v1/google/callback`. Do not add loopback or custom-scheme redirect URIs and do not create a
"Desktop app" client: the code is relayed to the device by Identity, so Google only ever sees the existing URI.
(Owner decision O3 of the nightly review is therefore answered "not needed".)

**Environment variables**

| Variable | Service | Default | Meaning |
| --- | --- | --- | --- |
| `GOOGLE_LEGACY_POLLING_FLOW` | Identity | `false` | `true` accepts the old, **unbound** flow of app builds from before this fix. Leave it unset. While it is `true`, F1 is open in that environment; Identity logs `google_legacy_polling_flow_on` at startup |
| `BILLIE_IDENTITY_ASSERTION_ISSUERS` | Rails | unset | Comma-separated origins allowed as assertion issuer. Unset: `https://id.billieweather.com` in Production, `http://localhost:8100` in Development (or `BILLIE_IDENTITY_PUBLIC_URL` if that is set). Set it only if Identity's `PUBLIC_URL` is something else |

Nothing else changes: same client ID and secret, same assertion key pair, same CORS origins.

**Before the release, check one thing:** Identity's `PUBLIC_URL` in Production must be exactly
`https://id.billieweather.com` (it is what Identity signs into `iss`, and Rails now refuses any other issuer).
`ops/cloud-run/service.py` sets it that way for Cloud Run. On the local-first Production host, read it from the
Identity service environment; if it differs, set `BILLIE_IDENTITY_ASSERTION_ISSUERS` on Rails to that value in
the same release.

**Rollout order**

1. Release Identity and Rails together from one commit, as usual (the Identity migration
   `0008_google_flow_binding` is additive: five nullable or defaulted columns on `identity.oauth_flows`; apply it
   with the normal `release-migrate` step before the new Identity starts). From this moment the attack is closed:
   Identity refuses the old flow with `426 client_update_required`, and `/v1/config` reports
   `google_available: false` to old app builds, which hide their Google button. Password sign-in, the website's
   own Google sign-in and One Tap are not affected.
2. Build and install the apps from the same or a later commit (Dev app through the normal Development update,
   Stable through `ops/release-build.sh`). New builds use the bound flow and show the Google button again.
3. Verify with a real Google account in the Dev app: sign in, confirm the browser tab ends on a page that names
   your BillieWeather account, and confirm `POST /v1/google/flows` without `delivery` answers 426
   (`curl -s -X POST {identity}/v1/google/flows -H 'Content-Type: application/json' -d '{"code_challenge":"'$(printf a%.0s {1..43})'","code_challenge_method":"S256"}'`).

**If old Stable installs must keep Google sign-in between steps 1 and 2** (not recommended; today's installed
base is the owner's own devices): set `GOOGLE_LEGACY_POLLING_FLOW=true` on Identity in step 1 and remove it after
step 2. To turn the unbound path off again: unset the variable (or set it to `false`) and restart Identity. Flows
started under it stop working at that moment.

**Rollback:** redeploy the previous Identity and Rails images. The new columns are ignored by old code (rows it
creates default to `legacy`), so the migration does not need to be reverted. Rolling back reopens F1.

**What a release does not prove:** the bound flow has been verified against a mocked Google only (service tests,
native listener tests, client tests). The first real-account sign-in in the Dev app is step 3 above. The phone
path (`billieweather://google/callback`) has never run on a device.

## Google Auth Platform settings (Console → Google Auth Platform)

- **Branding:** app name `BillieWeather`, support email = the owner's address, home page
  `https://billieweather.com`, privacy policy and terms URLs on `billieweather.com`, authorized domain
  `billieweather.com`, developer contact = the owner's address. A logo triggers brand verification; leave it
  out until the privacy/terms pages are final.
- **Audience:** External, publishing status **In production** (only non-sensitive scopes, so Google
  requires no app verification; while "Testing", only listed test users can sign in and grants expire in 7 days).
- **Data Access:** `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Nothing else.
- **Clients:** two Web application clients. Development and Production never share one.

| Client | Authorized JavaScript origins | Authorized redirect URIs |
| --- | --- | --- |
| `BillieWeather Development (web)` | `http://localhost`, `http://localhost:3000` | `http://localhost:3000/users/auth/google_oauth2/callback`, `http://localhost:8100/v1/google/callback` |
| `BillieWeather Production (web)` | `https://api.billieweather.com` | `https://api.billieweather.com/users/auth/google_oauth2/callback`, `https://id.billieweather.com/v1/google/callback` |

Where these come from: Rails builds the OmniAuth callback from the request host (`/users/auth/google_oauth2/callback`,
`config/routes/devise.rb`); Identity uses `{PUBLIC_URL}/v1/google/callback` (`identity_api/config.py`); Development
runs Rails on :3000 and Identity on :8100 (`ops/dev-update.sh`); Production is `BASE_URL=https://api.billieweather.com`
and `PUBLIC_URL=https://id.billieweather.com` (`DOMAIN_AND_CLOUDFLARE.md`). One Tap needs the page origin as a
JavaScript origin (Google requires both `http://localhost` and `http://localhost:<port>` for local testing).
The private `*.run.app` Development services need an IAM token, so a browser cannot complete Google there; they are not registered.
Production Google sign-in therefore works from the Cloudflare cutover onward (plus the interim Render origin, see below).

## Secrets (Google Secret Manager, automatic replication)

| Secret | Holds | Readable by (secretAccessor on that secret only) |
| --- | --- | --- |
| `billie-dev-google-oauth-client-id` / `-secret` | Development web client | `billie-dev-rails`, `billie-dev-identity` |
| `billie-prod-google-oauth-client-id` / `-secret` | Production web client | `billie-prod-rails`, `billie-prod-identity` |
| `billie-dev-identity-google-assertion-key` | Ed25519 private key, PKCS#8 PEM | `billie-dev-identity` |
| `billie-dev-rails-identity-assertion-public-key` | matching SPKI PEM | `billie-dev-rails` |
| `billie-prod-identity-google-assertion-key` | Ed25519 private key, PKCS#8 PEM | `billie-prod-identity` |
| `billie-prod-rails-identity-assertion-public-key` | matching SPKI PEM | `billie-prod-rails` |

The assertion key pairs were generated on 2026-11-30 directly into Secret Manager (version 1 of each, pairing
verified by fingerprint, never printed). To rotate: add a new private and public version together, then
redeploy both services.

Environment variables they become: Rails `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY`; Identity `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_ASSERTION_PRIVATE_KEY`.

- **Cloud Run:** `ops/cloud-run/service.py` binds the set as numbered versions, all or none per service, e.g.
  `--secret-version GOOGLE_CLIENT_ID=1 --secret-version GOOGLE_CLIENT_SECRET=1 --secret-version BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY=1`.
  Production deploys stay owner-approved.
- **Local Development (:3000/:8100):** `ops/dev-update.sh` sources `ops/lib/dev-google-env.sh`, which reads only
  `billie-dev-*` versions into the server process at start. It never writes them to disk. If any value is missing, Google stays off.
  `BILLIE_DEV_GOOGLE=0` disables it.

## Storing a newly created client

When the Console creates the client, use **Download JSON** (the secret is shown only once), then:

```sh
ops/google-oauth-store.sh dev  ~/Downloads/client_secret_<...>.json
ops/google-oauth-store.sh prod ~/Downloads/client_secret_<...>.json
```

The script checks the project, client type and redirect URIs. It refuses a Development client that lists
`billieweather.com`, a Production client that lists `localhost`, and the same client stored for both environments.
It stores the values via stdin and deletes the file. After storing the Development client, run `ops/dev-update.sh run --force` so the
Development services restart with Google enabled.

## Verified state, 2026-11-30 (evening)

- Both clients are stored: version 1 of `billie-{dev,prod}-google-oauth-client-{id,secret}`, created 20:34–20:35 CST.
  Both IDs belong to project 575127624994, the secrets are in `GOCSPX-` format, and Development and Production
  are different clients with different secrets. This was checked without printing any value.
- Redirect registration was probed against `accounts.google.com/o/oauth2/v2/auth`.
  - The Development client accepts the two localhost callbacks and rejects `id.billieweather.com`.
  - The Production client accepts the `api.`/`id.billieweather.com` callbacks and rejects localhost.
- Development (:3000/:8100, commit `bfe00c5`) loads the client through `ops/lib/dev-google-env.sh`.
  - The sign-in page renders an enabled "Sign in with Google" button and One Tap.
  - `POST /users/auth/google_oauth2` redirects to Google with the localhost callback and `openid email profile`.
  - `POST /v1/google/flows` returns a Google URL with the :8100 callback, S256 PKCE and a nonce.
  - `POST /api/client/v1/session/google` refuses a forged assertion with 401.
- `activate_prod.py check` audits the four Production Google secrets (accessors exactly as in the table above),
  and `activate_prod.py settings` binds them, so the owner-approved Production deploy turns Google on.
- Console (configured by session claude-7ad3f7ff at the owner's request; developer contact admin@billieweather.com).
  - Audience is External, still **Testing**. It goes to In production once the privacy and terms pages are live.
  - Branding is BillieWeather, with authorized domain `billieweather.com` (Search Console Domain property verified).
  - Data Access is `openid`, `userinfo.email` and `userinfo.profile` only. JS origins are as in the client table.
  - The Render origin `https://web-68wd.onrender.com` and its callback are being added to the Production client
    for the interim Render site. That site also needs `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` set in Render.
- LIVE VERIFIED on Development web with the owner's real Google account (Dev Rails log, 20:45–20:46 CST).
  A first sign-in went callback → region step → `/app`. A later sign-in went callback → `/app`. Sign-out stayed signed out.
- Not yet verified: the app (Dev.app) Google flow with a real account, and anything in Production (not deployed).

## Production audit, 2026-12-01 (~08:00Z, session claude-gauth)

Read-only checks against live Production (Rails `billie-prod-rails-00005-piq`, Identity `billie-prod-identity-00004-loq`,
both images from `c473164`). No values were printed.

- **Client and secret:** Rails and Identity both bind `billie-prod-google-oauth-client-{id,secret}` v1. The stored ID
  equals the `client_id` that live Rails sends to Google. Google's token endpoint answered `invalid_grant` to a bogus
  code with the stored secret, and `invalid_client` to the same request with an altered secret. So the pair is valid.
- **Active redirect URI:** `POST /users/auth/google_oauth2` on `https://billieweather.com` sends
  `redirect_uri=https://billieweather.com/users/auth/google_oauth2/callback`, and on `api.` it sends the `api.` callback.
  Both requests use `openid email profile`, S256 PKCE, `prompt=select_account` and `access_type=online`.
- **Registration with Google**, checked by following Google's own response, because the first 302 is always issued:
  the apex, `api.`, `id.` and Render callbacks are accepted; `www.` and localhost get `redirect_uri_mismatch`.
  `www` 301s to the apex, so no `www` URI is needed.
- **Edge routing:** the apex and `api.` both route `/users/auth/google_oauth2/callback`, `/users/google/region` and
  `POST /users/auth/google_one_tap` to Rails.
- **Why Google is still hidden:** Production Rails lacks `BILLIE_WEB_GOOGLE_VERIFIED=1`, and also
  `BILLIE_WEB_POLICY_VERSION`. Without the policy version, a new Google account cannot finish the region step.
  Both are set only by a release of a commit that contains `site/legal-approved.json` (`26671ba` or later),
  deployed with `activate_prod.py settings --enable-web-google`. The derived fingerprint is `d6a95bef…0528`.
- **Release hazard (blocks that release):** live Identity has `REGISTRATION_ENABLED=false`, but it was set by hand.
  No committed tooling sets it, and Identity defaults to `True`. Setting the policy version changes the Identity
  config fingerprint, so `deploy_prod.py` would PATCH Identity without that variable and reopen public email
  registration. The same policy version also makes `IdentitySignUp.available?` true, which shows the website email
  sign-up page. The release that enables Google must keep Identity registration closed, unless the email
  registration workstream has finished its own acceptance.
- **Tests (mocked Google, disposable PostgreSQL, `26671ba`):** 98 Rails tests passed, covering the Google, One Tap,
  app-assertion, region, CSRF, revocation and sign-up suites. `test/integration/google_production_gate_test.rb`
  covers the Production-only branches: the switch, the policy-version check, sign-up without an email code,
  returning login and one account per Google subject. The deploy configuration tests also passed (19 pytest).
