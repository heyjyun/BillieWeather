# AI Insight 2.0, Phase 2 — contract for 4 parallel workstreams

Owner-authorized follow-up to `docs/architecture/ai-insight-2-contract.md` (Phase 1, landed in
`462197bf` and the session that followed it). Phase 1 shipped structured insight cards, explicit
feedback, lifecycle events, the Learning Center read-model, and fixed two real bugs the full
regression suite caught (fabricated client events, stale `public/insights.js`). This phase closes
four gaps the owner explicitly named as still outstanding. Read Phase 1's contract first — this one
only states what's new or different.

Session labels (claim under your own, same `ops/main-commit.sh` protocol as Phase 1):
`claude-fd7461fa-metrics`, `claude-fd7461fa-exec`, `claude-fd7461fa-sched`, `claude-fd7461fa-askbillie`.

## Non-negotiable carryovers from Phase 1 (do not relearn these the hard way)

- **main-only, claim before you edit, release when done.** Check `./ops/main-commit.sh claims` before
  touching anything; if a file you need is held by another session (in particular `claude-ca67ea63`'s
  Budget Engine files — `app/services/finance/budget_engine.rb`, `app/models/finance/domain.rb`,
  `packages/finance-core/schema/financial-schema.json`, `packages/finance-core/src/ledger/domain.ts`,
  and their tests/docs — currently claimed and under active development), **do not wait on it**: work
  on something else in your scope and document the deferral, the same way Phase 1's frontend fork
  deferred the nav entry point.
- **Never commit app/model code that depends on a migration's columns before the migration itself is
  committed.** Development auto-deploys from a `git archive` snapshot of whatever is actually
  committed; this caused a real near-miss in Phase 1 (commit `5b32b72f`, reverted as `4d020c2c`).
- **`public/insights.js` and `public/insights.css` are committed build artifacts**, not rebuilt
  automatically. Any change to `clients/universal/web/insights.tsx` (or anything it imports) needs
  `node clients/universal/scripts/build-overview.mjs public/insights.js` run and the result committed
  in the same change — Phase 1 shipped a stale bundle for a full cycle because of this.
- **Run the full regression suite, not just your own new tests, before calling anything done.** Phase
  1's final integration pass found three real regressions (missing `Finance::ModuleCatalog` entries,
  missing locale translations, an uncovered session-revocation route) that no targeted test run alone
  would have caught. Use an isolated scratch Postgres cluster for Rails tests, never the shared
  Development/Neon database (`lib/billie_database_target.rb` guards against the latter anyway).
- **No real/billable AI API calls** in development or tests. Mock providers; label mocked results as
  mocked.
- **Never let a single signal create a permanent rule.** This applied to insight ratings before; it
  applies doubly here — no insight action may execute without the person confirming it, no matter how
  "deterministic" or "safe" the mapping looks.

## Workstream 1 — Evaluation metrics (owner's spec §13) — `claude-fd7461fa-metrics`

Internal-only instrumentation, modeled directly on the existing precedent at
`app/controllers/admin/command_intelligence_controller.rb` +
`app/services/billie_command/observability/metrics.rb` (admin-only, aggregates and metadata never raw
content, every view audit-logged). Do not build a parallel admin framework — reuse
`Admin::BaseController` (404 for non-admins) exactly as that controller does.

Build `Finance::InsightMetrics` (new service, read-only, computed from data that already exists — no
new tracking tables unless you find a real gap Phase 1's `Finance::InsightEvent` /
`Finance::AssistantFeedback` / `Finance::Knowledge` / `BillieCommand::Observability` genuinely cannot
answer):

- **Helpfulness**: `insight_rating:*` helpful/not_helpful counts and ratio, broken down by
  `negative_reasons`/`positive_reasons` distribution — but this must never be the only metric
  surfaced, and nothing in this workstream may feed back into generation, ranking, or any automatic
  decision. It is observability, not a control loop.
  - *accuracy* proxy: share of not_helpful ratings with reason `incorrect_information` (there is no
    ground truth to check against; say so explicitly in the view/docs rather than imply this measures
    real accuracy).
