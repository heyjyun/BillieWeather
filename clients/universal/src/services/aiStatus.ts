// BillieWeather AI status from the configured BillieWeather origin: whether Ask Billie can answer and who
// processes it, the plan, the person's AI settings and usage. Keep only fields that are rendered. Never
// contains a credential. Public servers return no provider catalog, no connections and no AI Connections
// switch (docs/architecture/ai-architecture-v2.md §4); anything like that from an older server is
// ignored. The account settings the apps change here: the AI response language, and Ask Billie's
// account-level financial-data permission (shared with the website; the server enforces it).
import { API_ORIGIN } from "./account";

export interface AiStatus {
  conversation?: {provider: string; route_key: string};
  managed: { configured: boolean; plan_name: string };
  /** local_only and allow_cloud are retired; current servers always report false and true. */
  preferences: { local_only: boolean; managed_ai_enabled: boolean; allow_cloud: boolean; agent_read_only: boolean; response_locale: string | null };
  usage: { tokens: number; requests: number };
  /** Suggested Ask Billie questions, localized by the server; only present while Ask Billie (global) is on. */
  suggestions?: string[];
  /** Ask Billie's account permission and availability; absent from servers before 2026-12-01. */
  askBillie?: AskBillieState;
}

export type AskBillieState = {
  permission: "not_configured" | "allowed" | "denied";
  available: boolean;
  reason: "service_unavailable" | "ai_disabled" | "permission_required" | "limit_reached" | "unavailable" | null;
  financialAccess: boolean;
};

const PERMISSIONS = ["not_configured", "allowed", "denied"] as const;
const REASONS = ["service_unavailable", "ai_disabled", "permission_required", "limit_reached", "unavailable"] as const;

function decodeAskBillie(value: unknown): AskBillieState | undefined {
  if (!record(value) || !record(value.permission) || typeof value.available !== "boolean") return undefined;
  const permission = PERMISSIONS.find((state) => state === (value.permission as Record<string, unknown>).state);
  if (!permission) return undefined;
  const reason = REASONS.find((code) => code === value.reason) ?? (value.available ? null : "unavailable");
  return { permission, available: value.available, reason, financialAccess: value.financial_access === true };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

function decode(value: unknown): AiStatus | null {
  if (!record(value)) return null;
  const { managed, preferences, usage } = value;
  if (!record(managed) || typeof managed.configured !== "boolean" || typeof managed.plan_name !== "string" ||
      !record(preferences) || (preferences.local_only !== undefined && typeof preferences.local_only !== "boolean") ||
      !record(usage) || !count(usage.requests) || !count(usage.tokens)) return null;
  const chat = value.conversation;
  const conversation = record(chat) && typeof chat.provider === "string" && chat.provider.trim() &&
    typeof chat.route_key === "string" && /^[a-f0-9]{64}$/.test(chat.route_key) ? {provider: chat.provider, route_key: chat.route_key} : undefined;
  const responseLocale = typeof preferences.response_locale === "string" ? preferences.response_locale : null;
  const suggestions = Array.isArray(value.suggestions)
    ? value.suggestions.filter((item): item is string => typeof item === "string" && item.trim().length > 0 && item.length <= 200).slice(0, 8) : [];
  const askBillie = decodeAskBillie(value.ask_billie);
  return {...(conversation ? {conversation} : {}), ...(suggestions.length ? {suggestions} : {}), ...(askBillie ? {askBillie} : {}), managed: {configured: managed.configured, plan_name: managed.plan_name},
    preferences: {local_only: preferences.local_only === true, managed_ai_enabled: preferences.managed_ai_enabled === true, allow_cloud: flag(preferences.allow_cloud, true),
      agent_read_only: flag(preferences.agent_read_only, false), response_locale: responseLocale},
    usage: {requests: usage.requests, tokens: usage.tokens}};
}

const REQUEST = { credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" } as const;

export async function fetchAiStatus(token: string | null, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<AiStatus | null> {
  if (!token) return null;
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai`, {
      method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, ...REQUEST, signal,
    });
    return response.ok ? decode(await response.json()) : null;
  } catch {
    return null;
  }
}

/** Settings › Language › AI responses. `null` follows the interface language. */
export async function writeAiResponseLocale(token: string, locale: string | null, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai/language`, {
      method: "PATCH", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ response_locale: locale }), ...REQUEST,
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Ask Billie's financial-data permission for this account (first-use prompt and Settings). Returns the new state. */
export async function writeAskBilliePermission(token: string, state: "allowed" | "denied", fetcher: typeof fetch = fetch): Promise<AskBillieState | null> {
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai/ask_billie_permission`, {
      method: "PATCH", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ state }), ...REQUEST,
    });
    if (!response.ok) return null;
    const json: unknown = await response.json();
    return record(json) ? decodeAskBillie(json.ask_billie) ?? null : null;
  } catch {
    return null;
  }
}
