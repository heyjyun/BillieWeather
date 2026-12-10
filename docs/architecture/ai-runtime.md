# Unified AI Runtime, Connected AI Accounts and BillieWeather AI

Status as of 2026-11-29. This document covers the Phase 0 audit, what was built, how it was verified,
and what is still missing. Sections marked **Not verified** have not been exercised against a real
provider.

## 1. Phase 0 audit: the starting point

| Area | Before | Decision |
| --- | --- | --- |
| AI calls | Three services (`Finance::InsightChat`, `Finance::AiCategorizer`, `Finance::InsightGenerator`) each built their own HTTP request to the OpenAI Responses API. All of them used one server-wide key (`openai:` credentials or `OPENAI_*`). | Kept the services and their prompts, schemas, validation and privacy filtering. Only their transport now goes through `Ai::Gateway`. |
| Privacy | `Finance::ProviderPrivacy` blocks credential-like text and account-number-like text. Each service sends minimized data: aggregates, or cleaned merchant text with no digits. | Reused unchanged. The Gateway also runs it on every message as a last check. |
| Financial actions | `Finance::SmartCommand::Executor` does manifest-defined actions with preview, fingerprint, confirmation, idempotency, audit and undo, scoped by tenant. | Reused for manifest actions, every mutation preview and its eventual confirmation. Other read tools reuse tenant-scoped financial services. |
| Audit | `Finance::AuditEvent` logs changes to financial records. | Unchanged. AI executions are logged separately in `ai_usage_events`, which stores no prompts or answers. |
| Settings | `Finance::SettingsSections` (Web) and `clients/universal/src/settings/registry.tsx` (apps). | New sections were added to these registries. There is no new settings architecture. |
| Client AI | `clients/universal/src/services/aiCategorize.ts` calls the person's BillieWeather server only. The app holds no AI keys. | Unchanged. The server now routes the apps' Categorize with AI by the person's preferences. `GET /api/client/v1/ai` is ready for the apps' Settings (§8). |
| On-device NL commands | `packages/nl-action-engine` has an optional `IntentFallback` hook for an LLM. | Not wired yet (§8). |

## 2. Providers on public surfaces (revised 2026-11-30)

**Superseded by [ai-architecture-v2.md](ai-architecture-v2.md) §2–§4.** Web (Development and
Production), Mac Stable, Windows, iOS and Android use **BillieWeather AI only**: `Ai::Managed`, an
internal registry of BillieWeather's own OpenAI (Responses), Anthropic (Messages) and Gemini
(OpenAI-compatible endpoint) accounts. Nobody configures anything; AI Insight, Ask Billie, tax
preparation and Categorize with AI work with zero setup.

| Setting | Source (encrypted credentials first, then ENV) |
| --- | --- |
| Provider key and model | `openai: {api_key, model, reasoning_effort}` / `OPENAI_*`; `anthropic: {api_key, model}` / `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`; `gemini: {api_key, model}` / `GEMINI_API_KEY`, `GEMINI_MODEL` |
| Fallback order | `BILLIE_AI_PROVIDERS` (e.g. `openai,anthropic`) or credentials `ai_managed: {providers: [...]}`; default `openai` only (the previous behaviour) |
| Per-task order | `BILLIE_AI_PROVIDERS_<CHAT\|INSIGHTS\|CATEGORIZE\|AGENT>` or credentials `ai_managed: {routing: {chat: [...]}}`; the agent follows chat. ENV orders win over credential orders |
| Per-plan model and lead provider | `/supportadmin/ai` plan routing and allowed models: `gpt-x` (OpenAI) or `anthropic:claude-x`, `gemini:gemini-x` |

A listed provider without a key and model is skipped; an unlisted one is never tried. The next
provider is tried only when one is refused before sending or fails transiently before any output; an
agent conversation stays on the provider of its first round. Consent text names every processor that
may receive the request. Managed credentials never reach a client.

