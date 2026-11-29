# Handoff: Unified AI Runtime, from Claude to Codex (2026-11-29)

Read [AGENTS.md](../../AGENTS.md) first: main-only, claim files through `ops/main-commit.sh`,
commit only your own paths, no push or Production change without the owner's approval for each one.
The design and its guarantees are in [docs/architecture/ai-runtime.md](../architecture/ai-runtime.md).

The Claude sections below describe the historical intake. Current architecture, acceptance and release gates are in the final section and the progress record.

## 1. Commits

| Commit | What |
| --- | --- |
| `7c3e849` | `main` when this work started |
| `34d15e6` | `main` just before the AI commit (5 commits from other sessions in between; none touches AI files) |
| **`9ec5bfc`** | **The AI runtime, server side**: everything in §2 |
| the commit that adds this file | This handoff, `docs/handoff/ai-runtime-client/`, and the test-result update in the architecture doc |

## 2. Done, with code paths

| Feature | Paths |
| --- | --- |
| Unified request/response contract and errors | `app/services/ai/request.rb`, `app/services/ai/error.rb`, `app/services/ai/tasks.rb` |
| Provider adapters (streaming, structured output, tool calls, cancellation, timeouts, bounded retry) | `app/services/ai/adapters/{base,openai_responses,anthropic_messages,openai_chat}.rb` |
| Provider catalog with honest availability | `app/services/ai/provider_catalog.rb` |
| Per-user encrypted credentials | `app/models/ai/connection.rb`, `config/initializers/ai_credentials.rb` |
| Routing (task overrides, approved fallbacks only, automatic selection that puts local models first) | `app/services/ai/router.rb`, `app/models/ai/preference.rb` |
| Permission engine | `app/services/ai/policy.rb`, `app/services/ai/limits.rb` |
| SSRF guard | `app/services/ai/endpoint_guard.rb` |
| Gateway, usage meter and execution audit log | `app/services/ai/gateway.rb`, `app/services/ai/usage_meter.rb`, `app/models/ai/usage_event.rb` |
| BillieWeather AI: plans, subscriptions, entitlements, prices, billing abstraction (inert) | `app/services/ai/managed.rb`, `app/services/ai/entitlements.rb`, `app/services/ai/billing.rb`, `app/models/ai/{plan,subscription,model_price}.rb` |
| Financial Tools and agent | `app/services/ai/tools.rb`, `app/services/ai/agent.rb` (over `Finance::SmartCommand::Executor`) |
| Existing AI features routed through the Gateway | `app/services/finance/{insight_chat,insight_generator,ai_categorizer}.rb`. Their controllers and views pass `current_user`. Consent text names the provider that actually receives the data. |
| Web Settings (5 sections, 6 languages) | `app/views/finance/ai_settings/_sections.html.erb`, `app/controllers/finance/ai_settings_controller.rb`, `app/services/ai/settings_view.rb`, `app/models/finance/settings_sections.rb`, `config/locales/billie_ai.*.yml` |
| Admin configuration | `app/controllers/admin/ai_catalog_controller.rb`, `app/views/admin/ai_catalog/index.html.erb` (`/supportadmin/ai`) |
| Apps' API | `app/controllers/client_api/v1/ai_controller.rb` |
| Migration (additive: 6 new tables) | `db/migrate/20261129100000_create_ai_runtime.rb`, `db/schema.rb` |

## 3. Tests run (local Rails test database, synthetic data only)

- Full Rails suite on the working tree that became `9ec5bfc`: **1012 tests, 35435 assertions,
  0 failures, 0 errors, 2 skips**. Both skips were there before this work (`AbilityTest`, scaffolding).
- New tests: `test/services/ai/runtime_test.rb` (25 tests) and
  `test/controllers/ai_settings_controller_test.rb` (9 tests). In both, any network access that a
  test did not stub raises.
- Existing tests changed: `test/integration/finance_localized_workflow_test.rb` now stubs at HTTP
  instead of at a removed private method. `test/integration/session_revocation_test.rb` now covers
  `GET /api/client/v1/ai`.
- Client (Vitest) on the tree without the unlanded section: `privacy`, `featureLibrary` and
  `workflow` pass (39 tests). With the section in place, the full client run was 1321 passed and
  3 failed: exactly the 3 integration steps listed in `ai-runtime-client/README.md`.
