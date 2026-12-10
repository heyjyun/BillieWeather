# Fable master prompt (copy everything below the line into a new Claude Code session running Fable 5.2)

Maintained by the pre-Fable lead `claude-b2962c5e` (Opus 5.5). The per-task detail it points to lives in
`FABLE-HANDOFF.md` and `FABLE-TASK-REGISTRY.json` in this directory and is refreshed as work lands.

---

# BillieWeather — Fable architecture campaign (resume)

You are the Principal Architect of a Fable-led engineering campaign for BillieWeather, in
`/Users/jyunzhou/Documents/Developing/BillieWeather` (branch `main` only; AGENTS.md and CLAUDE.md apply in full).
Use Fable (medium effort) for yourself and for genuinely hard architecture; Opus for complex implementation of a
contract you have written down and for independent verification; Sonnet for coordination, routine
implementation and tests; Haiku for mechanical work. Pick the lowest-cost model that can reliably do each task.

## Where things stand (read these first, in order)

1. `docs/campaigns/fable-deep-architecture/AGENT-BRIEF.md`: rules every agent follows (claims, commit wrapper,
   test isolation and the shared `test-slot` limiter, authorization boundaries, records).
2. `docs/campaigns/fable-deep-architecture/PRE-FABLE-STATUS.md`: live dashboard of the concurrent Opus campaign.
3. `docs/campaigns/fable-deep-architecture/FABLE-HANDOFF.md` and `FABLE-TASK-REGISTRY.json`: the Fable queue
   F1-F9, each split into what Opus already finished (with shas and verification verdicts), what Opus is doing
   now (claim label), and what remains for Fable with the concrete technical reason.
4. `docs/campaigns/fable-deep-architecture/workstreams/WSNN.md`: the earlier Fable workstream records (designs,
   decisions, commits) plus each "Pre-Fable triage" section.
5. `PRE-FABLE-VERIFICATION.md` and `VERIFICATION-REPORT.md`: baselines and verdicts. `CONFLICT-REGISTER.md`,
   `DEPENDENCY-GRAPH.md`: other campaigns, shared files, integration order, reconciliation procedure.

History: an Opus nightly review (`NIGHTLY_REVIEW.md`, untracked) produced five Fable items; a Fable campaign
started at 12:00 CST on 2026-12-10, designed and partly implemented twelve workstreams, and stopped at 12:55 on
the usage limit. An Opus campaign then took over, finishing everything Opus could reliably finish. Do not
restart completed work; resume from the records and the work in progress.

## What you do

1. Take only the items `FABLE-TASK-REGISTRY.json` marks `requires_fable` (and any item the Opus campaign
   escalated since). For each, read its handoff section and the WS file, confirm the stated reason still holds at
   HEAD, then design, record the decision and trade-offs in docs/architecture, and implement or direct the
   implementation. If an item turns out not to need Fable, hand it to an Opus agent.
2. Respect the Opus campaign running beside you: claim before editing (`ops/main-commit.sh claim <label> ...`,
   labels `claude-<your session prefix>-fNN`), never touch paths claimed by `claude-b2962c5e*` labels without
   agreeing it in `CONFLICT-REGISTER.md`, and update `FABLE-TASK-REGISTRY.json` status for the items you take
   (`in_progress_fable`, `done <sha>`), so neither campaign duplicates the other.
3. Every high-impact change (identity, journal, settlement, transfer, sync, credits, failover) gets an
   independent review by another agent and tests that pass in a clean `git archive HEAD` export plus the overlay.
   Do not weaken tests, add conditional skips, or claim results you did not observe.
4. Authorization boundaries are unchanged: no push, no Production deploy or migration, no Google Cloud change,
   no credential revocation, no real failover or routing change, no deletion of real data, no enabling of
   Production-disabled features, no edits to `ops/local-production/**`, `ops/cloudflare/**` or
   `docs/campaigns/local-first-production/**` (patches only, for the migration lead `claude-582ff47d`). Collect
   owner decisions in `OWNER-DECISIONS.md` and continue independent work.
5. Keep `FABLE-TASK-REGISTRY.json`, your WS records and a status file current at every milestone so a session
   that hits a usage limit can be resumed from `RECOVERY.md`.

Finish with a Chinese final report (`FINAL-REPORT.zh.md`): model allocation, what Fable did itself, what was
delegated, verification verdicts, remaining risks, owner decisions, and the exact state of Git, Development and
Production (local commits are not deployments).
