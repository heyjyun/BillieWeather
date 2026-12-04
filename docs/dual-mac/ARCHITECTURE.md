# Dual-Mac architecture

**Update, owner decision 2026-12-04: a second physical Mac is optional, not required.** Everything below
describes the two-physical-Mac setup because it's one valid way to get the isolation the release
tooling needs — not because a second computer is the only way to get it. The actual guarantee is a
separate `$HOME` with no access to the real Stable app's data, which a second *local macOS user account
on the same Mac* provides just as well; see [SINGLE_MAC_BUILD_USER.md](SINGLE_MAC_BUILD_USER.md) for
that path, including why it's exactly as safe (with a regression test proving it).

Two computers, one shared Git branch. Source moves only through GitHub (`origin/main`); release
folders move separately. The only shared service is the **Neon Development project** (synthetic data),
which each Mac reaches with its own Neon sign-in. No `.env` file, Keychain item or real database is shared.

| | Mac mini — main development | MacBook Air — daily use + occasional development |
| --- | --- | --- |
| Purpose | engineering, full tests, builds, DMG packaging, overnight agents | the stable BillieWeather app and the person's own books; small source changes |
| Source | clone of `main` (main-only; no other branches) | clone of `main` (main-only; no other branches) |
| Toolchain | Ruby 4.0.10, Node 24, Rust ≥1.94, uv/Python, PostgreSQL 18, CLT | whatever the change needs; the full suite runs on the mini |
| Databases | Neon branch `development` (shared, synthetic) or the isolated cluster (`bin/billie-local`, socket only) + Dev SQLite under `com.billieweather.client.dev` | the app's SQLite under `com.billieweather.client`; development servers on the Neon branch `development` |
| Apps | the Dev app only (`com.billieweather.client.dev`) | `/Applications/BillieWeather.app` (`com.billieweather.client`) |
| Servers | Development servers (Rails :3000, identity-api :8100) or the isolated cluster (Rails :38530, identity-api :38531, `ops/dev-services.sh`) | see "Stable servers" |
| Agents | Claude Code / Codex via `ops/agent-run.sh`, tmux, launchd recovery; commit locally, never push | interactive sessions only |

```
  Mac mini ─┐                                   ┌─ MacBook
  fetch,    │   commits directly on main         │  fetch,
  ff-only   ├──────────► origin/main ◄───────────┤  ff-only
  push      │                │                   │  push
            │                ├──► tag vX.Y.Z ──► ops/release-build.sh (mini) ──► ~/BillieWeather-Releases/X.Y.Z/
            │                │                                                   └► MacBook: ops/install-stable.sh
            │                └ ─ ► Render web: manual deploys only (Auto-Deploy Off) — see RELEASE_WORKFLOW.md
```

Git synchronization and Render deployment are separate: a push to `main` does not deploy (Render
Auto-Deploy is Off; a person starts each production deploy). See
[RELEASE_WORKFLOW.md](RELEASE_WORKFLOW.md#render-deployment-separate-from-git-sync).

## Branches and tags

- `main` — the only branch, the place all development happens, and the source of every environment.
  Both Macs fetch it, fast-forward to it, and push to it without force after checking for divergence.
- No other branch, temporary or permanent (main-only policy since 2026-11-28; see
  [AGENTS.md](../../AGENTS.md)). Concurrent sessions are coordinated with `ops/main-commit.sh` (file
  claims and a serialized commit lock), not with branches. GitHub holds only `main`. The integration, audit, release and rollback
  branches of November 2026 were consolidated into `main` and deleted on 2026-11-26, and the `dev/*`
  branches on 2026-11-28.
- Rollback targets are commits in `main`'s history, not branches: the session-safe rollback release
  `dbd85e7` is reachable from `main` through a content-free merge (see RELEASE_WORKFLOW.md).
- `vX.Y.Z[-pre]` annotated tags on `main` — a release; `ops/release-build.sh` only builds at a tag.
  Development (and the Dev app) and Production (and the Stable app) each run a specific `main`
  commit or tag. There is no QA environment (removed 2026-11-28; see
  [QA_DECOMMISSION_2026-11-28.md](QA_DECOMMISSION_2026-11-28.md)).
- `archive/<date>/*` tags — local-only markers of retired branch tips (not on GitHub). New archive tags
  are not created: anything worth keeping is merged into `main` before a branch is deleted.
- `checkpoint/*` tags — local safety points before risky work; not pushed unless asked.

Details and the current branch inventory: [GIT_SYNC.md](GIT_SYNC.md).

## Isolation guarantees (summary)

1. **Bundle identifier separates data.** The shipped app owns `~/Library/Application Support/com.billieweather.client` and its Keychain service; the Dev app has `…client.dev` with its own folder and Keychain item. A debug build refuses to run as the shipped identifier, and a bundle whose Info.plist and binary identifiers differ refuses to start (`src-tauri/src/variant.rs`).
2. **The development Mac has no real data.** `ops/doctor.sh` fails if the shipped app's database exists there. On the MacBook, development never opens the shipped app's database.
3. **Servers cannot reach production.** Development and tests refuse the production Neon endpoint outright; a remote development database must be the pinned `development` branch and prove it on every connection with its `billie_release.target` marker ([DATABASE_ISOLATION.md](DATABASE_ISOLATION.md#shared-neon-development-branch-since-2026-11-26)). `bin/billie-local` builds `DATABASE_URL` itself, verifies database name, data directory, socket-only listening and role, and refuses to run beside `.env` files. In production, `config/database.yml` and `billie:release:check` refuse any URL that is not the approved Neon target (see RELEASE_WORKFLOW.md).
4. **No session drives a native app GUI.** Native-shell behavior is covered by `cargo test`; UI behavior by Vitest and the Vite client in a headless browser. No extra app bundle is built for testing.

Details: [DATABASE_ISOLATION.md](DATABASE_ISOLATION.md).

## Stable servers — a decision for the owner

The installed 0.1.0 and the 0.9.0-beta.1 candidate both sign in through **`localhost:3000` and
`localhost:8100` on the MacBook**. Those are the development servers in `billieweather/`. Since
2026-11-26 they use the Neon **development** branch, not production. So the installed app now signs in
to development accounts only; the existing production account cannot sign in through them, and its
local SQLite book (bound to that account's owner id) stays untouched until a hosted production
sign-in exists (option A) or the owner decides otherwise.

The local ledger (transactions, statements) stays on the device; the servers hold accounts and
sessions (and web data if synced). The options:

| Option | MacBook needs a toolchain | Works when the mini is off | Cost / authorization |
| --- | --- | --- | --- |
| A. Hosted account servers (Render + Neon, already described in `render.yaml` and `docs/audits/render-neon-release-runbook.md`) | no | yes | paid hosting; needs your authorization |
| B. Mac mini serves the stable account servers over Tailscale (separate "stable" service, not the dev stack) | no | **no** — sign-in fails | free; MacBook depends on the mini |
| C. Point localhost servers on the MacBook at production again | **yes** | yes | free; development would write to production again — refused by the guards since 2026-11-26 |

`ops/release-build.sh` accepts only HTTPS, non-loopback servers (a local Stable build needs
`scripts/tauri.mjs build` with `BILLIE_ALLOW_LOCAL_SERVERS=1` on purpose). Recommendation: **A** for independence. Until you decide, keep the
installed 0.1.0 and its servers untouched.
