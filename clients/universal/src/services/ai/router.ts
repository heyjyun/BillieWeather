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
  AiProviderError, DEVELOPER_AI, aiDeviceRouteKey, developerAiLedgerEvent, developerAiSwitchKey, nativeError,
  type AiDeviceRoute, type AiMessage, type AiProvider, type AiProviderId, type AiProviderStatus, type AiStreamRequest, type AiStreamResult,
} from "./contract";
import { deviceProvider, providerConfig, PROVIDER_INFO, type ProviderConfig } from "./registry";
import { assertLedgerGrant, verifyLedgerAccess, type LedgerGrant } from "./ledgerAccess";
import { SESSION_EVENT } from "../session";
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

function safeEndpoint(value: unknown) {
  if (value === undefined) return true;
  if (typeof value !== "string" || value.length > 1024 || sensitive(value)) return false;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function valid(value: unknown): value is StoredRoute {
  if (!value || typeof value !== "object") return false;
  const route = value as Record<string, unknown>;
  if (typeof route.provider !== "string" || !DEVICE_PROVIDERS.has(route.provider as AiProviderId)) return false;
  const meta = PROVIDER_INFO[route.provider as AiProviderId];
  return typeof route.model === "string" && route.model.length > 0 && route.model.length <= 256 && !sensitive(route.model) && route.destination === meta.destination &&
    typeof route.consentAt === "string" && !Number.isNaN(Date.parse(route.consentAt)) &&
    typeof route.verifiedAt === "string" && !Number.isNaN(Date.parse(route.verifiedAt)) &&
    safeEndpoint(route.endpoint) &&
    (route.configRevision === undefined || (typeof route.configRevision === "string" && route.configRevision.length <= 1024 && !sensitive(route.configRevision))) &&
    (!needsEndpoint(route.provider as AiProviderId) || (typeof route.endpoint === "string" && route.endpoint.length > 0));
}

export const FEATURES = {
  insight: "AI Insight", assistant: "AI Assistant", overview: "Financial overview insights", budget: "Budget recommendations",
  report: "Financial report explanations", forecast: "Cash-flow forecast interpretation", classification: "Transaction classification",
  analysis: "Financial analysis", rules: "Classification rule proposals", document: "Receipt field understanding",
  evaluation: "Synthetic classification regression",
  statistics: "Synthetic forecast holdout analysis",
  optimization: "System 0 optimization proposals",
  learning: "Learning candidate evaluation",
} as const;
export type Feature = keyof typeof FEATURES;
export const conversationTasks = ["insight", "assistant", "analysis", "overview", "budget", "report", "forecast"] as const;
export type ConversationFeature = typeof conversationTasks[number];
export const researchTasks = ["evaluation", "statistics", "optimization", "learning"] as const;
export type ResearchFeature = typeof researchTasks[number];
export const isResearchTask = (scope: Scope): scope is ResearchFeature => (researchTasks as readonly string[]).includes(scope);
export type Scope = Feature | "global";
export type Selection = StoredRoute | "managed" | "disabled";
const ROUTE_PREFIX = "billie.aiRoute.v2:";
const scopedPrefix = "billie.aiScope.v1:";
const keyFor = (owner: string, scope: Scope) => scope === "insight" ? aiDeviceRouteKey(owner) :
  scopedPrefix + JSON.stringify([owner, scope]);
export const cliProvider = (id: AiProviderId) => id === "codex" || id === "claude_code";
export const compatible = (id: AiProviderId, scope: Scope) => !cliProvider(id) || isResearchTask(scope);

export function assignment(owner: string, scope: Scope): Selection | null {
  try {
    const raw = localStorage.getItem(keyFor(owner, scope));
    if (raw === null) return null;
    const choice: unknown = JSON.parse(raw);
    if (choice === "managed" || choice === "disabled") return choice;
    return valid(choice) ? choice : "disabled";
  } catch { return "disabled"; }
}

export function resolveFeature(owner: string | null | undefined, feature: Feature): Selection {
  if (!owner || !developerAiOn()) return "managed";
  return assignment(owner, feature) ?? assignment(owner, "global") ?? "managed";
}

export function readDeviceRoute(owner: string | null | undefined, feature: Feature = "insight"): StoredRoute | null {
  const route = resolveFeature(owner, feature);
  return typeof route === "object" ? route : null;
}

export function selectPolicy(owner: string, scope: Scope, mode: "inherit" | "managed" | "disabled") {
  if (!owner || !developerAiOn()) throw new AiProviderError("unavailable_here");
  if (mode === "inherit") localStorage.removeItem(keyFor(owner, scope));
  else localStorage.setItem(keyFor(owner, scope), JSON.stringify(mode));
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

export function restoreManaged(owner: string) {
  for (const scope of ["global", ...Object.keys(FEATURES)] as Scope[]) localStorage.removeItem(keyFor(owner, scope));
  window.dispatchEvent(new Event(ROUTE_EVENT));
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
export function saveDeviceRoute(accountId: string, request: RouteRequest, now = new Date(), scope: Scope = "insight"): StoredRoute {
  if (!developerAiOn()) throw new AiProviderError("unavailable_here");
  const meta = PROVIDER_INFO[request.provider];
  if (!accountId || !meta || !compatible(request.provider, scope) || !DEVICE_PROVIDERS.has(request.provider)) throw new AiProviderError("unsupported_capability");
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
  if (!valid(route)) throw new AiProviderError("invalid_response");
  localStorage.setItem(keyFor(accountId, scope), JSON.stringify(route));
  window.dispatchEvent(new Event(ROUTE_EVENT));
  return route;
}

export function clearDeviceRoute(accountId: string) {
  try { localStorage.removeItem(aiDeviceRouteKey(accountId)); } catch { /* nothing stored */ }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/**
 * Removes every stored route (any account on this device) that uses `provider`. Called when its key,
 * token or endpoint is saved or removed, so consent never carries over to a changed configuration.
 */
export function clearProviderRoutes(provider: AiProviderId) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key): key is string => Boolean(key?.startsWith(ROUTE_PREFIX) || key?.startsWith(scopedPrefix)));
    for (const key of keys) {
      try { if ((JSON.parse(localStorage.getItem(key) ?? "null") as { provider?: string } | null)?.provider === provider) localStorage.setItem(key, JSON.stringify("disabled")); }
      catch { localStorage.setItem(key, JSON.stringify("disabled")); }
    }
  } catch { /* storage blocked: nothing stored */ }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/** Whether the provider's current native configuration is still the one consented to. */
export function sameConfig(route: StoredRoute, current: ProviderConfig | null): boolean {

  if (!current) return false;
  if ((route.configRevision ?? null) !== (current.configRevision ?? null)) return false;
  if ((route.endpoint || needsEndpoint(route.provider)) && route.endpoint !== current.endpoint) return false;
  return true;
}

/** Calls `listener` when the route or the developer switch changes (this window or another). */
export function subscribeRoute(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key === developerAiSwitchKey || event.key.startsWith(ROUTE_PREFIX) || event.key.startsWith(scopedPrefix)) listener(); };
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
  feature?: ConversationFeature;
  owner?: string;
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
 * AI Insight 2.0 §6 (Developer AI Ledger Access): the conversation tasks hand the person's financial
 * summary (balances, flows, budgets, forecast) to the device provider. Those executions always require
 * ledgerAccess.ts's server-verified operator check plus the account's ledger switch. It is not an option
 * a caller can omit, and no caller-supplied admin flag is read: an `isAdmin`/`requireAdmin` field passed
 * in by anyone is ignored.
 *
 * Classification, rule proposals and receipt fields are not ledger access: each call sends only the
 * minimized fields the managed API accepts (a merchant label and a direction, never amounts, accounts or
 * the summary), after a per-call destination preview the person confirms (featureTasks.ts#previewRoute),
 * exactly as before §6. Research tasks send fixed synthetic fixtures only.
 */
export const readsLedger = (feature: Feature) => (conversationTasks as readonly string[]).includes(feature);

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
  return executeDevice(request.route, request.feature ?? "insight", {
    model: request.route.model, instructions: instructionsFor(request.summary, request.locale) + (request.feature ? `\nTask: ${FEATURES[request.feature]}.` : ""),
    input, signal: request.signal, onDelta: request.onDelta,
  }, request.owner, opts);
}

