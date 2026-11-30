# AI Architecture V2: provider registry, AI Connections and native ChatGPT

Status: in progress (started 2026-11-30). This document is the contract the parallel workstreams code
against. It supersedes the provider grouping in [ai-runtime.md](ai-runtime.md) §2 and §6. That
document's routing, policy, metering and privacy guarantees for the Rails runtime remain in force.

## 1. Audit summary (2026-11-30)

- Rails owns every AI request today (`Ai::Gateway`, `Ai::Router`, `Ai::ProviderCatalog`, adapters in
  `app/services/ai/adapters`). The apps hold no AI credentials, and their AI Connections page only
  lists what the server reports.
- `Ai::ProviderCatalog` hard-codes `chatgpt`, `claude` and `codex` as `unavailable` on every platform.
  That label reflects the hosted Web, not the Mac Dev app.
- The native Assistant (`AskBilliePanel`) can only ask the website ledger through
  `POST /api/client/v1/ai/ask`.
- Local models (Ollama, LM Studio, llama.cpp) and OpenClaw were verified through Rails when Rails ran on
  the same computer (ai-runtime.md §7).

## 2. Taxonomy (all platforms)

| Section | Providers | Kind |
| --- | --- | --- |
| Built-in AI (above the sections) | BillieWeather AI | `builtin` |
| A. AI Accounts | ChatGPT (Sign in with ChatGPT), Claude.ai (explanation only) | `account` |
| B. Local Agents | Claude Code, Codex | `local_cli` |
| C. Local Models | Ollama, Apple MLX, LM Studio | `local_model` |
| D. Cloud APIs | OpenAI API, Anthropic API, Google Gemini API, Custom API Endpoint | `cloud_api` |
| E. Advanced Connections | OpenClaw and other optional gateways | `gateway` |

DeepSeek, OpenRouter, llama.cpp and "Other local server" stay supported. They appear under Custom API
Endpoint and Local Models (or Advanced) instead of as top-level entries.

Availability is computed per surface at runtime and is never a global constant:

| Surface | Account (ChatGPT) | Local CLI / Local models | Cloud APIs | Gateways |
| --- | --- | --- | --- | --- |
| Mac Dev app (`com.billieweather.client.dev`) | device-side OAuth, Keychain, direct Responses API | detected and run on this Mac | server (Rails) | server, private network |
| Mac Stable app | `unavailable_here` until separately approved | same detection as Dev | server | server |
| Hosted Web | `provider_approval_required` (hosted or paid apps need OpenAI approval) | `unavailable_here` without an authorized local bridge, except when Rails itself runs on the person's computer (Development) | server | server, private network only |
| iOS, Android, Windows, Linux | `unavailable_here` | `unavailable_here` (Windows and Linux: detection may be added later) | server | server |

## 3. Shared contracts

- TypeScript: [clients/universal/src/services/ai/contract.ts](../../clients/universal/src/services/ai/contract.ts).
  It defines `AiProvider`, connection states, error codes, the native command and event names, and the
  device route preference.
- Native commands: `chatgpt_*` in `src-tauri/src/chatgpt/`, and `local_ai_*` in `src-tauri/src/local_ai.rs`.
  Both are registered in `src-tauri/src/lib.rs`.
- Rails: `Ai::ProviderCatalog` gains the `section` and the per-surface availability. `GET /api/client/v1/ai`
  returns both, so every surface renders the same taxonomy.

## 4. Invariants

1. ChatGPT OAuth credentials exist only in the Mac app's native layer and the macOS Keychain service
   `<bundle identifier>.chatgpt`. They are never sent to the WebView, Rails, Neon, analytics, logs or
   other processes.
2. A provider is `connected` only after a real inference test succeeds. Receiving a token is not enough.
3. Routing never falls back silently. A device route is used only after the person selected it, it
   passed its test, and they consented to its data destination.
4. Financial figures are computed deterministically on the device or server. The model gets a minimized,
   redacted summary and interprets it. It has no shell, database or filesystem access and cannot write.
5. Stable and Production are not changed by this work.

## 5. Workstream ownership (2026-11-30)

| Agent | Owns |
| --- | --- |
| 1 Architecture | `packages/shared-types/**` AI parts, `app/services/ai/provider_catalog.rb`, `app/controllers/client_api/v1/ai_controller.rb`, `app/services/ai/settings_view.rb`, `clients/universal/src/services/ai/{registry,router,context,serverProvider}.ts`, `clients/universal/src/services/aiStatus.ts`, related tests |
| 2 ChatGPT OAuth | `src-tauri/src/chatgpt/**`, `src-tauri/src/lib.rs`, `src-tauri/Cargo.{toml,lock}`, `clients/universal/src/services/ai/chatgpt.ts`, its tests, `docs/architecture/chatgpt-oauth.md` |
| 3 UI | `clients/universal/src/pages/AiConnections.tsx`, `src/settings/aiSection.tsx`, `src/components/ai/**`, `src/components/AskBilliePanel.tsx`, `src/i18n/**` AI keys, `app/views/finance/ai_settings/**`, `config/locales/billie_ai.*.yml` |
| 4 CLI and local | `src-tauri/src/local_ai.rs`, `clients/universal/src/services/ai/local.ts`, its tests |
| 5 Review | read-only review; findings are fixed by the owning agent |
