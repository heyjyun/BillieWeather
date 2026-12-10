# Handoff: project-wide audit campaign

Resume point for any new Claude Code conversation or account. Read in this order:
1. `AGENT-BRIEF.md`: hard rules for all audit work, including read-only mode, the forbidden runtime list and the output schema.
2. `CAMPAIGN-STATE.json`: round status, commit policy and the migration protocol.
3. `AGENT-REGISTRY.md`: which workstreams finished and which raw files exist.
4. `MIGRATION-COORDINATION.md` / `DEFERRED-CONFLICTS.md`: what is owned by others.

## Resume procedure
1. `cd /Users/helloworld/Documents/Develop/BillieWeather && python3 -I ops/agent-census.py`. Check whether the
   migration lead (`claude-582ff47d` or its successor in docs/campaigns/local-first-production/STATE.md) is in the
   cutover window. If it is, do not commit to main.
2. `ops/main-commit.sh claims`. Re-claim `docs/audits/project-wide-audit` under your own label (`claude-<8 chars>`)
   only if no live session holds it. Never admin-release another session's claim.
3. Compare `wave*_outputs_expected` in CAMPAIGN-STATE.json with the files in `raw/`. Relaunch only the missing
   workstreams, using the prompts recorded in AGENT-REGISTRY.md and the rules in AGENT-BRIEF.md.
4. Continue from the first round in CAMPAIGN-STATE.json that is not `done`.

Automatic recovery after usage limits is **not** configured for this campaign. No supervisor or launchd job
exists for it, by design: the migration campaign owns the machine's supervisor slot. Resume manually as above.

## State at 2026-12-09 ~19:50 CST (end of the Director's first session)
- Rounds R1–R8 are done. Code fixes are in **081aab7d** on main (deployed to Dev, not in Production). The report is in MASTER-AUDIT-REPORT.zh.md and EXECUTIVE-SUMMARY.zh.md.
- **The Production cutover window was OPEN when this was written.** The audit is frozen: no commits, no tests. The docs in this directory are **uncommitted**.
- To resume, do the items in `CAMPAIGN-STATE.json` → `pending_after_window`, in order. The first step is to confirm the window is closed: a message from the migration
  lead, or docs/campaigns/local-first-production/STATE.md showing C9/C11 complete.
- Hold until the migration lead lifts it: `app/models/concerns/finance/journal_source.rb`, `lib/billie_job_guard.rb`.
- Fable work: give one prompt from FABLE-PROMPTS/ to a new session. Start with FT-1 after the cutover is stable. FT-6 is design-only until its gates pass.
- Probe evidence used by the prompts: FABLE-PROMPTS/evidence/ (synthetic; adapt the scratch paths).
