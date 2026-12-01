// The apps' decoder for GET /api/client/v1/ai (src/services/aiStatus.ts) against the trimmed BillieWeather
// AI response of current servers: no provider catalog, no connections, no AI Connections switch
// (docs/architecture/ai-architecture-v2.md §4). Fields older servers still send are ignored.
import { describe, expect, it } from "vitest";
import * as aiStatus from "../src/services/aiStatus";

const { fetchAiStatus } = aiStatus;
const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const ROUTE = "a".repeat(64);
const TRIMMED = {
  conversation: { provider: "BillieWeather AI (OpenAI)", route_key: ROUTE },
  managed: { name: "BillieWeather AI", configured: true, plan: "free", plan_name: "Free", renewal: "free", usage: { tokens: 0, requests: 0, cost_micros: 0 }, billing_enabled: false },
  preferences: { managed_ai_enabled: true, agent_read_only: false, monthly_token_limit: null, monthly_spend_limit_micros: null, response_locale: "ja" },
  usage: { tokens: 12, requests: 1, cost_micros: 0 },
};
const DECODED = {
  conversation: { provider: "BillieWeather AI (OpenAI)", route_key: ROUTE },
  managed: { configured: true, plan_name: "Free" },
  preferences: { local_only: false, managed_ai_enabled: true, allow_cloud: true, agent_read_only: false, response_locale: "ja" },
  usage: { tokens: 12, requests: 1 },
};

describe("BillieWeather AI status from current servers", () => {
  it("accepts a response without providers, connections, switch or retired preferences", async () => {
    expect(await fetchAiStatus("t", reply(TRIMMED))).toEqual(DECODED);
  });

  it("ignores the provider catalog, connections and switch an older server sends", async () => {
    const older = { ...TRIMMED, providers: [{ key: "claude", name: "Claude" }], connections: [{ id: 7, name: "My OpenAI" }],
      features: { ai_connections: { id: "ai_connections", enabled: true, explicit: true, revision: 2 } },
      preferences: { ...TRIMMED.preferences, local_only: false, allow_cloud: true } };
    const status = await fetchAiStatus("t", reply(older));
    expect(status).toEqual(DECODED);
    expect(JSON.stringify(status)).not.toMatch(/claude|My OpenAI|ai_connections/i);
  });

  it("still rejects malformed answers", async () => {
    expect(await fetchAiStatus("t", reply({ ...TRIMMED, preferences: { ...TRIMMED.preferences, local_only: "yes" } }))).toBeNull();
    expect(await fetchAiStatus("t", reply({ ...TRIMMED, managed: null }))).toBeNull();
    expect(await fetchAiStatus("t", reply({ ...TRIMMED, usage: { requests: -1, tokens: 0 } }))).toBeNull();
  });

  it("has no AI Connections switch write", () => {
    expect(Object.keys(aiStatus).sort()).toEqual(["fetchAiStatus", "writeAiResponseLocale", "writeAskBilliePermission"]);
  });
});
