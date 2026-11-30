// @vitest-environment jsdom
// The app's AI status request (services/aiStatus.ts): bearer token only, strict decoding.
// The read-only provider list it once fed was removed with the developer-only AI Connections decision.
import { describe, expect, it, vi } from "vitest";
import type { AiStatus } from "../src/services/aiStatus";
const { fetchAiStatus } = await import("../src/services/aiStatus");

const STATUS: AiStatus = {
  managed: { configured: true, plan_name: "Free" },
  providers: [
    { key: "billieweather", name: "BillieWeather AI", family: "managed", availability: "available", connectable: false },
    { key: "claude", name: "Claude", family: "subscription", availability: "unavailable", connectable: false },
    { key: "openclaw", name: "OpenClaw", family: "agent", availability: "experimental", connectable: true },
  ],
  connections: [{ id: 7, name: "My OpenAI", provider: "openai", model: "m", status: "active", local: false }],
  preferences: { local_only: true, managed_ai_enabled: true, allow_cloud: true, agent_read_only: false, response_locale: null },
  feature: { enabled: true, explicit: true, revision: 2, changedAt: "2026-11-29T20:00:00.000Z" },
  usage: { tokens: 1200, requests: 3 },
};

describe("AI status request", () => {
  it("makes no request when signed out", async () => {
    const fetcher = vi.fn();
    expect(await fetchAiStatus(null, fetcher as unknown as typeof fetch)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends only the bearer token and rejects malformed answers", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ unexpected: true }), { status: 200 }));
    expect(await fetchAiStatus("t", fetcher as unknown as typeof fetch)).toBeNull();
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/client\/v1\/ai$/);
    expect(init.headers).toEqual({ Accept: "application/json", Authorization: "Bearer t" });
    expect(init).toMatchObject({method: "GET", redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer"});
    expect(init.body).toBeUndefined();
  });
  it("accepts the server contract and discards unrecognized fields", async () => {
    const { feature, ...rest } = STATUS;
    const payload = {...rest, features: {ai_connections: {id: "ai_connections", enabled: feature!.enabled, explicit: feature!.explicit, revision: feature!.revision, changed_at: feature!.changedAt}},
      connections: [{...STATUS.connections[0], has_secret: true, base_url: "synthetic"}]};
    const reply = (body: unknown) => async () => new Response(JSON.stringify(body), {status: 200});
    expect(await fetchAiStatus("t", reply(payload))).toEqual(STATUS);
    for (const invalid of [{...STATUS, managed: null}, {...STATUS, usage: {requests: -1, tokens: 0}},
      {...STATUS, connections: [{...STATUS.connections[0], status: "unexpected"}]}]) {
      expect(await fetchAiStatus("t", reply(invalid))).toBeNull();
    }
    expect(await fetchAiStatus("t", async () => new Response(null, {status: 404}))).toBeNull();
  });

});
