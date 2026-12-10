# Agent registry

All agents are background subagents of Director session `claude-3413dc26`, which runs Opus.
Every agent follows AGENT-BRIEF.md. Prompts are summarized here; the full scope text is in the
Director's transcript, and each raw file records `scope_covered`.

| ID | Role / workstream | Model | Launched | Output | Status |
| --- | --- | --- | --- | --- | --- |
| L0 | Migration & cross-campaign liaison | sonnet | 2026-12-09 18:00 | MIGRATION-COORDINATION.md, DEFERRED-CONFLICTS.md, raw/ownership.json | done |
| R1 | Coverage inventory (models/controllers/routes/jobs/pages/migrations) | haiku | 18:00 | raw/inventory.json | done |
| A04a | Financial: balances, transfers, cards, refunds, duplicates, pending/posted, opening/historical balances | opus | 18:00 | raw/A04a.json | done |
| A04b | Financial: FX, precision/rounding, net worth, reports, dates/time zones | opus | 18:00 | raw/A04b.json | done |
| A04c | Financial: budgets, recurring, forecast, fixed assets, tax, credits | opus | 18:00 | raw/A04c.json | done |
| A05 | Security: authn/authz/tenant isolation/injection/uploads/Tauri | opus | 18:00 | raw/A05.json | done |
| A03-A15 | DB integrity + jobs/concurrency/sync | opus | 18:00 | raw/A03-A15.json | done |
| A08 | BAIE AI engine | opus | 18:00 | raw/A08.json | done |
| A01-A02 | Architecture + code quality | sonnet | 18:00 | raw/A01-A02.json | done |
| A06-A18 | Frontend UX + product journeys | sonnet | 18:00 | raw/A06-A18.json | done |
| A07 | Performance | sonnet | 18:00 | raw/A07.json | done |
| A09-A10 | OCR + NLP boundaries (read-only, campaign-owned) | sonnet | 18:00 | raw/A09-A10.json | done |
| A11 | Testing & verification | sonnet | 18:00 | raw/A11.json | done |
| A14-A19 | API contracts + privacy/data governance | sonnet | 18:00 | raw/A14-A19.json | done |
| A16-A20 | Backup/resilience (read-only, migration-owned) + dev infra | sonnet | 18:00 | raw/A16-A20.json | done |
| A13 | i18n/l10n | sonnet | 18:00 | raw/A13.json | done |
| A12 | Dependencies (lockfiles only, offline) | haiku | 18:00 | raw/A12.json | done |
| A17 | Tech-debt inventory | haiku | 18:00 | raw/A17.json | done |
| V1 | R4 verification of 9 financial claims (C1-C9) | opus | 18:40 | raw/V1-verification.json | done |
| V2 | R4 verification of 12 non-financial claims (D1-D12) | sonnet | 18:40 | raw/V2-verification.json | done |
| R3a | Native sync + settlements deep audit | opus | 18:55 | raw/R3a.json | done |
| R3b | Client XSS + uncovered pages | sonnet | 18:55 | raw/R3b.json | done |
| R3c | identity-api | sonnet | 18:55 | raw/R3c.json | done |
| R5a | Rails L1 remediation (F1-F5, F7) | sonnet | 19:00 | raw/R5a-remediation.json, commit 081aab7d | done |
| R5b | Client L1 remediation (C1-C4) | sonnet | 19:00 | raw/R5b-remediation.json, commit 081aab7d | done |
| V3 | R4 verification of sync/settlement claims E1-E5 | opus | 19:10 | raw/V3-verification.json | done |
| R6 | Independent review of remediation diffs | sonnet | 19:10 | raw/R6-review.json | done (approve, no blockers) |
| R7 | Fable packaging | opus | 19:15 | FABLE-TASK-BACKLOG.md, FABLE-PROMPTS/ | running |
| D1 | Documentation (confirmed defects, backlog, risks, coverage, deferred) | sonnet | 19:15 | 5 docs | done |

Planned later waves: R3 deep dives on suspicious findings, R4 cross-verification by two independent Sonnet
verifiers (an Opus verifier for financial/security L4), R5 remediation agents (Sonnet, L1 only), R7 Fable
packaging.

## Incidents
- 2026-12-09 ~18:40: agent A13 ran `find`/`grep` that traversed a gem-source directory under `/Library/BillieWeather/production/.../gems` while looking for the i18n gem. It made no writes and read no data or config; the only output was a path warning. This breaches AGENT-BRIEF rule 3 (path forbidden). Impact assessed as none. Later briefs explicitly forbid filesystem searches outside the repo.
