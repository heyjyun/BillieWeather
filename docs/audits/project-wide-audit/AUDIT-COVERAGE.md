# Audit coverage

Generated 2026-12-09 from `scope_covered`, `scope_not_covered`, `snapshot` and the findings of each `raw/*.json`. Confidence is the documentation agent's summary judgement from the recorded method and the not-covered list (the per-finding confidence is in the register); the auditor-assigned finding-confidence mix is shown for context.

## Coverage limitations that apply to every domain

1. **Moving snapshot.** The Director set `5c532227` as the audited snapshot, but `main` kept moving while Wave-1 agents read. The raw files record different snapshots: `b2f4a7e9` (most Wave-1 agents), `5c532227` (A16-A20, at read time HEAD `b2f4a7e9`), `b680b0c5` (A13, with a note that locale files were unchanged), `2e034ccd` (R3a, R3b) and `b148a7c3` (R3c); the Director's range for the wave is `b2f4a7e9..b06c3bae`. V1 read `5258521a`, V2 `5258521a`, V3 `b06c3bae`. Where a later commit changed an audited file, a finding may describe code that has since changed. Examples visible in `git log`: `b06c3bae` (run-service PGGSSENCMODE), `cdb4af9f` (job guard fails closed, which overlaps PWA-014), `2e034ccd` (offsite backup copy, which overlaps PWA-165). Those overlaps were not re-audited. A04b and A08 recorded that the intermediate commits they saw did not touch the audited files.
2. **Incident (AGENT-REGISTRY.md).** About 2026-12-09 18:40 agent A13 ran `find` and `grep` that traversed a gem-source directory under `/Library/BillieWeather/production/.../gems` while looking for the i18n gem. This breaches AGENT-BRIEF rule 3. It made no writes and read no data or configuration; the only output was a path warning. The Director assessed the impact as none, and later briefs forbid any filesystem search outside the repo. A13's conclusions on i18n pluralization came from reading i18n 1.15.2 source and were not executed against Rails.
3. **Forbidden runtime.** Production (:5433), Neon, Cloud Run, Cloudflare, Secret Manager, `/Library/BillieWeather`, Dev services (:3000, :8100, :5434), the Dev and Stable apps and owner SQLite files were never touched, so no live state of those systems was verified. Findings that depend on Production configuration (for example whether `BILLIE_AI_OPEN_ACCESS_UNTIL` is set, whether Doorkeeper authorize routes are mounted) are unverified.
4. **Resource limits.** The Production migration ran on the same host, so agents were static-first. Probes were niced, one at a time, against the local Rails test database (:5432) or Vitest/cargo. No full test suite was run; no load test; no network package audit.
5. **Campaign-owned paths** (OCR, NLP, FIE V2, Task 01, migration) were read but not remediated. Blind and held-out corpora were not read.
6. **Registry status.** `AGENT-REGISTRY.md` still lists A03-A15, V1 and V2 as running although their raw files exist and are used here; the registry was not updated by this agent.

## Per workstream

### A01-A02: A01 Architecture, A02 Code quality

