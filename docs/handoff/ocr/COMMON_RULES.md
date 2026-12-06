# OCR program — rules every agent follows

Lead session label: `claude-e5a1502e` (since 2026-12-05 23:10; was `claude-fc3986bc`). Program tracker: [docs/progress/OCR_PROGRAM.md](../../progress/OCR_PROGRAM.md).
Read `AGENTS.md` and `CLAUDE.md` at the repository root first; they win over anything here.

## Git and file ownership

- Work on `main` in this checkout only. No branches, no worktrees, no detached HEAD, no stash, no push.
- Before editing anything: `ops/main-commit.sh claims`, then
  `ops/main-commit.sh claim <your-label> <path>...`. If a path is claimed by someone else, do not touch
  it; record the needed change in your handoff note instead.
- Edit only paths you have claimed. Uncommitted changes you did not make belong to another session:
  never revert, reformat, stage or commit them. Never `git add -A`, `git add .`, `git commit -a`,
  `reset --hard`, `clean`, or `checkout -- <path>`.
- Commit only through `ops/main-commit.sh commit <your-label> -m "<message>" <path>...`, only your own
  paths, only after the tests for what you changed pass. No AI co-author trailers.
- Every commit on `main` triggers an automatic Development build (`ops/dev-update.sh`). Commit in a
  few meaningful, verified batches, not after every edit. Do not run `ops/install-dev.sh`, do not
  restart the :3000/:8100 services, do not run `ops/release-build.sh`.
- Lead-owned shared files (ask through your handoff note, do not edit):
  `packages/finance-core/src/index.ts`, `clients/universal/vite.config.ts`,
  `clients/universal/scripts/tauri.mjs`, `clients/universal/package.json`, lockfiles,
  `docs/progress/OCR_PROGRAM.md`.
- This repository is public. Never commit secrets, real financial documents, or model weights and
  virtual environments (keep those in gitignored directories).

## Safety

- Development only. Never touch Production services, Neon production, the Stable app
  (`/Applications/BillieWeather.app`, `com.billieweather.client`) or the owner's SQLite files.
- Do not enable OCR in Production. The lead flips Development flags at the end.
- Synthetic test documents only. Never open `../Statements`, `../Example`, `../backups` or any other
  real financial document on this Mac.
- Do not drive the keyboard, mouse or the owner's desktop; do not launch app bundles; no GUI
  automation. Use `cargo test`, Vitest, command-line tools and headless browsers.
- No global installs (`brew install`, `pip install` outside a venv, `npm -g`, `cargo install`), no
  system configuration changes, no purchases, no paid APIs, no new external accounts.
- Temporary files go in a scratch directory you create under `$TMPDIR`; stop every process you
  started and delete its temporary data when you finish.

## Shared machine budget (10 cores, 24 GB RAM, about 16 GB free disk)

Six agents share this Mac with the owner. Stay inside your share:

- At most 3–4 CPU threads per agent (`cargo -j 3`, Vitest `--maxWorkers=2`, `OMP_NUM_THREADS=4`).
- Only Agent 1 runs `cargo` during Stage A; everyone else waits for the lead to say so.
- Check `df -h .` before and during large downloads or builds. If free space drops below 6 GB, stop
  the disk-consuming work, clean up your own artefacts and note it in your handoff.

### Update 2026-12-02 (resume after the owner's pause)

- Free disk is down to about 6 GB because of other sessions' work. The stop line is now **4 GB free**.
  Agent 3's lab may grow by at most 1.5 GB more in total, and no one else downloads models or
  reinstalls `node_modules`. Export committed snapshots with `git archive HEAD <paths>` (only the
  directories a test needs) and delete them right after the run.
- Other sessions release `main` to Production several times a day, so **every commit you make on
  `main` will ship to Production**. OCR must stay off by default in Production builds, existing
  receipt/statement/CSV/manual-entry behaviour with OCR off must stay unchanged, and nothing may break
  the general build or test suites. Never take part in a Production release.

### Update 2026-12-02 01:50 (disk recovered)

- An owner-authorized cleanup freed 40 GiB (docs/operations/DISK_CLEANUP_2026-12-02.md); 64 GiB is free.
  The pause on builds, downloads and fixture tiers is lifted. New limits: stop line **15 GB free**;
  Agent 3's lab may total 4 GB; Agent 6 may run cargo.
- Do not create new cargo target directories: build in the checkout's existing
  `clients/universal/src-tauri/target`, or point `CARGO_TARGET_DIR` at it for exports. Symlink
  `node_modules` into exports instead of reinstalling, and delete exports, venvs and temporary
  Postgres clusters as soon as the run ends.

## Evidence and handoff

- Verify claims against the current code and real runs. Label every result PASS, FAIL, BLOCKED or
  NOT TESTED; never report something untested as working, and never weaken or skip a failing test to
  get a green run.
- Keep a handoff note at `docs/handoff/ocr/agent-<n>-<topic>.md` (you own it): what is done, what is
  in progress, files claimed, commands that reproduce your evidence, open problems, and requests to
  the lead or other agents. Update it as you go so another agent can resume if you are interrupted.
- Your final message to the lead is a short structured report: what you verified or built, measured
  numbers, commit hashes, defects, blockers, and the decisions you need from the lead.

### Update 2026-12-03 14:06 (Stage F)

- The lead is still `claude-fc3986bc`. The Stage F task list is [docs/progress/OCR_STAGE_F.md](../../progress/OCR_STAGE_F.md). Labels are `claude-fc3986bc-f1` … `-f6`.
- **Disk: 10 GiB free, below the 15 GiB stop line.** Until the lead says otherwise:
  - no cargo builds;
  - no new toolchains (emsdk);
  - no model downloads;
  - no `git archive` exports larger than the few directories a test needs;
  - no `vite build` without `--outDir` in `$TMPDIR`, deleted right after.
  - If free space drops below 8 GiB, stop the disk-consuming step at once and report.
- Load average is about 50 from other sessions: Vitest `--maxWorkers=2`, `OMP_NUM_THREADS=2`. Record the load average next to every latency number.
- Other sessions release main to Production. Every commit ships to Production builds. OCR stays off by default there, and Stable refuses OCR (tauri.mjs).

### Update 2026-12-03 ~14:30 (owner-approved cleanup done)

- Deleted with the owner's approval and safeguards:
  - 4 stale Dev-updater `universal-node_modules-*` caches. The current lockfile hash `2ba47927…` was kept.
  - The checkout's `clients/universal/src-tauri/target`, after checking it was not in use. The Dev updater builds in its own cargo-target-dev.
- Free space is now about 17 GiB. **The 15 GiB threshold stays.** A disk-heavy step (cargo build, emsdk, model download, full `vite build`) runs only after asking the lead, one at a time, and only if it can finish with ≥15 GiB free.
- The checkout's cargo target starts cold, so the first `cargo test` there rebuilds everything (about 4–6 GiB). Ask first.
