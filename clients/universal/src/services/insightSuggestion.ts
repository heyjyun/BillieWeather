// AI Insight 2.0 §7: Desktop's personalized Ask Billie placeholder suggestion. Same
// Finance::InsightSuggestion service and cache Web uses — this file only fetches and caches the
// text on this device; it computes nothing itself. A failure never surfaces as an error: the
// textarea simply keeps its ordinary generic placeholder.
import { API_ORIGIN } from "./account";

const REQUEST = { credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" } as const;

/** In-memory only: cleared on reload. The server already caches the computed suggestion per person
 * for Finance::InsightSuggestion::TTL, so repeated page visits in the same session reuse this
 * without a second request, and a fresh app launch asks the (still server-cached) value again. */
let cached: { token: string; suggestion: string | null } | null = null;
let pending: Promise<string | null> | null = null;

export async function fetchInsightSuggestion(token: string | null, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!token) return null;
  if (cached && cached.token === token) return cached.suggestion;
  if (pending) return pending;
  pending = (async () => {
    try {
      const response = await fetcher(`${API_ORIGIN}/api/client/v1/insights/suggestion`, {
        method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, ...REQUEST,
      });
      if (!response.ok) return null;
      const json: unknown = await response.json();
      const suggestion = json && typeof json === "object" && "suggestion" in json && typeof (json as { suggestion: unknown }).suggestion === "string"
        ? (json as { suggestion: string }).suggestion.slice(0, 300) : null;
      cached = { token, suggestion };
      return suggestion;
    } catch {
      return null;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** Test-only: forgets the in-memory cache between cases. */
export function resetInsightSuggestionCache() { cached = null; pending = null; }
