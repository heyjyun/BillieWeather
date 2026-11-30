// AI Insight routing on BillieWeather Mac Dev App (docs/architecture/ai-architecture-v2.md §7).
// DEVELOPER ONLY: imported dynamically behind DEVELOPER_AI.
//
// - The default route is BillieWeather AI on the server (AskBilliePanel's website-ledger conversation).
// - A device route is stored per signed-in account and only after the provider passed a real test
//   AND the developer consented to the named data destination.
// - There is no silent fallback: when the device provider fails, the error is reported and the
//   person chooses whether to use BillieWeather AI instead.
// - The model receives the question, the recent conversation and a deterministic summary. No tools.
import {
  AiProviderError, DEVELOPER_AI, aiDeviceRouteKey, developerAiSwitchKey, nativeError,
  type AiDeviceRoute, type AiMessage, type AiProvider, type AiProviderId, type AiProviderStatus, type AiStreamResult,
} from "./contract";
import { deviceProvider, providerConfig, PROVIDER_INFO, type ProviderConfig } from "./registry";
import { SENSITIVE_CONTENT, sensitive } from "./sensitive";

/**
 * A stored route. `endpoint` and `configRevision` are the provider's saved configuration as the native
 * layer reported it when the person consented; a route whose configuration has changed since is invalid.
 */
export interface StoredRoute extends AiDeviceRoute { endpoint?: string; configRevision?: string }

/** Destinations whose recipient is an endpoint the developer chose: consent must name that endpoint. */
const needsEndpoint = (provider: AiProviderId) => ["custom", "gateway"].includes(PROVIDER_INFO[provider].destination);

const ROUTE_EVENT = "billie:ai-route";
const DEVICE_PROVIDERS = new Set<AiProviderId>(Object.values(PROVIDER_INFO).filter((info) => info.section !== "builtin" && info.id !== "claude_ai").map((info) => info.id));

/** Whether the Dev app's local AI Connections switch is on (always false in public builds). */
export function developerAiOn(): boolean {
  if (!DEVELOPER_AI) return false;
  try { return localStorage.getItem(developerAiSwitchKey) === "1"; } catch { return false; }
}

function valid(value: unknown): value is StoredRoute {
  if (!value || typeof value !== "object") return false;
  const route = value as Record<string, unknown>;
  if (typeof route.provider !== "string" || !DEVICE_PROVIDERS.has(route.provider as AiProviderId)) return false;
  const meta = PROVIDER_INFO[route.provider as AiProviderId];
  return typeof route.model === "string" && route.model.length > 0 && route.destination === meta.destination &&
    typeof route.consentAt === "string" && !Number.isNaN(Date.parse(route.consentAt)) &&
    typeof route.verifiedAt === "string" && !Number.isNaN(Date.parse(route.verifiedAt)) &&
    (route.endpoint === undefined || typeof route.endpoint === "string") &&
    (route.configRevision === undefined || typeof route.configRevision === "string") &&
    (!needsEndpoint(route.provider as AiProviderId) || (typeof route.endpoint === "string" && route.endpoint.length > 0));
}

/** The account's device route, or null (no route, switch off, public build or an invalid record). */
export function readDeviceRoute(accountId: string | null | undefined): StoredRoute | null {
  if (!accountId || !developerAiOn()) return null;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(aiDeviceRouteKey(accountId)) ?? "null");
    return valid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface RouteRequest {
  provider: AiProviderId;
  model: string;
  /** The provider's status right after its test. Must be `connected` with `verifiedAt`. */
  tested: Pick<AiProviderStatus, "state" | "verifiedAt">;
  /** The destination the person saw and accepted in the consent sentence. */
  consent: { accepted: boolean; destination: string };
  /** The saved endpoint and configRevision reported by the native layer (never a typed, unsaved value). */
  endpoint?: string;
  configRevision?: string;
}

/** Stores the device route. Refuses unless the test succeeded and consent names this provider's destination. */
export function saveDeviceRoute(accountId: string, request: RouteRequest, now = new Date()): StoredRoute {
  if (!developerAiOn()) throw new AiProviderError("unavailable_here");
  const meta = PROVIDER_INFO[request.provider];
  if (!meta || !DEVICE_PROVIDERS.has(request.provider)) throw new AiProviderError("unsupported_capability");
  if (request.tested.state !== "connected" || !request.tested.verifiedAt) throw new AiProviderError("unsupported_capability", "not_verified");
  if (!request.consent.accepted || request.consent.destination !== meta.destination) throw new AiProviderError("consent_required");
  if (!request.model) throw new AiProviderError("invalid_response", "no_model");
  if (needsEndpoint(request.provider) && !request.endpoint) throw new AiProviderError("consent_required", "consent_required", "no_saved_endpoint");
  const route: StoredRoute = {
    provider: request.provider, model: request.model, destination: meta.destination,
    consentAt: now.toISOString(), verifiedAt: request.tested.verifiedAt,
    ...(request.endpoint ? { endpoint: request.endpoint } : {}),
    ...(request.configRevision ? { configRevision: request.configRevision } : {}),
  };
  localStorage.setItem(aiDeviceRouteKey(accountId), JSON.stringify(route));
  window.dispatchEvent(new Event(ROUTE_EVENT));
  return route;
}

