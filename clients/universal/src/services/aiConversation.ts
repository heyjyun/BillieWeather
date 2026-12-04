// Only the conversation the person types is sent. The server applies its own website-ledger permissions.
import { API_ORIGIN } from "./account";

/** turnToken: the server's signature on a general-mode answer; without it the server drops that answer from context. */
export type ChatMessage = {role: "user" | "assistant"; content: string; turnToken?: string};
/** notices: fixed server texts (e.g. "collection probabilities are uncalibrated estimates"); disclaimer: tax disclaimer. */
/** financial: the server used the person's records for this answer (its decision, from the account permission). */
export type ChatAnswer = {answer: string; provider: string; financial: boolean; turnToken?: string; tokens?: number; costMicros?: number; costKind?: "actual" | "estimated"; sources: string[]; notices: string[]; disclaimer?: string;
  layout?: unknown; response?: unknown; monthly?: {currency: string; rows: {month: string; income: string; expenses: string}[]}};

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export async function askWebsiteLedger(token: string, routeKey: string, messages: ChatMessage[], signal: AbortSignal, consumeStream?: (response: Response) => Promise<unknown>): Promise<ChatAnswer> {
  const response = await fetch(`${API_ORIGIN}/api/client/v1/ai/ask`, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal,
    headers: {Accept: consumeStream ? "text/event-stream" : "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}`},
    body: JSON.stringify({consent: true, route_key: routeKey, messages: messages.slice(-12).map(({role, content, turnToken}) => (turnToken ? {role, content, turn_token: turnToken} : {role, content}))}),
  });
  if (!response.ok) throw new Error(response.status === 409 ? "route_changed" : response.status === 403 ? "permission_required" : "unavailable");
  const json: unknown = consumeStream && response.headers?.get("Content-Type")?.startsWith("text/event-stream")
    ? await consumeStream(response) : await response.json();
  if (!record(json) || typeof json.answer !== "string" || !json.answer.trim() || typeof json.provider !== "string") throw new Error("invalid_result");
  const usage = record(json.usage) ? json.usage : {};
  const sources: string[] = [];
  if (Array.isArray(json.sources)) for (const source of json.sources) {
    if (!record(source) || typeof source.url !== "string") continue;
    if (!source.url.startsWith("/app/transactions")) continue;
    const url = new URL(source.url, API_ORIGIN);
    if (url.origin === API_ORIGIN && url.pathname === "/app/transactions") sources.push(url.href);
  }
  const notices = Array.isArray(json.notice_texts)
    ? json.notice_texts.filter((item): item is string => typeof item === "string" && item.trim().length > 0 && item.length <= 300).slice(0, 5) : [];
  const cost = usage.cost_kind === "unknown" ? undefined : count(usage.estimated_cost_micros);
  const result: ChatAnswer = {answer: json.answer, provider: json.provider, financial: json.financial_context === true, tokens: count(usage.tokens), costMicros: cost, costKind: cost === undefined ? undefined : (usage.cost_kind === "actual" ? "actual" : "estimated"), sources, notices};
  if (typeof json.turn_token === "string" && /^[0-9a-f]{64}$/.test(json.turn_token)) result.turnToken = json.turn_token;
  if (typeof json.disclaimer === "string" && json.disclaimer.trim() && json.disclaimer.length <= 500) result.disclaimer = json.disclaimer;
  if (json.layout !== undefined) result.layout = json.layout;
  // billie-response/1 blocks; validated block by block by the shared renderer (public/billie-response.mjs).
  if (record(json.response)) result.response = json.response;
  const summary = json.monthly_summary;
  if (record(summary) && typeof summary.currency === "string" && Array.isArray(summary.monthly)) {
    const rows = summary.monthly.flatMap(row => record(row) && typeof row.month === "string" && typeof row.income === "string" && typeof row.expenses === "string"
      ? [{month: row.month, income: row.income, expenses: row.expenses}] : []);
    if (rows.length) result.monthly = {currency: summary.currency, rows};
  }
  return result;
}
