# Unified AI Runtime, Connected AI Accounts and BillieWeather AI

Status as of 2026-11-29. This document covers the Phase 0 audit, what was built, how it was verified,
and what is still missing. Sections marked **Not verified** have not been exercised against a real
provider.

## 1. Phase 0 audit: the starting point

| Area | Before | Decision |
| --- | --- | --- |
| AI calls | Three services (`Finance::InsightChat`, `Finance::AiCategorizer`, `Finance::InsightGenerator`) each built their own HTTP request to the OpenAI Responses API. All of them used one server-wide key (`openai:` credentials or `OPENAI_*`). | Kept the services and their prompts, schemas, validation and privacy filtering. Only their transport now goes through `Ai::Gateway`. |
| Privacy | `Finance::ProviderPrivacy` blocks credential-like text and account-number-like text. Each service sends minimized data: aggregates, or cleaned merchant text with no digits. | Reused unchanged. The Gateway also runs it on every message as a last check. |
| Financial actions | `Finance::SmartCommand::Executor` does manifest-defined actions with preview, fingerprint, confirmation, idempotency, audit and undo, scoped by tenant. | Reused as the only path agents use to read or change data (`Ai::Tools`). |
| Audit | `Finance::AuditEvent` logs changes to financial records. | Unchanged. AI executions are logged separately in `ai_usage_events`, which stores no prompts or answers. |
| Settings | `Finance::SettingsSections` (Web) and `clients/universal/src/settings/registry.tsx` (apps). | New sections were added to these registries. There is no new settings architecture. |
| Client AI | `clients/universal/src/services/aiCategorize.ts` calls the person's BillieWeather server only. The app holds no AI keys. | Unchanged. The server now routes the apps' Categorize with AI by the person's preferences. `GET /api/client/v1/ai` is ready for the apps' Settings (§8). |
| On-device NL commands | `packages/nl-action-engine` has an optional `IntentFallback` hook for an LLM. | Not wired yet (§8). |

## 2. Provider authorization, checked against official sources on 2026-11-29

| Connection | Status in BillieWeather | Basis |
| --- | --- | --- |
| BillieWeather AI | Available when the server has its OpenAI key | The existing managed path |
| ChatGPT subscription | **Unavailable** | OpenAI's "Sign in with ChatGPT" lets an app bill a person's ChatGPT plan, but remotely hosted or paid apps must join a waitlist first (developers.openai.com/siwc, help.openai.com article 20001542). BillieWeather is not approved. BillieWeather never asks for a ChatGPT password. |
| Claude subscription / Claude Code login | **Unavailable** | Claude Code legal and compliance page: third parties may not offer Claude.ai login or route requests through Free, Pro, Max or Ultra plan credentials, and may not store such tokens (code.claude.com/docs/en/legal-and-compliance). The page points to the Anthropic API key instead. |
| Codex | **Unavailable** | Codex app-server for third-party apps takes tokens from Sign in with ChatGPT (same waitlist). No official text allows reusing a person's local Codex CLI login. |
| OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, custom OpenAI-compatible | Available, using the person's own API key | Official APIs. Gemini uses its OpenAI-compatibility endpoint `…/v1beta/openai`. |
| Ollama, LM Studio, llama.cpp, other local servers | Available **only when the BillieWeather server runs on the person's own computer** | They are reached over loopback or a private network (§5). |
| OpenClaw Gateway | **Experimental**, private network only | The Gateway token is an owner credential, and the docs say not to expose it publicly. BillieWeather uses its `/v1/chat/completions` endpoint, which must be turned on in the gateway (`gateway.http.endpoints.chatCompletions.enabled`). The WebSocket protocol and `/tools/invoke` are not used. |

Re-check these terms before any change of status. `Ai::ProviderCatalog` is the single place where the
statuses are set.

## 3. Components (Rails, `app/services/ai`, `app/models/ai`)

