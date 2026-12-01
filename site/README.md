# BillieWeather public website (billieweather.com)

A static, dependency-free website, served from Cloudflare Workers Static Assets on
`https://billieweather.com` (`www` redirects to the apex). It does not depend on the Rails Production
deploy. Cloudflare and wrangler configuration lives in `ops/cloudflare/site/`, not here.

## Build and check

```bash
node site/build.mjs                 # writes site/dist/ (gitignored); Node 20+, no npm install
node site/check.mjs                 # serves site/dist on a free local port, checks every page and link, stops
node site/check.mjs --screenshots /path/to/dir   # also saves mobile/desktop, light/dark screenshots
```

Run from the repository root or anywhere: paths are resolved from the script location. The build reads
files elsewhere in the repository, so it needs the full checkout (or a `git archive` of it):

| Input | Use |
| --- | --- |
| `public/billie-tokens.css` | shared design tokens (light/dark via `prefers-color-scheme`) |
| `clients/universal/public/icon.svg`, `clients/universal/src-tauri/icons/` | official icon, favicon, touch icon |
| `docs/legal/PRIVACY_POLICY.md`, `docs/legal/TERMS_OF_SERVICE.md` | rendered into /privacy and /terms; a placeholder page is used while a file is missing |
| `site/legal-approved.json` | `{"approved": true}` removes the "Draft — pending review" banner from /privacy and /terms. Absent or anything else keeps the banner. Set only on the owner's approval (directly or by recorded delegation, see `docs/legal/OPEN_QUESTIONS.md`); it never records attorney review unless that happened. In the `--public-only` build, approved policies are published at /privacy and /terms (English) and linked from every locale's footer; unapproved ones are omitted |
| `public/billie-business*.css`, `site/src/site.css` | shared public-page design and static site layout |
| `config/locales/billie_business_home.yml`, `config/locales/billie_business_pages.*.yml` | marketing copy shared with Rails, stored as JSON-compatible YAML for the dependency-free build |

Page content is in `site/build.mjs`. Feature descriptions were checked against the Rails app and the
universal client; keep them limited to what is implemented.

## Output (`site/dist/`, the Cloudflare assets directory)

| URL | File |
| --- | --- |
| `/` | `index.html` |
| `/features` | `features.html` |
| `/about` | `about.html` |
| `/download` | `download.html` |
| `/support` | `support.html` |
| `/privacy` | `privacy.html` |
| `/terms` | `terms.html` |
| any unknown path | `404.html` (status 404) |

Also: `assets/` (CSS, icon), `favicon.svg`, `favicon.ico`, `robots.txt`, `sitemap.xml`, and `_headers`.

Localized marketing pages use `/<locale>/`, `/<locale>/features` and `/<locale>/about`.

English pages are emitted as **`<name>.html`** at the root, not `<name>/index.html`. Configure the Worker assets with:

- `html_handling = "auto-trailing-slash"` (the default): `/privacy` serves `privacy.html`, and
  `/privacy.html` redirects to `/privacy`.
- `not_found_handling = "404-page"`: unknown paths get `404.html` with status 404.

`_headers` sets a strict Content-Security-Policy (`default-src 'none'; style-src 'self'; img-src 'self'`),
HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy`. Workers
Static Assets applies it and does not serve it. The pages contain no JavaScript, inline styles, cookies,
web fonts, external assets, analytics or trackers; `check.mjs` fails if a script or inline style appears.

## Links out

Sign-in and registration go to the Production web app: `https://api.billieweather.com/users/sign_in` and
`https://api.billieweather.com/users/sign_up` (Devise routes in `config/routes/devise.rb`). That host serves
only after the Cloudflare cutover. The three marketing pages are built in English, Spanish, Japanese, Korean, Simplified Chinese and Traditional Chinese. The language menu switches pages on the static site. A localized download link opens the Rails download page. Membership benefits and voluntary support link to their existing Rails sections. Explore
Demo opens the Rails demo button, which starts a guest session via its existing CSRF-protected POST. Support: `support@billieweather.com`.

## Downloads

No desktop build is publicly hosted yet (desktop releases are ad hoc signed and not notarized, see
`docs/dual-mac/RELEASE_WORKFLOW.md`), so /download offers the web app and lists macOS and Windows as
coming soon. Add a real HTTPS download link in `downloadPage()` only once a build is publicly hosted.
Never link the Dev app.