- **Relevance**: share of not_helpful ratings with reason `not_relevant_to_me`.
- **Action completion**: count/ratio of `action_state` reaching `action_completed` vs `action_initiated`
  (will be near-zero until Workstream 2 lands real execution — that's expected and correct to show as
  zero, not hidden).
- **Verified outcomes**: count/ratio of `outcome_state` reaching `verified` vs eligible insights (same
  caveat — depends on `Finance::InsightOutcomes` verifiers, most of which don't exist yet; show the
  real, possibly-small number).
- **Repetition**: share of not_helpful ratings with reason `too_repetitive`, and/or a simple duplicate
  check (same `category` + similar `title` within N days for one user).
- **Candidate acceptance / correction / rollback**: reuse `Finance::Knowledge`/`KnowledgeRevision`
  state transition counts (candidate→active = acceptance, any→revoked via `source: "rollback"` =
  rollback) — this is the same data `Finance::LearningCenter` already reads, just aggregated instead of
  per-user.
- **Sync**: Phase 1's offline-sync commit (`2c88f927`) extended `Finance::AssistantFeedback`'s existing
  device-sync path for `insight:*`/`insight_rating:*` keys — check whether that path already logs
  conflicts/applies anywhere you can count from, rather than inventing new sync telemetry.
- **Latency and cost**: `Ai::UsageMeter`/`model_price`/`Ai::Tasks::INSIGHTS` — these are owned by
  `claude-2a59a3`'s BAIE internals; **read from them, do not edit them**. If the data you need isn't
  exposed by a public read method, ask (via `.git/billie-coordination/DEMO_MASTER.md`) rather than
  reaching into BAIE's internals yourself.

Surface: `Admin::InsightMetricsController` (new), a view, and the same `rake`-style accessibility
`BillieCommand::Observability::Metrics` has (so it's also usable headlessly/in tests without a
request). No data leaves the process — this is an internal dashboard, never sent to an external
service.

Tests: unit tests on `Finance::InsightMetrics` with deterministic fixtures (known counts in, known
aggregates out), a controller test confirming 404 for non-admins (mirror
`command_intelligence_controller_test.rb`'s pattern if one exists).

## Workstream 2 — Real BillieCommand execution for insight actions (owner's spec §2) — `claude-fd7461fa-exec`

**Do not build a parallel execution engine or touch BillieCommand's internals** (`gateway.rb`,
`execution/*`, `handlers/*` logic itself). Everything here is a thin, insight-scoped wrapper around the
existing pipeline, reusing exactly the same validator/risk-policy/confirmation/undo machinery every
other command already goes through — insights get no special privilege and no bypass.

The key existing primitive: `BillieCommand::Gateway#propose(steps, request_id:, label:, locale:,
current_page:, conversation_id:)` — already built for "an AI agent's tool call (Ask Billie, contextual
assistants)... through the same pipeline as a typed command... a preview the PERSON confirms (an agent
never can)" (see the doc comment in `app/services/billie_command/gateway.rb`). This is precisely the
mechanism to use; it did not need to be invented.

