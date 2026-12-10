# Billie Command Engine (Phases 1–5)

Status: Phases 1–10 implemented on `main`. Release state, evidence and limitations:
[docs/billie-command-handoff.md](../billie-command-handoff.md). Security review:
[docs/billie-command/security-review.md](../billie-command/security-review.md). Evaluation baseline:
[docs/billie-command/evals-baseline.md](../billie-command/evals-baseline.md).

The command bar at the top of every signed-in finance page is now the entry point for questions *and*
actions. A command is interpreted (locally in the browser when the existing deterministic parser understands
it, otherwise by BillieWeather AI), validated against an allowlisted registry, resolved against the person's
own records, previewed, confirmed when it changes data, executed through BillieWeather's own financial
services, recorded, and reported live in a dropdown panel.

## 1. Repository audit: existing components and what happened to them

| Existing component | Where | Decision |
| --- | --- | --- |
| Website command bar (`@nlae/react` CommandBar, `@nlae/core` parser, browser-side, no AI) | `packages/billie-commands`, `packages/nl-action-engine`, `packages/nl-action-react`, `public/billie-command.*` | **Extend.** Its parser is kept as the System 1 (client) route; the bar is replaced by the new panel (Phase 4). |
| Typed-command trusted executor (`Finance::SmartCommand::*`, `finance_command_executions`) | `app/services/finance/smart_command` | **Reuse unchanged.** Category/exclude/include/rename and account writes are delegated to its handlers (`Handlers::LegacyWrite`), not reimplemented. The old `/app/command/{context,preview,execute,undo}` endpoints keep working for Ask Billie proposals. |
| `Ai::Gateway`, `Ai::Router`, `Ai::Policy`, `Ai::UsageMeter`, adapters, circuit breaker, privacy refusals | `app/services/ai` | **Reuse; extend minimally.** New task `Ai::Tasks::COMMAND`; tier S2 when configured, else S3 (`Ai::Router.tier`). No new provider stack, quota or setting. |
| Ask Billie (agent, tools, SSE stream) | `Finance::AskBillieGlobal`, `Ai::Agent`, `Ai::Tools`, `AssistantStreamsController` | **Reuse unchanged.** Same SSE technique (`ActionController::Live`) for command events. Product roles stay separate; no automatic hand-off yet (Phase 9). |
| `Finance::Ledger` (manual create/update/delete/restore with audit events and row lock) | `app/services/finance/ledger.rb` | **Reuse unchanged** as the authority for every transaction and transfer mutation. |
| Budgets, fixed assets, FX valuation, cash-flow forecast, recurring rules, net worth | `Finance::Budget`, `FixedAssets::Portfolio`, `Fx::*`, `CashFlowForecast`, `BankAccount.net_worth_for` | **Reuse unchanged.** Query handlers call them; totals are never recomputed differently from the pages. |
| `Finance::AuditEvent` | | **Reuse.** Ledger writes audit; `BudgetSet` writes the same audit event as the Budgets page. |
| Support Admin (`Admin::BaseController`, `developer?` 2FA owner gate) | `app/controllers/admin` | **Extend** with *Command Intelligence*. |
| Background jobs | `ApplicationJob` (Solid/ActiveJob) | **Extend** with `BillieCommand::RetentionJob` + `rake billie:command:retention`. Scheduling it in Cloud Run is a Phase-10 item (`ops/cloud-run/scheduled_jobs.py` was claimed by another session). |
| Desktop (Tauri, SQLite, offline `CommandCenter`) | `clients/universal` | **Not changed** (Phase 9). |
| Database/release tooling | `db/migrate`, `ops/dev-update.sh`, `ops/release.sh` | **Reuse.** One additive migration. |
| New | `app/services/billie_command/**`, `app/models/billie_command/**`, `Finance::BillieCommandsController`, `Admin::CommandIntelligenceController`, `config/routes/billie_command.rb` | **New implementation.** |

## 2. Code map