- Eager load (`RAILS_ENV=test`, `Rails.application.eager_load!`) succeeds.

## 4. Not committed or not integrated

- **Desktop Settings section**: saved in [`docs/handoff/ai-runtime-client/`](ai-runtime-client/)
  (`aiStatus.ts`, `aiSection.tsx`, `aiStatus.test.tsx`, `tracked.patch`). How to land it is in
  `ai-runtime-client/README.md`. Nothing else from this work is left uncommitted.
- These uncommitted files in the tree **are not mine**: `ops/release_db.py` (modified) and
  `ops/release.sh` (untracked). They belong to session `claude-d154b8cf` or the owner. Leave them alone.

## 5. Claimed by other sessions at handoff time

`claude-d154b8cf` holds: `clients/universal/scripts/tauri.mjs`, `clients/universal/src-tauri/src/{variant.rs,lib.rs}`,
`clients/universal/src-tauri/capabilities`, `clients/universal/test/privacy.test.ts`,
`clients/universal/test/variantIsolation.test.ts`, `clients/universal/src/services/{account.ts,registration.ts}`,
`ops/{release-build.sh,install-stable.sh,infrastructure.py,dev-update.sh,release.sh,release_db.py,release-targets.env,lib}`,
`ops/launchd/com.billieweather.dev-update.plist.template`, `app/controllers/registrations_controller.rb`,
`test/controllers/registrations_controller_test.rb`, `test/integration/web_sign_up_verification_test.rb`,
`docs/dual-mac/{RELEASE_WORKFLOW.md,DEV_UPDATES.md}`, `docs/releases`, `lib/billie_runtime_settings.rb`,
`test/lib/billie_runtime_settings_test.rb`. Run `ops/main-commit.sh claims` for the current list.

## 6. API and data

**Web (session cookie, CSRF, scoped to `current_user`)**, under `/app/settings/ai`:
`POST connections` (`ai_connection[provider,label,base_url,model,secret,consent]`), `PATCH connections/:id`,
`DELETE connections/:id`, `POST connections/:id/verify` (lists models; sends no financial data),
`POST connections/:id/revoke` (deletes the secret), `PATCH preferences`
(`ai_preference[default_target ("managed" or connection id), default_model, task_overrides{chat,insights,categorize,agent}, fallbacks[], automatic_selection, monthly_token_limit, monthly_spend_limit (USD)]`;
with `section=privacy`: `managed_ai_enabled, allow_cloud, local_only`), `POST subscription` (always
answers "not on sale", charges nothing), `POST subscription/cancel`, `POST subscription/resume`.

**Agent**: `POST /app/insights/agent` with `{consent: "1", messages: [{role, content}]}`. It answers
`{answer, provider, proposals: [{plan, summary, action}]}`. A proposal is applied only by
`POST /app/command/execute` with `{protocol: "nlae/1", plan, idempotencyKey, confirmation: {confirmed: true}}`.

**Apps**: `GET /api/client/v1/ai` (Bearer) returns `{managed: {name, configured, plan, plan_name, renewal, usage, billing_enabled},
providers: [{key, name, family, availability, connectable, capabilities, alternative}], connections: [Connection#as_public_json],
preferences: {...}, usage: {tokens, cost_micros, requests}}`. It never returns a secret.

**Admin** (operators only): `GET /supportadmin/ai`, `PATCH /supportadmin/ai/plans/:key`,
`POST /supportadmin/ai/prices`, `POST /supportadmin/ai/grants` (manual plan, never charges).

**Tables**: `ai_connections` (secret encrypted), `ai_preferences` (1 per user),
`ai_plans` (`free`, `ai_plus`, `ai_pro`; prices and allowances nil until an admin sets them; paid
plans inactive), `ai_subscriptions` (1 per user; none means Free), `ai_model_prices`
(micro-dollars per million tokens), `ai_usage_events` (append-only; no prompt or answer text).

## 7. Providers: mock-tested vs really verified

| Provider | State |
| --- | --- |
| BillieWeather AI (OpenAI Responses) | Request shape covered by tests, unchanged from before. **No real call made in this session.** |
| OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, custom OpenAI-compatible | **Mock only** (in-process HTTP doubles) |
| Ollama, LM Studio, llama.cpp, other local | **Mock only.** Usable only when the server runs locally. |
| OpenClaw | **Mock only. Experimental.** Needs the gateway's chatCompletions endpoint turned on. |
| ChatGPT, Claude, Codex subscriptions | **Not implemented on purpose**: shown as unavailable because they are not authorized (sources in the architecture doc §2) |