| Component | Implementation |
| --- | --- |
| Runtime registry / capability registry | `Ai::ProviderCatalog`: family, availability, adapter, default endpoint, structured-output mode, tools and streaming per provider. Per-connection discovery (model list) is stored in `ai_connections.capabilities`. |
| Provider adapter interface | `Ai::Adapters::Base` provides timeouts, one bounded retry (connection failure or 502/503/504, never after output has started), cancellation (`cancel.cancelled?`, checked between streamed chunks), SSE streaming and explicit error mapping. The concrete adapters are `OpenaiResponses`, `AnthropicMessages` (structured output through a forced tool) and `OpenaiChat` (json_schema or json_object, depending on the provider). |
| Unified contract | `Ai::Request` / `Ai::Response`: messages, structured schema, tools, tool calls, token usage, status. Errors are `Ai::Error` with a stable `code`. |
| Credential manager | `Ai::Connection`: per user, secret encrypted with Active Record encryption (`config/initializers/ai_credentials.rb`). The secret is write-only in the UI and never appears in JSON. Revoking deletes it. |
| AI Gateway | `Ai::Gateway.complete`: the only entry point. It applies the privacy check, routing, policy, adapter call and metering. |
| Model router | `Ai::Router`: uses the task override, then the default, then only the fallbacks the person listed. With automatic selection, local models among the approved targets go first. BillieWeather AI's model comes from the plan's routing table. |
| Permission engine | `Ai::Policy`: ownership, revocation, data-sharing consent for cloud providers, local-only, cloud permission, BillieWeather AI permission, personal limits, plan entitlements. |
| Usage meter / cost controller / audit log | `Ai::UsageMeter` writes one `ai_usage_events` row per attempt (ok, error or blocked) with route, provider, model, task, tokens, cost and duration. `Ai::Limits` enforces the person's monthly token and spend limits. Cost comes from `ai_model_prices`, which administrators set. |
| Entitlements and billing | `Ai::Plan` (Free, AI Plus, AI Pro; prices and allowances are administrator data, nil means not set), `Ai::Subscription` (active, trialing, past_due, canceled, expired; cancel at period end; resume), `Ai::Entitlements` (period allowances, requests per minute, allowed models), and `Ai::Billing` (provider abstraction; only `NoneProvider` exists, and it can never charge). |
| Financial tools / skills registry | `Ai::Tools` exposes the command manifest's read actions and a deterministic financial summary. Write actions only return previews. |
| Agent orchestrator | `Ai::Agent`: at most 4 rounds and 8 tool calls. Tool output is marked as untrusted data, and the model is told to state only numbers that come from tool results. |
| Admin configuration | `/supportadmin/ai` (`Admin::AiCatalogController`): plans, allowances, rate limits, allowed models, routing per task, model prices, manual plan grants. Changes apply on the next request. |

