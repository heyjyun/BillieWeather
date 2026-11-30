# AI Architecture V2: provider registry, AI Connections and native ChatGPT

Status (2026-11-30): implemented and reviewed. Automated tests pass (mocked providers). Live ChatGPT authorization and inference wait for the owner's own sign-in in Mac Dev App. Product direction was revised the same day; see §2. ChatGPT details: [chatgpt-oauth.md](chatgpt-oauth.md).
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

## 2. Product decision (owner, 2026-11-30, final)

AI Connections is a **developer-only feature of BillieWeather Mac Dev App** (`com.billieweather.client.dev`).
It is not part of the public product. Web (Development and Production), Mac Stable, Windows, iOS,
iPadOS, Android and every other public build contain no AI Connections navigation, settings, toggle,
provider configuration, API key management, subscription OAuth, local CLI agents, local models,
gateways or custom endpoints. These are not shown as disabled or coming soon either. They are not
in those builds at all.

Public surfaces use **BillieWeather-managed AI** only: an internal, server-side provider registry
(OpenAI, Anthropic and Gemini APIs) with internally managed routing, credentials, limits, cost control
and fallback. AI Insight works without configuring anything. Managed credentials never reach a client.

ChatGPT OAuth is an optional personal experiment. It must not block releases.

## 3. Two separate stacks

| | Production AI (all public surfaces) | Developer AI (Mac Dev App only) |
| --- | --- | --- |
| Where it runs | Rails `Ai::Gateway` (managed providers only) | The Dev app's native layer (Rust) |
| Credentials | Server credentials/ENV, never sent to clients | macOS Keychain service `<bundle id>.developer-ai.*`, never sent to the WebView, Rails, Neon or logs |
| Providers | `Ai::Managed`: OpenAI, Anthropic, Gemini (credentials/ENV configured, §3.1) | ChatGPT OAuth; Claude Code and Codex CLIs; Ollama, MLX, LM Studio; OpenAI, Anthropic, Gemini and custom endpoints with the developer's own keys; OpenClaw |
| Settings | none user-facing (admin `/supportadmin/ai` only) | device-local switch `billie.devAiConnections.v1`, never synced |
| Financial context | server tools over the tenant's ledger (existing) | deterministic, minimized summary computed on the device, sent only after consent to the named destination |

### 3.1 Managed provider configuration (`Ai::Managed`)

The encrypted credentials are read first, then ENV.

