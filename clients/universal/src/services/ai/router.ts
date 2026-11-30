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
  type AiDeviceRoute, type AiMessage, type AiProviderId, type AiProviderStatus, type AiStreamResult,
} from "./contract";
import { deviceProvider, PROVIDER_INFO } from "./registry";

export interface StoredRoute extends AiDeviceRoute { endpoint?: string }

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
    (route.endpoint === undefined || typeof route.endpoint === "string");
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
  endpoint?: string;
}

/** Stores the device route. Refuses unless the test succeeded and consent names this provider's destination. */
export function saveDeviceRoute(accountId: string, request: RouteRequest, now = new Date()): StoredRoute {
  if (!developerAiOn()) throw new AiProviderError("unavailable_here");
  const meta = PROVIDER_INFO[request.provider];
  if (!meta || !DEVICE_PROVIDERS.has(request.provider)) throw new AiProviderError("unsupported_capability");
  if (request.tested.state !== "connected" || !request.tested.verifiedAt) throw new AiProviderError("unsupported_capability", "not_verified");
  if (!request.consent.accepted || request.consent.destination !== meta.destination) throw new AiProviderError("consent_required");
  if (!request.model) throw new AiProviderError("invalid_response", "no_model");
  const route: StoredRoute = {
    provider: request.provider, model: request.model, destination: meta.destination,
    consentAt: now.toISOString(), verifiedAt: request.tested.verifiedAt,
    ...(request.endpoint ? { endpoint: request.endpoint } : {}),
  };
  localStorage.setItem(aiDeviceRouteKey(accountId), JSON.stringify(route));
  window.dispatchEvent(new Event(ROUTE_EVENT));
  return route;
}

export function clearDeviceRoute(accountId: string) {
  try { localStorage.removeItem(aiDeviceRouteKey(accountId)); } catch { /* nothing stored */ }
  window.dispatchEvent(new Event(ROUTE_EVENT));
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

/** One answer through the device route. Rejects with a classified AiProviderError; never tries another provider. */
export async function askDevice(request: DeviceAskRequest, provider = deviceProvider(request.route.provider, request.route.endpoint)): Promise<AiStreamResult> {
  const question = request.question.trim();
  if (!question) throw new AiProviderError("invalid_response", "empty_question");
  const input: AiMessage[] = [...request.history.slice(-10), { role: "user", content: question.slice(0, 2000) }];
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
