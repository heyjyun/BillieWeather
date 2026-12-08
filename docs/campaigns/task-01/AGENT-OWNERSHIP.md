# Task 01: agent ownership

Campaign: Financial Data Consistency & Materialization Engine. All agents work on `main` through claims; no branch, no worktree, no push. The lead adds rows as agents are started. Commit through `ops/main-commit.sh commit <label> -m ... <paths>`.

| Agent | Label | Model (as run) | Role | Owned paths |
| --- | --- | --- | --- | --- |
| Lead | `claude-eeacfe1b` | Fable | Architecture, engine core, triggers and installer, invariants, migration | `app/services/finance/engine/**`, `test/services/finance/engine/**`, `test/consistency/**` additions, the Rails migration, `db/schema.rb` (claim first), `docs/campaigns/task-01/` (files other than the two below) |
| Coordination | `claude-eeacfe1b-coord` | Sonnet 5.5 | Cross-campaign state, announcements, recheck at checkpoints | `docs/campaigns/task-01/CROSS-CAMPAIGN-COORDINATION.md`, `docs/campaigns/task-01/AGENT-OWNERSHIP.md`, appended sections in `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` |
| (further rows added by the lead) | | | | |

Rules: claim individual files before editing; release claims when done; never touch other sessions' uncommitted changes (for example `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`); no AI trailers in commit messages other than those the harness requires.
