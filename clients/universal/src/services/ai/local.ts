// Local Agents (Claude Code, Codex), Local Models (Ollama, Apple MLX, LM Studio) and the OpenClaw Gateway
// as AiProviders over the native local_ai_* commands (src-tauri/src/local_ai.rs).
//
// Developer-only (Mac Dev App): import this module dynamically behind DEVELOPER_AI. Every call refuses
// with "unavailable_here" when DEVELOPER_AI is false; the native layer refuses independently.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AiProviderError, DEVELOPER_AI, LOCAL_AI_COMMANDS, LOCAL_AI_EVENTS, nativeError,
  type AiDataDestination, type AiModel, type AiProvider, type AiProviderKind, type AiProviderStatus, type AiSectionId,
  type AiStreamRequest, type AiStreamResult, type NativeLocalProvider,
} from "./contract";
import { isTauri } from "../platform";

export type LocalProviderId = NativeLocalProvider["id"];

/** OpenClaw Gateway token commands (contract.ts LOCAL_AI_COMMANDS). The token goes
 *  straight to the Keychain; it is never returned. */
export const LOCAL_AI_TOKEN_COMMANDS = { saveToken: LOCAL_AI_COMMANDS.saveToken, removeToken: LOCAL_AI_COMMANDS.removeToken } as const;

export const LOCAL_PROVIDER_META: Record<LocalProviderId, { kind: AiProviderKind; section: AiSectionId; destination: AiDataDestination }> = {
  // The CLIs send prompts to their vendor's cloud, not to this Mac.
  claude_code: { kind: "local_cli", section: "local_agents", destination: "anthropic" },
  codex: { kind: "local_cli", section: "local_agents", destination: "openai" },
  ollama: { kind: "local_model", section: "local_models", destination: "on_device" },
  mlx: { kind: "local_model", section: "local_models", destination: "on_device" },
  lmstudio: { kind: "local_model", section: "local_models", destination: "on_device" },
  openclaw: { kind: "gateway", section: "advanced", destination: "gateway" },
};

export const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

export function requireDeveloperAi(): void {
  if (!DEVELOPER_AI) throw new AiProviderError("unavailable_here", "unavailable_here", "developer AI is not part of this build");
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  requireDeveloperAi();
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw nativeError(error);
  }
}

function newRequestId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export interface NativeStreamSpec {
  command: string;
  cancelCommand: string;
  event: string;
  args: Record<string, unknown>;
}

/** Runs one native stream: subscribes to deltas for its requestId, maps AbortSignal and the deadline to
 *  the native cancel command, and resolves only with the native terminal result. */
export async function streamOverNative(spec: NativeStreamSpec, request: AiStreamRequest): Promise<AiStreamResult> {
  requireDeveloperAi();
  if (request.signal?.aborted) throw new AiProviderError("cancelled");
  const requestId = newRequestId();
  let streamed = "";
  const unlisten = await listen<{ requestId: string; delta: string }>(spec.event, (event) => {
    if (event.payload?.requestId !== requestId || typeof event.payload.delta !== "string") return;
    streamed += event.payload.delta;
    request.onDelta?.(event.payload.delta);
  });
  let stop: ((error: AiProviderError) => void) | undefined;
  const stopped = new Promise<never>((_, reject) => { stop = reject; });
  const cancelNative = () => { invoke(spec.cancelCommand, { requestId }).catch(() => undefined); };
  const onAbort = () => { cancelNative(); stop?.(new AiProviderError("cancelled")); };
  request.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { cancelNative(); stop?.(new AiProviderError("timeout", "timeout", "no complete answer before the deadline")); }, request.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS);
  try {
    const native = invoke<AiStreamResult>(spec.command, { ...spec.args, requestId }).catch((error) => { throw nativeError(error); });
    native.catch(() => undefined); // settles after a cancel or timeout has already rejected the race
    const result = await Promise.race([native, stopped]);
    if (!result || typeof result.text !== "string") throw new AiProviderError("invalid_response");
    return { text: result.text || streamed, usage: result.usage, requestId };
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", onAbort);
    unlisten();
  }
}

