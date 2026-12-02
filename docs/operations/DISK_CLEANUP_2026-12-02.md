# Disk cleanup audit — 2026-12-02

Scope: Claude Code session scratchpads on the shared development Mac, under
`<base>` = `/private/tmp/claude-501/<project-slug>/`. Only reproducible build output and
package caches were deleted. No source trees, databases, logs, credentials or evidence
were removed, no process was stopped, and nothing outside `<base>` was touched.

## Result

| | Free on `/System/Volumes/Data` (`df`) |
|---|---|
| Before (01:31) | 27 Gi (28,078,144 KiB), 94 % used |
| After (01:45) | 64 Gi (66,998,236 KiB), 85 % used |

Deleted by `du` measurement: 42,577,492 KiB = **40.6 GiB**. The `df` delta is 37.1 GiB;
the difference is other sessions writing during the run (a release cargo build and several
test runs were active).

Note: the task brief quoted about 2.7 GB free; the first `df` of this run already showed
27 Gi. Nothing had yet been removed from the three scratchpads at that point, so the
earlier figure was either a transient low or a misreading. The numbers above are measured.

## Original usage by category

| Scratchpad (session) | Total | Cargo target dirs | node_modules (real) | Python venvs | Postgres clusters | Source exports, dist, logs, misc |
|---|---|---|---|---|---|---|
| `35628a2c…` (last write 30 Nov 13:34) | 25.2 GiB | 24.41 GiB (5 dirs) | 0 (symlinks to the repo) | 0 | 0 | 0.76 GiB |
| `9b2e18d2…` (last write 30 Nov 21:03) | 11.1 GiB | 7.16 GiB (2 dirs) | 1.29 GiB (4 dirs) | 0.12 GiB (2) | 0.44 GiB (1 live, 2 stopped) | 2.06 GiB |
| `d154b8cf…` (last write 29 Nov 02:33) | 8.0 GiB | 6.40 GiB (3 dirs) | 1.11 GiB (4 dirs) | 0.12 GiB (2) | 0 | 0.38 GiB |

No `.git` checkouts, app bundles, DMGs, database dumps or models were found in any of the
three. Source trees are `.git`-less exports/snapshots of the repository.

## Deleted

All paths are relative to `<base>/<session>/scratchpad/`. Each was a real directory (not a
symlink), had no open files (`lsof`), no process cwd inside, and no file modified in the
previous 3 hours.

`35628a2c-6714-416d-b44d-f2589b16f40a` — 24.41 GiB, cargo debug target dirs (`CACHEDIR.TAG` present):

| Path | KiB |
|---|---|
| `target` | 8,146,076 |
| `target-coord` | 3,915,180 |
| `review/target` | 4,346,816 |
| `final/target` | 4,262,584 |
| `verify/target` | 4,927,372 |

`9b2e18d2-f4c5-4f03-b595-bb445fad81e3` — 8.56 GiB:

| Path | Category | KiB |
|---|---|---|
| `cargo` | cargo target | 3,080,152 |
| `a4/cargo` | cargo target | 4,423,008 |
| `auth/clients/universal/node_modules` | node_modules | 338,024 |
| `snaphead/clients/universal/node_modules` | node_modules | 338,024 |
| `a3/snap/clients/universal/node_modules` | node_modules | 338,024 |
| `a1/app/clients/universal/node_modules` | node_modules | 338,024 |
| `a6/e654d3d/services/identity-api/.venv` | Python venv | 62,520 |
| `a6/rc-53a57af/services/identity-api/.venv` | Python venv | 62,516 |

`d154b8cf-2890-46aa-9084-3ea8edd232e3` — 7.63 GiB:

