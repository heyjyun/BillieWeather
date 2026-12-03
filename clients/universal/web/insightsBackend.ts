// Web's WebInsightsClient: GET/PUT/DELETE/POST /app/insights/* (Rails session + CSRF, same-origin).
// docs/architecture/ai-insight-2-contract.md; the desktop equivalent is src/insights/api.ts (bearer token).
import type {CommandEvent} from "@billie/commands";
import type {InsightCardData, InsightEventKind, InsightFeedback, InsightRating, InsightsClient, LearningOverview} from "../src/insights/types";

const csrf = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";

async function call(url: string, method: string, body?: unknown): Promise<Response> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: {"Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": csrf()},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok && response.status !== 404) throw new Error(`insights request failed: ${response.status}`);
  return response;
}

export function webInsightsClient(basePath = "/app/insights"): InsightsClient {
  return {
    async listCards(view, filters = {}) {
      const params = new URLSearchParams({view, ...filters});
      const response = await call(`${basePath}/cards?${params.toString()}`, "GET");
      if (response.status === 404) return [];
      const body = (await response.json().catch(() => null)) as {cards?: InsightCardData[]} | null;
      return body?.cards ?? [];
    },
    async recordEvent(id: string, kind: InsightEventKind) {
      await call(`${basePath}/cards/${encodeURIComponent(id)}/events`, "POST", {kind});
    },
    async rate(id: string, rating: InsightRating, reasons: string[], note: string) {
      const response = await call(`${basePath}/cards/${encodeURIComponent(id)}/rating`, "PUT", {rating, reasons, note});
      const body = (await response.json().catch(() => null)) as {feedback?: InsightFeedback} | null;
      return body?.feedback ?? {rating, reasons, note};
    },
    async withdrawRating(id: string) {
      await call(`${basePath}/cards/${encodeURIComponent(id)}/rating`, "DELETE");
    },
    async getLearning() {
      const response = await call(`${basePath}/learning`, "GET");
      return (await response.json()) as LearningOverview;
    },
    async rejectCandidate(matchKey: string) {
      const response = await call(`${basePath}/learning/candidates/reject`, "POST", {match_key: matchKey});
      return (await response.json()) as LearningOverview;
    },
    async proposeAction(id: string) {
      const response = await call(`${basePath}/cards/${encodeURIComponent(id)}/propose_action`, "POST", {});
      return (await response.json()) as {events: CommandEvent[]; card: InsightCardData};
    },
    async confirmAction(id: string, executionId: string, token: string, acknowledged: boolean) {
      const response = await call(`${basePath}/cards/${encodeURIComponent(id)}/confirm_action`, "POST", {execution_id: executionId, token, acknowledged});
      return (await response.json()) as {events: CommandEvent[]; card: InsightCardData};
    },
  };
}
