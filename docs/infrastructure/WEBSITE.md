# Official website: billieweather.com

Status (2026-11-30): **prepared, not applied.** Everything in this document is committed and tested. The
live zone has not changed. Publishing changes Production routing, so only the owner runs the command
under [Owner actions](#owner-actions).

Related: [DOMAIN_AND_CLOUDFLARE.md](DOMAIN_AND_CLOUDFLARE.md) covers the zone, the `api.`/`id.` edge Worker
and the API token. The site itself and its build are described in [site/README.md](../../site/README.md).

## What the live zone does today

Read-only inspection on 2026-11-30, through the Cloudflare API and `curl -sI`:

- `billieweather.com`, `www.billieweather.com` and **every other hostname** (including `api.`, `id.` and
  random names) answer `302 Location: https://billieweather-com.l.ink`. The path is dropped.
- This redirect is **not** a Cloudflare rule. The zone (Free plan) has no Page Rules, no Single Redirect
  rules (the `http_request_dynamic_redirect` entry point does not exist), no Bulk Redirects, no Worker
  routes, no Worker custom domains and no Worker scripts.
- The redirect comes from **Porkbun URL forwarding**, reached through proxied DNS records that were
  imported when the zone moved to Cloudflare on 2026-11-30:

  | Record | Content | Proxied |
  | --- | --- | --- |
  | `billieweather.com` A ×3 | `207.207.210.23`, `.36`, `.50` (Porkbun forwarding servers, = `uixie.porkbun.com`) | yes |
  | `www.billieweather.com` CNAME | `uixie.porkbun.com` | yes |
  | `*.billieweather.com` CNAME | `uixie.porkbun.com` | yes |

  Cloudflare proxies the request to Porkbun, and Porkbun answers with the 302. The
  `x-frame-options: sameorigin` header in the response comes from Porkbun.
- Other records stay as they are: Cloudflare Email Routing MX/SPF/DKIM, Postmark DKIM and
  `pm-bounces`, DMARC, and `_acme-challenge` TXT.
- Zone settings: SSL `full`, Always Use HTTPS **off**, minimum TLS 1.0, zone HSTS off.

To remove the link-in-bio redirect for the apex and www, delete those four apex/www records. A
redirect rule would not be enough, because there is no Cloudflare rule to edit. The wildcard
`*.billieweather.com` record stays: it keeps sending unused hostnames to the link-in-bio page, and
`ops/cloudflare/activate.sh` later replaces `api.`/`id.` with explicit records, which take precedence.

## Architecture

- **Worker `billieweather-site`**: an assets-only Worker using Workers Static Assets, with no script.
  Config: [ops/cloudflare/site/wrangler.toml](../../ops/cloudflare/site/wrangler.toml).
  - assets directory `site/dist`, built by `node site/build.mjs`
  - `html_handling = "auto-trailing-slash"`: pages are flat files, so `/privacy` serves `privacy.html`
    with 200, and `/privacy.html` redirects to `/privacy`
  - `not_found_handling = "404-page"`: unknown paths get `404.html` with status 404
  - `workers_dev = false`, `preview_urls = false`: no `*.workers.dev` copy of the site
  - **Custom Domains** `billieweather.com` and `www.billieweather.com`: Cloudflare creates the proxied
    DNS record and the edge certificate for each one
- **Single Redirect rule** `billieweather_site_canonical`, which runs before Workers. It sends
  `www.billieweather.com/*` (HTTP or HTTPS) and `http://billieweather.com/*` with a 301 to
  `https://billieweather.com<path>` and keeps the query string. It matches only these two hostnames,
  so `api.`/`id.` are never redirected. It is scoped instead of turning on the zone-wide Always Use HTTPS
  setting, which would also change `api.`/`id.`/wildcard behaviour.
- **Security headers** come from `site/dist/_headers`, which `site/build.mjs` writes. Static Assets
  applies the file to every response and does not serve it. Before any deploy,
  [ops/cloudflare/site/check-dist.mjs](../../ops/cloudflare/site/check-dist.mjs) refuses a build whose
  headers fall below this policy:
  - `Strict-Transport-Security` at least one year with `includeSubDomains` and **no `preload`**.
    Preload is a one-way list submission and only the owner can decide on it. `includeSubDomains` is
    safe because every browsable subdomain is proxied HTTPS. `pm-bounces` is DNS-only and is never
    browsed.
  - `Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none';
    form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests`. The policy allows no
    scripts, connections, inline styles or third-party sources. The gate also scans every built page
    for `<script>`, inline handlers, `style=`, `<style>`, frames and third-party subresources.
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
    `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy` that disables
    camera, microphone, geolocation and topics.
  - `check-dist.mjs` also requires `index.html`, `privacy.html`, `terms.html`, `download.html`,
    `support.html` and `404.html`.

### DNS and routing after publishing

| Hostname | Before | After |
| --- | --- | --- |
| `billieweather.com` | A ×3 → Porkbun → 302 l.ink | Worker custom domain `billieweather-site` (200, site). `http://` → 301 `https://` |
| `www.billieweather.com` | CNAME Porkbun → 302 l.ink | Worker custom domain + redirect rule → 301 `https://billieweather.com<path>?<query>` |
| `api.billieweather.com`, `id.billieweather.com` | wildcard → 302 l.ink (until `activate.sh`) | **unchanged** (deploy verifies identical status and Location) |
| `*.billieweather.com` (others) | wildcard → 302 l.ink | unchanged |
| MX / TXT / DKIM / DMARC / `pm-bounces` | as listed above | unchanged (deploy deletes only A/AAAA/CNAME on the two hostnames) |

The site does not depend on the Rails Production deploy. Its Sign in and Sign up links point at
`https://api.billieweather.com/...`, which works once the `api.` cutover in
DOMAIN_AND_CLOUDFLARE.md is done. Publishing the website before that cutover is safe. Those two links
show the link-in-bio page until then.

## Files

| File | Purpose |
| --- | --- |
| `ops/cloudflare/site/wrangler.toml` | Worker, assets and custom domains |
| `ops/cloudflare/site/deploy.sh` | owner-run: dry run, `--apply`, `--verify`, `--rollback` |
| `ops/cloudflare/site/website.py` | Cloudflare API steps: plan, record state, remove the forwarding records, redirect rule, verify, rollback |
| `ops/cloudflare/site/check-dist.mjs` | pre-deploy build gate: pages, header policy, CSP fit |
| `ops/cloudflare/site/headers.test.mjs`, `test_website.py` | offline tests |

## Deploy flow (`deploy.sh --apply`)

1. Refuses without `BILLIE_RELEASE_APPROVAL`, which is the owner's approval reference, the same
   convention as `ops/release.sh`. The reference is recorded in the state file. It also refuses without
   the three Cloudflare variables, or when HEAD is not `main`.
2. Exports the **committed** HEAD (`git archive`) into a scratch directory, so uncommitted work never
   ships. The whole commit is exported because the build reads design tokens, icons and `docs/legal`.
3. Legal gate: refuses unless `site/legal-approved.json` contains `"approved": true`. The owner can pass
   `--allow-draft-legal` to publish anyway. The privacy and terms pages then carry their
   "Draft — pending review" banner.
4. `node site/build.mjs`, then `check-dist.mjs`, then `wrangler deploy --dry-run` (wrangler pinned at
   4.169.1 through `npx`).
5. `website.py prepare` records the current apex/www records, Worker domains, redirect rules and the
   public responses of `api.`/`id.` in `~/BillieWeather-Releases/cloudflare/site-state-<UTC>.json`
   (mode 0600). Then it deletes **only** the A/AAAA/CNAME records on `billieweather.com` and
   `www.billieweather.com`.
   - Between this step and step 6 (seconds), the apex does not resolve and www falls back to the
     wildcard, which is still the link-in-bio page.
6. `wrangler deploy` uploads the assets and attaches both custom domains. If it fails, the script
   rolls back automatically.
7. `website.py finish` installs the redirect rule. If the zone has no redirect rules it creates the
   entry point. Otherwise it appends the rule (or updates it by its `ref`) and leaves other rules
   alone. Then it verifies, retrying for up to about 5 minutes while the custom-domain certificates
   issue.

## Verification

`ops/cloudflare/site/deploy.sh --verify [STATE]` needs no token. It expects:

- `https://billieweather.com/`, `/privacy`, `/terms`, `/download`, `/support`: 200 with no redirect and
  no authentication, with HSTS, CSP, nosniff, Referrer-Policy and Permissions-Policy headers present
- `https://billieweather.com/no-such-page-billie`: 404
- `https://www.billieweather.com/privacy?ref=check`: 301 to `https://billieweather.com/privacy?ref=check`
- `https://www.billieweather.com/`: 301 to `https://billieweather.com/`
- `http://billieweather.com/terms`: 301 to `https://billieweather.com/terms`
- with STATE: `https://api.billieweather.com/up`, `/api/client/v1/account` and
  `https://id.billieweather.com/health` answer with exactly the status and Location they had before the
  deploy

Today every one of these returns `302 → billieweather-com.l.ink`, so `--verify` fails as expected. After
the `api.`/`id.` cutover, `ops/cloudflare/activate.sh --verify` stays the check for those hosts.

## Rollback

```sh
ops/cloudflare/site/deploy.sh --rollback ~/BillieWeather-Releases/cloudflare/site-state-<UTC>.json
#   add --delete-worker to also delete the billieweather-site Worker script
curl -sI https://billieweather.com/    # expect 302 location: https://billieweather-com.l.ink again
```

Rollback removes the `billieweather_site_canonical` redirect rule and no other rule. It detaches the
`billieweather-site` custom domains that the deploy added, which also removes their DNS records. Then
it recreates the recorded Porkbun A/CNAME records that are missing. `api.`/`id.` are never touched.

Manual equivalent (dashboard):

1. Rules → Redirect Rules: delete "billieweather.com website: www and plain HTTP …".
2. Workers & Pages → `billieweather-site` → Settings → Domains & Routes: remove both custom domains.
3. DNS: add proxied `A billieweather.com` for `207.207.210.23`, `207.207.210.36` and `207.207.210.50`,
   plus proxied `CNAME www → uixie.porkbun.com`.

## Cost

There are no new paid services and no plan change:

- Workers Free covers this. Requests that Static Assets serves (the site has no Worker script) are
  free and unlimited. They do not count against the Workers Free quota of 100,000 requests per day.
- Custom Domains and their edge certificates are free.
- The Free plan includes 10 Single Redirect rules. This uses one.
- The site uses no KV, R2, D1, Images or Logpush.

Pages are small static files, so the per-asset 25 MiB limit and the 20,000 files limit on the free plan
are far away.

## Owner actions

1. **Approve publishing.** Pick an approval reference, for example `site-2026-12-01`. Optionally mark the
   legal pages approved by committing `site/legal-approved.json` with `{"approved": true}` (see
   site/README.md). Otherwise use `--allow-draft-legal`.
2. **API token** (Dashboard → My Profile → API Tokens → Create Custom Token, one-day TTL). Scope it to
   your account only for the account permission, and to the specific zone `billieweather.com` for the
   zone permissions:
   - Account › **Workers Scripts › Edit**
   - Zone › **Workers Routes › Edit**
   - Zone › **DNS › Edit**
   - Zone › **Single Redirect › Edit**
   - Zone › **Zone › Read**

   The token from DOMAIN_AND_CLOUDFLARE.md lacks the last two. Adding them to that token also works.
   Account ID: `8a2709450acd7d31b6e58b0257450cc0`. Zone ID: `948d4c5c7c8e37ff6706885f9755f847`. These
   are identifiers, not secrets.
3. **Run** on the trusted Mac, from the repository root on `main`:
   ```sh
   read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN   # paste; not echoed, not in history
   export CLOUDFLARE_ACCOUNT_ID=8a2709450acd7d31b6e58b0257450cc0 CLOUDFLARE_ZONE_ID=948d4c5c7c8e37ff6706885f9755f847
   ops/cloudflare/site/deploy.sh                                   # dry run: build, checks, live plan
   BILLIE_RELEASE_APPROVAL=site-2026-12-01 ops/cloudflare/site/deploy.sh --apply   # add --allow-draft-legal if not approved
   unset CLOUDFLARE_API_TOKEN
   ```
   The last lines of the output print the rollback command with the state file.
4. **Optional, any time later.** In Porkbun, delete the URL forwarding for `billieweather.com`. The
   wildcard record still reaches it until it is removed or replaced. The minimum TLS 1.0 setting is
   zone-wide, so raising it to 1.2 is a separate decision that also affects `api.`/`id.`.

If a step reports HTTP 403, the token is missing the permission named in the error. The dry run
performs every read the deploy needs, so read permissions fail there, before anything changes. If the
redirect-rule step alone is refused after the domains are attached, the site is already live on the
apex. You can either roll back, or create the rule in the dashboard (Rules → Redirect Rules → Create:
expression `(http.host eq "www.billieweather.com") or (http.host eq "billieweather.com" and not ssl)`,
dynamic target `concat("https://billieweather.com", http.request.uri.path)`, 301, preserve query
string) and rerun `deploy.sh --verify STATE`.

## Google Search Console (domain property)

Another session handles verification. Here is what it needs:

- In Search Console, add a **Domain** property for `billieweather.com` (it covers apex, www and every
  subdomain over both schemes). Google then shows a TXT value `google-site-verification=…`.
- Add it in Cloudflare DNS as `TXT billieweather.com "google-site-verification=…"`, DNS-only, TTL
  auto. That is a DNS › Edit action in the dashboard, or one API call:
  `POST /zones/948d4c5c7c8e37ff6706885f9755f847/dns_records` with
  `{"type":"TXT","name":"billieweather.com","content":"\"google-site-verification=…\""}`.
- It coexists with the SPF TXT record and with the Worker custom domain, and neither deploy nor
  rollback touches TXT records. Keep the record after verification, because Google re-checks it.
  Optionally submit `https://billieweather.com/sitemap.xml` (written by the build) once the site is
  live.
