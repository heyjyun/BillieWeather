// AI Architecture V2: the shared provider contract for the apps (docs/architecture/ai-architecture-v2.md).
//
// PRODUCT DECISION 2026-11-30: AI Connections is a developer-only feature of BillieWeather Mac Dev App.
// Public builds (Web, Stable, Windows, iOS, Android) contain none of it. Code that renders or runs a
// developer connection must check DEVELOPER_AI first and be reached only through a dynamic import, so
// public bundles drop it. Every public surface uses BillieWeather-managed AI on the server.
// Every provider the app can route AI Insight through implements `AiProvider`. Provider-specific
// authentication and execution stay behind this interface; financial code only sees text in, text out.
//
// Credentials never cross this boundary. Device-side providers (ChatGPT OAuth, local CLIs, local
// models) keep secrets in the native layer (Rust + macOS Keychain); the WebView sees status, account
// labels, model lists and streamed text only.

/**
 * True only in BillieWeather Mac Dev App builds (scripts/tauri.mjs sets VITE_BILLIE_DEVELOPER_AI=1 for
 * BILLIE_VARIANT=dev and enables the Cargo feature `developer-ai`). Vite replaces it at build time.
 * The native layer re-checks independently (feature + bundle identifier), so this is not the only gate.
 */
export const DEVELOPER_AI: boolean = import.meta.env.VITE_BILLIE_DEVELOPER_AI === "1";

/** The five sections of AI Connections, in display order. Built-in AI is shown above them. */
export type AiSectionId = "accounts" | "local_agents" | "local_models" | "cloud_apis" | "advanced";
export const AI_SECTIONS: readonly AiSectionId[] = ["accounts", "local_agents", "local_models", "cloud_apis", "advanced"];

export type AiProviderKind = "builtin" | "account" | "local_cli" | "local_model" | "cloud_api" | "gateway";

/** Stable provider ids, shared with Rails `Ai::ProviderCatalog` keys where the provider exists there. */
export type AiProviderId =
  | "billieweather"
  | "chatgpt" | "claude_ai"
  | "claude_code" | "codex"
  | "ollama" | "mlx" | "lmstudio"
  | "openai" | "anthropic" | "gemini" | "openai_compatible"
  | "openclaw";

/** Where a provider runs from this surface's point of view. Never hard-coded globally. */
export type AiRuntime = "device" | "server" | "none";

/** Where prompts (and any financial context) go when this provider answers. Shown before consent. */
export type AiDataDestination = "on_device" | "billieweather" | "openai" | "anthropic" | "google" | "custom" | "gateway";

export type AiConnectionState =
  | "not_connected"
  | "connecting"
  | "waiting_for_authorization"
  | "authenticated_no_inference"   // identity OK, chatgpt.tokens.use.direct (or equivalent) not granted
  | "testing"
  | "connected"                    // only after a real inference test succeeded
  | "reauthorization_required"
  | "usage_limit_reached"
  | "failed"
  | "provider_approval_required"
  | "not_installed"
  | "unavailable_here";            // this platform/build cannot run it (e.g. hosted Web for a local CLI)

export type AiErrorCode =
  | "cancelled" | "timeout" | "network"
  | "reauthorization_required" | "permission_denied" | "not_eligible" | "usage_limit"
  | "unsupported_capability" | "provider_unavailable" | "incomplete" | "invalid_response"
  | "consent_required" | "unavailable_here" | "login_in_progress" | "state_mismatch" | "nonce_mismatch"
  | "access_denied" | "registration_incomplete" | "account_mismatch" | "unknown";

export class AiProviderError extends Error {
  constructor(public readonly code: AiErrorCode, message?: string, public readonly detail?: string) {
    super(message ?? code);
    this.name = "AiProviderError";
  }
}

export interface AiModel {
  id: string;           // value passed to the provider (e.g. the ChatGPT `slug`)
  displayName: string;
  capabilities?: { tools?: boolean; images?: boolean; streaming?: boolean };
}

export interface AiAccountLabel {
  /** Opaque local key for this account's registration (never a token). */
  key: string;
  /** What to show: email or name from the validated ID token. */
  label: string;
}