**Scope deliberately narrow and safe**: only insights from the deterministic, non-AI `"rules"`
generation path may carry a real executable action. AI-provider-generated insights
(`InsightGenerator`'s `"openai"` provider) stay advisory-only exactly as Phase 1 left them — the
honest "reveal evidence" button behavior in `clients/universal/src/insights/InsightCard.tsx` and its
Web equivalent must keep working unchanged for those. Do not attempt to parse free-form AI text into
executable commands; that is exactly the hallucination risk the owner's original spec warned against.

Suggested first (and, for this pass, only) actionable insight type — pick this one because it already
has a 1:1 mapping to an existing, well-tested handler: a **pending-candidate categorization insight**,
generated from `Finance::Knowledge`'s pending merchant candidates (the same data
`Finance::LearningCenter.overview`'s `pending_candidates` already reads), with a recommended action
that maps to `BillieCommand::Handlers::Recategorize` (`transaction.recategorize`, params
`query`/`category`/`period` — read `app/services/billie_command/handlers/recategorize.rb` and
`app/services/billie_command/protocol.rb`/registry for the exact step/intent shape and param
validation before wiring anything). If you find a cleaner or safer first candidate while researching,
use your judgment and document why — the point is one real, narrow, well-tested path end to end, not
maximum coverage.

Needed pieces:

1. **Where the action comes from**: either a small deterministic method on `Finance::InsightGenerator`
   (rules path) or a new narrowly-scoped service that turns one pending `Finance::Knowledge` candidate
   into a `Finance::Insight` row with `category: "categorization"` (or similar — check
   `Finance::Insight::CATEGORIES`/`PRIORITIES`) and a `recommended_action` that
   `Finance::InsightCardPresentation.recommended_action_for` returns with real `steps` attached (extend
   that method — it currently only returns advisory `{type, label, detail, requires_confirmation}`;
   add an optional `steps` key, `nil` for every insight that isn't this new type).
2. **Propose endpoint**: new action on `Finance::InsightCardsController`/
   `ClientApi::V1::InsightCardsController` (e.g. `propose_action`) that loads the insight (tenant-scoped
   exactly like every other action there — `current_user.finance_insights.cards.find(...)`), refuses if
   `recommended_action` has no `steps`, calls `BillieCommand::Gateway.new(user: current_user,
   urls: ...).propose(steps, label: "insight:#{insight.id}")`, records `action_initiated` via
   `Finance::InsightActionTracking` (already built in Phase 1, currently dead code — this is where it
   finally gets a real caller), and returns the preview plus whatever `execution_id`/confirmation token
   the Gateway gives back, stored in that `InsightEvent`'s metadata so the confirm step can find it
   again.
3. **Confirm endpoint**: a second new action (e.g. `confirm_action`) that re-loads the insight, checks
   the stored `execution_id` matches, calls `Gateway#confirm(execution_id, token, acknowledged:)`,
   and — based on the *real* result the Gateway returns (`committed`/`failed`/`stale`/etc., never
   inferred from the client's say-so) — records `action_completed` or `action_failed` via
   `Finance::InsightActionTracking`, then advances `action_state` accordingly. **The event recorded
   must match what actually happened.** If the Gateway says stale or expired, surface that honestly
   (e.g. re-propose), don't mark it completed.
4. **Permission/risk**: none of this bypasses `BillieCommand::Execution::RiskPolicy`,
   `Execution::Validator`, or the existing confirmation-required-for-mutations rule — it only reaches
   them through `propose`, same as Ask Billie. If the risk policy would require clarification or
   refuse the step, surface that the same way the chat UI already does; do not add an insight-specific
   override.
5. **Frontend**: in `InsightCard.tsx` (and the Web equivalent, then **rebuild `public/insights.js`**),
   when `card.recommended_action.steps` is present (new field — add it to `InsightRecommendedAction` in
   `types.ts`, kept optional so every existing advisory-only card is unaffected), the button should
   call the new propose endpoint, show the Gateway's real preview (reuse whatever confirm-preview UI
   component the chat widget already uses rather than building a second one — check
   `clients/universal/src/components/ContextualCommandAssistant.tsx`'s pattern, it is already built for
   exactly this "propose then confirm" flow from a non-chat surface), and on confirm reflect the actual
   result. When `steps` is absent (the common case, unchanged from Phase 1), keep today's honest
   "reveal evidence" behavior exactly as is — do not regress it.

Tests: must prove (a) an insight action is refused without the exact same validation a typed command
would get, (b) nothing executes without explicit confirmation — including a test that an unconfirmed
`propose_action` call has caused zero financial-data changes, (c) `action_completed` is only ever
recorded when the Gateway actually reports success, with a forced-failure test proving
`action_failed` is recorded (not swallowed or mismapped) when the Gateway reports failure, (d) AI
provider insights are unaffected (still advisory-only, same behavior as before this workstream).

## Workstream 3 — Automated outcome tracking scheduling (owner's spec §3) — `claude-fd7461fa-sched`

The task already exists and is already correct: `lib/tasks/finance_insights.rake`'s
`finance:insight_outcomes_sweep` (Phase 1). It has simply never been scheduled anywhere. Two
environments, two mechanisms — read `docs/operations/SCHEDULED_JOBS.md` in full before starting, it is
the exact precedent to copy from, most recently extended by `billie-prod-command-retention`.

**Production (Cloud Scheduler + Cloud Run Jobs)**:
- Add `ops/cloud-run/insight_outcomes_job.py`, copying `ops/cloud-run/command_retention_job.py`'s
  structure exactly (it reuses `ops/cloud-run/scheduled_jobs.py` without modifying it — same pattern,
  avoids contention on that shared file): `TASK = "insight-outcomes"`, `args: ["exec", "rake",
  "billie:release:check", "finance:insight_outcomes_sweep"]`, a sensible schedule (hourly is
  reasonable, matching `billie-prod-fx`; outcomes don't need sub-hour freshness).
- `lib/billie_database_target.rb`'s `release_url!` allowlist gates which Cloud Run job *names* may
  reach the Production database (per the retention job's own note: "the job name is in
  `BillieDatabaseTarget`'s allowlist from the commit that adds this section"). Find that allowlist and
  add the new job name in the same commit as the rake task is wired up — a job that can't reach the
  database will just fail loudly, but the name must be there before you try to actually run it in
  Production.
- Document the exact `gcloud` provisioning commands in `docs/operations/SCHEDULED_JOBS.md` (new
  section, same style as the other four jobs) and — since the owner has explicitly authorized this
  operation by name in this instruction — actually run them if you have working `gcloud` credentials in
  this environment (a prior session already used `gcloud run services describe` successfully, so
  access likely exists). If credentials or permissions turn out to be missing, that is a genuine
  blocker: document the exact commands needed and say clearly in your report that provisioning did not
  happen, rather than claiming it did.
- The job must stay paused (`gcloud scheduler jobs pause`) until the release containing the
  allowlist entry is actually live in Production — exactly the sequencing the command-retention job's
  own docs describe doing.

**Development / local Mac ("the learning loop works even when the desktop app is closed")**:
- Copy the `ops/launchd/com.billieweather.agent-recover.plist.template` +
  `ops/install-recovery-agent.sh` pattern exactly: new
  `ops/launchd/com.billieweather.insight-outcomes.plist.template` +
  `ops/install-insight-outcomes-agent.sh`, gated to `devbox` role the same way, running something like
  `bin/rails runner -e development "Finance::InsightOutcomes.sweep_all!"` (check whether that
  class-level convenience method exists yet — Phase 1 built `sweep!(user)` per-user; you likely need a
  thin `sweep_all!` that iterates `User.find_each` the same way `lib/tasks/finance_insights.rake`
  already does, or just have the plist invoke `bundle exec rake finance:insight_outcomes_sweep`
  directly instead of adding a new Ruby method — simpler is better here) on a `StartInterval` of an
  hour or so, independent of whether `BillieWeather Dev.app` is open. This does not touch
  `ops/dev-update.sh`'s own tick mechanism — it is a separate, additive LaunchAgent, same as the
  recovery agent is separate from the dev-update one.
- Actually install it in this environment (`ops/install-insight-outcomes-agent.sh`) and verify with
  `launchctl list | grep insight-outcomes` and a log line in
  `~/.billieweather-dev/logs/insight-outcomes.log` after at least one run, the same way you'd verify
  any other LaunchAgent — don't just write the template and assume it works.

Tests: a unit test that `finance:insight_outcomes_sweep` is idempotent and safe to run twice (likely
already implied by Phase 1's `InsightOutcomes` tests — check before duplicating), plus
`ops/cloud-run/test_scheduled_jobs.py`-style tests for the new Python job renderer if that test file's
pattern extends cleanly to a new task (check `ops/cloud-run/test_scheduled_jobs.py` first).

## Workstream 4 — Ask Billie surface consolidation (owner's spec §4 / original spec §2) — `claude-fd7461fa-askbillie`

Known existing surfaces (verified present, not from a stale note): desktop —
`clients/universal/src/components/AskBilliePanel.tsx` (global launcher),
`clients/universal/src/components/PlanWithBillie.tsx`,
`clients/universal/src/categories/CategoriesAssistant.tsx`,
`clients/universal/src/accounts/AccountAssistant.tsx`,
`clients/universal/src/recurring/RecurringAssistant.tsx`, `clients/universal/src/pages/Assistant.tsx`,
plus the Insights page's own `_chat.html.erb`/`InsightChat` panel (Phase 1 territory, already
reason-aware after the earlier session's fix — don't regress that), and the Web
`ask_billie_global` widget. Two of these (`CategoriesAssistant.tsx`, `RecurringAssistant.tsx`) already
share `clients/universal/src/components/ContextualCommandAssistant.tsx` — that shared component is
the right foundation to consolidate onto, not a from-scratch design.

**Hard constraint, restated because it matters more here than anywhere else in this phase**: several
of these surfaces live inside modules under active, separately-owned development (Budget Engine via
`claude-ca67ea63`; check current claims for Categories/Accounts/Recurring work too before touching
anything). Run `./ops/main-commit.sh claims` immediately before starting and again before claiming
each file — if a surface's file is held, skip that specific surface, document it as deferred (exactly
like Phase 1's frontend fork deferred the nav entry point and 5-locale copy), and move to the next one.
**Never edit a module's underlying business logic** (budget calculation, category tree, account
domain rules) to achieve this — the goal is consolidating the *trigger/entry-point and conversational
UI layer* onto one consistent, shared pattern, not redesigning any module's own functionality.

Target shape: every "Ask Billie" entry point opens the *same* underlying conversational
surface/state — same conversation store (`clients/universal/src/services/commandApi.ts` /
`Conversation::Store` on the backend already supports a `conversation_id`, so continuity across entry
points may already be possible without new backend work — check before building new persistence),
same confirm/preview UI, same copy conventions, same accessibility pattern — rather than N separately
built chat widgets. Concretely, this likely means: extract whatever `AskBilliePanel.tsx` /
`ContextualCommandAssistant.tsx` do differently today into one shared component (or have one clearly
wrap the other) that every surface instantiates with only a `context`/`current_page` parameter,
eliminating duplicate styling, duplicate confirm-dialog implementations, and duplicate copy keys. Do
not create a *new* fourth bespoke implementation — converge on one of the two that already exist.

If full consolidation of every surface isn't achievable without touching currently-claimed files,
partial, well-documented progress (e.g., 3 of 6 surfaces converged, the rest blocked-and-named) is the
honest and correct outcome to report — do not claim completion you didn't verify.

Tests: component tests for the shared surface (interaction, accessibility — labeled regions, focus
handling, confirm flow), and for each consolidated page, a regression test that its existing
Ask-Billie-driven behavior still works (no functional regression, even as the implementation
converges).

## Integration and release

Each fork: claim narrowly, commit in logical units through `ops/main-commit.sh`, run the full
regression suite (Rails: isolated scratch Postgres; client: `npx tsc --noEmit && npx vitest run`)
before calling your workstream done, post a completion summary to
`.git/billie-coordination/DEMO_MASTER.md` listing what you did, what you deferred and why, and release
all claims.

The orchestrator (this session) will integrate all four, run full regression once more across the
combined result, fix cross-workstream integration bugs the way Phase 1's orchestration pass did
(it found 2 real bugs no individual fork caught), and coordinate the actual Development/Production
release — `claude-7d7a1895` is already running as release coordinator for this repo (see
`.git/billie-coordination/DEMO_MASTER.md`); post there rather than running `ops/release.sh` yourself,
unless that session has gone idle by the time this phase is ready to ship, in which case the
orchestrator will run it directly under the owner's standing release authorization.