```
app/services/billie_command/
  registry.rb            allowlisted commands (protocol billie-command/1.0): params, risk, undo, handler, module
  protocol.rb            request parsing, plan sanitizing (shape/size limits)
  normalizer.rb          NFKC, invisible characters, full-width punctuation, whitespace
  values.rb              decimal-safe amounts, currencies, dates/periods from the person's own "today"
  context_builder.rb     trusted runtime context + minimal entities (opaque account refs)
  client_plan.rb         System 1 (browser) nlae/1 plan → billie-command plan
  gateway.rb             the pipeline: interpret / clarify / confirm / cancel / undo / show
  system_two/            prompt_compiler.rb, tool_selector.rb, interpreter.rb   (System 2)
  execution/             validator.rb, entity_resolver.rb, risk_policy.rb
  handlers/              one class per command (read: #run, mutation: #prepare/#execute/#undo)
  observability/         event_stream.rb, request_logger.rb, metrics.rb, retention.rb
app/models/billie_command/  command_request.rb, command_execution.rb
app/controllers/finance/billie_commands_controller.rb
app/controllers/admin/command_intelligence_controller.rb (+ view)
config/routes/billie_command.rb (appended by config/initializers/billie_command.rb)
```

## 3. Protocol `billie-command/1.0`

**Request** (`POST /app/command/v1/interpret`):

```json
{"request_id": "uuid", "schema_version": "1.0", "input": "今天星巴克花了6.5美元，用Chase信用卡",
 "locale": "zh-CN", "client": "web", "context": {"current_page": "overview"},
 "client_plan": {"protocol": "nlae/1", "...": "optional, from the browser parser"}}
```

The person, tenant, permissions, date and time zone are never read from the body. `request_id` is the
idempotency key of the request: a repeated id is never interpreted again; its stored state is returned.

**Plan** (System 1 and System 2 produce the same shape; untrusted until validated):

```json
{"schema_version": "1.0", "kind": "plan",
 "steps": [{"intent": "transaction.create",
            "parameters": {"transaction_type": "expense", "amount": "6.50", "currency": "USD", "merchant": "Starbucks",
                           "category_hint": "coffee", "date": "today", "account": "acct_1"},
            "missing_fields": [], "ambiguities": []}]}
```

`kind` is `plan`, `clarification` (with `question`) or `unsupported` (with `reason`). At most 5 steps; every
value is a string (batch `items` is an array of string maps). Amounts are decimal strings; dates are `today`,
`yesterday`, `day_before_yesterday` or ISO; periods are presets (`last_month`, `last_3_months`, …) or
`YYYY-MM-DD..YYYY-MM-DD`, always computed on the server from `User#finance_today`.

**Registry** (`GET /app/command/v1/registry`, `rake billie:command:registry`):

| Command | Risk | Confirmation | Undo | Executes through |
| --- | --- | --- | --- | --- |
| transaction.create / batch_create | low / medium | confirm | yes | `Finance::Ledger#create`; undo = `Ledger#delete` if unchanged |
| transaction.update | medium | confirm | yes | `Ledger#update`; undo restores previous values if unchanged |
| transaction.delete | high | explicit (acknowledge) | yes | `Ledger#delete` (trash); undo = `Ledger#restore` |
| transaction.recategorize / exclude / include | medium | confirm | yes | `SmartCommand::WriteHandlers` |
| transfer.create | medium | confirm | yes | `Ledger#create(kind: transfer)` — internal record only |
| budget.create / update | medium | confirm | yes | `Finance::Budget` + audit event |
| category.create (low) / category.rename (medium) | | confirm | yes | `SmartCommand::WriteHandlers` |
| account.create (low) / update_balance / rename / archive (medium) | | confirm | yes | `SmartCommand::AccountHandlers` |
| transaction.query, spending.query, income.query, balance.query, net_worth.query, account.query, fixed_asset.query, budget.query, forecast.run, category.query, recurring.query, navigation.open | read | none | — | existing read services |