The website AI Connections (own API keys, subscription sign-ins, local models, OpenClaw, custom
endpoints, provider preferences and fallbacks) was removed on 2026-11-30: its URLs answer 404 and
`GET /api/client/v1/ai` returns no provider catalog or connections. `ai_connections` rows and the
routing columns of `ai_preferences` are kept, unread, for compatibility and the Python migration.
Developer AI exists only in the Mac Dev App's native layer. `Ai::ProviderCatalog` and
`Ai::Connection` below are legacy. §3–§5 and §7 describe the runtime as built on 2026-11-29; where they
mention own connections, local routes or person-chosen fallbacks, that path no longer exists.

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
| Usage meter / cost controller / audit log | `Ai::UsageMeter` writes one `ai_usage_events` row per target with its transport attempt count (reserved, ok, error or blocked) with route, provider, model, task, tokens, cost and duration. `Ai::Limits` enforces the person's monthly token and spend limits. Cost comes from `ai_model_prices`, which administrators set. |
| Entitlements and billing | `Ai::Plan` holds administrator-defined prices and allowances. `Ai::Subscription` tracks renewal and period status. `Ai::Entitlements` applies model, rate and period limits. The default `Ai::Billing::NoneProvider` disables checkout. In Rails test mode, `TestProvider` exercises subscription transitions, duplicate notifications and out-of-order delivery. |
| Financial tools / skills registry | `Ai::Tools` publishes the selected skill's allowed financial reads and checks the same permissions when dispatching. `Ai::FinancialReads` obtains figures from tenant-scoped ledger services. Write tools can produce previews when enabled. The user confirms them through the existing financial command executor. |
| Agent orchestrator | `Ai::Agent`: at most 4 rounds and 8 tool calls. Tool output is marked as untrusted data, and the model is told to state only numbers that come from tool results. |
| Admin configuration | `/supportadmin/ai` (`Admin::AiCatalogController`): plans, allowances, rate limits, allowed models, routing per task, model prices, manual plan grants. Changes apply on the next request. |

