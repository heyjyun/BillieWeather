// Read-only AI status for Settings › Connected AI Accounts (GET /api/client/v1/ai). The server never
// returns a credential; connections, preferences and plans are managed on the website.
import { API_ORIGIN } from "./account";

export interface AiProviderStatus {
  key: string;
  name: string;
  family: string;
  availability: "available" | "experimental" | "unavailable";
  connectable: boolean;
}

export interface AiConnectionStatus {
  id: number;
  provider: string;
  name: string;
  model?: string;
  status: "unverified" | "active" | "error" | "revoked";
  local: boolean;
}

export interface AiStatus {
  managed: { name: string; configured: boolean; plan: string; plan_name: string; billing_enabled: boolean };
  providers: AiProviderStatus[];
  connections: AiConnectionStatus[];
  preferences: { local_only: boolean; allow_cloud: boolean; managed_ai_enabled: boolean };
  usage: { tokens: number; requests: number; cost_micros: number };
}

/** The status, or null when signed out, offline, or the server is older than this feature. */
export async function fetchAiStatus(token: string | null, fetcher: typeof fetch = fetch): Promise<AiStatus | null> {
  if (!token) return null;
  try {
    const response = await fetcher(`${API_ORIGIN}/api/client/v1/ai`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store",
    });
    if (!response.ok) return null;
    const json = (await response.json()) as AiStatus;
    return Array.isArray(json?.providers) && Array.isArray(json?.connections) ? json : null;
  } catch {
    return null;
  }
}