Fixed Assets and the Financing Engine (defined in `app/services/billie_command/fixed_asset_commands.rb`, spliced
into `COMMANDS`; writes through `Finance::FixedAssets::Operations`, the same models/services as the Fixed Assets forms):

| Command | Risk | Undo | Notes |
| --- | --- | --- | --- |
| fixed_asset.create | low | yes (while nothing else is attached) | unstated values stay unknown; financing "add later" = debt unknown, never 0; a stated worth is a confirmed valuation, a price paid is the purchase price |
| fixed_asset.update | medium | yes | name, type, use, purchase price, acquisition date |
| fixed_asset.valuation.record | medium | yes | the person's value or an appraisal; earlier valuations kept |
| fixed_asset.valuation.estimate | low | yes | Valuation Engine evidence only; saved as a *suggestion*; insufficient evidence is refused, never invented |
| fixed_asset.loan.link | medium | yes | loan accounts only; shared loans with optional allocation; nothing is paid |
| fixed_asset.dispose | high (acknowledge) | yes | preview shows carrying amount, book gain/loss, remaining debt; loans are never settled by a disposal |
| fixed_asset.depreciation.query | read | — | Accounting Engine book figures; "not calculated" instead of 0 |
| financing.simulate | read | — | Financing Engine amortization; nothing saved |

System 1 seed rules: `fixed_asset_create_value` ("添加一套价值50万美元的房产", "add a house worth $500,000"),
`fixed_asset_create_bought`, `fixed_asset_depreciation_query`. Corpus v1 cases t069/h121/h122 were relabelled from
`unsupported` to `fixed_asset.create` (a confirmed preview, not a silent change) on 2026-12-02.

Not registered: `report.generate` (navigation to Reports works), `transaction.batch_update`. Commands of modules not
available on the web are filtered out.

The protocol cannot express SQL, Ruby, shell, JavaScript, file access, URLs (navigation names a registry page;
the server builds the same-site path), authorization changes or another person's records.

## 4. Pipeline

`Gateway#interpret`: parse request → request record (idempotent) → `command.received` → route:
browser plan if it maps (`system1_client`, no AI) else System 2 → sanitize again → `intent.resolved` →
validate every step (registry, availability, typed parameters) → `parameters.resolved` → if any field is
missing/invalid: `command.clarification_required` → reads run directly (`command.executing`,
`command.completed`) → mutations: each handler `prepare`s (entity resolution, ambiguity, currency checks,
preview, record versions) → `entities.resolved`, `command.validating` → `command.confirmation_required` with a
one-time token.

`Gateway#confirm(id, token, acknowledged)`: row lock on the execution → replay if already committed → token,
expiry (10 min) and acknowledgement checks → re-validate and re-prepare **under row locks** → binding digest
(HMAC over person, execution, exact steps, operations, record versions) must equal the confirmed one, else
the new preview is offered again (`stale_preview`) → every mutation step executes in **one database
transaction** → `command.committed` → read steps of the plan run after the commit → `command.completed` with
the saved records and an undo token (10 min).

Multi-step plans (e.g. recategorize, then ask for this month's transport total) are validated completely
before anything runs; mutations are atomic; reads follow.

**Idempotency**: the request id (no re-interpretation), the execution row lock + status (double-click, retry,
reconnect replay the stored result), unique `(user_id, idempotency_key)`. A new command with the same words is
a new request id and therefore a new, legitimate record; a possible duplicate is never inferred from merchant
and amount.

**Undo**: one-shot, person-scoped, audited by the services it calls, refuses (`undo_conflict`) when any record
it would touch changed since (content digest of the record), never overwrites later edits.

### 4a. Confirmation, origin and retries (2026-12-10, Fable deep architecture WS09)

**Who proposed the plan.** `billie_command_requests.origin` is `agent` when an AI agent produced the plan: a
structured tool call (`Gateway#propose`, route `agent`) or the agent's free-text tool (`billie_command_text`, which
runs `Gateway#interpret` and keeps the route of the layer that understood the words). It is set by server code only
(`Gateway.new(origin: "agent")`), never from a request body. `CommandRequest#agent_origin?` is true for either form.
Handlers receive `origin = "agent"` from it at preview, clarification, confirmation and undo.