| Path | Category | KiB |
|---|---|---|
| `capcheck/release` | cargo target (release) | 1,552,004 |
| `suite-head/target` | cargo target | 2,578,456 |
| `suite-34d15e6/target` | cargo target | 2,578,500 |
| `suite-head/identity-venv` | Python venv | 62,508 |
| `suite-34d15e6/identity-venv` | Python venv | 62,512 |
| `suite-head/src/node_modules` | node_modules | 228,224 |
| `suite-34d15e6/src/node_modules` | node_modules | 228,224 |
| `suite-head/src/clients/universal/node_modules` | node_modules | 354,372 |
| `suite-34d15e6/src/clients/universal/node_modules` | node_modules | 354,372 |

## Retained (about 3.6 GiB across the three scratchpads)

- **In use by live processes**
  - `9b2e18d2…/scratchpad/pg` (0.13 GiB): a Postgres postmaster started 30 Nov is still
    running on this data directory. Not touched, not stopped.
  - `35628a2c…/scratchpad/sb` and `explore` (under 1 MiB): a mock HTTP server started
    30 Nov is still running from `sb/tools` and writing into `explore`.
- **Stopped Postgres clusters** `9b2e18d2…/scratchpad/a3/pg/data` (70 MiB) and `a6/pg/data`
  (256 MiB): very likely disposable test clusters, but their contents were not inspected,
  so they were kept.
- **Source exports and snapshots without `.git`** (all three scratchpads; `snap*`, `coord`,
  `rails`, `review/src`, `*/tree`, `auth`, `rc`, `cleanhead`, `snaphead`, `a1`–`a6`,
  `pre-about`, `suite-*/src`): they could not be tied to a commit without a per-file
  comparison, and several look like working copies with edits. Kept in full, including
  their `log/` and `tmp/` (about 0.8 GiB in total), encrypted credential files and one
  key file inside an export. The `node_modules` entries left in them are symlinks into the
  repository and were left alone.
- **Test and build logs, vitest/rails output, small scripts, Vite `dist` outputs**
  (about 0.2 GiB): possible verification evidence; small.
- **`tasks/` directories** of all sessions.
- **Everything else**: other session directories under `<base>` (largest 2.2 GiB, 1.5 GiB,
  1.3 GiB — one of them has a live Postgres) and `$TMPDIR` (3.2 GiB) were sized but not
  cleaned, because the target was already exceeded. Two more live Postgres clusters exist
  under `/private/tmp/billie-roadmap.*` with a Puma server; out of scope and untouched.

## Session liveness

No running `claude` process referenced the three session ids; their transcripts were last
written on 30 Nov 22:40 (two) or are absent (one). The two leftover processes above
(Postgres, mock server) are orphans of those sessions. Stopping them is an owner decision;
once stopped, `9b2e18d2…/scratchpad/pg` can go too.

## Recommendations

1. **Shared cargo target.** Ten separate target dirs for the same Tauri crate accounted for
   38 GiB of the 44 GiB. Verification builds of exported trees should set
   `CARGO_TARGET_DIR` to one shared, clearly disposable cache directory (per profile), or
   use `sccache`, instead of a fresh target per export.
2. **Sessions clean up after themselves.** After a verification run, remove the export's
   `target`, real `node_modules`, venvs and `tmp/`, keeping only logs and the summary.
   Prefer symlinking `node_modules` to the repository (already done in most exports) over
   reinstalling.
3. **Stop what you start.** Temporary Postgres clusters and mock servers should be shut
   down by a trap at the end of the script that started them; two-day-old orphans were
   still holding directories open.
4. **Periodic sweep.** A daily job over `<base>/*/scratchpad` for sessions with no write in
   N days (suggest 2) that deletes only directories containing `CACHEDIR.TAG`, real
   `node_modules` directories and `pyvenv.cfg` venvs, after the same checks used here
   (no open files via `lsof`, no live `postmaster.pid`, nothing modified in 3 hours, never
   follow symlinks). Source trees, databases and logs stay for a human decision.
5. **Free-space guard.** Have build scripts refuse to start a fresh target below a
   free-space threshold (for example 15 GiB) and print the largest scratchpads instead.
