# billieweather.com in front of Cloud Run Production

Status (2026-11-30): **prepared, not applied.** No DNS, Cloudflare, or Cloud Run setting was changed.
Activation needs a scoped Cloudflare token from the owner, two ready Production Cloud Run services, and the
owner's approval of public routing ([RELEASE_WORKFLOW.md](../dual-mac/RELEASE_WORKFLOW.md)).

## Current state (read-only checks, 2026-11-30)

| Check | Result |
| --- | --- |
| Nameservers | `dakota.ns.cloudflare.com`, `nelci.ns.cloudflare.com`. The zone is on Cloudflare |
| Apex, `www`, `api`, `id`, any name | Proxied Cloudflare addresses (a wildcard). Every host answers `302 → https://billieweather-com.l.ink`, issued at the Cloudflare edge (redirect rule, page rule or wildcard target) |
| Mail | Cloudflare Email Routing since 2026-11-30: MX `route1/2/3.mx.cloudflare.net`, SPF `include:_spf.mx.cloudflare.net`, DKIM `cf2024-1._domainkey`. Postmark DKIM `20261201014525pm._domainkey` (TXT) and Return-Path `pm-bounces` → `pm.mtasv.net` (CNAME, DNS only) added 2026-12-01. See `EMAIL.md` |
| CAA, DMARC | none |
| Production API today (2026-12-05) | Cloud Run `billie-prod-rails`/`billie-prod-identity` behind the Worker `billie-prod-edge` (`billieweather.com`, `api.`, `id.`). Public responses carry `x-cloud-trace-context`, not Render's `rndr-id` |
| Render `web` | `https://web-68wd.onrender.com`: a preserved fallback that public traffic never reaches; deploys to it are `ops/release.sh deploy-render-fallback`, never a Production release |
| Cloudflare API | earlier attempts returned HTTP 403. This track used no Cloudflare credentials |

## Decision: a Cloudflare Worker proxy to the run.app origins