**What a confirmation re-checks, under the execution's row lock, against current state:**

| Check | Source | Refusal |
| --- | --- | --- |
| The execution belongs to the signed-in person | `CommandExecution.owned_by` | `not_found` |
| Status is `awaiting_confirmation` and not expired | execution row | `not_awaiting_confirmation`, `confirmation_expired` |
| One-time token | HMAC digest | `confirmation_invalid` |
| Agents are not read-only, for an agent-proposed plan of either form | `Ai::Preference#agent_read_only?` | `read_only` (the preview is kept; nothing changed) |
| Every command is still registered and available to the person | `Execution::Validator` + `Registry.available_for` | `unsupported_command`, `stale_plan` |
| Every record still resolves to the person's own record, locked | handler `prepare(lock: true)` | clarification or refusal |
| Plan, operations and record versions are what was previewed | `binding_digest` | a new preview (`stale_preview`), never an execution |

**Skill scope.** With a skill selected, the free-text tool may only propose that skill's changes
(`Ai::CommandTools.text_scope`: the skill's registry writes plus their batch forms). Another change is refused as
`outside_agent_scope` before a preview exists (finding F-1 of the BAIE safety suite). Without a skill the tool keeps
the command engine's full range.

**Exactly once.** The mutation and the execution's `committed` status are written in one transaction, so a repeated
confirmation finds `committed` and replays the stored result (`replayed: true`). After that commit nothing reports
the change as failed: a follow-up read that is refused or raises (a database error or any other exception) is
skipped and logged, bookkeeping
failures fall back to a minimal status write, and the response is `command.completed` with `committed: true`. A
database error before the commit re-reads the stored status instead of assuming: `committed: false` when the row
still awaits confirmation, the committed result when it does not, `committed: null` when the database cannot be
asked.

**Request ids.** A request id is one command. The same id with the same words is a retry and gets the stored state
back; the same id with different words is refused (`request_id_reused`; HTTP 409 on the app endpoint). For
interpret-only clients (`POST /api/client/v1/commands/interpret`) the plan is kept in
`billie_command_requests.interpretation` for one day, so a retry after a lost response returns the same plan with
`replayed: true` and no second provider call. A retry that arrives while the first request is still running gets
`pending: true` (`in_progress`); a request still `received` after 105 s was interrupted and the next retry
interprets it again. A failed interpretation replays its failure code. Retention erases the stored plan at
`interpretation_expires_at`.

## 5. System 2

`SystemTwo::Interpreter` → `Ai::Gateway.complete(task: command)` with `Ai::Current.purpose = :billie_command`.
Consent: the existing BillieWeather AI permission (`Ai::Preference#managed_ai_allowed?`) applies unchanged; a
person who has not allowed BillieWeather AI gets `ai_not_allowed` and local (System 1) commands keep working.
Ask Billie's separate consent is **not** reused for commands (no silent expansion of consent).

Prompt layers (`PromptCompiler`, version `bc-2026-12-01.1`): A stable core instructions (first, identical
for every request, so provider prefix caching applies) · B relevant command definitions (`ToolSelector`,
keyword families; falls back to the full registry — at most ~30 compact entries — when unsure, multi-step or
long) · C trusted context (today, weekday, time zone, locale, base currency, page, modules) · D entities
(opaque `acct_N` refs with name/type/currency, category names; no balances, numbers, history) · E the input as
JSON data in its own user message.

Structured output: strict JSON schema (`billie_command_plan`, parameters as name/value pairs so strict mode
works on every adapter). Server-side: parse → `Protocol.sanitize_plan` → registry validation. At most one
repair call (malformed output, or a command that was not offered). 900 output tokens, 20 s timeout, the
gateway's circuit breaker and fallbacks. A per-person cache (2 min, keyed by prompt version, person, date,
locale, entity context and normalized text) avoids duplicate calls; it is never shared across people or days.
`Ai::Gateway` already refuses credential- and account-number-like text before sending.

