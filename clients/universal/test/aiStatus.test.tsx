// @vitest-environment jsdom
// Settings › Connected AI Accounts in the apps: read-only, never asks for or shows a key.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { I18nProvider } from "../src/i18n";
import type { AiStatus } from "../src/services/aiStatus";

let token: string | null = "app-token";
let offline = false;
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ offline, getToken: () => token }) }));
const { AiAccountsSection } = await import("../src/settings/aiSection");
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

afterEach(() => { cleanup(); token = "app-token"; offline = false; });

describe("AI accounts in the app's Settings", () => {
  it("lists BillieWeather AI first with honest provider statuses, and has no key field", async () => {
    const load = vi.fn(async () => STATUS);
    const { container } = render(<I18nProvider initial="en"><AiAccountsSection load={load} /></I18nProvider>);
    await waitFor(() => expect(container.querySelector("[data-ai-providers]")).not.toBeNull());
    expect(load).toHaveBeenCalledWith("app-token", undefined, expect.any(AbortSignal));
    const providers = [...container.querySelectorAll("[data-ai-providers] [data-ai-provider]")].map((node) => node.getAttribute("data-ai-provider"));
    expect(providers).toEqual(["billieweather", "claude", "openclaw"]);
    expect(container.querySelector("[data-ai-provider=claude]")?.textContent).toContain("Not available");
    expect(container.querySelector("[data-ai-provider=openclaw]")?.textContent).toContain("Experimental");
    expect(container.querySelector("[data-ai-connection=\"7\"]")?.textContent).toContain("My OpenAI · Connected");
    expect(container.querySelector("[data-ai-local-only]")).not.toBeNull();
    expect(container.querySelector("input")).toBeNull();
  });

  it("makes no request when signed out and explains why", async () => {
    token = null;
    const fetcher = vi.fn();
    expect(await fetchAiStatus(null, fetcher as unknown as typeof fetch)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    const { container } = render(<I18nProvider initial="ja"><AiAccountsSection /></I18nProvider>);
    await waitFor(() => expect(container.querySelector("[data-ai-offline]")).not.toBeNull());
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

  it("removes the previous account's results during an account change and on sign-out", async () => {
    let complete: (value: AiStatus) => void = () => {};
    const load = vi.fn().mockResolvedValueOnce(STATUS).mockImplementationOnce(() => new Promise<AiStatus>(resolve => { complete = resolve; }));
    const view = () => <I18nProvider initial="en"><AiAccountsSection load={load} /></I18nProvider>;
    const {container, rerender} = render(view());
    await waitFor(() => expect(container.textContent).toContain("My OpenAI"));
    token = "other-session";
    rerender(view());
    expect(container.textContent).not.toContain("My OpenAI");
    token = null;
    rerender(view());
    complete(STATUS);
    await waitFor(() => expect(container.querySelector("[data-ai-offline]")).not.toBeNull());
    expect(container.textContent).not.toContain("My OpenAI");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not contact the website while offline and reloads when the account reconnects", async () => {
    offline = true;
    const load = vi.fn(async () => STATUS);
    const view = () => <I18nProvider initial="en"><AiAccountsSection load={load} /></I18nProvider>;
    const {container, rerender} = render(view());
    expect(container.querySelector("[data-ai-offline]")).not.toBeNull();
    expect(load).not.toHaveBeenCalled();
    offline = false;
    rerender(view());
    await waitFor(() => expect(container.textContent).toContain("My OpenAI"));
    expect(load).toHaveBeenCalledTimes(1);
  });

});
