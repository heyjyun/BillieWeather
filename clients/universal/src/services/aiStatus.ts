// Read-only status from the configured BillieWeather origin. Keep only fields rendered by Settings.
import { API_ORIGIN } from "./account";

type Availability = "available" | "experimental" | "unavailable";
type ConnectionState = "unverified" | "active" | "error" | "revoked";

export interface AiStatus {
  conversation?: {provider: string; route_key: string};
  managed: { configured: boolean; plan_name: string };
  providers: { key: string; name: string; availability: Availability; connectable: boolean }[];
  connections: { id: number; name: string; model?: string; status: ConnectionState }[];
  preferences: { local_only: boolean };
  usage: { tokens: number; requests: number };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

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
    const { key, name, availability, connectable } = row;
    if (typeof key !== "string" || typeof name !== "string" || typeof connectable !== "boolean" ||
        !(availability === "available" || availability === "experimental" || availability === "unavailable")) return null;
    providers.push({key, name, availability, connectable});
  }
  const connections: AiStatus["connections"] = [];
  for (const row of value.connections) {
    if (!record(row)) return null;
    const { id, name, model, status } = row;
    if (!count(id) || id === 0 || typeof name !== "string" || (model !== undefined && typeof model !== "string") ||
        !(status === "unverified" || status === "active" || status === "error" || status === "revoked")) return null;
    connections.push({id, name, model, status});
  }
  const chat = value.conversation;
  const conversation = record(chat) && typeof chat.provider === "string" && chat.provider.trim() &&
    typeof chat.route_key === "string" && /^[a-f0-9]{64}$/.test(chat.route_key) ? {provider: chat.provider, route_key: chat.route_key} : undefined;
  return {...(conversation ? {conversation} : {}), managed: {configured: managed.configured, plan_name: managed.plan_name}, providers, connections,
    preferences: {local_only: preferences.local_only}, usage: {requests: usage.requests, tokens: usage.tokens}};
}

export async function fetchAiStatus(token: string | null, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<AiStatus | null> {
  if (!token) return null;
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai`, {
      method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal,
    });
    return response.ok ? decode(await response.json()) : null;
  } catch {
    return null;
  }
}