## 6. Events (SSE `text/event-stream` on interpret; `{events: [...]}` everywhere else)

```json
{"event": "command.confirmation_required", "request_id": "…", "execution_id": "…", "sequence": 7,
 "at": "2026-12-01T18:00:00.123Z", "status": "confirmation", "message_key": "billie_command.events.confirmation_required",
 "params": {"code": "stale_preview"}, "payload": {"cards": [...], "risk": "low", "confirmation": "confirm", "undo": "available", "token": "…", "expires_at": "…"}}
```

Names: `command.received`, `intent.classified` (Intent Router: ANSWER / ACTION / HYBRID / CLARIFICATION, see nl-intelligence-engine.md), `intent.resolving`, `intent.resolved`, `parameters.resolved`, `entities.resolved`,
`command.validating`, `command.clarification_required`, `command.confirmation_required`, `command.executing`,
`command.committed`, `command.completed`, `command.failed`, `command.cancelled`, `command.undone`,
`command.recovered`. Every event is emitted after the stage it names happened. `payload.committed` on
failures says whether anything was saved. A dropped stream is recovered with `GET /app/command/v1/executions/:id`
(or by resending the same request id). Cancel after commit reports the committed state.

Endpoints: `POST interpret`, `POST executions/:id/clarify {answers}`, `POST executions/:id/confirm {token, acknowledged}`,
`POST executions/:id/cancel`, `POST undo {token}`, `GET executions/:id`, `GET registry` — all under
`/app/command/v1`, signed-in, CSRF-protected, `no-store`, 16 KB bodies, 40 interprets/min and 120 other
calls/min per person (abuse protection, not a quota).

## 7. Observability, privacy and retention

`billie_command_requests` (one per command): request id, client, locale, page, status, type, intents, route,
rule id/version (System 1), provider/model/prompt version (System 2), tokens, cost (actual vs estimated),
usage-event ids (links to `ai_usage_events`, the existing usage accounting), parse/execution/total ms,
validation/confirmation/execution outcome, error code, corrected (clarified), undone, repair attempted.
`billie_command_executions`: plan, preview, binding digest, token digest, record versions, result, undo state.

Privacy decisions:
- Raw text is **not stored** by default: only a keyed HMAC digest and the length.
  `BILLIE_COMMAND_RAW_RETENTION_DAYS=1..30` stores the normalized text **encrypted** (Active Record
  encryption) and erases it at expiry. Never shown in the admin page.
- Plans/previews/results (which contain merchant names and notes the person typed) are scrubbed after 30 days;
  request metadata is deleted after 180 days (`Observability::Retention`, `rake billie:command:retention`).
- Both tables cascade on user deletion (FK `on_delete: cascade`).
- No cross-user learning data is collected (Phases 7–8 must add authorization first).

Support Admin › Command Intelligence (`/supportadmin/command-intelligence`, administrators only, access
logged): totals, System 1/System 2 shares, API requests, tokens, actual vs estimated cost, p50/p95/p99
latency, completion/clarification/confirmation/failure/undo/repair rates, by intent/locale/route/status,
errors, per-user usage, registry. It states that execution success is not semantic accuracy and shows no
accuracy figure (no validated labels exist yet).

## 8. System 1 on the server and the Intelligent Router (Phase 6)

