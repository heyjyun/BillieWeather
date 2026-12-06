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
/** Keyed by token: a request begun for one account is never handed to another. */
/** The token of the newest request; only its answer may become the cached one. */
let newest: string | null = null;
let pending: { token: string; promise: Promise<string | null> } | null = null;

export async function fetchInsightSuggestion(token: string | null, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!token) return null;
  if (cached && cached.token === token) return cached.suggestion;
  if (pending && pending.token === token) return pending.promise;
  newest = token;
  let promise: Promise<string | null> | undefined;
  promise = (async () => {
    try {
      const response = await fetcher(`${API_ORIGIN}/api/client/v1/insights/suggestion`, {
        method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, ...REQUEST,
      });
      if (!response.ok) return null;
      const json: unknown = await response.json();
      const suggestion = json && typeof json === "object" && "suggestion" in json && typeof (json as { suggestion: unknown }).suggestion === "string"
        ? (json as { suggestion: string }).suggestion.slice(0, 300) : null;
      // A late answer for a token that is no longer the newest request must not become the cache.
      if (newest === token) cached = { token, suggestion };
      return suggestion;
    } catch {
      return null;
    } finally {
      if (pending?.promise === promise) pending = null;
    }
  })();
  pending = { token, promise };
  return promise;
}

/** Test-only: forgets the in-memory cache between cases. */
export function resetInsightSuggestionCache() { cached = null; pending = null; newest = null; }