Existing services that now route through the Gateway: Ask Billie (`chat`), Billie Insights and tax
preparation (`insights`), Categorize with AI (`categorize`, Web and the apps' `POST /api/client/v1/finance/categorize`).
New: `POST /app/insights/agent` (`agent`).

## 4. Routing guarantees

- With no preference row, everything uses BillieWeather AI on Free, which is the previous behaviour.
- A person who picks their own provider is **never** moved to BillieWeather AI or to any other
  provider unless they listed it as a fallback. The fallback form tells them that listing a provider
  allows data to go to it, and marks BillieWeather AI as "may use your plan allowance".
- Fallbacks are tried only after transient failures: unavailable, timeout, rate limited, quota.
- Local-only, or turning cloud off, refuses BillieWeather AI and every cloud connection before
  anything is sent. These refusals are recorded as `blocked`.
- Consent text on the Insights, tax and Categories pages names the provider that will actually
  receive the data (`Ai::Router.service_name`).

## 5. Security and privacy

- **Tenant isolation**: every lookup goes through `user.ai_connections`. `Ai::Preference` validates
  that the referenced connections belong to the same person, and the router resolves them inside
  that person's scope, so even a forged row cannot reach another person's connection. Agent plans
  carry the executor's per-user tenant and are refused in another workspace (`scope_mismatch`).
- **Credentials**: encrypted at rest and never rendered or logged (`filter_parameters`), with
  per-user keys and revocation. Production should set `AI_CREDENTIALS_PRIMARY_KEY`,
  `AI_CREDENTIALS_DETERMINISTIC_KEY` and `AI_CREDENTIALS_KEY_DERIVATION_SALT`. Without them the keys
  are derived from `secret_key_base`, and rotating that makes stored AI keys unreadable (they are
  then treated as missing).
- **SSRF**: `Ai::EndpointGuard` accepts only public HTTPS endpoints. It refuses userinfo in the URL
  and cloud-metadata ranges, and pins the address it resolved (`Net::HTTP#ipaddr`) to block DNS
  rebinding. Loopback and private addresses are allowed only for local AI and OpenClaw, and only in
  development or test, or with `BILLIE_AI_ALLOW_PRIVATE_ENDPOINTS=1`.
- **Data minimization and prompt injection**: unchanged per-task payloads, plus a Gateway-wide
  check with `ProviderPrivacy`. Document and merchant text is passed as untrusted data, and tool
  results are labelled untrusted.
- **Agents cannot write**: write tools return previews only. Execution requires the person's
  explicit confirmation through `commands#execute`, which recomputes the preview under locks and
  refuses stale ones, keeps the audit trail and Undo, and never overwrites a category the person
  chose.
- **No paid inference without authorization**: no billing provider can charge. Paid plans are
  inactive until an administrator configures them. Plan allowances apply only to BillieWeather AI.
- **No database credentials** are ever reachable by an agent. Agents see only tool results.

## 6. Settings (Web)

Settings → Connected AI Accounts (BillieWeather AI first, then every provider with an honest
status, connect, test, revoke and remove), AI Provider Preferences, AI Usage & Billing (monthly
usage, plan allowance, plans, cancel and resume, recent AI activity), AI Permissions & Privacy, and
Agent Capabilities. Each capability says whether agents can use it as a tool or it is app-only. The
sections link to the existing Automation section. All strings exist in all six languages.

## 7. Verification (2026-11-29)

| Check | Result |
| --- | --- |
| `test/services/ai/runtime_test.rb` (adapters, streaming, cancellation, retries, error mapping, routing, no silent switch, fallbacks, local-only, consent, isolation, encryption, SSRF, catalog statuses, cost, limits, entitlements, routing tables, billing, tools, agent, prompt-injection fixture) | 25 tests pass. Any network access a test did not stub fails. |
| `test/controllers/ai_settings_controller_test.rb` (Settings page, connect and verify, refused providers, cross-user access, preferences and privacy, subscribe without charge, client API without secrets, admin access and configuration, agent proposal → confirmed execution) | 9 tests pass |
| Existing AI suites (Insights, Ask Billie, Categorize, localized workflow) | Pass. The tests that check payloads show the OpenAI request body is unchanged. |
| Full Rails suite (the tree committed as `9ec5bfc`) | 1012 tests, 35435 assertions, 0 failures, 0 errors, 2 skips that predate this work |
| Development deployment | Migration applied to Neon `development`. The first automatic update failed at the Web health check; see [the handoff](../handoff/ai-runtime-codex-handoff.md) §8 |

**Not verified** (no real credentials or servers were used, and every provider was simulated):
real calls to OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Ollama, LM Studio, llama.cpp and
OpenClaw; real streaming from those providers; and the Development deployment. None of these
integrations may be called complete until someone connects a real account in Development and
tests it there.

## 8. Not built yet / remaining production requirements

1. **Apps**: `GET /api/client/v1/ai` exists and is tested, but the apps' Settings section that shows it
   is **not landed**. A ready read-only section (with Vitest coverage) is waiting for
   `clients/universal/test/privacy.test.ts`, which belongs to another session, to list
   `src/services/aiStatus.ts` as a reviewed network file. Until it lands, AI is managed and shown on
   the website only.
   On-device local AI (the app calling Ollama directly, so local-only works with a hosted server)
   and the `IntentFallback` hook of `nl-action-engine` are not implemented.
2. **Web chat UI** for agent proposals: `POST /app/insights/agent` returns proposals, but the Ask
   Billie panel still uses the plain chat and does not yet show the Confirm buttons. Streaming is
   implemented in the adapters but not exposed over HTTP to browsers.
3. **Agent tools** cover financial queries, classification, the summary and reporting. Statement
   import, receipts, reconciliation, deduplication, forecasting, budgets, recurring analysis, memory
   and settings remain app-only features until each one has a previewable and undoable service
   interface for agents.
4. **Billing**: choose and integrate a billing provider (checkout, webhooks, renewals) only after the
   owner authorizes production billing. Set real prices and allowances in `/supportadmin/ai`.
5. **Production**: set the `AI_CREDENTIALS_*` keys before anyone stores a credential. Production
   deployment needs owner approval.
6. **ChatGPT, Claude and Codex subscriptions**: stay unavailable unless OpenAI approves BillieWeather
   for Sign in with ChatGPT (apply through the waitlist) or Anthropic's terms change.
7. **Limits** are checked before each request, so the request that crosses a limit still completes.

## 9. Implementation checkpoints

The [AI runtime progress record](../progress/ai-runtime-progress.md) tracks the current code,
environment evidence and outstanding acceptance criteria from the Codex intake onward.
