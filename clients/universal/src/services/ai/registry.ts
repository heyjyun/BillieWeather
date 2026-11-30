// Device-side AI providers of BillieWeather Mac Dev App (docs/architecture/ai-architecture-v2.md §5).
// DEVELOPER ONLY: import this module dynamically behind DEVELOPER_AI, never statically from code that
// public builds reach, so Web, Stable and mobile bundles contain none of it.
//
// The native calls themselves live in chatgpt.ts (Agent 2), local.ts and cloud.ts (Agent 4); this file
// adds the catalog the AI Connections page and the router need (names, sections, data destinations) and
// one `deviceProvider(id)` entry point. Credentials stay in Rust and the Keychain.
import {
  AiProviderError, CLOUD_API_COMMANDS, CLOUD_API_EVENTS, LOCAL_AI_COMMANDS, LOCAL_AI_EVENTS,
  type AiDataDestination, type AiModel, type AiProvider, type AiProviderId, type AiProviderKind, type AiProviderStatus, type AiSectionId,
  type NativeChatgptStatus, type NativeCloudProvider, type NativeLocalProvider,
} from "./contract";
import { chatgptAccount, chatgptProvider } from "./chatgpt";
import { createLocalProvider, detectLocalProviders, listLocalModels, removeOpenClawToken, saveOpenClawToken, streamOverNative } from "./local";
import { createCloudProvider, listCloudProviders, removeCloudKey, saveCloudKey } from "./cloud";

// ─── Provider catalog ───────────────────────────────────────────────────────────────────────────
export interface ProviderInfo {
  id: AiProviderId;
  name: string;
  kind: AiProviderKind;
  section: AiSectionId | "builtin";
  destination: AiDataDestination;
  /** Who receives the prompt, for the consent sentence (on-device providers keep it on this Mac). */
  recipient: string;
}

const info = (id: AiProviderId, name: string, kind: AiProviderKind, section: ProviderInfo["section"], destination: AiDataDestination, recipient: string): ProviderInfo =>
  ({ id, name, kind, section, destination, recipient });

export const PROVIDER_INFO: Readonly<Record<AiProviderId, ProviderInfo>> = {
  billieweather: info("billieweather", "BillieWeather AI", "builtin", "builtin", "billieweather", "BillieWeather"),
  chatgpt: info("chatgpt", "ChatGPT", "account", "accounts", "openai", "OpenAI (ChatGPT)"),
  claude_ai: info("claude_ai", "Claude.ai", "account", "accounts", "anthropic", "Anthropic (Claude.ai)"),
  claude_code: info("claude_code", "Claude Code", "local_cli", "local_agents", "anthropic", "Anthropic (Claude Code)"),
  codex: info("codex", "Codex", "local_cli", "local_agents", "openai", "OpenAI (Codex)"),
  ollama: info("ollama", "Ollama", "local_model", "local_models", "on_device", "Ollama"),
  mlx: info("mlx", "Apple MLX", "local_model", "local_models", "on_device", "Apple MLX"),
  lmstudio: info("lmstudio", "LM Studio", "local_model", "local_models", "on_device", "LM Studio"),
  openai: info("openai", "OpenAI API", "cloud_api", "cloud_apis", "openai", "OpenAI"),
  anthropic: info("anthropic", "Anthropic API", "cloud_api", "cloud_apis", "anthropic", "Anthropic"),
  gemini: info("gemini", "Google Gemini API", "cloud_api", "cloud_apis", "google", "Google (Gemini)"),
  openai_compatible: info("openai_compatible", "Custom API endpoint", "cloud_api", "cloud_apis", "custom", "your custom endpoint"),
  openclaw: info("openclaw", "OpenClaw", "gateway", "advanced", "gateway", "your OpenClaw gateway"),
};

export const LOCAL_AGENT_IDS = ["claude_code", "codex"] as const;
export const LOCAL_MODEL_IDS = ["ollama", "mlx", "lmstudio"] as const;
export const CLOUD_API_IDS = ["openai", "anthropic", "gemini", "openai_compatible"] as const;
export type LocalId = NativeLocalProvider["id"];
export type CloudId = NativeCloudProvider["id"];

const isLocal = (id: AiProviderId): id is LocalId => ["claude_code", "codex", "ollama", "mlx", "lmstudio", "openclaw"].includes(id);
const isCloud = (id: AiProviderId): id is CloudId => (CLOUD_API_IDS as readonly string[]).includes(id);

