# Google Sign-in: Google Cloud configuration and secrets

Google project `billieweather` (number `575127624994`). Google sign-in reuses the existing BillieWeather
identity: Rails/Devise accounts (`users.google_uid`), the Rails session API, and the Identity API's
system-browser flow for the apps. There is no Firebase Auth and no second user store.

## How each surface signs in

| Surface | Flow | OAuth client used by |
| --- | --- | --- |
| Website (Production, Development) | "Sign in with Google" redirect (OmniAuth `google_oauth2`) plus Google Identity Services One Tap / FedCM, whose ID token is verified by Rails | Rails |
| macOS Dev, macOS Stable, Windows (shared `clients/universal`) | the app opens Google in the **system browser** through Identity (`/v1/google/flows`, PKCE + state + nonce) and polls; Identity then signs a 60-second, single-use Ed25519 assertion that Rails exchanges at `POST /api/client/v1/session/google` for the normal app session | Identity |

The apps never contain a Google client secret or the assertion private key.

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