| Setting | Source |
| --- | --- |
| OpenAI | `openai: {api_key, model, reasoning_effort}` or `OPENAI_*` |
| Anthropic | `anthropic: {api_key, model}` or `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |
| Gemini (OpenAI-compatible endpoint) | `gemini: {api_key, model}` or `GEMINI_API_KEY`, `GEMINI_MODEL` |
| Order | `BILLIE_AI_PROVIDERS="openai,anthropic"` or `ai_managed: {providers: [...]}`. The default is OpenAI only. |
| Per-task order | `BILLIE_AI_PROVIDERS_<CHAT/INSIGHTS/CATEGORIZE/AGENT>` or `ai_managed: {routing: {chat: [...]}}` |
| Admin plan routing | `gpt-x`, `anthropic:claude-x` or `gemini:gemini-x` (`/supportadmin/ai`) |

A listed provider with no key and model is skipped. A provider that is not listed is never tried. The
next provider is tried only when the current one is refused before sending, or fails transiently before
any output. Consent text names every provider that could receive the request.

`GET /api/client/v1/ai` returns `conversation`, `managed`, `preferences` and `usage`. Older app builds
still expect `providers` and `connections`, so these are sent as empty arrays.

User-owned `ai_connections` rows and AI preference columns stay in the database for compatibility
(and for the Python migration), but no request path reads them. The server refuses the old
connection-management routes.

## 4. Enforcement layers (developer AI cannot leak into public builds)

1. **Build target**: `scripts/tauri.mjs` sets `VITE_BILLIE_DEVELOPER_AI=1` and Cargo feature
   `developer-ai` only for `BILLIE_VARIANT=dev`. Without the feature, the native commands compile to
   refusals. Without the Vite flag, the UI modules are never imported (dynamic import behind
   `DEVELOPER_AI`), so public bundles omit them.
2. **Runtime**: native commands also refuse unless the running bundle identifier is the Dev identifier
   (`variant.rs`).
3. **Server**: Rails has no developer connection routes. The router uses managed providers only.
   `GET /api/client/v1/ai` returns no provider or connection list.
4. **Tests** assert each layer, and that the Stable and Web bundles contain no AI Connections strings.

## 5. Developer taxonomy (Mac Dev App)

| Section | Providers |
| --- | --- |
| Built-in | BillieWeather AI (managed, through the Development server) |
| A. AI Accounts | ChatGPT (Sign in with ChatGPT), Claude.ai (explanation only: no third-party subscription reuse) |
| B. Local Agents | Claude Code, Codex (detected on this Mac, honest capability checks) |
| C. Local Models | Ollama, Apple MLX, LM Studio |
| D. Cloud APIs | OpenAI API, Anthropic API, Google Gemini API, Custom API Endpoint (developer's own keys, in the Keychain) |
| E. Advanced Connections | OpenClaw and other optional gateways (never a default route) |

## 6. Shared contracts

- TypeScript: [clients/universal/src/services/ai/contract.ts](../../clients/universal/src/services/ai/contract.ts).
  It defines `DEVELOPER_AI`, `AiProvider`, states, error codes, and the native `chatgpt_*`,
  `local_ai_*` and `cloud_api_*` commands and events.
- Native: `src-tauri/src/chatgpt/`, `src-tauri/src/local_ai.rs` and `src-tauri/src/cloud_api.rs`,
  registered in `src-tauri/src/lib.rs`.

## 7. Invariants

1. ChatGPT OAuth credentials and developer API keys exist only in the Dev app's native layer and Keychain.
2. A provider is `connected` only after a real inference test succeeds.
3. No silent fallback. A device route is used only after the developer selected it, it passed its
   test, and they consented to its data destination. If it fails, the app reports the error and does
   not switch to another provider.
4. Financial figures are computed deterministically. The model interprets a minimized, redacted
   summary. It has no shell, database or filesystem access, and it cannot write.
5. Stable and Production are not changed by this work.

## 8. Workstream ownership (2026-11-30)

| Agent | Owns |
| --- | --- |
| 1 Server and public surfaces | Rails `app/services/ai/**`, `app/models/ai/**`, `app/controllers/finance/ai_settings_controller.rb`, `app/controllers/client_api/v1/ai_controller.rb`, `app/controllers/concerns/settings_paths.rb`, `app/views/finance/ai_settings/**`, `app/views/finance/settings/sections/_official_ai.html.erb`, `_optional_features.html.erb`, `app/views/finance/shared/_module_nav.html.erb`, `app/models/finance/settings_registry.rb`, `config/routes.rb` (AI lines), `config/locales/billie_ai.*.yml`, `packages/shared-types/**`, `clients/universal/src/services/aiStatus.ts`, `clients/universal/src/hooks/useAiFeature.tsx`, Rails tests under `test/**/ai*` |
| 2 ChatGPT OAuth and build gating | `src-tauri/src/chatgpt/**`, `src-tauri/src/lib.rs`, `src-tauri/src/variant.rs` (additions only), `src-tauri/Cargo.{toml,lock}`, `clients/universal/scripts/tauri.mjs`, `clients/universal/src/vite-env.d.ts`, `clients/universal/src/services/ai/chatgpt.ts`, `docs/architecture/chatgpt-oauth.md` |
| 3 Dev app UI and AI Insight routing | `clients/universal/src/App.tsx` (AI Connections lines), `src/pages/AiConnections.tsx`, `src/settings/aiSection.tsx`, `src/settings/featureSections.tsx` and `registry.tsx` (AI lines), `src/components/ai/**`, `src/components/AskBilliePanel.tsx`, `src/services/ai/{registry,router,context,serverProvider}.ts`, `src/i18n/**` AI keys |
| 4 Local agents, local models, cloud APIs (native) | `src-tauri/src/local_ai.rs`, `src-tauri/src/cloud_api.rs`, `clients/universal/src/services/ai/{local,cloud}.ts` |
| 5 Review | read-only; findings go back to the owning agent |

## 9. Verification record (2026-11-30, HEAD 80a6ed7)

| Check | Result |
| --- | --- |
| Rails full suite (local test DB, at c66d9ab; no Rails app changes since) | 1058 tests, 0 failures, 0 errors, 2 pre-existing skips |
| Vitest (full) | 1489 passed, 13 skipped |
| `tsc --noEmit` | clean |
| `cargo test --features developer-ai` | 142 + 3 passed, 3 opt-in real-machine tests ignored |
| `cargo test` (feature off) | 49 + 3 passed |
| Public Vite bundle | 0 hits for AI Connections, ChatGPT, CLI, local-model and key-management markers; `scripts/developer-ai-scan.mjs` passes |
| Dev Vite bundle and Dev.app build 292 | contain the developer AI code |
| Installed Stable (build 179) | unchanged; no developer-AI markers |
| Development Web | `/app/ai-connections`, `/app/settings/ai/features`, `PATCH /api/client/v1/ai/features` return 404 |
| Independent security review | 0 critical/high. The 3 medium and 7 low findings are fixed (f1c62b6, 35b56ff, 0336793, 80a6ed7, d4050cd), except LOW-7 (legacy encrypted keys in `ai_connections`, owner decision) |

Open owner decisions:
- Delete the legacy `ai_connections` secrets. This is a data migration that also affects Production.
- Whether the internal managed server fallback (OpenAI → Anthropic/Gemini, off by default) should also be prohibited.