// ─── Native calls used by the AI Connections page ───────────────────────────────────────────────
export const chatgpt = {
  status: (): Promise<NativeChatgptStatus> => chatgptAccount.status(),
  beginLogin: (accountKey?: string) => chatgptAccount.beginLogin(accountKey),
  cancelLogin: () => chatgptAccount.cancelLogin(),
  listModels: (): Promise<AiModel[]> => chatgptProvider.listModels(),
  selectModel: (model: string) => chatgptAccount.selectModel(model),
  /** A real inference with synthetic content (native chatgpt_test), merged into the account status. */
  async test(model: string): Promise<NativeChatgptStatus> {
    const { id, ...result } = await chatgptProvider.test(model);
    void id;
    const native = await chatgptAccount.status().catch(() => null);
    return { supported: true, planUsageGranted: false, ...(native ?? {}), ...result };
  },
  switchAccount: (accountKey: string) => chatgptAccount.switchAccount(accountKey),
  disconnect: (accountKey?: string) => chatgptAccount.disconnect(accountKey),
  onStatus: (handler: (status: NativeChatgptStatus) => void) => chatgptAccount.onStatus(handler),
};

export const localAi = {
  detect: (): Promise<NativeLocalProvider[]> => detectLocalProviders(),
  listModels: (id: LocalId, endpoint?: string): Promise<AiModel[]> => listLocalModels(id, endpoint),
  /** A real inference; resolves to the status with `verifiedAt` only when it succeeded. */
  test: (id: LocalId, model: string, endpoint?: string): Promise<AiProviderStatus> => createLocalProvider(id, { endpoint }).test(model),
  /** OpenClaw Gateway token: handed straight to the native layer (Keychain); resolves to the re-detected gateway. */
  saveToken: (secret: string, endpoint?: string): Promise<NativeLocalProvider> => saveOpenClawToken(secret, endpoint),
  removeToken: (): Promise<NativeLocalProvider> => removeOpenClawToken(),
};

export const cloudApi = {
  list: (): Promise<NativeCloudProvider[]> => listCloudProviders(),
  /** The secret is handed straight to the native layer (Keychain); nothing here keeps it. */
  saveKey: (id: CloudId, secret: string, endpoint?: string): Promise<NativeCloudProvider> => saveCloudKey(id, secret, endpoint),
  removeKey: (id: CloudId): Promise<NativeCloudProvider> => removeCloudKey(id),
  listModels: (id: CloudId): Promise<AiModel[]> => createCloudProvider(id).listModels(),
  test: (id: CloudId, model: string): Promise<AiProviderStatus> => createCloudProvider(id).test(model),
};

/**
 * The configuration a provider's native side will actually use: the saved, normalized endpoint and an
 * opaque revision that changes whenever its key, token or endpoint changes. Consent and routes bind to
 * these values, never to what is typed in a field. Null for ChatGPT (fixed destination) or when unknown.
 */
export interface ProviderConfig { endpoint?: string; configRevision?: string }
type WithConfig = { endpoint?: string; configRevision?: string };

export async function providerConfig(id: AiProviderId): Promise<ProviderConfig | null> {
  if (isCloud(id)) {
    const row = (await cloudApi.list()).find((item) => item.id === id) as (NativeCloudProvider & WithConfig) | undefined;
    return row ? { endpoint: row.endpoint, configRevision: row.configRevision } : null;
  }
  if (isLocal(id)) {
    const row = (await localAi.detect()).find((item) => item.id === id) as (NativeLocalProvider & WithConfig) | undefined;
    return row ? { endpoint: row.endpoint, configRevision: row.configRevision } : null;
  }
  return null;
}

/**
 * The device provider for one id, as the contract's `AiProvider`. `config` is the route's bound endpoint
 * and configRevision: every stream carries the revision, so the native side refuses if the saved key,
 * token or endpoint changed after consent.
 */
export function deviceProvider(id: AiProviderId, config: ProviderConfig = {}): AiProvider {
  if (id === "chatgpt") return chatgptProvider;
  const revision = config.configRevision ? { configRevision: config.configRevision } : {};
  if (isLocal(id)) {
    const provider = createLocalProvider(id, { endpoint: config.endpoint });
    return {
      ...provider,
      stream: (request) => streamOverNative({
        command: LOCAL_AI_COMMANDS.stream, cancelCommand: LOCAL_AI_COMMANDS.cancelStream, event: LOCAL_AI_EVENTS.delta,
        args: { id, model: request.model, instructions: request.instructions, input: request.input, endpoint: config.endpoint ?? null, ...revision },
      }, request),
    };
  }
  if (isCloud(id)) {
    const provider = createCloudProvider(id);
    return {
      ...provider,
      stream: (request) => streamOverNative({
        command: CLOUD_API_COMMANDS.stream, cancelCommand: CLOUD_API_COMMANDS.cancelStream, event: CLOUD_API_EVENTS.delta,
        args: { id, model: request.model, instructions: request.instructions, input: request.input, ...revision },
      }, request),
    };
  }
  throw new AiProviderError("unsupported_capability", "unsupported_capability", id);
}
