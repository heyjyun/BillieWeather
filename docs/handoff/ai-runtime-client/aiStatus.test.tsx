// @vitest-environment jsdom
// Settings › Connected AI Accounts in the apps: read-only, never asks for or shows a key.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { I18nProvider } from "../src/i18n";
import type { AiStatus } from "../src/services/aiStatus";

let token: string | null = "app-token";
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ offline: false, getToken: () => token }) }));
const { AiAccountsSection } = await import("../src/settings/aiSection");
const { fetchAiStatus } = await import("../src/services/aiStatus");

const STATUS: AiStatus = {
  managed: { name: "BillieWeather AI", configured: true, plan: "free", plan_name: "Free", billing_enabled: false },
  providers: [
    { key: "billieweather", name: "BillieWeather AI", family: "managed", availability: "available", connectable: false },
    { key: "claude", name: "Claude", family: "subscription", availability: "unavailable", connectable: false },
    { key: "openclaw", name: "OpenClaw", family: "agent", availability: "experimental", connectable: true },
  ],
  connections: [{ id: 7, provider: "openai", name: "My OpenAI", model: "m", status: "active", local: false }],
  preferences: { local_only: true, allow_cloud: false, managed_ai_enabled: true },
  usage: { tokens: 1200, requests: 3, cost_micros: 0 },
};

afterEach(() => { cleanup(); token = "app-token"; });

describe("AI accounts in the app's Settings", () => {
  it("lists BillieWeather AI first with honest provider statuses, and has no key field", async () => {
    const load = vi.fn(async () => STATUS);
    const { container } = render(<I18nProvider initial="en"><AiAccountsSection load={load} /></I18nProvider>);
    await waitFor(() => expect(container.querySelector("[data-ai-providers]")).not.toBeNull());
    expect(load).toHaveBeenCalledWith("app-token");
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
    expect(init.body).toBeUndefined();
  });
});