export interface AiProviderStatus {
  endpoint?: string;
  configRevision?: string;
  id: AiProviderId;
  state: AiConnectionState;
  account?: AiAccountLabel;
  /** Other signed-in accounts available for switching (ChatGPT). */
  accounts?: AiAccountLabel[];
  version?: string;
  models?: AiModel[];
  selectedModel?: string;
  errorCode?: AiErrorCode;
  /** Short diagnostic text from the provider (never contains a credential). */
  detail?: string;
  /** ISO time of the last successful real inference test. Required for state "connected". */
  verifiedAt?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface AiMessage { role: "user" | "assistant"; content: string }

export interface AiStreamRequest {
  feature?: string;
  configRevision?: string;
  task?: "fixture_evaluation" | "fixture_statistics";
  model: string;
  /** System guidance. Sent as Responses `instructions` (never a system message item). */
  instructions: string;
  input: AiMessage[];
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  /** Overall deadline in ms (default 120 000). */
  timeoutMs?: number;
}

export interface AiStreamResult {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  requestId?: string;
}

export interface AiProvider {
  id: AiProviderId;
  kind: AiProviderKind;
  section: AiSectionId | "builtin";
  destination: AiDataDestination;
  /** Whether this surface can run it at all (checked at runtime, not hard-coded). */
  runtime(): AiRuntime;
  status(): Promise<AiProviderStatus>;
  listModels(): Promise<AiModel[]>;
  /** Streams one answer. Resolves only on a documented terminal success event; rejects with AiProviderError. */
  stream(request: AiStreamRequest): Promise<AiStreamResult>;
  /** A real, minimal inference with synthetic content. Success is what makes a provider "connected". */
  test(model: string): Promise<AiProviderStatus>;
}

// ─── Native (Tauri) command contract ────────────────────────────────────────────────────────────
// Implemented in clients/universal/src-tauri/src/chatgpt/ and src/local_ai.rs. Names are snake_case
// Tauri commands; payloads are JSON with snake_case keys on the Rust side (serde rename_all = "camelCase"
// is used so the WebView receives the camelCase shapes below).

export const CHATGPT_COMMANDS = {
  status: "chatgpt_status",               // () -> NativeChatgptStatus
  beginLogin: "chatgpt_begin_login",      // ({ accountKey?: string }) -> NativeChatgptStatus (opens system browser; returns at once)
  cancelLogin: "chatgpt_cancel_login",    // () -> NativeChatgptStatus
  listModels: "chatgpt_list_models",      // () -> AiModel[]
  selectModel: "chatgpt_select_model",    // ({ model: string }) -> NativeChatgptStatus
  test: "chatgpt_test",                   // ({ model: string }) -> NativeChatgptStatus (real inference, synthetic prompt)
  stream: "chatgpt_stream",               // ({ requestId, model, instructions, input }) -> AiStreamResult; deltas via CHATGPT_EVENTS.delta
  cancelStream: "chatgpt_cancel_stream",  // ({ requestId }) -> void
  switchAccount: "chatgpt_switch_account",// ({ accountKey }) -> NativeChatgptStatus
  disconnect: "chatgpt_disconnect",       // ({ accountKey?: string }) -> { remoteRevoked: boolean; status: NativeChatgptStatus }
} as const;

export const CHATGPT_EVENTS = {
  status: "chatgpt://status",             // payload NativeChatgptStatus, on every state change
  delta: "chatgpt://delta",               // payload { requestId: string; delta: string }
} as const;

/** What chatgpt_status returns. `supported` is false on Stable and non-macOS builds. */
export interface NativeChatgptStatus extends Omit<AiProviderStatus, "id"> {
  supported: boolean;
  /** Granted scopes include chatgpt.tokens.use.direct. */
  planUsageGranted: boolean;
}

/** Native errors are returned as JSON strings: {"code": AiErrorCode, "detail"?: string, "requestId"?: string}. */
export function nativeError(raw: unknown): AiProviderError {
  const text = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  try {
    const parsed = JSON.parse(text) as { code?: AiErrorCode; detail?: string };
    if (parsed && typeof parsed.code === "string") return new AiProviderError(parsed.code, parsed.code, parsed.detail);
  } catch { /* not JSON */ }
  return new AiProviderError("unknown", "unknown", text.slice(0, 200) || undefined);
}

export const LOCAL_AI_COMMANDS = {
  detect: "local_ai_detect",              // () -> NativeLocalProvider[]
  listModels: "local_ai_list_models",     // ({ id, endpoint? }) -> AiModel[]
  test: "local_ai_test",                  // ({ id, model, endpoint? }) -> NativeLocalProvider
  stream: "local_ai_stream",              // ({ requestId, id, model, instructions, input, endpoint?, configRevision? }) -> AiStreamResult; deltas via LOCAL_AI_EVENTS.delta. A stale configRevision -> {"code":"consent_required","detail":"config_changed"}; account numbers or credentials -> {"code":"consent_required","detail":"sensitive_content"}
  cancelStream: "local_ai_cancel_stream", // ({ requestId }) -> void
  saveToken: "local_ai_save_token",       // ({ id: "openclaw", token, endpoint? }) -> NativeLocalProvider (token goes straight to Keychain)
  removeToken: "local_ai_remove_token",   // ({ id: "openclaw" }) -> NativeLocalProvider
} as const;

export const LOCAL_AI_EVENTS = { delta: "local_ai://delta" } as const;

export interface NativeLocalProvider {
  id: Extract<AiProviderId, "claude_code" | "codex" | "ollama" | "mlx" | "lmstudio" | "openclaw">;
  installed: boolean;
  running?: boolean;
  version?: string;
  endpoint?: string;
  /** CLI agents only: what the CLI reports about its own sign-in. Never a token. */
  auth?: "signed_in" | "signed_out" | "unknown";
  authMethods?: string[];
  /** OpenClaw only: a Gateway token is saved in the Keychain. Never the token itself. */
  hasToken?: boolean;
  /** Opaque revision of this provider's configuration (binary, endpoint, saved key/token state). Bind consent to it. */
  configRevision?: string;
  /** Execution BillieWeather may use for this provider on this device, per provider terms. */
  execution: "available" | "detection_only" | "unavailable";
  reason?: string;
  models?: AiModel[];
  state: AiConnectionState;
}

export const CLOUD_API_COMMANDS = {
  list: "cloud_api_list",                 // () -> NativeCloudProvider[] (no secrets; hasKey only)
  saveKey: "cloud_api_save_key",          // ({ id, apiKey, endpoint? }) -> NativeCloudProvider (key goes straight to Keychain)
  removeKey: "cloud_api_remove_key",      // ({ id }) -> NativeCloudProvider
  listModels: "cloud_api_list_models",    // ({ id }) -> AiModel[]
  test: "cloud_api_test",                 // ({ id, model }) -> NativeCloudProvider
  stream: "cloud_api_stream",             // ({ requestId, id, model, instructions, input, configRevision? }) -> AiStreamResult; deltas via CLOUD_API_EVENTS.delta. Same consent_required refusals as local_ai_stream
  cancelStream: "cloud_api_cancel_stream",// ({ requestId }) -> void
} as const;
export const CLOUD_API_EVENTS = { delta: "cloud_api://delta" } as const;

export interface NativeCloudProvider {
  id: Extract<AiProviderId, "openai" | "anthropic" | "gemini" | "openai_compatible">;
  hasKey: boolean;
  /** The normalized saved endpoint (fixed for openai/anthropic/gemini). */
  endpoint?: string;
  models?: AiModel[];
  state: AiConnectionState;
  errorCode?: AiErrorCode;
  detail?: string;
  verifiedAt?: string;
  /** Opaque revision of provider + endpoint + key presence + last change; every save or removal changes it. */
  configRevision?: string;
}

// ─── Device-side route preference (persisted per signed-in account, never a credential) ──────────
export interface AiDeviceRoute {
  provider: AiProviderId;
  model: string;
  /** ISO time the user consented to sending minimized financial context to `destination`. */
  consentAt: string;
  destination: AiDataDestination;
  verifiedAt: string;
  /** The provider's saved endpoint at consent time, as the native layer reported it. */
  endpoint?: string;
  /** The provider's configRevision at consent time; streams carry it and are refused once it changed. */
  configRevision?: string;
}
export const aiDeviceRouteKey = (accountId: string) => `billie.aiRoute.v2:${accountId}`;
/** The Dev app's local AI Connections switch (device-only; never synced to the server). */
export const developerAiSwitchKey = "billie.devAiConnections.v1";
/** AI Insight 2.0 §5: Settings › AI Connections' "Developer AI Ledger Access" switch — device-only,
 * off by default, stored per account (`developerAiLedgerKeyFor`) and cleared on sign-out
 * (services/session.ts#clearSession). This key alone is not an authorization check: the execution
 * boundary (services/ai/ledgerAccess.ts) reads it only for the account the server has just confirmed
 * is a Development operator. Separate from `developerAiSwitchKey`, which only shows or hides the
 * whole AI Connections page and carries no admin requirement of its own. */
export const developerAiLedgerSwitchKey = "billie.devAiLedger.v1";
/** The ledger switch's storage key for one account (`ownerId`, or `email:<address>` from older servers). */
export const developerAiLedgerKeyFor = (ownerKey: string) => `${developerAiLedgerSwitchKey}:${ownerKey}`;
/** Fired in this window when the ledger switch changes or its verification cache is cleared. */
export const developerAiLedgerEvent = "billie:ai-ledger";