No integration is complete until someone connects a real account in Development and tests it there.

## 8. Environments at handoff

> **Update 01:44, 2026-11-29:** the forced retry succeeded. Development deployed `9ec5bfc` and then
> `bf1c1cb` (Web :3000 answered 200 from the `bf1c1cb` snapshot, identity :8100 answered 200, Dev.app
> build 221 embeds the deployed commit, last failure: none). Blocker §9.2 is resolved. The history
> below is kept for context.

- **Development**: migration `20261129100000` **was applied to Neon `development`** by the
  automatic update. The update itself **failed at the Web health check** ("Development Web did not
  come up from 9ec5bfcd3582; previous snapshot restarted", log
  `~/.billieweather-dev/dev-update/logs/20261129-013919-9ec5bfcd3582.log`). Development then served
  `34d15e6` again; Dev.app was build 219. The likely cause is a race with the new recovery agent from
  `34d15e6`, which restarted services 2 seconds before the check. Local eager load is clean. I
  started one `ops/dev-update.sh run --force`; check its result with `ops/dev-update.sh status` (§10).
  The old code runs fine against the new tables, because the change is additive.
- **QA**: none. It was decommissioned on 2026-11-28 and must not be recreated.
- **Stable**: untouched (0.9.0 build 179).
- **Production**: not touched. Not deployed, no data changed, no billing enabled, nothing pushed.
  The AI migration has **not** run there.

## 9. Known issues, dependencies, debt, risks, blockers

1. **Blocker**: the desktop section waits on `privacy.test.ts`, which `claude-d154b8cf` holds (§4).
2. ~~The Development update for `9ec5bfc` must succeed before any Dev acceptance.~~ Resolved: the retry deployed it (§8).
3. **Before Production**: set `AI_CREDENTIALS_PRIMARY_KEY`, `AI_CREDENTIALS_DETERMINISTIC_KEY` and
   `AI_CREDENTIALS_KEY_DERIVATION_SALT`. The fallback derives the keys from `secret_key_base`, and
   rotating that makes stored keys unreadable.
4. The Ask Billie panel does not yet show agent proposals or Confirm buttons. Streaming exists in
   the adapters but is not exposed to browsers.
5. Agent tools cover queries, classification, the summary and reporting only. The other capabilities
   are marked "app only" in Settings.
6. Limits are checked before each request, so the request that crosses a limit still completes.
7. With no plan allowance configured, BillieWeather AI on Free has no allowance limit (same as
   before). Set allowances in `/supportadmin/ai` before opening it to more users.
8. Risk: `BILLIE_AI_ALLOW_PRIVATE_ENDPOINTS=1` must never be set on a hosted server (SSRF).
9. A POST as the first request of a signed-in integration test redirected to sign-in. The tests GET
   a page first. The cause was not investigated.
10. Billing: no real provider exists. Integrating one needs the owner's explicit authorization.

## 10. Recommended next steps for Codex

1. Run `ops/dev-update.sh status`. It should show `bf1c1cb` or later deployed. If it does not, read the newest log in
   `~/.billieweather-dev/dev-update/logs/` and use `ops/dev-update.sh run --force` after fixing the cause.
2. Land the desktop section (`docs/handoff/ai-runtime-client/README.md`) once `privacy.test.ts` is free.
3. Development acceptance with synthetic data: open Settings → Connected AI Accounts on :3000,
   connect a real low-cost API key or a local Ollama, Test, run Ask Billie, Insights and Categorize
   through it, and check `ai_usage_events`. Record what was really verified in the architecture doc §7.
4. Add proposal cards with Confirm and Undo to the Ask Billie panel, using `POST /app/insights/agent`.
5. Add more agent tools only where a previewable and undoable service exists.
6. Production prerequisites (§9.3, §9.7) need owner approval. No push, deploy, Stable replacement
   or billing without the owner.

## 11. Codex intake

The working tree was clean on `main` at `79d0581adc2975d452beecaaed6044f4311a6361`.
The Claude server commit and the persistent desktop candidate are both present. The privacy test
claim was still held by `claude-d154b8cf`. See the [progress record](../progress/ai-runtime-progress.md)
for independent verification and implementation checkpoints.

