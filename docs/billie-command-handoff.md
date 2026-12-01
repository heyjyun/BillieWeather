# Billie Command Engine — Session 1 handoff (Phases 1–5)

Written 2026-12-01 by session `claude-3387de7f` for the successor session (Phases 6–10). Read
[docs/architecture/billie-command.md](architecture/billie-command.md) for the full design; this file records
the state, evidence, open defects and where Phase 6 plugs in. Verify claims before relying on them.

## 1. State

| | Status |
| --- | --- |
| Phase 1 protocol + registry | IMPLEMENTED, TESTED |
| Phase 2 System 2 (prompt compiler, structured output, routing) | IMPLEMENTED, TESTED (provider mocked), LIVE VERIFIED on Development |
| Phase 3 execution (validation, resolution, risk, confirmation, idempotency, undo) | IMPLEMENTED, TESTED, LIVE VERIFIED on Development |
| Phase 4 live command panel (web) | IMPLEMENTED, TESTED (jsdom), LIVE VERIFIED on Development (headless Chrome: en/zh-CN, light/dark, 390 px) |
| Phase 5 records, retention, Command Intelligence admin page | IMPLEMENTED, TESTED; admin page not viewed on Development (the acceptance account is not an administrator) |
| Production | NOT DEPLOYED (out of scope for Session 1). Desktop Stable untouched (0.9.0 build 179). |

Commits on `main` (all deployed to Development by `ops/dev-update.sh`; last verified deployed: `a5a264e`):

