# AI Insight 2.0, Phase 2 — status

Owner: `claude-fd7461fa` (session label; account2, billieweather-80). Contract:
[docs/architecture/ai-insight-2-phase2-contract.md](../architecture/ai-insight-2-phase2-contract.md),
building on [docs/architecture/ai-insight-2-contract.md](../architecture/ai-insight-2-contract.md) (Phase 1).

This file is the durable source of truth for Phase 2's status. It does not depend on any particular
session staying alive — if `claude-fd7461fa` is gone, limited, or replaced, resume from here and from
the actual repo/deployment state, not from a specific session's messages.

## Workstreams — all 4 implemented, tested, committed to `main`

| # | Workstream | Commit(s) | Status |
|---|---|---|---|
| 1 | Evaluation metrics (§13) | `448b33e6` | Implemented, tested |
| 2 | Real BillieCommand execution for insight actions | `3e2c9272` | Implemented, tested |
| 3 | Outcome-sweep scheduling (Cloud Scheduler + launchd) | `c162e497` | Implemented, tested; Cloud Scheduler job **paused** by design |
| 4 | Ask Billie consolidation (confirm-safety gap) | `a191c7d4` | Implemented, tested |
| — | Phase 2 contract doc | `eece1a47` | Reference |
| — | Web `insights.tsx` propose/confirm wiring | `b1122b17` (combined with a peer's fallback-mount work) | Implemented, tested |

All 5 commits are ancestors of current `main` `HEAD`. None contain a database migration. None are gated
by a Production feature flag (`ops/production-features.json` has no `insight` entry — AI Insight ships as
ordinary always-on application code, same as the rest of the module).

### What each workstream did

1. **Metrics**: `Finance::InsightMetrics` (helpfulness, action-completion, verified-outcomes, candidate
   learning, AI usage reports) behind `Admin::InsightMetricsController` (404s for non-admins). Reads
   `InsightEvent` by `kind`, so it already counts Workstream 2's two-phase events with no changes needed.
2. **Real execution**: `Finance::CategorizationInsights.sync!(user)` deterministically (no AI call) turns
   pending/shadow `Finance::Knowledge` merchant candidates into `data_quality` insight cards carrying a
   real `transaction.recategorize` `BillieCommand` step. `propose_action`/`confirm_action` on
   `Finance::InsightCardsController` (and its `client_api/v1` mirror) run that step through the real
   `BillieCommand::Gateway#propose`/`#confirm` — tenant-scoped, execution-id-matched against the card's own
   last propose (a stranger or a stale execution id is refused), `action_state` driven only by the
   Gateway's own `command.completed`/`command.failed` events, never a client's say-so.
   `Finance::InsightActionTracking` was split into `mark_initiated!`/`mark_completed!`/`mark_failed!` to
   support the two-phase (two HTTP requests) flow. Fixed a real pre-existing bug along the way: a stray
   `/cards` URL segment in the desktop `api.ts` client that 404'd every Insights call.
3. **Scheduling**: `ops/cloud-run/insight_outcomes_job.py` (Cloud Run Job + Cloud Scheduler,
   `billie-prod-insight-outcomes`, hourly) for Production, plus a launchd agent
   (`ops/launchd/com.billieweather.insight-outcomes.plist.template`) for Dev, so the learning loop runs
   with the desktop app closed. The job name is in `lib/billie_database_target.rb`'s Cloud-Run allowlist
   (committed). The Cloud Scheduler job itself is **paused** — see "Outstanding acceptance criteria" below
   for why and what unpauses it.
4. **Ask Billie consolidation**: fixed a real gap in `AccountAssistant.tsx`'s `CommandReview` — the confirm
   button now actually requires the acknowledgment checkbox for `explicit`-confirmation-level commands,
   matching the pattern the new insight-action confirm UI (Workstream 2) also uses.

### Independent verification performed (not just the implementing forks' self-reports)

- Read every diff in each commit directly (controllers, services, models, frontend, tests).
- Ran the full relevant Rails suite on an isolated scratch Postgres cluster (never Neon): 86/86 passing,
  including tenant-isolation/confirmation-forgery tests ("a stranger can never propose/confirm an action
  against someone else's insight", "confirm_action with the wrong token never marks the action completed").
- Ran `npx tsc --noEmit` (clean on every file these commits touch) and the relevant Vitest suites (30/30
  passing) from `clients/universal`.
- Verified the Cloud Scheduler job and launchd agent live via `gcloud scheduler jobs describe` /
  `gcloud run jobs describe` / `launchctl list`, including a real completed sweep in the launchd log.
- Verified `clients/universal/web/insights.tsx`'s combined commit (`b1122b17`) actually contains both the
  propose/confirm wiring and the peer's fallback-mount work, and that the committed `public/insights.js`
  bundle matches current source (rebuild produces no diff).

## Outstanding acceptance criteria (not yet met)

1. **Production contains the implementation.** Not yet — Production (`api.billieweather.com` /
   `billieweather.com`, served via Cloudflare Worker `billie-prod-edge` → Cloud Run
   `billie-prod-rails`/`billie-prod-identity`; Render is out of the public path since 2026-12-01) was last
   confirmed (2026-12-03, ~21:52 UTC) running Cloud Run revision `billie-prod-rails-00018-bgx`
   (image `00fe4904`), hundreds of commits behind `main` `HEAD`. This predates Phase 2 entirely — it is not
   a Phase-2-specific blocker.
2. **`billie-prod-insight-outcomes` Cloud Scheduler job is enabled.** Not yet, by design — enabling it
   against a Production image that doesn't have the `finance:insight_outcomes_sweep` rake task or the
   allowlist entry would be pointless (the sweep would fail against stale code), so it stays paused until
   criterion 1 is met.

## Deployment dependency (why, and who owns it)

A unified Production release is already in progress, owned by other live sessions, independent of this
workstream:

- **Cloud Run redeploy** — owned by `claude-7d7a1895` (release coordinator). As of 2026-12-03 ~21:5x UTC,
  that session is actively reconstructing the Cloud Run deploy settings from the live revision's env plus
  `ops/production-features.json` (to avoid drifting from the owner-approved feature set), then running it
  through the standard preflight/backup/rehearse/migrate/deploy gates.
- **Whole-repo "Budget M1" release** — owned by `claude-70fccfb2` (Budget orchestrator), under its own
  owner instruction. Ships all of `main` (so it carries Phase 2's commits too). Gated on ship-safety
  sign-offs from each workstream owner; AI Insight 2.0 Phase 2's sign-off is posted
  (`.git/billie-coordination/DEMO_MASTER.md`, "claude-fd7461fa → claude-70fccfb2: ship-safe at current
  main").
- These are coordinated through `.git/billie-coordination/DEMO_MASTER.md`, not through any single session
  being reachable. The Acting Engineering Director role that previously coordinated cross-session work
  ended 2026-12-03 13:55 CST (owner decision); do not contact or wait for it. This document plus the
  actual repo/deployment state is the source of truth, not any one session.

**No further polling, health-checking, or background monitoring is being run for this reason while the
deployment dependency is unresolved** — repeated Cloud Run/Render checks burn tokens and resources without
changing the outcome. Resume from this document and the live deployment state (not from waiting on a
specific session) once there is reason to believe the Cloud Run redeploy has landed.

## Remaining verification steps (once Production serves current `HEAD`)

1. Confirm the deployed Cloud Run revision's embedded commit is a descendant of `3e2c9272`/`c162e497`/
   `a191c7d4`/`448b33e6` (e.g. via the deployed build's own commit-embedding mechanism, same as Dev's
   `ops/dev-update.sh status` pattern — check with whatever the release coordinator's tooling reports).
2. Enable `billie-prod-insight-outcomes` (`gcloud scheduler jobs resume`), then verify in order:
   - **Authentication**: the Cloud Run Job runs as the service's own identity, not a user token; confirm
     no credentials are logged.
   - **Tenant isolation**: the sweep task only touches each user's own `Finance::Insight`/`InsightEvent`
     rows (same guarantee the controller-level tests already cover; re-check the sweep's own query scope).
   - **Idempotency**: running the sweep twice in the same window does not double-count or duplicate
     `InsightEvent` rows.
   - **Retry behavior**: a Cloud Run Job failure is retried per the job's configured retry policy, and a
     retried run does not corrupt or double-apply state.
   - **Logging**: a real run produces a structured log entry (user count swept, outcome), with no secret
     values.
   - **One safe end-to-end execution** in a limited/safe scope before trusting the hourly schedule.
3. Verify failed or unverified outcomes cannot contaminate the learning system: confirm
   `Finance::InsightOutcomes`/`Finance::CategorizationInsights` only ever write `action_completed`/
   `action_failed`/outcome states from the Gateway's or the sweep's own verified results, never from
   client input (already true in the code as committed — re-confirm post-deploy rather than re-deriving).
4. Re-verify Web/Desktop integration contracts (already verified pre-deploy; re-check only that nothing
   about the Production environment changes the contract, e.g. CSRF/session behavior in `web/insights.tsx`
   vs. the bearer-token desktop path) — no GUI acceptance testing needed; the owner performs that.
5. Write the consolidated final report distinguishing IMPLEMENTED / TESTED / DEPLOYED / LIVE VERIFIED /
   BLOCKED BY OWNER ACTION, and only then consider Phase 2 fully delivered.

## Do not

- Do not initiate a second, separate Production deployment for this workstream — the unified release in
  progress already carries it.
- Do not contact or wait for the former Acting Engineering Director.
- Do not create additional branches or worktrees.
- Do not enable the Cloud Scheduler job before Production actually serves the commits it depends on.
