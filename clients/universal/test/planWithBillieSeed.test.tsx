// @vitest-environment jsdom
// W10: desktop apps embed the shared Ask Billie Conversation directly (unlike the website, which hands
// off to a second, global panel), so a template's "Ask Billie" action needs its own way to pre-fill that
// embedded compose box. PlanWithBillie.tsx and Conversation (AskBilliePanel.tsx) gained a seed/onSeedUsed
// pair for this; BudgetsHome's existing `askBillie(text)` already produces that seed (tested elsewhere).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { PlanWithBillie } from "../src/components/PlanWithBillie";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: { ownerId: "a", email: "a@example.test" }, getToken: () => "synthetic-a", offline: false }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const route = "a".repeat(64);
const status = () => ({
  managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], preferences: { local_only: false }, usage: { requests: 0, tokens: 0 },
  conversation: { provider: "BillieWeather AI (Test provider)", route_key: route },
  ask_billie: { permission: { state: "allowed", changed_at: null }, available: true, reason: null, financial_access: true },
});

it("pre-fills and focuses the embedded compose box from a seed, then reports it used", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(status()));
  const onSeedUsed = vi.fn();
  render(<I18nProvider><PlanWithBillie heading="Plan with Billie" placeholder="What are you planning for?" suggestions={[]}
    seed="Budget for a trip" onSeedUsed={onSeedUsed} /></I18nProvider>);
  const input = await screen.findByLabelText("What are you planning for?") as HTMLTextAreaElement;
  await waitFor(() => expect(input.value).toBe("Budget for a trip"));
  expect(document.activeElement).toBe(input);
  expect(onSeedUsed).toHaveBeenCalledTimes(1);
});

it("without a seed, the compose box starts empty and onSeedUsed is never called", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(status()));
  const onSeedUsed = vi.fn();
  render(<I18nProvider><PlanWithBillie heading="Plan with Billie" placeholder="What are you planning for?" suggestions={[]} onSeedUsed={onSeedUsed} /></I18nProvider>);
  const input = await screen.findByLabelText("What are you planning for?") as HTMLTextAreaElement;
  expect(input.value).toBe("");
  expect(onSeedUsed).not.toHaveBeenCalled();
});