| Option | Monthly cost | Verdict |
| --- | --- | --- |
| Cloud Run domain mapping | free | **Not available.** Google lists asia-east1, asia-northeast1, asia-southeast1, europe-north1, europe-west1, europe-west4, us-central1, us-east1, us-east4 and us-west1 only. us-east5 is missing, and the feature is Preview and "not production-ready" because of latency issues ([docs](https://docs.cloud.google.com/run/docs/mapping-custom-domains)) |
| Global external Application Load Balancer + serverless NEG | about USD 18 in forwarding-rule fees before traffic (plus Cloud Armor if used) | Secure, and it allows `internal-and-cloud-load-balancing` ingress. However, it is the most expensive option, and Cloudflare would still sit in front |
| Firebase Hosting rewrite | free tier | Firebase Hosting forwards only the `__session` cookie. That breaks the Rails `_billieweather_session` and remember-me cookies. Rejected |
| **Cloudflare Worker (chosen)** | USD 0 on Workers Free (100,000 requests/day). USD 5 on Workers Paid (10M requests/month) if traffic grows | The zone is already on Cloudflare, so this adds no new vendor. The Worker handles TLS at the edge, WebSockets, streaming bodies and host routing |

Trade-offs of the Worker:
- **Cloud Run must accept public traffic.** The Worker cannot attach a Google identity token without a
  long-lived service-account key, which we avoid. The services therefore get an `allUsers` invoker
  binding, and the origin guard (below) refuses any request that does not carry the Worker's secret.
  Direct `*.run.app` scans get a cheap 403, but they can still wake an instance. With Production at
  minimum one instance, that costs nothing extra.
- Workers Free allows 100k requests/day and 10 ms CPU per request. The Worker does only header work
  and streams bodies, so CPU stays far under the limit. Above that volume, upgrade to Workers Paid.
- The Worker cannot set `Host`, so origins see the run.app host plus `X-Forwarded-Host`. Rails builds
  URLs from `X-Forwarded-Host`. Production also pins `BASE_URL`, and the Worker rewrites any `Location`
  that names the origin.

## Hostnames

| Public host | Origin | Service |
| --- | --- | --- |
| `api.billieweather.com` | `https://billie-prod-rails-575127624994.us-east5.run.app` | Rails (web pages, `/api/client/*`, `/cable`) |
| `id.billieweather.com` | `https://billie-prod-identity-575127624994.us-east5.run.app` | Identity API |

The apex and `www` keep their current redirect, and mail is unchanged. The hostnames are `vars` in
[`ops/cloudflare/wrangler.toml`](../../ops/cloudflare/wrangler.toml).

## Components (in the repository)

| File | Purpose |
| --- | --- |
| `ops/cloudflare/worker.mjs` | Routes by host and fails closed (503) without a ≥32-character secret or with a non-`https://*.run.app` origin. It strips hop-by-hop, `CF-*`, `Forwarded`/`X-Forwarded-*` and any client-sent `x-billie-*` headers. It sets `X-Forwarded-Host`, `X-Forwarded-Proto: https`, `x-billie-client-ip` (from `CF-Connecting-IP`) and `x-billie-origin-auth`. It uses `redirect: manual` and streams request bodies. WebSocket upgrades pass only for Rails `/cable` |
| `ops/cloudflare/worker.test.mjs` | `node --test ops/cloudflare/worker.test.mjs` (fetch stubbed, no network) |
| `lib/billie_origin_guard.rb` + `config/initializers/zz_billie_origin_guard.rb` | Rails Rack guard, first in the middleware stack and inert without `BILLIE_ORIGIN_AUTH_SECRET`. It returns 403 without the header (constant-time compare; a `_PREVIOUS` secret is accepted during rotation). It exempts only `GET`/`HEAD /up`, which the startup probe needs. It makes the Worker's client IP `REMOTE_ADDR` and drops spoofable forwarding headers, so `request.remote_ip` (rate limits) is the real client. Optional `BILLIE_PUBLIC_HOSTS` allowlist. A secret under 32 bytes stops boot |
| `services/identity-api/identity_api/origin_guard.py` | The same rules as an ASGI middleware. It exempts only `GET`/`HEAD /health` and replaces `X-Forwarded-For` with the client IP, so `client_ip(…, TRUSTED_PROXY_HOPS=1)` stays correct behind Cloudflare. Without it, every user would share one Cloudflare egress address in the per-IP limits |
| `ops/cloudflare/activate.sh` (+ `activate.py`, `test_activate.py`) | Owner-run apply, verify and rollback, described below |

### Cache policy
- Only `GET`/`HEAD` of fingerprinted `/assets/<name>-<digest>.<ext>` is cached at the edge, for one year.
  `Cookie` and `Authorization` are removed from those requests, and `Set-Cookie` from those responses.
- Every other response is fetched with `cache: "no-store"`. If the origin did not already say `no-store`
  or `private`, the Worker sets `Cache-Control: private, no-store`. No account, financial or API
  response can be stored at the edge or in a shared cache.

### Security headers (added only when the origin did not set them)
`Strict-Transport-Security: max-age=31536000` (no `includeSubDomains` or preload while the apex is a
third-party redirect), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
`X-Frame-Options: SAMEORIGIN` (Rails) or `Content-Security-Policy: frame-ancestors 'none'` (Identity).
`Server` and `X-Powered-By` are removed. Identity already sets most of these itself.

### Application settings for the custom domain
- **Rails:** `BASE_URL=https://api.billieweather.com`. `config.hosts` stays empty because the guard plus
  the `BILLIE_PUBLIC_HOSTS` allowlist do that job. The session cookie stays host-only, `Secure`
  (`force_ssl`), `SameSite=Lax`. Do not set a cookie `domain`. Action Cable's same-origin check uses the
  forwarded host. Tauri CORS (`config/initializers/cors.rb`) is unchanged.
- **Identity:** `PUBLIC_URL=https://id.billieweather.com` and `TRUSTED_PROXY_HOPS=1` (unchanged).
  `CORS_ALLOWED_ORIGINS` is unchanged (Tauri origins). The Google OAuth client needs the redirect URI
  `https://id.billieweather.com/v1/google/callback` added in Google Cloud Console (owner). Keep the old
  URI until cutover is accepted.
- **Stable pins:** `ops/release-targets.env` → `BILLIE_PROD_API_URL=https://api.billieweather.com`,
  `BILLIE_PROD_IDENTITY_URL=https://id.billieweather.com`. This is a release decision and goes through the
  Stable gates.
- **Email:** Postmark's DKIM (`20261201014525pm._domainkey`) and Return-Path (`pm-bounces`) records were
  added on 2026-12-01 (`EMAIL.md`). They do not conflict with the records here. `activate.sh` touches only
  `api` and `id`, so it leaves them alone.

### Required wiring outside this track (main session)
1. Cloud Run service template (`ops/cloud-run/service.py`), for both Production services: bind
   `BILLIE_ORIGIN_AUTH_SECRET` from `billie-prod-origin-auth-secret` (numbered version). Set
   `BILLIE_PUBLIC_HOSTS=api.billieweather.com` (Rails) or `id.billieweather.com` (Identity), and
   `BASE_URL`/`PUBLIC_URL` to the public origin. Give each runtime service account
   `roles/secretmanager.secretAccessor` on that secret only.
2. Public invoker, only at activation:
   `gcloud run services add-iam-policy-binding billie-prod-{rails,identity} --region=us-east5 --member=allUsers --role=roles/run.invoker`.
   Do this only after the revision with the guard secret is ready.
3. Identity `create_app` (`services/identity-api/identity_api/main.py`): after the `@app.middleware("http")`
   guard, add `app.add_middleware(OriginGuardMiddleware)`, plus the import
   `from .origin_guard import OriginGuardMiddleware`. It must be the last middleware added, so that it
   runs outermost. Rails needs no wiring.

## Rate limiting at the edge (Cloudflare Free)
The free plan has one rate-limiting rule (10-second period). Recommended rule:
`(http.host eq "id.billieweather.com" and http.request.method eq "POST")`, 20 requests per 10 seconds
per IP, block for 10 seconds. This blunts registration and code-guessing bursts in front of the
application limits. Those limits stay authoritative, because they are shared across instances and
persistent. Also enable the free managed WAF ruleset and Bot Fight Mode only if it does not challenge
the Tauri app's API calls. Test with the app first, because API clients cannot solve challenges.

## Owner steps
1. **Check the existing redirect.** Cloudflare dashboard → billieweather.com → Rules (Redirect Rules,
   Page Rules) and DNS. Find what sends every host to `billieweather-com.l.ink`. If it is a rule that
   matches all hostnames, restrict it to `billieweather.com` and `www.billieweather.com`. Redirect
   rules run before Workers, so it would otherwise intercept `api`/`id`. A wildcard DNS record can stay,
   because explicit records take precedence.
2. **Create a scoped API token.** Dashboard → My Profile → API Tokens → Create Custom Token:
   - Account › **Workers Scripts › Edit**: Account Resources = your account only
   - Zone › **Workers Routes › Edit**: Zone Resources = Specific zone `billieweather.com`
   - Zone › **DNS › Edit**: Zone Resources = Specific zone `billieweather.com`
   - Optionally a client-IP filter for this Mac and a TTL of one day. Nothing else (no Zone Settings,
     no SSL, no account-wide permissions).
   Copy the Account ID and Zone ID from the zone's Overview page. They are identifiers, not secrets.
3. Make sure the Production Cloud Run candidates are ready with the guard secret bound (wiring 1), and
   approve public routing.
4. In a terminal on the trusted Mac:
   ```sh
   read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN   # paste; not echoed, not in history
   export CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_ZONE_ID=…
   ops/cloudflare/activate.sh                              # dry run: shows current records and the plan
   ops/cloudflare/activate.sh --apply --init-origin-secret # first time; later runs omit --init-origin-secret
   unset CLOUDFLARE_API_TOKEN
   ```
   `--apply` first checks that both Production services are ready and that the guard is bound. It
   records the current records and routes in `~/BillieWeather-Releases/cloudflare/state-<UTC>.json`
   (mode 0600). It uploads the Worker and its secret, sets proxied `AAAA 100::` records for `api` and
   `id`, adds the routes `api.billieweather.com/*` and `id.billieweather.com/*`, then verifies.
   `--init-origin-secret` generates a 64-character random secret into `billie-prod-origin-auth-secret`
   (Secret Manager) without displaying it.
5. Add the Google OAuth redirect URI (above) and the free rate-limit rule.
6. Revoke the API token, or let it expire.

## Verification
`ops/cloudflare/activate.sh --verify` needs no token. It expects:
`https://api.billieweather.com/up` → 200, `/api/client/v1/account` → 401,
`https://id.billieweather.com/health` → 200, and both run.app origins → 403 without the Worker header.
A run.app 403 before activation is Google IAM, not the guard. After the `allUsers` binding, a 403 there
proves the guard. Before activation (now) the first three return `302 → billieweather-com.l.ink`.

Then also check: `curl -sI https://api.billieweather.com/users/sign_in` shows `strict-transport-security`
and `cache-control: private, no-store` (or the origin's `no-store`), and no `server: puma`. Sign in through
the browser and check that the cookie is host-only and Secure. An app sign-in through Identity followed by
a sync confirms the rest. Check the Cloud Run request logs: rate-limit keys should now show client
addresses, not Cloudflare ones.

## Rollback
- **Edge:** `ops/cloudflare/activate.sh --rollback ~/BillieWeather-Releases/cloudflare/state-<UTC>.json`
  deletes the routes it created, deletes the records it created or updated, and recreates the recorded
  previous records. With no previous explicit record, the wildcard (the l.ink redirect) applies again.
  The Worker script stays deployed but receives no traffic.
- **Application:** clients pinned to `https://web-68wd.onrender.com` were never moved. Render remains the
  Production fallback with its own manual-deploy and rollback policy ([render-neon-release-runbook](../audits/render-neon-release-runbook.md)).
  If Stable builds pinned to `api.billieweather.com` already exist, an alternative rollback is to point
  the Worker's `RAILS_ORIGIN` at the Render origin. That needs a Worker origin check that allows
  `web-68wd.onrender.com` and Render honoring `X-Forwarded-Host`, so treat it as a separate, tested change.
- **Origin exposure:** remove the `allUsers` invoker binding to make the run.app services private again.
- **Secret rotation:** add a new Secret Manager version, deploy origins with it as
  `BILLIE_ORIGIN_AUTH_SECRET` and the old one as `BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS`, rerun `--apply`, then
  drop `_PREVIOUS`.

## Cost
Cloudflare Free: USD 0 (zone, proxy, TLS certificates, Workers at up to 100k requests/day, one rate-limit
rule). Workers Paid is USD 5/month if needed. Secret Manager: one more secret, a few cents a month at
most. No load balancer, static IP or certificate charges.
