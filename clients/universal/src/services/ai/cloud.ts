// Cloud APIs with the developer's own keys (OpenAI, Anthropic, Google Gemini, custom OpenAI-compatible
// endpoint) as AiProviders over the native cloud_api_* commands (src-tauri/src/cloud_api.rs).
//
// Developer-only (Mac Dev App): import this module dynamically behind DEVELOPER_AI. Keys are handed to the
// native layer once (saveCloudKey) and go straight to the Keychain; nothing here keeps or returns them.
import {
  AiProviderError, CLOUD_API_COMMANDS, CLOUD_API_EVENTS, DEVELOPER_AI, nativeError,
  type AiDataDestination, type AiModel, type AiProvider, type AiProviderStatus, type NativeCloudProvider,
} from "./contract";
import { invoke } from "@tauri-apps/api/core";
import { requireDeveloperAi, streamOverNative } from "./local";
import { isTauri } from "../platform";

export type CloudProviderId = NativeCloudProvider["id"];

export const CLOUD_DESTINATIONS: Record<CloudProviderId, AiDataDestination> = {
  openai: "openai",
  anthropic: "anthropic",
  gemini: "google",
  openai_compatible: "custom",
};

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  requireDeveloperAi();
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw nativeError(error);
  }
}

export const listCloudProviders = () => call<NativeCloudProvider[]>(CLOUD_API_COMMANDS.list);

/** Sends the key to the Keychain. The caller should clear its input field afterwards. */
export const saveCloudKey = (id: CloudProviderId, apiKey: string, endpoint?: string) =>
  call<NativeCloudProvider>(CLOUD_API_COMMANDS.saveKey, { id, apiKey, endpoint: endpoint ?? null });

export const removeCloudKey = (id: CloudProviderId) => call<NativeCloudProvider>(CLOUD_API_COMMANDS.removeKey, { id });

export function cloudStatus(native: NativeCloudProvider, extra?: Partial<AiProviderStatus>): AiProviderStatus {
  return {
    id: native.id,
    // "connected" only with a recorded successful inference test.
    state: native.state === "connected" && !native.verifiedAt ? "not_connected" : native.state,
    models: native.models,
    errorCode: native.errorCode,
    detail: native.detail,
    verifiedAt: native.verifiedAt,
    ...extra,
  };
}

export interface CloudProviderOptions {
  /** The configRevision consent was given for; the native stream refuses once the configuration changed. */
  configRevision?: string;
}

export function createCloudProvider(id: CloudProviderId, options: CloudProviderOptions = {}): AiProvider {
  return {
    id,
    kind: "cloud_api",
    section: "cloud_apis",
    destination: CLOUD_DESTINATIONS[id],
    runtime: () => (DEVELOPER_AI && isTauri() ? "device" : "none"),
    async status() {
      if (!DEVELOPER_AI) return { id, state: "unavailable_here" };
      try {
        const found = (await listCloudProviders()).find((p) => p.id === id);
        return found ? cloudStatus(found) : { id, state: "not_connected" };
      } catch (error) {
        const failure = error instanceof AiProviderError ? error : nativeError(error);
        return { id, state: failure.code === "unavailable_here" ? "unavailable_here" : "failed", errorCode: failure.code, detail: failure.detail };
      }
    },
    listModels: () => call<AiModel[]>(CLOUD_API_COMMANDS.listModels, { id }),
    stream: (request) => streamOverNative({
      command: CLOUD_API_COMMANDS.stream,
      cancelCommand: CLOUD_API_COMMANDS.cancelStream,
      event: CLOUD_API_EVENTS.delta,
      args: { id, feature: request.feature, model: request.model, instructions: request.instructions, input: request.input, ...(options.configRevision ? { configRevision: options.configRevision } : {}) },
    }, request),
    async test(model) {
      try {
        // The native test returns the provider with its outcome (state, errorCode, verifiedAt).
        const native = await call<NativeCloudProvider>(CLOUD_API_COMMANDS.test, { id, model });
        return cloudStatus(native, native.verifiedAt ? { selectedModel: model } : {});
      } catch (error) {
        const failure = error instanceof AiProviderError ? error : nativeError(error);
        return { id, state: failure.code === "unavailable_here" ? "unavailable_here" : "failed", errorCode: failure.code, detail: failure.detail };
      }
    },
  };
}
