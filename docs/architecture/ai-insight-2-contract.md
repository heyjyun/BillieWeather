# AI Insight 2.0 — shared API contract (draft, orchestrator-authored 2026-12-03)

Written so the frontend, backend, BAIE and sync workstreams can build in parallel against the same
shapes. Backend-independent of Rails specifics per the owner's request (works for the eventual Python
backend migration too): plain JSON, no ActiveRecord leakage.

## Insight card (JSON shape)

```json
{
  "id": "123",
  "kind": "general",
  "category": "cash_flow",
  "priority": "high",
  "title": "...",
  "description": "...",
  "evidence": [{"label": "...", "value": "..."}],
  "explanation": "...",
  "impact": {"amount_cents": 12000, "currency": "USD", "direction": "savings"},
  "recommended_action": {"type": "...", "label": "...", "requires_confirmation": true},
  "context": {"...": "..."},
  "data_freshness": {"as_of": "2026-12-03T00:00:00Z", "coverage": "last_90_days"},
  "generated_at": "2026-12-03T00:00:00Z",
  "generation_meta": {"model_version": "...", "prompt_version": "...", "context_version": "..."},
  "confidence": null,
  "feedback": {"rating": "helpful", "reasons": ["clear_explanation"], "note": "..."},
  "action_state": "new",
  "outcome_state": "pending"
}
```

`confidence` is `null` unless a validated confidence mechanism produced it — never render a fake
number. `feedback` is `null` until the user rates the card.

## Routes (Rails side, via `config/routes/ai_insight.rb` + its own initializer — `config/routes.rb`
stays untouched, same pattern as `categories.rb`/`tag_rules.rb`)

- `GET  /app/insights/cards` — `?view=for_you|history&category=&priority=&feedback=&action_status=&outcome_status=&since=&until=`
- `GET  /app/insights/cards/:id`
- `POST /app/insights/cards/:id/events` — `{"kind": "displayed|opened|evidence_reviewed|action_initiated|action_completed|action_failed|deferred|dismissed|restored"}`
- `PUT  /app/insights/cards/:id/rating` — `{"rating": "helpful|not_helpful", "reasons": [...], "note": "..."}`
- `DELETE /app/insights/cards/:id/rating` — withdraw
- `GET  /app/insights/learning` — Learning Center (goals/preferences/constraints/confirmed knowledge/pending candidates/history), sourced from `Finance::KnowledgeRevision`/`LearningEvent`/`LearningScope` — no new knowledge table.
- `POST /app/insights/learning/candidates/:id/confirm` / `/reject`

Desktop/native mirrors under `api/client/v1/insights/...` (bearer auth, same shapes, same controller
pattern as other `client_api/v1` controllers).

## Persistence (already landed by the orchestrator session, queued for `db/schema.rb`)

- `Finance::Insight` — new columns `category/priority/confidence/evidence/impact/data_freshness/generation_meta/action_state/outcome_state` (migration `20261203210000`).
- `Finance::InsightEvent` (new table `finance_insight_events`, migration `20261203210100`) — the lifecycle timeline. `Finance::LearningEvent` stays a pure counter stream for the adaptive-learning cadence; it is not the event log.
- `Finance::AssistantFeedback` — new `insight_rating:<id>` JSON-column namespace for explicit thumbs feedback (reason codes + free text), alongside the existing `insight:<id>` status namespace (dismiss/defer/complete, reusing `STATUS`).

**Hard-won lesson, applies to everyone touching this:** do not commit `app/`/`test/` code that depends
on `20261203210000`/`20261203210100`'s columns until those migrations are actually committed on
`main` (check `git log -- db/schema.rb` or `grep` the columns in `db/schema.rb` at `HEAD`, not just the
working tree). `ops/dev-update.sh` deploys a `git archive` snapshot of the commit — if the migration
isn't in that commit, the deployed code will reference columns that don't exist yet. This happened once
already (commit `5b32b72f`, reverted in `4d020c2c` before it shipped).

## Explicit non-goals (per owner's instructions)

- No new parallel BAIE engine; reuse `Ai::Router`/`Ai::Gateway`/`Ai::Managed`/`Ai::Tasks`.
- No new knowledge/candidate table; reuse `Finance::KnowledgeRevision`.
- No client-side AI Connections outside the Mac Dev app; Web/Stable always use server-side BAIE.
- Mocked/synthetic AI providers only in tests, labeled "mocked" — no real commercial API calls.
