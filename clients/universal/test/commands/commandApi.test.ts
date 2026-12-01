// What the desktop sends to interpret a command (services/commandApi.ts): exactly the typed text, the language,
// and names of accounts and categories — nothing else. fetch is MOCKED.
import { afterEach, vi } from "vitest";
import { CommandApiError, interpretCommand } from "../../src/services/commandApi";

afterEach(() => vi.unstubAllGlobals());

const input = {
  requestId: "6f1c2a52-9d7e-4f0a-8b8a-2d7a1c9e3f10", text: "我现在有多少净资产？", locale: "zh-CN", page: null,
  entities: { accounts: [{ ref: "7", name: "Chase Sapphire", type: "credit_card", currency: "USD" }], categories: ["Food & dining"] },
};

describe("commandApi", () => {
  it("sends only the command, language and entity names, with the bearer token and no cookies", async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ plan: { schema_version: "1.0", kind: "plan", steps: [{ intent: "net_worth.query", parameters: {} }] }, route: "system1_server", events: [] }), { status: 200 });
    }));
    const result = await interpretCommand("tok", input);
    expect(result).toMatchObject({ route: "system1_server", code: null, plan: { kind: "plan" } });
    const [url, init] = calls[0];
    expect(url).toMatch(/\/api\/client\/v1\/commands\/interpret$/);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(["client", "context", "entities", "input", "locale", "request_id", "schema_version"]);
    expect(body.entities).toEqual({ accounts: [{ ref: "7", name: "Chase Sapphire", type: "credit_card", currency: "USD" }], categories: ["Food & dining"] });
    expect(body.client).toBe("desktop");
  });

  it("reports why there is no plan, and maps transport failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ plan: null, route: "system2", events: [{ params: { code: "ai_not_allowed" } }] }), { status: 200 })));
    expect((await interpretCommand("tok", input)).code).toBe("ai_not_allowed");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401 })));
    await expect(interpretCommand("tok", input)).rejects.toEqual(new CommandApiError("unauthorized"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await expect(interpretCommand("tok", input)).rejects.toEqual(new CommandApiError("network"));
  });
});