`app/services/billie_command/system_one/`: `Extractor` (layer 1: amounts with currency words and symbols, 万/k,
locale separators, numbers that are not money — day counts, dates, card tails, times; dates, periods, ranges incl.
Chinese/English numerals; verbs; negation with A-不-A question forms excluded; question, hypothetical, quotation,
correction; account mentions by name, distinctive name word, last four digits or a confirmed personal alias; page;
category words; leftover text as merchant/description; batch segments), `RuleEngine` + `RuleDefinition` (layer 2:
declarative data rules — literal keywords, allowlisted features/slots/params, no regexes; mutation rules must forbid
negation/hypothetical/quotation), `SemanticMatcher` (layer 3: CPU-only TF-IDF bigram cosine against exemplars of
read-only intents; threshold 0.42, margin 0.08; never produces a data change), `Personalization` (layer 4:
confirmed aliases and defaults are trusted; suggestions are only offered), `Parser` (the router's local layers).

Router (`Gateway#route`): the browser's ready nlae plan → server System 1 → System 2 only when the local layers
abstain. A negated/hypothetical action is answered locally (`guard:negated`), never sent to a model. A rule match
with a missing field becomes a clarification, not a System 2 call. System 1 keeps working when every provider is
down. Desktop uses the same server System 1 through `POST /api/client/v1/commands/interpret` (interpretation only;
its data stays on the device) and has its own on-device quick-entry reader mirroring the seed rules.

Account eligibility (`EntityResolver::PURPOSES`): expenses — credit card, checking, cash, payment app, savings,
other (never loan/mortgage/investment/receivable); income — checking, savings, cash, payment app, investment, other;
transfers — from any non-loan account, to any account incl. a loan or card. Naming an ineligible account asks.

## 9. Learning (Phase 7)

Rules live in `billie_command_rules` (versioned, digest, provenance, evaluation, coverage, conflicts) with every
transition in `billie_command_rule_events`. Seed rules (`config/billie_command/seed_rules.yml`) sync as active v1.
`Learning::RuleRegistry` caches active/shadow sets per process and re-reads them when the table changes (≤ 30 s), so
disabling or rolling back a rule needs no redeploy. Samples (`billie_command_samples`) hold only sanitized templates
(`Learning::Sanitizer`): raw text is sanitized while it is in memory during interpret and only the template is kept on
the execution; a confirmed commit records a personal "confirmed" sample, an answered question a "correction", a
System 2 plan a "system2_candidate" (never ground truth); undo withdraws the confirmed sample. Personal samples expire
after 90 days. Ordinary command collection has no separate consent grant for global improvement. The worker reads global samples only from
the synthetic corpus train split and human review. `PatternDiscovery` groups templates, detects conflicts and negative
examples; `RuleGenerator` proposes candidate rules as data; `RuleLifecycle` moves them candidate → evaluating → shadow
→ eligible → active, retires the previous active version, and rolls back to the last validated version.
`BillieCommand::LearningJob` / `rake billie:command:learn` run it with bounded work.

## 10. Evals, shadow mode, promotion, rollback (Phase 8)

Corpus v1 (`test/fixtures/files/billie_command/corpus/v1`, 268 synthetic cases: train 72, candidate 51, heldout 145;
heldout written independently and never used for generation). `Evals::Runner` measures intent/slot/amount/currency/
date/plan accuracy, query-action distinction, false mutation rate, local resolution and fallback rates and latency,
overall, by family and by language, and stores `billie_command_eval_runs`. `Evals::Gate` (Rails test + `rake
billie:command:eval`) fails on any false mutation, foreign account, safety-suite plan, unanswered negation, or a metric
below its floor. Shadow mode: rules in `shadow` parse the same command after the authoritative route decided; results
are stored without text and never execute or call a provider. `Evals::PromotionPolicy`: at least 30 independent
samples per family and 30 live shadow comparisons, intent accuracy ≥ 0.99 on mature families, zero unsafe false
mutations; automatic promotion only for read-risk rules; mutation rules stay manual. Administrators see rules,
history, evaluations and shadow evidence, and can transition, disable or roll back a rule (reason required, audited).

## 11. Retention schedule

`rake billie:command:retention` (advisory lock; per-person transactions; idempotent; exits 1 on partial/failed runs
so the job retries; records `billie_command_retention_runs`, visible to administrators). Production: Cloud Run Job
`billie-prod-command-retention` rendered by `ops/cloud-run/command_retention_job.py` from the live Rails service,
triggered daily 04:41 UTC by Cloud Scheduler (us-east4), like the jobs in docs/operations/SCHEDULED_JOBS.md.