export function clearDeviceRoute(accountId: string) {
  try { localStorage.removeItem(aiDeviceRouteKey(accountId)); } catch { /* nothing stored */ }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

const ROUTE_PREFIX = "billie.aiRoute.v2:";

/**
 * Removes every stored route (any account on this device) that uses `provider`. Called when its key,
 * token or endpoint is saved or removed, so consent never carries over to a changed configuration.
 */
export function clearProviderRoutes(provider: AiProviderId) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key): key is string => Boolean(key?.startsWith(ROUTE_PREFIX)));
    for (const key of keys) {
      try { if ((JSON.parse(localStorage.getItem(key) ?? "null") as { provider?: string } | null)?.provider === provider) localStorage.removeItem(key); }
      catch { localStorage.removeItem(key); }
    }
  } catch { /* storage blocked: nothing stored */ }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/** Whether the provider's current native configuration is still the one consented to. */
export function sameConfig(route: StoredRoute, current: ProviderConfig | null): boolean {
  if (route.provider === "chatgpt") return true;
  if (!current) return false;
  if ((route.configRevision ?? null) !== (current.configRevision ?? null)) return false;
  if (needsEndpoint(route.provider) && route.endpoint !== current.endpoint) return false;
  return true;
}

/** Calls `listener` when the route or the developer switch changes (this window or another). */
export function subscribeRoute(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key === developerAiSwitchKey || event.key.startsWith("billie.aiRoute.v2:")) listener(); };
  window.addEventListener(ROUTE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(ROUTE_EVENT, listener); window.removeEventListener("storage", onStorage); };
}

export const INSTRUCTIONS = [
  "You are AI Insight in BillieWeather, a personal finance app.",
  "Answer the person's question using only the financial summary below. Every figure in it was computed by the app; do not recompute, invent or extrapolate figures, and say so when the summary does not contain what is asked.",
  "You have no tools and cannot read, change or create records. Do not ask for account numbers or other personal details.",
  "Be brief and plain. This is not financial, tax or legal advice.",
].join(" ");

export function instructionsFor(summary: string, locale: string): string {
  return `${INSTRUCTIONS}\nAnswer in the language with code "${locale}".\n\n${summary}`;
}

export interface DeviceAskRequest {
  route: StoredRoute;
  question: string;
  history: AiMessage[];
  summary: string;
  locale: string;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}

export interface DeviceAskOptions {
  provider?: AiProvider;
  /** Reads the provider's current saved configuration (default: the native layer). */
  currentConfig?: (provider: AiProviderId) => Promise<ProviderConfig | null>;
  /** Called with the account's route key holder when a stale route must be dropped. */
  onStaleRoute?: () => void;
}

/**
 * One answer through the device route. Rejects with a classified AiProviderError; never tries another
 * provider. Refuses before anything is sent when a message looks like it holds an account number or a
 * credential (consent_required / sensitive_content, as the server and the native layer do), and when the
 * provider's saved endpoint or configuration changed since consent (consent_required / config_changed).
 */
export async function askDevice(request: DeviceAskRequest, options: DeviceAskOptions | AiProvider = {}): Promise<AiStreamResult> {
  const opts: DeviceAskOptions = "stream" in options ? { provider: options as AiProvider } : options;
  const question = request.question.trim();
  if (!question) throw new AiProviderError("invalid_response", "empty_question");
  const input: AiMessage[] = [...request.history.slice(-10), { role: "user", content: question.slice(0, 2000) }];
  if (input.some((message) => sensitive(message.content))) throw new AiProviderError("consent_required", "consent_required", SENSITIVE_CONTENT);
  if (request.route.provider !== "chatgpt") {
    let current: ProviderConfig | null;
    try { current = await (opts.currentConfig ?? providerConfig)(request.route.provider); }
    catch (error) { throw error instanceof AiProviderError ? error : nativeError(error); }
    if (!sameConfig(request.route, current)) {
      opts.onStaleRoute?.();
      throw new AiProviderError("consent_required", "consent_required", "config_changed");
    }
  }
  const provider = opts.provider ?? deviceProvider(request.route.provider, { endpoint: request.route.endpoint, configRevision: request.route.configRevision });
  try {
    return await provider.stream({
      model: request.route.model,
      instructions: instructionsFor(request.summary, request.locale),
      input, signal: request.signal, onDelta: request.onDelta,
    });
  } catch (error) {
    throw error instanceof AiProviderError ? error : nativeError(error);
  }
}
