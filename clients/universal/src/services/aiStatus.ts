// AI status from the configured BillieWeather origin, for Settings and the AI Connections page. Keep only
// fields that are rendered. Never contains a credential. The apps change two account settings here:
// the AI Connections switch (always with the revision they last saw, so a stale device cannot overwrite
// a newer choice) and the AI response language.
import { API_ORIGIN } from "./account";

type Availability = "available" | "experimental" | "unavailable";
type ConnectionState = "unverified" | "active" | "error" | "revoked";

/** Settings › Features & Sidebar › AI Connections, as the server holds it. */
export interface AiFeatureState { enabled: boolean; explicit: boolean; revision: number; changedAt: string | null }

export interface AiStatus {
  conversation?: {provider: string; route_key: string};
  managed: { configured: boolean; plan_name: string };
  providers: { key: string; name: string; family: string; availability: Availability; connectable: boolean }[];
  connections: { id: number; name: string; provider: string; model?: string; status: ConnectionState; local: boolean }[];
  preferences: { local_only: boolean; managed_ai_enabled: boolean; allow_cloud: boolean; agent_read_only: boolean; response_locale: string | null };
  /** Null when the website predates the AI Connections switch. */
  feature: AiFeatureState | null;
  usage: { tokens: number; requests: number };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function decodeFeature(value: unknown): AiFeatureState | null {
  if (!record(value) || value.id !== "ai_connections" || typeof value.enabled !== "boolean" || typeof value.explicit !== "boolean" || !count(value.revision)) return null;
  const changedAt = typeof value.changed_at === "string" ? value.changed_at : null;
  return { enabled: value.enabled, explicit: value.explicit, revision: value.revision, changedAt };
}

const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

function decode(value: unknown): AiStatus | null {
  if (!record(value)) return null;
  const { managed, preferences, usage } = value;
  if (!record(managed) || typeof managed.configured !== "boolean" || typeof managed.plan_name !== "string" ||
      !record(preferences) || typeof preferences.local_only !== "boolean" ||
      !record(usage) || !count(usage.requests) || !count(usage.tokens) ||
      !Array.isArray(value.providers) || !Array.isArray(value.connections)) return null;

  const providers: AiStatus["providers"] = [];
  for (const row of value.providers) {
    if (!record(row)) return null;
    const { key, name, availability, connectable, family } = row;
    if (typeof key !== "string" || typeof name !== "string" || typeof connectable !== "boolean" ||
        !(availability === "available" || availability === "experimental" || availability === "unavailable")) return null;
    providers.push({key, name, family: typeof family === "string" ? family : "", availability, connectable});
  }
  const connections: AiStatus["connections"] = [];
  for (const row of value.connections) {
    if (!record(row)) return null;
    const { id, name, model, status, provider, local } = row;
    if (!count(id) || id === 0 || typeof name !== "string" || (model !== undefined && typeof model !== "string") ||
        !(status === "unverified" || status === "active" || status === "error" || status === "revoked")) return null;
    connections.push({id, name, provider: typeof provider === "string" ? provider : "", model, status, local: local === true});
  }
  const chat = value.conversation;
  const conversation = record(chat) && typeof chat.provider === "string" && chat.provider.trim() &&
    typeof chat.route_key === "string" && /^[a-f0-9]{64}$/.test(chat.route_key) ? {provider: chat.provider, route_key: chat.route_key} : undefined;
  const features = value.features;
  const responseLocale = typeof preferences.response_locale === "string" ? preferences.response_locale : null;
  return {...(conversation ? {conversation} : {}), managed: {configured: managed.configured, plan_name: managed.plan_name}, providers, connections,
    preferences: {local_only: preferences.local_only, managed_ai_enabled: flag(preferences.managed_ai_enabled, true), allow_cloud: flag(preferences.allow_cloud, true),
      agent_read_only: flag(preferences.agent_read_only, false), response_locale: responseLocale},
    feature: record(features) ? decodeFeature(features.ai_connections) : null,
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

export type FeatureWrite = { ok: true; feature: AiFeatureState } | { ok: false; reason: "stale"; feature: AiFeatureState } | { ok: false; reason: "failed" };

/** Turns AI Connections on or off for the account. A stale `expectedRevision` returns the newer state. */
export async function writeAiConnections(token: string, enabled: boolean, expectedRevision: number, fetcher: typeof fetch = fetch): Promise<FeatureWrite> {
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai/features`, {
      method: "PATCH", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ enabled, expected_revision: expectedRevision }), ...REQUEST,
    });
    const reply: unknown = await response.json().catch(() => null);
    const feature = record(reply) ? decodeFeature(reply.feature) : null;
    if (response.ok && feature) return { ok: true, feature };
    if (response.status === 409 && feature) return { ok: false, reason: "stale", feature };
    return { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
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