- Agent / snapshot: sonnet / `b2f4a7e9`
- Findings: 10 (defect 1, improvement 5, hypothesis 2, false_positive_checked 2); finding confidence high 4, medium 4, low 2
- Methods: static (greps, scripted dead-code and word-match scans)
- Covered:
  - app/controllers/finance/*
  - app/services/finance fx/currency/budget wrappers
  - app/services/billie_command/gateway.rb (rescues)
  - lib/billie_job_guard.rb, lib/billie_write_fence.rb
  - packages/finance-core/src/budget (header)
  - clients/universal/src/services ledger/store sizes
  - error-handling and stub greps across app lib clients packages
  - Ruby/TS dead-code scripts
- Not covered:
  - Tauri Rust src-tauri internals
  - services/identity-api behaviour vs Rails Devise duplication (only sized)
  - Per-line verification of each .catch site
  - Rails vs finance-core vs client duplication beyond budget/FX (loan amortization, spending, period logic not compared line by line)
  - unordered .first review (640 candidate sites; none individually confirmed)
- Confidence: medium

### A03-A15: A03 Database integrity, A15 Jobs / concurrency / sync

- Agent / snapshot: opus / `b2f4a7e9`
- Findings: 11 (defect 5, improvement 3, hypothesis 1, false_positive_checked 2); finding confidence high 6, medium 5, low 0
- Methods: static; scripted schema scan; one rolled-back TEMP-table probe on local :5432; one standalone ActiveJob script (executed)
- Covered:
  - db/schema.rb (all create_table / add_foreign_key / index / decimal columns, scripted scan + manual reads of finance_transactions, journal_entries/lines, settlements, settlement_allocations, transaction_tags, forecast_assumptions, receivable_collection_events, flow_valued_facts)
  - db/migrate: settled_into FK migration; 20261208170000_create_finance_flow_valued_facts.rb
  - Every `validates ... uniqueness:` in app/models cross-checked against unique indexes (25 validations)
  - clients/universal/src-tauri/migrations 0002, 0007, 0021 (remote_id, kind CHECK); src-tauri/src/transaction.rs (atomic batch, integer binding)
  - clients/universal/src/services/webSync.ts (download, pagination guard, tombstone-by-absence, dimension merge), cloudData.ts, store.ts owner binding, hooks/useFinance.tsx sync re-entrancy guard; packages/finance-core/src/money.ts
  - app/jobs/** (all 11 jobs), app/models/concerns/finance/journal_source.rb, app/models/finance/{book,statement,transaction}.rb callbacks, app/services/finance/accounting/automatic_posting.rb
  - config/environments/production.rb (queue adapter), config/puma.rb background threads, config/initializers/zz_billie_job_guard.rb
  - lib/billie_job_guard.rb, lib/tasks/billie_job_guard.rake, lib/billie_write_fence.rb (header + adapter hooks), lib/tasks/{privacy_retention,billie_command,finance_receivables_sweep}.rake
  - app/services/{privacy_retention.rb, login_events/retention.rb, billie_command/observability/retention.rb, finance/fx/store.rb, finance/fx/synchronizer.rb (lock scope), finance/settlements/recorder.rb}
  - Advisory lock inventory (app, lib)
  - READ-ONLY: ops/local-production/agent/billie_agent/{lease,fence,jobs}.py, sync_sched.py (header/structure), ops/local-production/bin/run-service (job_lease_env), ops/cloud-run/{scheduled_jobs,fx_job,insight_outcomes_job,forecast_learning_job}.py, docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md §2, 2a, 2b, 9, 12, docs/operations/SCHEDULED_JOBS.md
- Not covered:
  - Full transaction-boundary review of every finance service (sampled StatementImporter, Settlements::Recorder, AutomaticPosting, client API settlement/loan/recurring controllers only; all looked correctly wrapped/locked)
  - SQLite migrations 0003-0037 other than 0002/0007/0021 not read line by line; Rails<->SQLite drift checked only for transactions.kind, amounts and remote_id identity
  - neon_sync.py applier internals and the identity_api maintenance job (migration-owned; only the documented contract was read)
  - Materialization (Task 01) refresher/valued locking: owned by claude-eeacfe1b, only the advisory-lock call sites were noted
  - No database other than a rolled-back TEMP-table check on the local :5432 server was touched; no Rails test suite was run
- Confidence: medium-high

### A04a: A04 Financial correctness

- Agent / snapshot: opus / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed`
- Findings: 13 (defect 7, hypothesis 2, false_positive_checked 4); finding confidence high 9, medium 4, low 0
- Methods: static; scratch Rails test for A04a-01 (executed)
- Covered:
  - app/services/finance/balance_sync.rb
  - app/services/finance/amounts/{sql,resolver,facts,native_balances}.rb
  - app/services/finance/account_table_data.rb
  - app/services/finance/overview_data.rb
  - app/services/finance/account_facts.rb (Task 01, read-only)
  - app/services/finance/fx/portfolio.rb
  - app/services/finance/ledger.rb (create/transfer/adjust/update/delete/restore/refund integrity)
  - app/services/finance/duplicate_detector.rb, import_plan.rb (head), entry_classifier.rb, transfer_review.rb
  - app/services/finance/smart_command/account_handlers.rb (reads)
  - app/services/finance/snapshot.rb, flows.rb, spending_breakdown.rb, ledger_report.rb (kind/counted filters only)
  - app/models/finance/{transaction,bank_account,domain}.rb
  - app/services/official_account_sync/{catalog,dataset,workflow}.rb
  - app/controllers/client_api/v1/finance_controller.rb#transactions + lifecycle_payload
  - packages/finance-core/src/ledger/{domain,dedupe}.ts, snapshot.ts (isCounted), schema/financial-schema.json
  - clients/universal/src/overview/{model,local}.ts
  - clients/universal/src/accounts/{model,localBackend}.ts
  - clients/universal/src/services/ledger.ts (ledgerEntries, ledgerAccounts, netWorth, report, budgets)
  - clients/universal/src/services/fxLedger.ts (nativeBalanceEntries, postedMovements)
  - clients/universal/src/services/store.ts (toTransaction, TRANSACTIONS_SQL, dedupeIndex, web download merge)
  - clients/universal/src/services/webSync.ts (webLifecycle)
  - docs/architecture/multi-currency-ledger.md §9 known limitations, finance-domain-spec.md archived rule
  - test/services/finance/multi_currency/lifecycle_test.rb (subledger test)
- Not covered:
  - Finance::Settlements::{Recorder,Reconciler,DeviceReview} internals (pending->settled attach/reverse paths) were only skimmed via grep; not traced line by line
  - Receipt supersession (ReceiptReconciler) beyond Ledger#delete/restore hooks
  - Fx::Valuation and Fx::LedgerValues (Task 01) conversion internals
  - CashFlowForecast / forecast balances
  - Local SQLite triggers in clients/universal/src-tauri/migrations (195 triggers) were not read
  - Statement PDF/CSV parsers' sign conventions beyond normalize.ts credit_card amountSign gate
  - Materialization fast paths (Task 01) were not compared against live SQL
- Confidence: medium-high (V1 verified its top claims)

### A04b: A04 Financial correctness

- Agent / snapshot: opus / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed (HEAD later moved to b680b0c5;`
- Findings: 11 (defect 5, hypothesis 2, false_positive_checked 4); finding confidence high 8, medium 2, low 1
- Methods: static; node one-liner for date parsing (executed)
- Covered:
  - app/services/finance/fx/{portfolio,valuation,store,synchronizer,snapshot,history,providers,registry,preferences}.rb (full read)
  - app/services/finance/fx/ledger_values.rb (read only, Task 01 owned)
  - packages/finance-core/src/{fx,money,period}.ts, packages/finance-core/src/ledger/domain.ts periodBounds, schema/currencies.json
  - app/services/finance/money_units.rb and docs/campaigns/task-01/CURRENCY-PRECISION.md (used to avoid duplicating known precision findings F1-F16)
  - app/services/finance/{overview_data,ledger_report,report,dashboard_period}.rb, excel_report.rb (money formatting), reports/fact_provider.rb (facts, balance_points, account_balances), reports/period.rb
  - app/services/finance/fixed_assets/converter.rb, fixed_assets/portfolio.rb#net_worth_addition, market_data/{valuation,portfolio}.rb
  - app/models/user.rb#finance_today, Domain.period_bounds, controllers that construct DashboardPeriod
  - app/controllers/client_api/v1/fx_controller.rb, lib/tasks/finance_fx.rake, config/puma.rb FX loop
  - clients/universal/src/services/{fxCache,fxLedger}.ts, hooks/useFx.ts, components/FxPosition.tsx, reports/localFacts.ts (valuation parts), overview/Overview.tsx date formatter, pages/BudgetsHome.tsx
  - clients/universal/src-tauri/migrations/*.sql (searched for REAL/NUMERIC money columns)
  - packages/reporting/src/studio/format.ts, export/workbook.ts, export/shared.ts (exponent handling)
  - grep sweep of Date.current/Date.today/Time.now.to_date/*_at.to_date in app/ and lib/, and of date-only JS Date parsing in clients and packages
- Not covered:
  - Finance::Snapshot, Flows, AccountFacts, Materialization (Task 01 owned): their FX use goes through LedgerValues, which I read. I did not trace their own rounding.
  - Finance::Accounting::Poster/Reports journal FX (realized FX, residue absorption): only the posting_date line was read.
  - Forecast/BAIE/FIE paths, tax/money.rb, budget engines beyond period bounds: owned by other campaigns or out of time.
  - Amounts::{Sql,Resolver,Display,NativeBalances}: not re-read; CURRENCY-PRECISION.md F10 covers Display and Resolver.
  - The precision defects already recorded in docs/campaigns/task-01/CURRENCY-PRECISION.md (F1 KWD settled_amount via OverviewData#cents, F5 insert_all rounding, F6 half-up vs half-even, F13/F15 client 2-place helpers) were not re-reported. That audit's findings agree with the code I read.
  - No Frankfurter/ECB network calls were made. Provider publication timing in A04b-04 is not verified.
- Confidence: medium-high

### A04c: A04 Financial correctness

- Agent / snapshot: opus / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed`
- Findings: 11 (defect 5, hypothesis 2, false_positive_checked 4); finding confidence high 7, medium 3, low 1
- Methods: static; one scratch forecast probe (executed)
- Covered:
  - app/models/finance/budget.rb (status_on, method_status, Actuals, spending_scope)
  - app/services/finance/budget_engine.rb, budget_periods.rb, budget_rollover.rb, budget_history.rb, budget_scopes.rb, budget_notifications.rb (evaluate), budget_actions.rb (set_envelope_rollover, transfer, remove_allocation)
  - packages/finance-core/src/budget/periods.ts (raw window parity), packages/finance-core/src/ledger/domain.ts (totals, nextOccurrence)
  - clients/universal/src/services/ledger.ts budgets(); clients/universal/src-tauri/migrations/0037_budget_view.sql
  - docs/progress/BUDGET_ENGINE.md, BUDGET_TRACEABILITY.md (rollover/period rows)
  - app/models/finance/recurring_rule.rb, app/models/finance/domain.rb (next_occurrence, occurrences, period_bounds, budget_status)
  - app/services/finance/recurring_poster.rb, recurring_matcher.rb, app/controllers/finance/recurring_rules_controller.rb (skip/confirm/validation), app/services/billie_command/handlers/recurring_confirm.rb
  - app/services/finance/cash_flow_forecast.rb (full), app/controllers/finance/forecast_controller.rb, app/services/finance/receivables/expected_collections_provider.rb, app/models/finance/receivable_payment.rb (forecast_exclusions)
  - app/services/finance/financing/amortization.rb, frequency.rb, loan_recurring_sync.rb
  - app/services/finance/fixed_assets/book_value.rb, depreciation.rb, values.rb, portfolio.rb (net_worth_addition), accounting/engine.rb
  - net worth composition: billie_command/handlers/net_worth_query.rb, ledger_report.rb, account_table_data.rb, views/finance/accounts/index.html.erb
  - app/services/tax/calculator.rb vs packages/tax-knowledge/src/calculator.ts
  - app/services/billie_credits/accounting.rb, wallet_summary.rb, app/models/billie_credits/entry.rb, db/schema.rb billie_credit_grants constraints
  - fie-v2-forecast branch (read via git show/diff only): app/services/finance/forecasting/extractor.rb
- Not covered:
  - budget_methods.rb arithmetic per method (percentage largest-remainder, zero-based, hybrid) beyond rollover - time
  - budget_drafts.rb, budget_lifecycle.rb, budget templates
  - Local (TypeScript/SQLite) recurring due-occurrence and any local forecast logic in clients/universal/src/services/ledger.ts beyond budgets()
  - Financing: loan_payments.rb, repayment_recorder.rb, repayment_split.rb, loan_servicing.rb, variable_rate.rb, refinance.rb in depth
  - Fixed assets: metrics.rb, operations.rb, usage.rb, valuation_engine.rb, impairment/disposal
  - Tax: assessment.rb, planning.rb (estimated payments), proposals/workpaper amount derivations; packages/tax-knowledge rules data
  - billie_credits reward_claims.rb and allocations.rb
  - prophet_projector / chronos paths of the forecast
- Confidence: medium-high (V1 verified three claims)

### A05: A05 Security

- Agent / snapshot: opus / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed`
- Findings: 10 (defect 2, improvement 2, false_positive_checked 5, hypothesis 1); finding confidence high 7, medium 3, low 0
- Methods: static only (grep sweeps plus manual reads); no brakeman or bundle-audit run
- Covered:
  - app/controllers/application_controller.rb, finance/base_controller.rb, client_api/v1/base_controller.rb, admin/base_controller.rb
  - Tenant scoping sweep: every find/find_by/where receiver in app/controllers (grep tally of receivers, then manual check of every non current_user receiver)
  - Foreign-key strong params (project_id, parent_id, tag_id, bank_account_id, budget_id, loan_account_id, ledger_transaction_id) and model-level ownership validations (Finance::TagRule, Finance::Transaction, Finance::AccountCategory, Finance::ReceivablePayment)
  - app/controllers/concerns/demo_studio/data_context.rb + app/services/demo_studio/context.rb (current_user override), demo_studio/sessions_controller.rb
  - Multi-Account 1.0: app/controllers/multi_accounts_controller.rb, app/models/device_accounts.rb, config/initializers/user_sessions.rb, app/models/user_session.rb
  - Client API auth: app/models/client_api/session_token.rb, client_api/v1/sessions_controller.rb, receipts_controller.rb, finance_controller.rb (create_statement/destroy_statement/transactions), local_databases_controller.rb, concerns/client_account_classification.rb
  - Billie Command: gateway undo/show ownership, handlers/tag_apply.rb, unscoped-find sweep of app/services/billie_command and app/services/ai
  - Auth: sessions_controller.rb, passwords_controller.rb, registrations_controller.rb, account/two_factors_controller.rb, google_id_token_verifier.rb, google_sign_in.rb, config/initializers/devise.rb, config/routes/devise.rb, config/routes/avo.rb, User#developer?
  - services/identity-api: main.py endpoints + rate limits, google.py (PKCE/nonce/state/aud/iss/email_verified/link-by-password), origin_guard.py
  - SQL injection sweep (string interpolation into where/order/execute/select_*) across app and lib
  - Command injection sweep (Process.spawn, Open3, system) and SSRF (Net::HTTP users, Ai::EndpointGuard, Ai::Adapters::Base pinning, Fx curl provider)
  - Uploads: receipts (ReceiptIngestion sniffing, CONTENT_TYPES, MAX_BYTES), statements/PDF extractor, fixed asset documents, feedback attachments, account capture screenshot, private ActiveStorage guard
  - CSRF/CORS: protect_from_forgery, skip sweeps, config/initializers/cors.rb, content_security_policy.rb, session_store.rb, filter_parameter_logging.rb
  - Edge: lib/billie_origin_guard.rb, ops/cloudflare/worker.mjs header stripping + HMAC control endpoints, coordinator.mjs nonce replay (read-only)
  - Tauri: tauri.conf.json CSP, capabilities/default.json + dev-local.json, invoke_handler list in src/lib.rs, snapshot_restore path validation
  - Secrets: git grep for key patterns over tracked files (values not printed), tracked secret-like filenames, ops/local-production/migration/secrets.json (names only)
  - Prior audits: docs/audits/codex-independent-engineering-audit-2026-11-16.md, billieweather-four-agent-audit-2026-11-25.md (C-04 CORS item verified fixed)
- Not covered:
  - Bullet Train gem internals (Account::*::ControllerBase, CanCan abilities, /api/v1 Doorkeeper scoping): gem source not found on disk; not audited
  - Not every one of the ~171 controllers was read line by line; coverage is by grep sweep of lookup receivers and FK params plus manual reads of the risky ones. Lookups that pass ids through service objects other than Billie Command handlers were spot-checked only
  - Front-end React client (clients/universal/src) XSS review and the Rust OCR/AI modules beyond the command list
  - PDF parser library internals (resource exhaustion) beyond the size/magic/timeout checks
  - No dynamic tests were run (all findings are static); no brakeman/bundle-audit run (network/resource rules)
- Confidence: medium (Bullet Train gem internals not read)

### A06-A18: A06 Frontend UX, A18 Product journeys

- Agent / snapshot: sonnet / `b2f4a7e9`
- Findings: 7 (defect 4, improvement 1, false_positive_checked 2); finding confidence high 5, medium 2, low 0
- Methods: static
- Covered:
  - clients/universal/src/App.tsx
  - pages/{Budgets,BudgetsHome,Insights,Transactions,Accounts,Import,Manual,FinancialDataHub}.tsx
  - components/EntryForm.tsx
  - categories/CategoriesCharts.tsx
  - recurring/*
  - accounts/AccountsPage.tsx
  - insights/InsightCard.tsx
  - services/ledger.ts (budget/month start validators)
  - app/views ERB grep for a11y patterns
- Not covered:
  - Full per-file read of 440 client files; reports studio, tax pages, settings sections, AI connection UIs, Rails Stimulus controllers (only grepped)
  - End-to-end journey tracing (sign up to AI ask) and native offline/sync conflict UX: only SyncStatus read; no conflict-resolution UI found in SyncStatus.tsx (states: checking/synced/offline/failed/currencyMismatch), unverified deeper
  - docs/progress done-but-unwired cross-check not completed
  - services/ocr (OCR campaign, read-only, not audited)
- Confidence: low-medium (A18 journeys not traced end to end)

### A07: A07 Performance

- Agent / snapshot: sonnet / `b2f4a7e9`
- Findings: 12 (defect 6, improvement 3, hypothesis 1, false_positive_checked 2); finding confidence high 3, medium 8, low 1
- Methods: static only; no measurements, no query plans
- Covered:
  - docs/operations/PERFORMANCE_2026-12-06.md, docs/campaigns/task-01/KNOWN-RISKS.md (read first; not duplicated)
  - app/controllers/finance/{accounts,dashboard,transactions,base,categories,recurring_rules,reviews}_controller.rb
  - app/controllers/client_api/v1/finance_controller.rb
  - app/services/finance/{account_table_data,overview_data,recurring_poster,transfer_review,next_step_facts,balance_sync,cash_flow_forecast (cache key),insight_suggestion}.rb and the cache call sites (grep of Rails.cache)
  - app/services/finance/account_facts.rb, fx/portfolio.rb (read only; Task 01 / materialization owned)
  - app/views/finance/accounts/index.html.erb
  - clients/universal/src/pages/Accounts.tsx, accounts/AccountsPage.tsx, web/accounts.tsx, components/FxPosition.tsx
  - clients/universal/src/hooks/{useFinance,useFx,useModules}.tsx/ts, pages/Transactions.tsx, web/overview.tsx
  - clients/universal/src/services/{store,ledger (ledgerEntries/accounts),statementObservations,fxLedger,webSync,localBusinessJournal,localTagRules}.ts
  - clients/universal/src-tauri/src/{lib,snapshot}.rs and src-tauri/migrations index definitions (grep)
  - db/schema.rb finance_transactions / finance_statements indexes
- Not covered:
  - No measurements: static reading only, per the brief. Every complexity class below is derived from the code, not timed. N-dependent claims are not benchmarked.
  - Task 01 files (account_facts.rb, flows, spending_breakdown, ledger_values.rb, materialization*) were read for context only; no findings raised on them.
  - AccountTable.tsx row rendering and AccountAssistant.tsx internals (965 lines): not read in depth; account counts are small, so list virtualization was judged not needed.
  - Rails reports/tax/receivables/budget services, Excel export, forecast engines beyond the cache key: not audited here (prior doc covers several).
  - ERB views other than accounts/index; the Overview.tsx React component internals; src-tauri OCR/local_ai/chatgpt modules.
  - Postgres query plans (no database access); index sufficiency was judged from schema.rb only.
- Confidence: low-medium (complexity classes are derived from code, not timed)

### A08: A08 BAIE / AI engine

- Agent / snapshot: opus / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed (no app/config/packages/clients/public changes vs 5c532227)`
- Findings: 11 (defect 4, improvement 2, hypothesis 1, false_positive_checked 4); finding confidence high 9, medium 2, low 0
- Methods: static; one standalone grounding script (executed)
- Covered:
  - app/services/ai/{agent,gateway,router,managed,policy,limits,access_policy,billing,usage_meter,request,error,grounding,tools,command_tools,financial_reads,layer_config#adapter,credential_registry#check_managed_limits!}.rb
  - app/services/ai/adapters/{base,anthropic_messages,openai_chat,gemini_decision}.rb
  - config/ai/capabilities.v1.json (models, tiers, task routes, fallback policy)
  - app/services/billie_command/gateway.rb (route, process, confirm, find_execution), system_two/{interpreter,prompt_compiler}.rb, execution/entity_resolver.rb (scoping, LIKE escaping), execution/risk_policy.rb, learning/{sanitizer,sample_collector}.rb
  - app/services/finance/{ask_billie,ask_billie_global,insight_generator,provider_privacy}.rb; finance/fx/{valuation,history,snapshot,registry}.rb (as tool-output source)
  - app/controllers/finance/assistant_streams_controller.rb, client_api/v1/ai_controller.rb (ask path, partial), app/models/finance/assistant_message.rb#for_request, app/models/ai/connection.rb
  - public/ask-billie-widget.js, public/billie-response.mjs (answer rendering sinks, retry/request_id)
  - clients/universal: services/ai/contract.ts DEVELOPER_AI gate, scripts/tauri.mjs feature gating, src-tauri Cargo feature developer-ai + identifier check (grep level)
  - app/services/baie/tool_contracts.rb (purpose only), packages/nl-action-engine README (purpose only)
  - fie-v2-baie branch: git diff main...fie-v2-baie --stat and diffs of agent.rb, financial_reads.rb, insight_generator.rb, ask_billie*.rb, system_two/interpreter.rb (read-only) to avoid duplicating FIE V2 work
- Not covered:
  - packages/nl-action-engine and packages/billie-commands source (deterministic TS engines) beyond README/listing: time budget; no model calls there
  - BillieCommand System One rule engine, intelligence/action_language, conversation/resolver, handlers/* business logic (deterministic, not model reasoning)
  - config/baie/tool_contracts.json contents (generated artifact checked by its own test)
  - Ai::CapabilityRegistry plan/supports? internals, PricingRegistry price correctness, InstructionRegistry prompt texts
  - Client AI runtime for the Mac Dev app (local.ts, cloud.ts, chatgpt.ts, Rust local_ai) beyond the gating checks
  - docs/progress/BAIE_*.md and docs/handoff/ai-* were not reconciled line by line against the code
  - finance/insight_chat.rb (Task 01-owned) only read as the source of the summary tool
- Confidence: medium-high

### A09-A10: A09 OCR boundary, A10 NLP boundary

- Agent / snapshot: sonnet / `b2f4a7e9`
- Findings: 15 (defect 4, hypothesis 3, improvement 3, false_positive_checked 5); finding confidence high 6, medium 8, low 1
- Methods: static; no tests run
- Covered:
  - app/services/finance/{receipt_parser,receipt_reconciler,receipt_matcher,receipt_ingestion,receipt_fields,local_ocr,pdf_statement_extractor,account_capture,draft_import,batch_statement_import}.rb
  - app/models/finance/{receipt,merchant_rule,statement_draft}.rb
  - app/services/finance/{categorizer,knowledge,reviewed_knowledge,merchant_identity}.rb
  - app/services/finance/nlp/{classify,escalation,merchant,l4_adapter(head)}.rb
  - packages/finance-core/src/receipt/{match,reconcile}.ts (partial), docintel/{conventions,analyze} (partial)
  - clients/universal/src/services/ocr/{receiptSuggestions,orchestrator/gate}.ts
  - ADR-004 feedback scope; git state of ocr-h3-h10
- Not covered:
  - Campaign reports (OCR_H3_H10_FINAL_REPORT_zh etc.) were not read in full; findings focus on code boundaries
  - clients/universal/src/services/ocr/onnx, orchestrator.ts, tesseractEngine, nativeEngines (model/engine internals, accuracy)
  - packages/finance-core/src/docintel/{fusion,learning,matching,safety} and statement.ts internals
  - app/services/finance/nlp/{lexicon,normalize,fold,language}.rb and TS nlp parity
  - tools/nlp-bench held-out set (deliberately never read)
  - No tests were run
- Confidence: medium

### A11: A11 Testing and verification

- Agent / snapshot: sonnet / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed`
- Findings: 12 (defect 4, improvement 2, hypothesis 3, false_positive_checked 3); finding confidence high 5, medium 6, low 1
- Methods: static (regex scans of 3,722 Rails tests, CI workflows)
- Covered:
  - .github/workflows/* (all 23 files, read the ones that run tests/audits)
  - test/ (Rails): static scans of all 3,722 `test "..." do` blocks (assertion presence), skip/pending inventory, ENV mutation scan (172 sets), Date/Time/random/network scans, controller-to-test mapping by name for app/controllers/finance/* and app/controllers/client_api/v1/*
  - clients/universal/test + packages/*/test (vitest include in clients/universal/vite.config.ts:79): skip inventory, financial-path name search
  - clients/universal/src-tauri/src (#[ignore] inventory only)
  - services/identity-api/tests (file list, skipif inventory)
  - ops/test_*.py and ops/release_regression.sh (how they are run)
- Not covered:
  - No test was executed (no sanity commands were needed; every claim is from static reading).
  - Per-test assertion quality of the ~3,700 Rails tests beyond the regex scan and ~25 hand-read samples (a test that asserts but asserts the wrong thing is not detectable by grep).
  - Rust tests: only counted (#[test] ~101 in src) and #[ignore]d ones inspected; cargo test bodies not audited.
  - Factory/fixture vs production-schema divergence beyond noting test/models/finance/schema_integrity_test.rb exists; no factory-by-factory comparison.
  - Vitest tests under clients/universal/test (287 files) and packages/*/test (107 files) were sampled by grep, not read.
  - ops tests and identity-api tests: listing and run-path only.
- Confidence: medium

### A12: A12 Dependencies

- Agent / snapshot: haiku / `b2f4a7e9`
- Findings: 17 (defect 3, hypothesis 2, improvement 5, false_positive_checked 7); finding confidence high 13, medium 0, low 4
- Methods: static; lockfiles only, offline; CVE notes from memory
- Covered:
  - Gemfile, Gemfile.lock (rubygems remote only, no GIT/PATH sections), .ruby-version, mise.toml, Brewfile, Dockerfile (header only)
  - package.json (root, yarn 4.2.2, no workspaces field, resolutions block), yarn.lock (234 entries)
  - clients/universal/package.json, clients/universal/package-lock.json (npm, lockfileVersion 3, 268 entries), .nvmrc
  - packages/*/package.json (all 8 have zero dependencies)
  - tools/ocr-bench/package.json, package-lock.json, requirements.lock.txt; zapier/package.json, zapier/yarn.lock
  - clients/universal/src-tauri/Cargo.toml, Cargo.lock, plugins/billie-ocr/Cargo.toml, plugins/billie-speech/Cargo.toml, vendor/tauri-plugin-sql/Cargo.toml and README.md
  - services/identity-api/pyproject.toml + uv.lock; billieforecast/pyproject.toml + uv.lock
  - Static grep of import/require/constant references for every direct npm dependency (root, client, ocr-bench, zapier) and most direct Gemfile entries
  - License fields read from local node_modules/<pkg>/package.json for direct npm deps (root and clients/universal)
  - Historical security notes in docs/audits/claude-fable-5-2-follow-up-2026-11-16.md (read as documentation only; no audit tool was run)
- Not covered:
  - No network: no npm audit, yarn audit, bundle audit, cargo audit, or OSV lookups (forbidden by brief). CVE items below are from memory and marked low/medium confidence.
  - Ruby gem licenses not inspected (license check limited to npm direct deps as the brief specifies).
  - Transitive npm and Cargo license fields not inspected.
  - Python uv.lock contents were checked only for source type (no git/path sources), not for individual package versions or advisories.
  - Bullet Train gem internals (installed gems are outside the repo) were not read, so Gemfile entries that Bullet Train may use indirectly are judged by repo references only.
  - Ruby gem source for Rails-generated/auto-loaded gems (web-console, turbo-rails, stimulus-rails, dotenv-rails) not evaluated for reachability beyond repo grep.
  - No build, install, or test run performed (static reading only, per brief).
- Confidence: low-medium for CVEs, medium for unused dependencies

### A13: A13 i18n / l10n

- Agent / snapshot: sonnet / `b680b0c5 (HEAD during audit; task context said b2f4a7e9; i18n/locale files unchanged between)`
- Findings: 13 (defect 10, improvement 1, false_positive_checked 2); finding confidence high 9, medium 4, low 0
- Methods: static; one standalone copy of formatMoney run under node
- Covered:
  - config/locales/** (336 files) key diff, plural-structure scan, used/undefined key scan
  - test/i18n/locale_completeness_test.rb, web_registration_locales_test.rb (read first test)
  - clients/universal/src/i18n/** (bundled and diffed), clients/universal/test/i18n.test.ts
  - app/helpers/finance_helper.rb, app/services/tax/assistant.rb, app/services/finance/quick_entry.rb
  - packages/finance-core/src/money.ts and callers
  - hard-coded string heuristics over clients/universal/src/**/*.tsx and app/views/**/*.erb
  - toISOString/strftime/toFixed/Intl/normalize greps across client, packages/*/src, app/
  - search/matching: Transactions, Budgets, Accounts, Rails ILIKE, SQLite LIKE
- Not covered:
  - Individual quality review of ~5000 non-English translations (only identical-to-English and structure checked)
  - Rails mailer/devise view translations beyond key presence
  - packages/reporting export number formats (workbook.ts) and tax-knowledge locale handling
  - Dynamic key resolution (1239 interpolated t() sites) for used/undefined analysis
  - Runtime verification (nothing executed against Rails; InvalidPluralizationData behavior derived from reading i18n 1.15.2 source)
  - Rust/Tauri side strings, public/*.js, Cloudflare Worker pages
- Confidence: medium-high

### A14-A19: A14 API contracts, A19 Privacy / data governance

- Agent / snapshot: sonnet / `b2f4a7e9`
- Findings: 11 (defect 3, improvement 3, false_positive_checked 4, hypothesis 1); finding confidence high 4, medium 5, low 2
- Methods: static; no tests run
- Covered:
  - config/routes.rb (client API scope) and route files list
  - app/controllers/client_api/v1/{base,finance,receipts,settlements,receivable_invoices}_controller.rb and error-render greps over all client_api
  - Bullet Train api/v1 routes and user jbuilder
  - redocly.yaml + OpenAPI test
  - packages/shared-types file list; clients/universal cloudData.ts/cloudUpload.ts
  - services/identity-api logging
  - config/initializers/filter_parameter_logging.rb
  - app/services/{account_deletion,privacy_retention}.rb, Finance::DataDeletion (read only), User associations, db/schema.rb user_id tables vs FKs
  - Feedback::Report and Retention, BillieCommand retention
  - docs/legal/PRIVACY_POLICY.md, OPEN_QUESTIONS.md, SCHEDULED_JOBS.md
- Not covered:
  - field-by-field client vs server drift for the ~25 client services
  - services/identity-api endpoint contracts and the TS client for it
  - /api/v1 Bullet Train jbuilder field exposure beyond users (A05 owns authz)
  - clients/universal sync (it is a pull of /finance plus statement upload; no bidirectional sync protocol found)
  - Rails request logging of SQL binds in production; Sentry/telemetry search beyond greps
  - DemoStudio seeds, OCR fixtures, other non-feedback ActiveStorage uses
  - all remaining client_api controllers' individual param validation (insights, tax, reports, credits)
  - no tests executed
- Confidence: medium

### A16-A20: A16 Backup / resilience, A20 Dev infra / CI

- Agent / snapshot: sonnet / `5c532227 (HEAD at read time b2f4a7e9)`
- Findings: 17 (defect 8, hypothesis 4, improvement 3, false_positive_checked 2); finding confidence high 7, medium 7, low 3
- Methods: static; no ops script executed (migration-owned areas read-only)
- Covered:
  - docs/campaigns/local-first-production/{STATE,BACKUP_RESTORE_VERIFY,FAILOVER_PROTOCOL(1-2b,6),MAC_AGENT(5-6),RUNTIME(backups),CUTOVER(gates),BRIEF,INVENTORY,NEW_MAC}.md
  - ops/local-production/backup/{backup,restore,bkcommon}.py
  - ops/local-production/lib/billie_prod/backupctl.py
  - ops/local-production/agent/billie_agent/{agent,lease,fence,watchdog,monitor,notify,config,util}.py and failback.py (header and structure)
  - ops/local-production/sync/neon_sync.py (applier)
  - ops/local-production/cutover/readiness.py (backups check)
  - ops/local-production/campaign/supervise.sh
  - ops/local-production/database/cluster.sh (settings)
  - ops/cloudflare/coordinator.mjs (constants, heartbeat), wrangler.toml
  - ops/backup-daily.sh (head), docs/infrastructure/BACKUP_AND_RECOVERY.md
  - ops/main-commit.sh
  - ops/dev-update.sh (lock, install, db guard, structure)
  - ops/agent-run.sh
  - ops/agent-census.py (head)
  - .githooks/*
  - .github/workflows/* (triggers, CI content)
  - mise.toml, .ruby-version, .nvmrc, Brewfile, Dockerfile, render.yaml
  - git worktree/branch/claims state (read-only)
- Not covered:
  - No ops script executed and no tests run (instruction). Unit tests of the agent/applier were not run.
  - coordinator.mjs transition logic beyond constants/heartbeat and worker.mjs routing read only through FAILOVER_PROTOCOL.md
  - failback.py steps 5-9 body, sync_sched.py slot monitoring body, jobs.py, control.py HMAC, services.d/job
  - privileged-setup.sh, run-service, sudoers contract (A-security workstream)
  - ops/release*.sh, release tooling, cloud-run deploy (migration/release campaign)
  - Live state of Cloudflare Worker, GCS bucket, launchd system daemons (off-limits); launchctl list only for the audit user
  - ops/dev-update.sh rest of build/service sections beyond skimming; ops/campaign-status.py
- Confidence: medium

### A17: A17 Tech debt

- Agent / snapshot: haiku / `b2f4a7e9a273d91bb8b69d635fbee850b84265ed`
- Findings: 9 (defect 5, improvement 1, false_positive_checked 3); finding confidence high 7, medium 2, low 0
- Methods: static (git grep marker scans)
- Covered:
  - git grep marker scan (TODO, FIXME, HACK, XXX, TEMP, TEMPORARY, workaround, deprecated) over app lib packages clients/universal/src clients/universal/src-tauri/src services config db/migrate ops test, excluding *.lock, node_modules, vendor, coverage, *.json, fixtures, corpus
  - context read for every candidate liability and every obsolete-compat marker: config/initializers/doorkeeper.rb, config/environments/production.rb, config/environments/test.rb, app/services/ai/access_policy.rb, packages/finance-core/src/categories.ts, test/system/action_models_test.rb, test/system/animations_test.rb, test/system/resolver_system_test.rb, test/application_system_test_case.rb, app/javascript/channels/index.js, config/database.yml, config/initializers/devise.rb
  - top-level artifact reference checks: agent-loop-lab.html, gitpod.Dockerfile, dev.Dockerfile, render.yaml, README.example.md, zapier/, billieforecast/, neon.ts, coverage/ (git ls-files, git log, git grep for references)
  - feature flag and env switch sweep: ENABLE/DISABLE/FEATURE/SKIP/BYPASS/ALLOW env reads, enabled? predicates, hard-coded boolean flags (app, lib, config, services/identity-api, packages/finance-core/src, packages/reporting/src, clients/universal/src, clients/universal/src-tauri/src)
  - hard-coded user ID and literal cutoff date sweep; commented-out guard sweep (Ruby, TS, Rust, JS) over app, lib, config, packages/finance-core/src, clients/universal/src, services/identity-api/identity_api
  - Gemfile.lock and config/routes.rb for Doorkeeper mounting; config/routes.rb oauth namespaces
- Not covered:
  - Production runtime state: whether BILLIE_AI_OPEN_ACCESS_UNTIL is set on the Production deployment, and whether any Sidekiq worker consumes jobs in Production. Not checkable: Production, Cloud Run and Secret Manager are off-limits to this audit.
  - Installed bullet_train-api gem routes (no gem source in the checkout), so whether Doorkeeper authorize endpoints are mounted at runtime was not verified.
  - No tests were executed (static reading only, per the brief).
  - ops/local-production, ops/cloudflare, ops/cloud-run, ops/release* markers were scanned by grep only and not read in depth; they are owned by the local-first Production campaign and any marker there is excluded from this inventory's liability classification.
  - Other campaign-owned paths (finance materialization, FIE V2, OCR, NLP V2) were grepped but their markers were not individually classified beyond the regex hits.
- Confidence: medium

### R3a: R3 Deep dive (R3a sync, R3b XSS/pages, R3c identity-api)

- Agent / snapshot: opus / `2e034ccd`
- Findings: 14 (defect 8, hypothesis 2, improvement 1, false_positive_checked 3); finding confidence high 7, medium 6, low 1
- Methods: static; trigger-level SQLite reproduction (executed); V3 later ran Vitest and Rails probes on E1-E5
- Covered:
  - clients/universal/src/services/webSync.ts (all)
  - clients/universal/src/services/store.ts applyWebData/detachWebCopies/hasContent/web sync settings
  - clients/universal/src/services/{cloudUpload,cloudData,cloudManage,cloudSettlements,cloudLoanAllocations,loanAllocationQueue,transfer,localSettlements}.ts
  - clients/universal/src/services/ledger.ts edit/refund/transfer paths (partial)
  - clients/universal/src/hooks/useFinance.tsx sync/ownership
  - clients/universal/src-tauri/src/transaction.rs; src-tauri/src listing (no Rust sync engine exists: sync lives in TS)
  - clients/universal/src-tauri/migrations 0002,0007(FKs),0008,0009,0017,0020,0021,0022,0027,0028
  - app/controllers/client_api/v1/{finance,settlements,loan_allocations}_controller.rb
  - app/services/finance/settlements/{recorder,reconciler,device_review}.rb
  - app/services/finance/receipt_reconciler.rb
  - app/services/finance/ledger.rb delete/restore/apply_common/touch
  - app/services/finance/tag_rule_applier.rb, billie_command/handlers/tag_apply.rb, finance/dimensions_controller.rb merge
- Not covered:
  - Finance::Amounts::Resolver/Facts internals (trusted for 'covered' semantics in R3a-09)
  - Finance::Financing::DeviceAllocations server side (only the client outbox was read)
  - Device mergeData (local-to-local/cloud-to-local transfer) lifecycle handling: not fully read; the cloud-to-local transfer drops lifecycle fields (readCloud), and whether statement rows can be pending/settled_into on the server was not established
  - End-to-end Vitest/Rails reproductions (only a trigger-level SQLite reproduction was run, for R3a-01)
  - Web reconciliation UI controller paths beyond DeviceReview
- Confidence: high for E1-E5 (verified), medium for the rest

### R3b: R3 Deep dive (R3a sync, R3b XSS/pages, R3c identity-api)

- Agent / snapshot: sonnet / `2e034ccd`
- Findings: 9 (defect 4, hypothesis 1, false_positive_checked 4); finding confidence high 4, medium 4, low 1
- Methods: static; XSS and CSV sweeps
- Covered:
  - XSS sinks grep across clients/universal/src, packages/*/src, public hand-written JS, app/views, app/javascript
  - CSV exporters (TS + Rails)
  - App.tsx Page union
  - silent catch inventory in clients/universal/src
  - Reports Library/Studio, Import, useTax
- Not covered:
  - Line-by-line read of every tax page, settings sections and ReportsStudio sub-builders; OCR/NLP paths (other campaigns); bundled public/*.js (generated)
- Confidence: medium

### R3c: R3 Deep dive (R3a sync, R3b XSS/pages, R3c identity-api)

- Agent / snapshot: sonnet / `b148a7c3`
- Findings: 13 (defect 3, hypothesis 3, improvement 4, false_positive_checked 3); finding confidence high 3, medium 9, low 1
- Methods: static; no tests executed
- Covered:
  - services/identity-api/identity_api/*.py (main, config, accounts, registration, google, assertions, ratelimit, db, standby, origin_guard, job_guard, maintenance, schema, validation, passwords, logs, tokens, database_target, errors)
  - services/identity-api/identity_api/migrations/0001-0007
  - services/identity-api/render.yaml, .env.example
  - tests layout, test names and conftest; compat_check.rb header
  - Rails counterparts: app/services/client_api/google_assertion.rb, sessions_controller#google, google_sign_in.rb verify_login_allowed!, config/initializers/devise.rb, user.rb callbacks
  - local-first RUNTIME.md identity lines (grep only)
- Not covered:
  - mailer.py, email_templates.py, google.py HTML page content, schema_version.py, regions.py (skimmed or not read: low risk)
  - No tests executed (resource rule); all findings are static unless marked
  - job_guard lease verification beyond the first 140 lines
  - ops/local-production/** and ops/cloud-run/** only referenced via grep
  - Rails-side sign-in/session revocation internals (SessionToken) not re-audited
- Confidence: medium

## Domain index

| Domain | Workstream(s) | Verified later by |
| --- | --- | --- |
| A01 Architecture | A01-A02 | - |
| A02 Code quality | A01-A02 | - |
| A03 Database integrity | A03-A15 | Director (A03-A15-01) |
| A04 Financial correctness | A04a, A04b, A04c | V1 (C1-C9, with A09-A10, A11) |
| A05 Security | A05 | V2 D5, D6 |
| A06 Frontend UX | A06-A18 | V2 D9 |
| A07 Performance | A07 | - |
| A08 BAIE / AI engine | A08 | V2 D3, D4, D12 |
| A09 OCR boundary | A09-A10 | V1 C7, C8; V2 D7 |
| A10 NLP boundary | A09-A10 | V1 C8 |
| A11 Testing and verification | A11 | V1 C9 |
| A12 Dependencies | A12 | V2 D10 |
| A13 i18n / l10n | A13 | - |
| A14 API contracts | A14-A19 | V2 D2 |
| A15 Jobs / concurrency / sync | A03-A15 | V3 (R3a) |
| A16 Backup / resilience | A16-A20 | Director (A16-01) |
| A17 Tech debt | A17 | V2 D11; Director |
| A18 Product journeys | A06-A18 | - |
| A19 Privacy / data governance | A14-A19 | V2 D1 (refuted) |
| A20 Dev infra / CI | A16-A20 | - |
| R3a sync/settlements | R3a | V3 E1-E5 |
| R3b XSS/pages | R3b | none |
| R3c identity-api | R3c | none |
