// Sign in with ChatGPT for BillieWeather Mac Dev App (docs/architecture/chatgpt-oauth.md).
// DEVELOPER ONLY: import this module dynamically behind DEVELOPER_AI. Public builds never reach it, and
// even if they did every call refuses with "unavailable_here" here and again in the native layer.
//
// The OAuth flow, tokens, refresh and streaming all live in Rust (src-tauri/src/chatgpt); this file only
// invokes CHATGPT_COMMANDS and listens to CHATGPT_EVENTS. No credential ever reaches the WebView.
import {
  AiProviderError, CHATGPT_COMMANDS, CHATGPT_EVENTS, DEVELOPER_AI, nativeError,
  type AiModel, type AiProvider, type AiProviderStatus, type AiStreamRequest, type AiStreamResult, type NativeChatgptStatus,
} from "./contract";
import { isTauri } from "../platform";

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<() => void>;

function available(): boolean {
  return DEVELOPER_AI && isTauri();
}

const invokeNative: Invoke = async <T>(command: string, args?: Record<string, unknown>) => {
  if (!available()) throw new AiProviderError("unavailable_here");
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    // Builds without the developer-ai feature do not register these commands at all.
    if (/command \S+ not found/i.test(String(error instanceof Error ? error.message : error))) throw new AiProviderError("unavailable_here");
    throw nativeError(error);
  }
};

const listenNative: Listen = async <T>(event: string, handler: (payload: T) => void) => {
  if (!available()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (message) => handler(message.payload));
};

const UNAVAILABLE: NativeChatgptStatus = { supported: false, planUsageGranted: false, state: "unavailable_here" };

export function toProviderStatus(native: NativeChatgptStatus): AiProviderStatus {
  const { supported, planUsageGranted, ...rest } = native;
  void planUsageGranted;
  return { id: "chatgpt", ...rest, state: supported ? rest.state : "unavailable_here" };
}

let nextRequest = 0;
function requestId(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}`;
  nextRequest += 1;
  return `chatgpt-${nextRequest}-${random}`;
}

/** The account-management calls the AI Connections card needs, beyond AiProvider. */
export const chatgptAccount = {
  async status(): Promise<NativeChatgptStatus> {
    if (!available()) return UNAVAILABLE;
    return invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.status);
  },
  /** Opens the system browser and returns at once (state waiting_for_authorization). Pass a key to reauthorize that account. */
  beginLogin: (accountKey?: string) => invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.beginLogin, accountKey ? { accountKey } : {}),
  cancelLogin: () => invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.cancelLogin),
  selectModel: (model: string) => invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.selectModel, { model }),
  switchAccount: (accountKey: string) => invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.switchAccount, { accountKey }),
  disconnect: (accountKey?: string) =>
    invokeNative<{ remoteRevoked: boolean; status: NativeChatgptStatus }>(CHATGPT_COMMANDS.disconnect, accountKey ? { accountKey } : {}),
  /** Every native state change (sign-in finished, refresh failed, usage limit, …). */
  onStatus: (handler: (status: NativeChatgptStatus) => void) => listenNative<NativeChatgptStatus>(CHATGPT_EVENTS.status, handler),
};

export const chatgptProvider: AiProvider = {
  id: "chatgpt",
  kind: "account",
  section: "accounts",
  destination: "openai",
  runtime: () => (available() ? "device" : "none"),
  status: async () => toProviderStatus(await chatgptAccount.status()),
  listModels: () => invokeNative<AiModel[]>(CHATGPT_COMMANDS.listModels),
  test: async (model) => toProviderStatus(await invokeNative<NativeChatgptStatus>(CHATGPT_COMMANDS.test, { model })),

  async stream(request: AiStreamRequest): Promise<AiStreamResult> {
    if (!available()) throw new AiProviderError("unavailable_here");
    if (request.signal?.aborted) throw new AiProviderError("cancelled");
    const id = requestId();
    const unlisten = await listenNative<{ requestId: string; delta: string }>(CHATGPT_EVENTS.delta, (payload) => {
      if (payload.requestId === id && payload.delta) request.onDelta?.(payload.delta);
    });
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void invokeNative(CHATGPT_COMMANDS.cancelStream, { requestId: id }).catch(() => {});
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await invokeNative<AiStreamResult>(CHATGPT_COMMANDS.stream, {
        requestId: id,
        model: request.model,
        instructions: request.instructions,
        input: request.input.map(({ role, content }) => ({ role, content })),
        configRevision: request.configRevision,
        feature: request.feature,
        timeoutMs: request.timeoutMs ?? 120_000,
      });
    } catch (error) {
      if (aborted) throw new AiProviderError("cancelled");
      throw error instanceof AiProviderError ? error : nativeError(error);
    } finally {
      request.signal?.removeEventListener("abort", onAbort);
      unlisten();
    }
  },
};
