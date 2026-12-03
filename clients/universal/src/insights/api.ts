// Desktop client for GET/POST api/client/v1/insights/* (docs/architecture/ai-insight-2-contract.md).
// Same bearer-token convention as services/commandApi.ts. The routes themselves are being built in a
// parallel workstream (claude-fd7461fa-be) and may not exist yet — every call here fails closed
// (InsightsApiError("unavailable")) rather than throwing an unhandled error, so the UI can show an
// empty/unavailable state instead of crashing while that lands.
import {API_ORIGIN} from "../services/account";
import type {InsightCardData, InsightEventKind, InsightRating, InsightFeedback, InsightsClient, LearningOverview} from "./types";

export class InsightsApiError extends Error {
  constructor(readonly code: "unauthorized" | "network" | "unavailable" | "failed") {
    super(code);
    this.name = "InsightsApiError";
  }
}

async function call(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/api/client/v1/insights${path}`, {
      ...init,
      headers: {Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...init.headers},
      credentials: "omit",
      redirect: "error",
    });
  } catch {
    throw new InsightsApiError("network");
  }
  if (response.status === 401) throw new InsightsApiError("unauthorized");
  if (response.status === 404) throw new InsightsApiError("unavailable");
  if (!response.ok) throw new InsightsApiError("failed");
  return response;
}

export function createInsightsClient(token: string): InsightsClient {
  return {
    async listCards(view, filters = {}) {
      const params = new URLSearchParams({view, ...filters});
      const response = await call(token, `/cards?${params.toString()}`);
      const body = (await response.json().catch(() => null)) as {cards?: InsightCardData[]} | null;
      return body?.cards ?? [];
    },
    async recordEvent(id: string, kind: InsightEventKind) {
      await call(token, `/cards/${encodeURIComponent(id)}/events`, {method: "POST", body: JSON.stringify({kind})});
    },
    async rate(id: string, rating: InsightRating, reasons: string[], note: string) {
      const response = await call(token, `/cards/${encodeURIComponent(id)}/rating`, {method: "PUT", body: JSON.stringify({rating, reasons, note})});
      const body = (await response.json().catch(() => null)) as {feedback?: InsightFeedback} | null;
      return body?.feedback ?? {rating, reasons, note};
    },
    async withdrawRating(id: string) {
      await call(token, `/cards/${encodeURIComponent(id)}/rating`, {method: "DELETE"});
    },
    async getLearning() {
      const response = await call(token, "/learning");
      return (await response.json()) as LearningOverview;
    },
    async rejectCandidate(matchKey: string) {
      const response = await call(token, "/learning/candidates/reject", {method: "POST", body: JSON.stringify({match_key: matchKey})});
      return (await response.json()) as LearningOverview;
    },
  };
}