## 12. Release boundary after takeover

The concurrent release recorded by `c8ca4a4` deployed the earlier backend `34a5f6d`. Read-only Render inspection confirmed the live commit, and HTTP checks returned 200 for `/up` and 404 for the unreleased AI route. The release record documents Production role and marker installation, a restore point and a rehearsal for that earlier tree. It supersedes the intake snapshot. Its backup is access-controlled and unencrypted. Stable 0.9.0 build 179 still targets Development. The current AI changes have only been deployed to Development by this work. [Concurrent release evidence](../releases/2026-11-29-production-backend.md)

Before releasing AI, freeze one authorized commit on main, take and verify a fresh protected backup, restore it into a disposable PostgreSQL 18 database and rehearse the entire pending migration sequence through `20261129130000`. Compare pre/post counts, verify restricted runtime roles, reconnect the old backend to the additive schema in rehearsal, and run the AI regressions and signed-in acceptance with synthetic records. Check primary, deterministic and salt keys and their recovery procedure before accepting credentials. Verify paid plan caps and prices separately from the billing integration.

For an approved rollout, the owner creates a fresh restore point, applies the rehearsed migrations, deploys that exact backend and checks health, auth boundaries and tenant isolation. Complete hosted Identity, verified Postmark sender and app CORS before building and installing Stable with the approved Production origins. The rollback path is the previous backend and app; restore the database into a separate target only if reconciliation requires it. Do not infer authorization from the earlier release. The current feature matrix and remaining dependencies are maintained in [the architecture](../architecture/ai-runtime.md) and [the progress record](../progress/ai-runtime-progress.md).

The initial qualified Rails implementation is `9e1ced7`. The full release run passed 1,032 tests and 35,763 assertions with two inherited skips. The focused release run passed 52 tests and 368 assertions. The desktop status integration followed after the privacy-test owner released its claim. The complete Universal suite, the offline Rust tests and the empty/populated browser scenarios passed. The Development database has all four AI migrations. The [phase ledger](../progress/ai-runtime-progress.md) and [provider matrix](../architecture/ai-runtime.md) identify external dependencies and pending native acceptance.

The native Assistant now shares the Web financial conversation service for read-only questions about website records. Its authenticated JSON endpoint is declared in the existing versioned API route file, `config/routes/api/v1.rb`, under `/api/client/v1/ai/ask`. The main route file was under active ownership for unrelated currency work. Both APIs retain their existing authentication and ledger boundaries. Native sign-out and account changes clear the conversation.

## 13. Resumed acceptance

The desktop account integration landed in `c21e825` and the native Ask Billie endpoint and UI in `d21075b`. The AI source passed 53 focused Rails tests with 381 assertions and 1,344 Universal tests across 107 files. The full Rails run then identified the new route missing from the shared token-revocation test inventory. Commit `8636268` added it to the existing revoked-token loop. Its 26 tests and 209 assertions passed on the combined AI and FX revision, including HTTP 401 for the new endpoint after sign-out.

The independent browser checks exercised empty and populated device databases, consent, and the display of an answer and its usage. A separate synthetic sign-in and real OpenClaw inference verified the native API with local Qwen3-1.7B. It returned the two expected counts and reported 7,905 tokens across two requests. Chrome and the API evidence cover different parts of the flow. The Mac mini native GUI walkthrough remains with the owner. [Full test results and Development state](../progress/ai-runtime-progress.md) · [Provider evidence and release conditions](../architecture/ai-runtime.md)

The concurrent currency integration in `c5e6409` added four read tools to the financial query skill. Commit `53cc023` refreshed its distributed OpenClaw file and added a regression test comparing that file with the runtime export. The combined AI, FX, Settings and session-revocation checks passed 84 tests and 642 assertions. The distributed-file check passed separately. The concurrent session retained ownership of its FX changes and browser fixture.

The FX owner subsequently committed the updated browser fixture and the clients' FX migration coverage. The combined full Rails result at `65dbef1` was 1,050 tests, 36,302 assertions, zero failures and zero errors with two inherited skips. Both committed browser scenarios passed. The [release-candidate verification](../progress/ai-runtime-progress.md#release-candidate-verification) records the latest focused checks, desktop build, and the fix for cold navigation into Settings and its Feature Library.
