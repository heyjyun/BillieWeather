# Task 01: agent ownership

Campaign: Financial Data Consistency & Materialization Engine. All agents work on `main` through claims; no branch, no worktree, no push. The lead adds rows as agents are started. Commit through `ops/main-commit.sh commit <label> -m ... <paths>`.

| Agent | Label | Model (as run) | Role | Owned paths |
| --- | --- | --- | --- | --- |
| Lead | `claude-eeacfe1b` | Fable 5.2 | Architecture, change signal and installer, engine core (refresher, readers, converted facts, verifier), migrations, benchmarks, campaign records | `lib/billie_finance_signal.rb`, `app/services/finance/materialization*`, `app/services/finance/flows.rb`, reader integrations, both migrations, `db/schema.rb` (claimed per migration), `docs/campaigns/task-01/*` |
| Coordination | `claude-eeacfe1b-coord` | Sonnet 5.5 | Cross-campaign state, announcements | `CROSS-CAMPAIGN-COORDINATION.md`, `AGENT-OWNERSHIP.md`, appended section in `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` |
| Consistency tests | `claude-eeacfe1b-cons` | Sonnet 5.5 | Engine scenarios against the oracle, real write paths, randomized mutations, concurrency, fault injection | `test/consistency/engine_*_test.rb`, `test/consistency/support/engine_helpers.rb` (commit 6d26f61c) |
| Currency precision | `claude-eeacfe1b-cur` | Sonnet 5.5 | Workstream H audit and foundations | `CURRENCY-PRECISION.md`, `app/services/finance/money_units.rb`, its tests and fixture (commits f977abf9, 46459315) |
| Statement format | `claude-eeacfe1b-stmt` | Sonnet 5.5 | Workstream G design and value object | `CANONICAL-STATEMENT-FORMAT.md`, `app/services/finance/statement_document.rb`, its test (commit ea08f022) |

Model allocation as run: the lead (Fable) wrote the design, the triggers, the engine, the converted-facts layer and
their core tests. Three Sonnet agents did bounded, independently verifiable work from written briefs, and one Sonnet
agent did coordination. No Opus escalation and no Haiku task was needed. All agents have finished and released
their claims.

Rules: claim individual files before editing; release claims when done; never touch other sessions' uncommitted changes (for example `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`); no Co-Authored-By or AI trailers in commit messages (project rule).
