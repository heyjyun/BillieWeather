// @vitest-environment jsdom
// Settings › Account Settings › Plan & Credits in the apps (contract billie-credits/1, mocked server).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import copy from "../src/i18n/billieCredits.json";
import { I18nProvider, LOCALES } from "../src/i18n";
import { visibleSections } from "../src/settings/registry";
import { PlanCreditsSection } from "../src/settings/PlanCreditsSection";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ getToken: () => "token-1" }) }));

const summary = (founding: boolean) => ({
  contract: "billie-credits/1", available: 120, reserved: 5, consumed: 0, issued: 125, pending_rewards: 30, pending_claims: 1,
  breakdown: [{ source: "contribution", issued: 125, available: 120, reserved: 5, consumed: 0 }],
  expiry: { enabled: false, next_expiring_at: null }, membership: { founding_member: founding, contribution_rewards: founding },
  contributions: { earned: 125, validated: 2, issued: 2 }, get_credits: { available: false, reason: "not_activated" },
});

function mockServer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const payload = url.includes("/entries") ? { entries: [{ id: "e1", kind: "issue", units: 125, source: "contribution", feature: null, created_at: "2026-12-03T00:00:00Z" }] }
      : url.includes("/rewards") ? { rewards: [{ id: "c1", status: "pending", quoted_units: 30, approved_units: null, created_at: "2026-12-03T00:00:00Z" }] } : body;
    return new Response(JSON.stringify(payload), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Plan & Credits (apps)", () => {
  it("is listed at the end of Account Settings", () => {
    expect(visibleSections("account", false).map((section) => section.id).at(-1)).toBe("plan_credits");
    expect(visibleSections("features", false).map((section) => section.id)).not.toContain("plan_credits");
  });

  it("shows balances, history, a disabled Get Credits entry and the Founding Member panel", async () => {
    const fetchMock = mockServer(summary(true));
    render(<I18nProvider initial="en"><PlanCreditsSection /></I18nProvider>);
    await waitFor(() => expect(screen.getByTestId("credits-available").textContent).toBe("120"));
    expect((fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
    expect(screen.getByText("Help shape the future of BillieWeather.")).toBeTruthy();
    expect(screen.getByText("Answer & Earn Credits")).toBeTruthy();
    expect(screen.getByText(/Exclusive to Founding Members/)).toBeTruthy();
    expect(screen.getByText("You're not just using Billie. You're helping build it.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Get Credits" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Your credits do not expire.")).toBeTruthy();
  });

  it("shows no Founding Member panel to ordinary users and nothing when the server has credits off", async () => {
    mockServer(summary(false));
    const { container, unmount } = render(<I18nProvider initial="ja"><PlanCreditsSection /></I18nProvider>);
    await waitFor(() => expect(screen.getByText(copy.ja.heading)).toBeTruthy());
    expect(container.querySelector("#settings-founding-member")).toBeNull();
    unmount();
    mockServer({ error: "not_found" }, 404);
    const off = render(<I18nProvider initial="en"><PlanCreditsSection /></I18nProvider>);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(off.container.innerHTML).toBe("");
  });

  it("is translated into every app language", () => {
    for (const locale of LOCALES) {
      const strings = (copy as Record<string, Record<string, unknown>>)[locale];
      expect(strings, locale).toBeTruthy();
      expect(Object.keys(strings).sort()).toEqual(Object.keys(copy.en).sort());
    }
  });
});