export interface ExecutionEvent {
  feature: Feature; provider: AiProviderId; model: string; at: string; durationMs: number;
  status: string; inputTokens?: number; outputTokens?: number;
}
const historyByOwner = new Map<string, ExecutionEvent[]>();
export function executionHistory(owner: string) { return historyByOwner.get(owner) ?? []; }

/** All personal feature executions are pinned to a selection and cancelled on route changes. */
export function executeDevice(route: StoredRoute, feature: Feature, request: AiStreamRequest,
  owner?: string, opts: DeviceAskOptions = {}): Promise<AiStreamResult> {
  return execute(route, feature, request, owner, opts, result => result);
}

export function executeStructured<T>(route: StoredRoute, feature: Feature, request: AiStreamRequest,
  owner: string | undefined, parse: (answer: unknown) => T): Promise<T> {
  return execute(route, feature, request, owner, {}, result => {
    try { return parse(JSON.parse(result.text)); } catch { throw new AiProviderError("invalid_response"); }
  });
}

async function execute<T>(route: StoredRoute, feature: Feature, request: AiStreamRequest,
  owner: string | undefined, opts: DeviceAskOptions, parse: (result: AiStreamResult) => T): Promise<T> {
  const ledger = readsLedger(feature);
  let grant: LedgerGrant | null = null;
  // For ledger features the route must belong to the account the server confirmed, whatever `owner` says.
  const subject = () => (ledger ? grant?.ownerKey : owner);
  const assertCurrent = () => {
    if (!developerAiOn()) throw new AiProviderError("unavailable_here");
    if (ledger) assertLedgerGrant(grant, owner);
    if (!compatible(route.provider, feature) || (cliProvider(route.provider) && request.task !== (feature === "statistics" ? "fixture_statistics" : "fixture_evaluation"))) {
      throw new AiProviderError("unsupported_capability");
    }
    if (cliProvider(route.provider) && (request.input.length || request.instructions)) throw new AiProviderError("unsupported_capability");
    const account = subject();
    if (account && JSON.stringify(resolveFeature(account, feature)) !== JSON.stringify(route)) {
      throw new AiProviderError("consent_required", "consent_required", "config_changed");
    }
  };
  // Re-asks the server (or the short-lived cache) for the same account; used after every await. The checks
  // right before the provider is called and right before its answer is returned always ask the server, so a
  // revoked operator never starts another send and an answer in flight at revocation is withheld.
  const reverify = async (fresh = false) => { if (ledger) grant = await verifyLedgerAccess(grant?.ownerKey ?? owner, { fresh }); };
  if (!ledger) assertCurrent();
  else if (!developerAiOn()) throw new AiProviderError("unavailable_here");
  if ([request.instructions, ...request.input.map(message => message.content)].some(sensitive)) {
    throw new AiProviderError("consent_required", "consent_required", SENSITIVE_CONTENT);
  }
  if (ledger) {
    // Nothing from the ledger is handed to a provider before the server has confirmed the operator.
    await reverify();
    assertCurrent();
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const recheck = () => { try { assertCurrent(); } catch { cancel(); } };
  const unsubscribeRoute = subscribeRoute(recheck);
  // Sign-out, account switch, a cleared verification or the ledger switch turning off stop the answer.
  const ledgerEvents = ledger ? [SESSION_EVENT, developerAiLedgerEvent, "storage"] : [];
  for (const name of ledgerEvents) window.addEventListener(name, recheck);
  const unsubscribe = () => { unsubscribeRoute(); for (const name of ledgerEvents) window.removeEventListener(name, recheck); };
  request.signal?.addEventListener("abort", cancel, { once: true });
  const started = Date.now();
  let status = "failed";
  let usage: AiStreamResult["usage"];
  try {
    if (request.signal?.aborted) throw new AiProviderError("cancelled");
    if (route.provider === "chatgpt") {
      if (!route.configRevision) {
        opts.onStaleRoute?.();
        throw new AiProviderError("consent_required", "consent_required", "config_changed");
      }
      // The native stream compares this account/model/verification revision atomically before sending.
    } else if (opts.currentConfig || !route.configRevision || !["ollama", "mlx", "lmstudio"].includes(route.provider)) {
      // Loopback model revisions bind the exact tested endpoint; native checks them atomically.
      const current = await (opts.currentConfig ?? providerConfig)(route.provider);
      if (!sameConfig(route, current)) {
        opts.onStaleRoute?.();
        throw new AiProviderError("consent_required", "consent_required", "config_changed");
      }
    }
    await reverify(true);
    assertCurrent();
    if (controller.signal.aborted) throw new AiProviderError("cancelled");
    const provider = opts.provider ?? deviceProvider(route.provider, route);
    const result = await provider.stream({ ...request, feature, model: route.model, configRevision: route.configRevision, signal: controller.signal });
    await reverify(true);
    assertCurrent();
    if (controller.signal.aborted) throw new AiProviderError("cancelled");
    if (!result.text || result.text.length > 100000) throw new AiProviderError("invalid_response");
    usage = result.usage;
    const value = parse(result);
    status = "ok";
    return value;
  } catch (error) {
    const failure = error instanceof AiProviderError ? error : nativeError(error);
    if (failure.detail === "config_changed" && route.provider === "chatgpt" && route.configRevision) opts.onStaleRoute?.();
    status = failure.code;
    throw failure;
  } finally {
    unsubscribe();
    request.signal?.removeEventListener("abort", cancel);
    const account = subject() ?? owner;
    if (account) {
      const event = { feature, provider: route.provider, model: route.model, at: new Date(started).toISOString(),
        durationMs: Date.now() - started, status, inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens };
      historyByOwner.set(account, [event, ...executionHistory(account)].slice(0, 50));
    }
  }
}
