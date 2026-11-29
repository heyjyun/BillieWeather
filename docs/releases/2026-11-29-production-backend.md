# Production backend release, 2026-11-29

Status: **Production backend deployed and verified. Identity and Stable are blocked on Postmark (owner).**
Authorized by the owner in the 2026-11-29 session ("manual Production deployment and Stable App update for
this release, provided all mandatory release gates pass"). No secrets or values are recorded here.

## Release commit

| | |
| --- | --- |
| Deployed commit | `34a5f6d636d07443e6c3cbe38ca5c36c0307203f` (on `origin/main`) |
| Tree | `ef3eeebc9e3ff8defb8acecd0510fbf1d5afa20c` |
| Gates first run on | `34d15e670015d665e99928c95a853b30a24e64e7`, the same tree before a history rewrite at 01:54 −06:00 removed commit trailers and was force-pushed. The gates were carried over by tree identity (`gates.jsonl` records `carried_from` and `tree`) |
| Not included | the AI runtime work on `main` after this commit (`20034c9` onwards, migration `20261129100000` and later). It is unreviewed work handed off to Codex, and it derives credential-encryption keys from `secret_key_base`, which is a decision for the owner |
| Previous Production | `e4380af` (2026-11-23), Render deploy `dep-dc29jo49v7es73dekuu0` |
| Render deploy | `dep-dc5tu2p7lnhs73dbdahg`, live 2026-11-29 08:17Z; Auto-Deploy still off |

## Gates (`ops/release.sh`, audit in `~/BillieWeather-Releases/audit/<commit>/`)

| Gate | Result |
| --- | --- |
| preflight | commit on `origin/main`; Render `web` on `main`, Auto-Deploy off; PostgreSQL 18 tools |
| backup | Production identity over verify-full TLS: `ep-raspy-sound` / `neondb` / `neondb_owner`, PG 18.7, no marker, 0 users, 160 Rails and 2 Identity migrations. Owner-only dump (0600 in 0700), 286 203 bytes, sha256 `e3929dae76b2e34f…`, with a manifest. **There is no GPG key on this Mac, so the dump is access-controlled, not encrypted** |
| rehearse | full restore into a disposable socket-only PostgreSQL 18 cluster: 61 tables and 164 rows match. Same procedure there: 12 migrations in 10.0 s, 6 new tables, existing rows unchanged, `billie:release:check` passed as `billie_rails_runtime`, Identity schema check passed, role privileges exactly as required |
| tests | exact snapshot of the tree, isolated cluster: Rails 978 tests, 0 failures, 0 errors, 2 skips (Bullet Train scaffold). Vitest 1 334 passed, the 13 Chrome OCR tests run separately and passed. tsc and vite build ok. Identity pytest 139 passed. cargo 47 passed |
| migrate | Neon restore branch `release-restore-20261129-081246` (`br-curly-star-bdeahw0b`, no compute) taken first. Then marker `production/billieweather-production-sparkling-sun-34139417`, 12 migrations in 35.1 s, runtime roles `billie_rails_runtime` and `billie_identity_runtime`. Afterwards: 172 migrations, rows 164 → 176 (the 12 new `schema_migrations` rows only) |
| deploy | `BILLIE_SECRET_KEY_BASE` was 44 characters and the start-up check needs 64+, so it was replaced (the old release signs with `SECRET_KEY_BASE`, untouched; 0 users). Render `DATABASE_URL` now uses the restricted runtime role on the pooler with verify-full. `BILLIE_DB_*` pins and `BILLIE_MODULE_SYNC=1` are set. Start-up: "Rails database target and migration history verified." |
| identity | **blocked**: no Postmark server token or verified sender |
| stable-build, install, acceptance, recovery | **not run** (they depend on Identity) |

Start-up warnings, as expected: the rollback fence is still open (`SECRET_KEY_BASE` kept so that an emergency
rollback to `e4380af` boots), and no email delivery (password resets cannot be sent until Postmark is configured).

## Production checks after deploy

`/up` 200. `/api/client/v1/account` 401 without a token and 401 with a bad token.
`/api/client/v1/module_preferences` 401 without a token. Website sign-up `/users/sign_up` redirects (303) to
sign-in, and `POST /users` is refused. App CORS (`tauri://localhost`) is allowed; a foreign origin gets no
CORS header.

## Migration review (12, all applied)

`20261123000100` module preferences, `20261124000100` preference sync, `20261125000100` user sessions,
`20261126000100` categories (+ nullable `users.finance_categories_seeded_at`), `20261126000300` category
proposals and `20261128000100` sidebar orders all create new tables or nullable columns.
`20261126000200` (materialize categories) and `20261128000200` (sidebar visibility) are data migrations that
insert per existing user; with 0 users they changed nothing, and the legacy tables remain.
`20261128001000`/`001100`/`001200` add NOT NULL columns with defaults. `20261128002000` adds a nullable
`account_subtype` with a check constraint. Nothing drops, renames or narrows, so `e4380af` keeps working on the
new schema.

## Recovery

- Backend: `ops/infrastructure.py rollback e4380af1c9e36c9a3a8c89eb6ac094b67b1c3e0a` (fence open, so it boots).
  Not rehearsed this time; compatibility follows from the additive review above.
- Database: Neon branch `br-curly-star-bdeahw0b`, or the verified dump, restored into an isolated target and
  reconciled before cutover. Never `down` migrations by default: `20261128000200` has an empty `down`, and
  `20261126000200` deletes rows.
- Stable: unchanged (still 0.9.0 build 179, which points at Development; see below).

## Open

1. Postmark (owner): a server token and a verified sender → `ops/release_identity.py create`, pin the URL in
   `ops/release-targets.env`, then `ops/release.sh identity|stable-build|install|acceptance|recovery`.
2. Stable 0.9.0 build 179 stays installed and still talks to Development. The new isolation scans reject it.
   It is replaced only by a Stable build that passes those gates.
3. Rollback fence: delete `SECRET_KEY_BASE` from the Render settings group after Stable acceptance (runbook).
4. A request for `/api/client/v1/ai` reached Production at 08:17:48Z (a route that only exists in the
   unreleased AI runtime). Find which client sent it.