Existing services that now route through the Gateway: Ask Billie (`chat`), Billie Insights and tax
preparation (`insights`), Categorize with AI (`categorize`, Web and the apps' `POST /api/client/v1/finance/categorize`).
Web `POST /app/insights/agent` and native `POST /api/client/v1/ai/ask` share `Finance::AskBillie`. The native endpoint accepts a signed-in person's read-only question after consent to the selected route.

## 4. Routing guarantees

- With no preference row, everything uses BillieWeather AI on Free, which is the previous behaviour.
- A person who picks their own provider is **never** moved to BillieWeather AI or to any other
  provider unless they listed it as a fallback. The fallback form tells them that listing a provider
  allows data to go to it, and marks BillieWeather AI as "may use your plan allowance".
- Unavailable or policy-ineligible primary routes can be skipped in favor of explicitly listed targets. After transmission starts, only a transient failure before the first emitted delta allows a fallback. Agent rounds stay on the selected connection.
- Local-only, or turning cloud off, refuses BillieWeather AI and every cloud connection before
  anything is sent. These refusals are recorded as `blocked`.
- Consent text names the initially eligible provider. The fallback list authorizes any additional destinations in advance. Ask Billie returns the provider that answered.

## 5. Security and privacy

- **Tenant isolation**: every lookup goes through `user.ai_connections`. `Ai::Preference` validates
  that the referenced connections belong to the same person, and the router resolves them inside
  that person's scope, so even a forged row cannot reach another person's connection. Agent plans
  carry the executor's per-user tenant and are refused in another workspace (`scope_mismatch`).
- **Credentials**: encrypted at rest and never rendered or logged (`filter_parameters`), with
  per-user records and revocation. The deployment owns the encryption keys. Hosted credential storage requires `AI_CREDENTIALS_PRIMARY_KEY`,
  `AI_CREDENTIALS_DETERMINISTIC_KEY` and `AI_CREDENTIALS_KEY_DERIVATION_SALT`. The derived-key fallback is confined to Development and Test.
- **SSRF**: `Ai::EndpointGuard` accepts only public HTTPS endpoints. It refuses userinfo in the URL
  and cloud-metadata ranges, and pins the address it resolved (`Net::HTTP#ipaddr`) to block DNS
  rebinding. Loopback and private addresses are allowed only for local AI and OpenClaw, and only in
  Development or Test. HTTP requires loopback. Built-in cloud provider URLs are fixed.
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

Revised 2026-11-30 (see §2). Settings → Features & Sidebar → BillieWeather AI: status, plan, personal
monthly token and spending limits, the scheduled financial review, and AI Usage & Billing (usage,
plans, cancel and resume, recent AI activity). Privacy & Permissions: "Allow BillieWeather AI" and
"Limit Ask Billie to read-only tools", plus Agent Capabilities. Language: AI response language. There
is no AI Connections page, switch, sidebar entry, provider choice, key, endpoint or fallback setting.
All strings exist in all six languages.

## 7. Provider verification on November 29, 2026

| Connection | Adapter and test coverage | Real authentication, inference and usage | Tool execution and release status |
| --- | --- | --- | --- |
| BillieWeather AI | OpenAI Responses contract, mocked managed plan admission and metering | No authorized paid call | Mocked proposal and undo through the browser. Commercial activation pending. |
| OpenAI API key | Responses adapter, mocked authorization header, structured output and usage | Test key needed | Financial tools exercised with doubles. Live verification pending. |
| Anthropic API key | Messages adapter, mocked API key, forced structured tool and usage | Test key needed | Live tool and stream checks pending. |
| Google Gemini | OpenAI-compatible request with structured output tested | Test key needed | Model-specific capabilities pending. |
| DeepSeek | OpenAI-compatible JSON-object mode tested | Test key needed | Model-specific capabilities pending. |
| OpenRouter | Mocked discovery, authentication failures, streaming, tools and accounting | Test key needed | Live model availability and pricing pending. |
| Custom OpenAI-compatible | Bounded, pinned HTTPS transport and endpoint/key checks | Authorized endpoint and key needed | Discover and test the chosen model. |
| Ollama | Local OpenAI-compatible transport and cloud policy | Official Ollama 0.40.19 on loopback, `gemma3:270m`, synthetic user with local-only enabled and cloud inference disabled. Rails discovered the model, obtained text and recorded 16 input and 9 output tokens on a non-billable local route. | Local discovery, text and metering verified. Tool use and streaming require verification for the selected model. [Ollama local API](https://docs.ollama.com/api/openai-compatibility) |
| LM Studio | Shared local adapter and catalog | Vendor SHA-512-verified headless llmster 0.1.2-1, loopback server with local Hy-MT2-7B. Rails discovered the loaded model, obtained text and recorded 9 input and 3 output tokens under local-only policy, with cloud disabled. | Local discovery, text and metering verified. Model-specific tool and stream checks remain open. [LM Studio headless runtime](https://lmstudio.ai/docs/developer/core/headless) |
| llama.cpp | Real installed server and cached model over loopback | Rails gateway returned text with 9 input and 3 output tokens. Synthetic user, local-only, cloud disabled. | Direct local inference verified. The catalog disables agent tools for this adapter. |
| Other local endpoint | Private-address validation and shared local transport | No separate implementation exercised | Endpoint and model-specific validation pending. |
| OpenClaw | Experimental private gateway adapter. The selected model ID identifies an agent. | Fresh loopback gateway accepted its ephemeral token, rejected unauthenticated discovery, discovered the workspace skill and produced text through local llama.cpp. One run reported 2,273 input and 15 output tokens. The Rails adapter then completed discovery and inference using 2,275 input and 16 output tokens (own route, non-billable). | The installed translation model returned HTTP 502 on a required function call. A separate isolated Qwen3-0.6B run discovered the exported `billie-import` skill, emitted a function-pinned `billie_inbox` call, and Rails executed it for a synthetic person with one pending draft and zero receipts. The gateway accepted the resulting tool message with its call ID and returned the correct pending total of 1, reporting 2,507 input and 9 output tokens. Free tool selection on this model did not reliably invoke the function. The agent withheld the unsupported answer. With first-round function pinning, the full Ask Billie agent request returned a provider-unavailable error with this 0.6B model; the same complete Rails agent flow passed with an isolated Qwen3-1.7B server. It called `billie_inbox` exactly once, reported the correct 1 draft and 0 receipts, created no proposals and logged two non-billable requests (2,616/18 and 2,686/28 input/output tokens). A continuation that removed all tools was rejected by the gateway’s strict allowlist. Gateway configuration controls its own tools and storage. Hosting its operator credential for unrelated tenants remains outside the supported deployment. |
| ChatGPT, Codex and Claude personal subscriptions | Unavailable in the product | No user plan, access token or CLI session consumed | Hosted approval, eligible account and a supported integration are prerequisites. |

The authenticated native API also passed a complete local OpenClaw run. A synthetic user signed in, read the selected route and consented to a financial question. The endpoint returned HTTP 200 with one pending statement draft and zero receipts. Its two requests accounted for 7,905 tokens on the user's own route. The same acceptance at `53cc023`, after FX expanded the tool definitions, returned the same counts and reported 8,724 tokens across two requests.

OpenAI documents dynamic registration for eligible local/open-source apps and a separate interest process for paid or remotely hosted apps. Its existing app-server authentication exception is scoped to local/open-source integrations. Anthropic directs third-party apps to its API or supported cloud providers. The token for OpenClaw's chat endpoint grants operator privileges. [OpenAI plan usage](https://developers.openai.com/siwc/token-sharing-open-source) · [Codex app-server authentication](https://learn.chatgpt.com/docs/app-server) · [Anthropic integration terms](https://code.claude.com/docs/en/legal-and-compliance) · [OpenClaw HTTP gateway](https://docs.openclaw.ai/gateway/openai-http-api)

## 8. Implementation and remaining acceptance

- **Web Ask Billie** uses the agent route for tool-capable providers. It renders the provider, progress, deterministic monthly rows when the summary tool runs, usage when reported, matching-record links, before/after previews and confirm, dismiss and undo controls. Lower-capability providers can use aggregate chat. The browser does not receive token-by-token streaming. A read-only preference is checked at discovery, preview and execution. If the model skips every financial tool or only obtains errors, the agent returns a localized request for more detail instead of publishing its unsupported answer.
- **Skills** restrict both published definitions and dispatch. Purpose labels live in the capability registry. Typed inputs, risk and confirmation derive from the financial action manifest and `Ai::FinancialReads`. The app validates the tenant, arguments and preview again at execution. An explicitly selected skill with exactly one parameterless read pins that function on the first provider request. All later rounds let the model answer or request another allowed tool. `bin/rails 'billie:ai:skill[billie-forecast]'` prints an OpenClaw-compatible SKILL.md for the selected capability. Supply those functions through a scoped client request. The exported document grants no access. The tax skill returns only the profile jurisdiction, taxpayer type and count of included ledger records flagged for the selected dates. It retrieves no tax-law sources and cannot establish tax treatment.
- **Financial Inbox and memory** reuse Add & Sync, expiring statement drafts, receipt reconciliation and the user's merchant rules. A user can resume a review, edit the category of a remembered rule, or remove it. Confirmed category edits and locks take precedence over agent classification. The Web and native importers retain their own supported file formats and review contracts. Live mailbox ingestion and arbitrary document connectors are pending.
- **Financial reviews** support an opt-in local calendar day, Monday-based week, or month. The last completed period is materialized under a user lock and rendered in Insights. Opening Insights catches up missed runs. `bin/rails finance:scheduled_reviews` refreshes opted-in users in batches. No external scheduler, notifications or paid model is activated. Existing recurring-entry automation retains its own scope and revocation.
- **Usage and billing** reserve the request budget including bounded retries under a per-user lock. Unknown cloud pricing blocks a spend-capped call. Hosted managed inference requires configured pricing and a plan cost cap. Estimates, token counts and quota debits have distinct semantics. The test provider simulates ordered events. Live checkout, signed webhooks and actual charges need an authorized provider.
- **Desktop** exposes Connected AI Accounts in the existing Settings registry and opens the configured website. The integrated status reader makes one authenticated read-only request to the configured BillieWeather server. It rejects redirects, validates response fields and cancels stale sessions. The privacy inventory, signed-in workflow and six status tests cover this boundary. The native Assistant can answer questions about the signed-in person’s website ledger using `POST /api/client/v1/ai/ask`. Opening the conversation discovers the available provider. Sending requires explicit consent to that provider, and a change of connection requires fresh consent. The device sends only the typed conversation and routing identifier. The server pins the connection for every round, uses read-only financial tools and returns the answer, provider, sources, monthly rows and reported usage. Local records stay in the device database. The command bar handles local changes and undo; the Web conversation at `#ask-billie` handles website proposals and confirmation. Direct native-device model execution still requires a local runtime bridge.
- **Release** requires review of the exact deployment tree, an authenticated Development run for each cloud model advertised for release, encryption keys, model prices, operating limits, a tested Production restore and migration rehearsal, verified Identity/email, and an owner-approved Stable build. The latest deployment evidence is recorded separately. [Release handoff](../handoff/ai-runtime-codex-handoff.md) · [Progress and test results](../progress/ai-runtime-progress.md)

## 9. Time budgets (2026-12-10, Fable deep architecture WS09)

Each provider call has its own timeout (`Ai::Request#timeout`, 20 to 60 s). That alone does not bound an operation
made of several calls: an agent conversation ran up to 4 rounds of 45 s each, with a retry and a fallback target per
round, and a command interpretation ran two calls of 60 s. Either could outlive the request that started it.

`Ai::Deadline` (`app/services/ai/deadline.rb`) is one wall-clock budget for a whole operation:

| Operation | Budget | Where |
| --- | --- | --- |
| Agent conversation turn (Ask Billie, contextual assistants) | 90 s (`Ai::Agent::WALL_CLOCK_BUDGET`) | `Ai::Agent#run` |
| Billie Command System 2 interpretation, repair included | 75 s (`Interpreter::WALL_CLOCK_BUDGET`) | `BillieCommand::SystemTwo::Interpreter#interpret` |
| Any other caller | none unless it opens one with `Ai::Deadline.with(seconds) { ... }` | |

Rules:

- The budget uses the monotonic clock and lives in `Ai::Current.deadline`, which Rails resets after every request
  and job. `Ai::Deadline.with` restores the previous value when its block ends. A nested budget can shorten the
  outer one and never extends it.
- `Ai::Gateway.complete` cuts each attempt's timeout to what is left (`Ai::Deadline.clamp`). With under 2 s left
  it sends nothing: the attempt is recorded as a `blocked` usage event with code `timeout` and costs nothing.
  `Ai::Adapters::Base` applies the same check before a retry, so a retry never starts after the budget is spent.
  A timeout seen once the budget is spent (`Ai::Deadline.spent?`) is the operation's own doing: it does not open the
  provider circuit, which would refuse every other person's calls to that target for 15 s.
- `Ai::Agent` checks the budget before each tool call. With under 30 s left (`FINAL_ROUND_RESERVE`) and at least one
  tool result in hand, it skips further tool rounds and asks for the answer from the results it has.
- The budget is cooperative. Nothing is interrupted in the middle of a statement, so a database transaction is never
  killed half-way. A provider call that has started ends at its own (clamped) timeout.

Puma has no request timeout, and none is added. A thread-killing timeout (`Timeout.timeout`, rack-timeout's default
mode) can interrupt a request between two statements of a ledger transaction or while it holds a row lock, and
rack-timeout is not in the bundle. Requests are bounded by: the budgets above for AI work, the per-call provider
timeouts, and the timeouts of the layers in front of Puma (Cloud Run request timeout, the Cloudflare Worker).
The 90 s agent budget is below the 100 s an edge proxy waits for the first response byte.

Not covered here: the Chronos forecast call (120 s) belongs to the forecast pipeline (WS11); it can adopt
`Ai::Deadline.with` unchanged.

Metering under failure: when an attempt raises anything other than `Ai::Error` after its usage event was reserved,
the gateway closes the event as `error` (code `failed`) with the conservative estimate before re-raising. A usage
event therefore never stays `reserved` because of an exception; only a killed process leaves one, and the next
reservation for that person closes it as `timeout`.