// ─── Native calls ──────────────────────────────────────────────────────────────────────────────

export const detectLocalProviders = () => call<NativeLocalProvider[]>(LOCAL_AI_COMMANDS.detect);

export const listLocalModels = (id: LocalProviderId, endpoint?: string) =>
  call<AiModel[]>(LOCAL_AI_COMMANDS.listModels, { id, endpoint: endpoint ?? null });

export const saveOpenClawToken = (token: string, endpoint?: string) =>
  call<NativeLocalProvider>(LOCAL_AI_TOKEN_COMMANDS.saveToken, { id: "openclaw", token, endpoint: endpoint ?? null });

export const removeOpenClawToken = () => call<NativeLocalProvider>(LOCAL_AI_TOKEN_COMMANDS.removeToken, { id: "openclaw" });

/** Verification times of successful tests in this session (the native layer does not persist them). */
const verified = new Map<LocalProviderId, string>();

export function localStatus(native: NativeLocalProvider, extra?: Partial<AiProviderStatus>): AiProviderStatus {
  // "connected" only after a successful real inference test in this session, and only while it can still run.
  const verifiedAt = native.execution === "available" ? verified.get(native.id) : undefined;
  const state = verifiedAt ? "connected" : native.state === "connected" ? "not_connected" : native.state;
  return {
    id: native.id,
    state,
    version: native.version,
    endpoint: native.endpoint,
    configRevision: native.configRevision,
    models: native.models,
    detail: native.reason,
    verifiedAt,
    ...extra,
  };
}

function failedStatus(id: LocalProviderId, error: AiProviderError): AiProviderStatus {
  const state = error.code === "reauthorization_required" ? "reauthorization_required"
    : error.code === "usage_limit" ? "usage_limit_reached"
    : error.code === "unavailable_here" ? "unavailable_here"
    : "failed";
  return { id, state, errorCode: error.code, detail: error.detail };
}

export interface LocalProviderOptions {
  /** Loopback base URL for a local model server (e.g. http://127.0.0.1:11434). Refused natively otherwise. */
  endpoint?: string;
  /** The configRevision consent was given for; the native stream refuses once the configuration changed. */
  configRevision?: string;
}

export function createLocalProvider(id: LocalProviderId, options: LocalProviderOptions = {}): AiProvider {
  const meta = LOCAL_PROVIDER_META[id];
  const endpoint = options.endpoint ?? null;
  return {
    id,
    kind: meta.kind,
    section: meta.section,
    destination: meta.destination,
    runtime: () => (DEVELOPER_AI && isTauri() ? "device" : "none"),
    async status() {
      if (!DEVELOPER_AI) return { id, state: "unavailable_here" };
      try {
        const found = (await detectLocalProviders()).find((p) => p.id === id);
        return found ? localStatus(found) : { id, state: "not_installed" };
      } catch (error) {
        return failedStatus(id, error instanceof AiProviderError ? error : nativeError(error));
      }
    },
    listModels: () => call<AiModel[]>(LOCAL_AI_COMMANDS.listModels, { id, endpoint }),
    stream: (request) => streamOverNative({
      command: LOCAL_AI_COMMANDS.stream,
      cancelCommand: LOCAL_AI_COMMANDS.cancelStream,
      event: LOCAL_AI_EVENTS.delta,
      args: { id, feature: request.feature, ...(request.task ? { task: request.task } : {}), model: request.model, instructions: request.instructions, input: request.input, endpoint, ...(options.configRevision ? { configRevision: options.configRevision } : {}) },
    }, request),
    async test(model) {
      try {
        const native = await call<NativeLocalProvider>(LOCAL_AI_COMMANDS.test, { id, model, endpoint });
        const at = new Date().toISOString();
        verified.set(id, at);
        return localStatus(native, { state: "connected", selectedModel: model, verifiedAt: at });
      } catch (error) {
        verified.delete(id);
        return failedStatus(id, error instanceof AiProviderError ? error : nativeError(error));
      }
    },
  };
}

/** For tests: forget session verification. */
export function resetLocalVerification(): void { verified.clear(); }