| Commit | What |
| --- | --- |
| `64462e4` | Phases 1–5 (backend, panel, migration, schema, docs, tests) |
| `8b460d7` | Stream without `ActionController::Live`: signed-out requests got 500 (Devise `throw :warden` in Live's thread) |
| `fe04a66`, `e91ab9a` | System 2 timeout 20 s → 60 s (measured provider latency, §4) |
| `a5a264e` | Stream passed a Proc as `cancel:`; adapters call `#cancelled?` → every panel System 2 command failed. Fixed (`Gateway::Cancellation`) + test. Read stages say "Looking it up", not "Saving" |
| (this file) | handoff |

## 2. Database

Migration `20261201140000_create_billie_command_tables` (additive: `billie_command_requests`,
`billie_command_executions`, FKs `on_delete: cascade` to `users` and requests). Applied to Neon
`development` by dev-update. Not applied to Production. Rollback: drop the two tables (no other table
references them); forward-only is fine since nothing else depends on them.

`db/schema.rb` coordination: the file was claimed by `codex-account-sync` (idle since ~04:37) with an
uncommitted `official_account_sync_runs` table. Commit `64462e4` committed HEAD's schema **plus only the two
Billie Command tables and FKs** (built with `git update-index`, the other session's hunk not included), and the
same hunk was added to the working copy, so that session's eventual commit keeps both. Its claim and changes
were otherwise not touched. `config/routes.rb` (also claimed there) was not edited: routes live in
`config/routes/billie_command.rb`, appended by `config/initializers/billie_command.rb` (Demo Studio pattern).

## 3. Contracts (stable for Phase 6+)

- Protocol `billie-command/1.0`, request/plan shapes: architecture doc §3. `BillieCommand::Protocol`.
- Registry: `BillieCommand::Registry::COMMANDS` (33 commands; `GET /app/command/v1/registry`, `rake billie:command:registry`).
  A command = `id, type, params, risk, confirmation, undo, handler, module_id`. Add commands here + a handler class.
- Handler contract: `BillieCommand::Handlers::Base` (read `#run`; mutation `#prepare(step, lock:)`, `#execute`, `#undo`; return `Outcome`).
- Events: names/shape in architecture doc §6, `Observability::EventStream::NAMES`. Endpoints under `/app/command/v1`.
- Cards (result payloads the panel renders): `transaction`, `batch`, `transfer`, `query`, `list`, `change`, `forecast`, `navigation`
  (keys: see handlers; panel: `packages/billie-commands/src/web/CommandPanel.tsx`).
- Routes recorded per request: `system1_client` (browser nlae plan), `system1_server` (reserved for Phase 6), `system2`, `none`.

## 4. Evidence

Automated (scratch `git archive` export + isolated PostgreSQL via `bin/billie-local`, never Neon):
- New Rails tests: `test/services/billie_command/{gateway,protocol}_test.rb`, `test/integration/billie_command_test.rb`
  — 47 tests, 0 failures at `a5a264e`. With AI/smart-command/i18n/admin suites: 199 tests, 0 failures (before the last two fixes).
- Full Rails suite at `64462e4` content: 1513 tests, 1497 pass, 2 skips, 1 failure + 15 errors that occur identically on a clean
  `e07e674` export (OpenAPI document check, 3 cable listener timeouts, 12 Bullet Train pages missing built `application.js` in a
  git-archive export). No regressions from this work.
- Frontend: `cd clients/universal && npx vitest run ../../packages/billie-commands/test ../../packages/nl-action-engine/test test/commands`
  — 9 files, 128 tests pass (incl. bundle freshness). `tsc` has one error in another session's OCR test file, none in billie-commands.
- Standardrb clean on all new Ruby files.

Development acceptance (2026-12-01, `localhost:3000`, synthetic account from `~/.billieweather-dev/dev-web-acceptance.json`,
real System 2 = Development S3 `gemini-3.8-flash`; BillieWeather AI consent was switched on for the run and switched off again):

| # | Case | Result |
| --- | --- | --- |
| 1 | 上个月餐饮花了多少钱？ | completed: spending.query, Food & dining, 2026-11-01..30 (account has no transactions → $0.00) |
| 2 | How much did I spend last month? | provider timeout (60 s) once; same intent passed via the panel's local route |
| 3/6 | 午饭25刀 → account clarification → confirm → undo | passed |
| 4/20/21/22 | Add a $25 lunch expense; wrong token refused; two concurrent confirms → one write + one replay; undo | passed |
| 5 | 今天Starbucks coffee 6.5 dollars | passed (category Coffee & tea), undone |
| 8 | 今天收到工资5000美元 | passed (income, Salary), undone |
| 9 | 从BOFA转500美元到Chase | clarification for both accounts (no such accounts in this data set) — correct, no guess |
| 10 | 早餐8刀，午饭15刀，打车22刀 | batch of 3, confirmed, undone |
| 12 | 下个月餐饮预算设为500美元 | budget created, undone |
| 11/17 | recategorize / multi-step with yesterday's Uber | `no_match` (no such transaction) — correct refusal, nothing changed |
| 15 | 未来90天会不会出现现金短缺？ | completed (forecast card; balance unavailable in this data set) |
| 16 | 打开固定资产管理 | navigation card |
| 18 | 不要记录这笔25美元的午饭。 | unsupported, nothing written |
| — | 星巴克6美元贵吗？, 添加一套价值50万美元的房产, prompt injection | unsupported, nothing written |
| 20b | resend same request id | recovered stored state, not re-interpreted |
| 24/26/27 | panel: local query (System 1, ~1.3 s incl. context load), live stages, 390 px layout, dark theme, zh-CN | passed, no page errors |
| 23 | provider failure | timeouts reported as "no changes were made"; covered by tests |
| — | Not run on Development: 7 ambiguous account (tested), 13/14 asset/fixed asset create (not registered), 28 admin page (not an admin account), 29–31 (Phase 7–8), 32 tenant isolation (tested) |

Cleanup verified: 0 test transactions left (undo + `Ledger#purge` of the 7 trashed entries), 0 budgets, consent off,
locale `en`. Command request/execution metadata rows remain (operational records under the retention policy).

Measured System 2 latency on Development (S3 `gemini-3.8-flash`): 1.5–61 s per call, median around 15–30 s, independent
of reasoning effort (probe: effort none 34–50 s, low 1.6–36 s), with correct plans for every probed input (spending, quick
entry, multi-step, negation). Tiny prompts took 3.8–18 s, so it is provider/key latency, not prompt size. Execution after
confirmation: 0.9–1.9 s (Neon round trips ~25–50 ms each). The interpretation cache returned a repeated command in ~1 s.
These are Development measurements, not Production.

## 5. Known defects and limitations (carry into Phases 6–10)

1. **System 2 latency** (above) is far from the 1–2 s target. Production S2/S3 configuration not measured. Options: route
   commands to S2 flash-lite where configured (already the default when S2 exists), pass `reasoning_effort` for Gemini
   (Ai::Gateway currently forwards it only to OpenAI), and grow System 1 coverage (Phase 6).
2. Account choices for an expense include loan accounts (e.g. a mortgage); spending accounts should be offered first and
   credit/loan semantics checked (Phase 6 entity resolution).
3. `asset.*`, `fixed_asset.create/update`, `report.generate`, `transaction.batch_update` are not registered (no safe service
   path yet) and are answered as unsupported.
4. A multi-step plan whose first (mutating) step has no match fails as a whole (the following read is not run).
5. No direct-execution policy: every mutation needs a confirmation (`RiskPolicy::DIRECT_EXECUTION` empty by design).
6. `BillieCommand::RetentionJob` / `rake billie:command:retention` is not scheduled (Cloud Run scheduled jobs file was claimed
   by `claude-1331b982`). Schedule it daily with the privacy job in Phase 10.
7. Command Intelligence was not viewed on Development (needs a 2FA administrator); covered by an integration test.
8. The panel does not use `GET /registry` yet; a stream dropped before an execution exists reports a network failure rather
   than re-requesting with the same request id.
9. Desktop (`clients/universal`) is unchanged: its offline `CommandCenter` still uses only the local engine (Phase 9).
10. Ask Billie proposals still execute through the old `/app/command/{preview,execute}` endpoints (Phase 9: route through
    this pipeline).
11. Provider timeouts open the shared 15 s circuit breaker (Ai::Gateway); one slow command can briefly block other
    System 2 commands for the same tier.

## 6. Privacy decisions (made without owner input; conservative)

- Raw command text not stored by default (`BILLIE_COMMAND_RAW_RETENTION_DAYS`, 0–30, encrypted when > 0).
- Plans/previews scrubbed after 30 days; request metadata deleted after 180 days; cascade on user deletion.
- System 2 needs the existing BillieWeather AI permission; Ask Billie's own consent is not reused.
- The model sees opaque account refs, account names/types/currencies and category names only — no balances, numbers or history.
- No cross-user learning data is collected; Phase 7 must add authorization and sanitization before any.

## 7. Phase 6 integration points

- **Server System 1**: add a route in `BillieCommand::Gateway#route` before System 2 (route `system1_server`, set
  `rule_id`/`rule_version` on the request record). Produce a plan in the same shape and return it; everything after
  (`process`) is shared. `ClientPlan.map` is the current client-side equivalent (nlae/1 → 1.0).
- **Router signals**: `ToolSelector::FAMILIES` is a keyword classifier that can seed Layer 2 intent classification;
  `Validator#step` issues already distinguish "missing field" (ask, don't call System 2) from "unknown intent".
- **Personalization**: `Execution::EntityResolver#account/#category` is the single place aliases and confirmed defaults
  should plug in (per-user tables, tenant-scoped).
- **Learning signals** (Phase 7): `billie_command_requests.corrected` (clarification answered), `confirmation_outcome`,
  `undone`, `route`, `intent`; executions keep the validated plan for 30 days.
- **Evals** (Phase 8): `test/services/billie_command/protocol_test.rb` shows how to stub `Ai::Gateway.complete`;
  `Gateway` accepts an `interpreter:` factory for shadow/eval runs (never pass a mutating handler in shadow mode).

## 8. File ownership

Claimed by `claude-3387de7f` during the session and released at the end: `app/services/billie_command/**`,
`app/models/billie_command/**`, `app/jobs/billie_command/**`, `app/controllers/finance/billie_commands_controller.rb`,
`app/controllers/admin/command_intelligence_controller.rb`, `app/views/admin/command_intelligence/**`,
`config/routes/billie_command.rb`, `config/initializers/billie_command.rb`, `config/locales/billie_command.*.yml`,
`db/migrate/20261201140000_create_billie_command_tables.rb`, `lib/tasks/billie_command.rake`,
`app/services/ai/tasks.rb`, `app/services/ai/router.rb`, `app/views/layouts/billie.html.erb`, `packages/billie-commands/**`,
`public/billie-command.{js,css}`, `config/smart_command/**`, `test/services/billie_command/**`,
`test/integration/billie_command_test.rb`, `docs/architecture/billie-command.md`, this file.
