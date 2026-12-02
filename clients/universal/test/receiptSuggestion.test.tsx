// @vitest-environment jsdom
import { CategoryTree } from "@billie/finance-core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../src/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { ReceiptSuggestion } from "../src/components/ReceiptSuggestion";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: { ownerId: "fixture" }, getToken: () => "synthetic-session" }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requires a reviewed destination and separate approval before changing a receipt field", async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ assignments: [{ key: "1", category: "Food" }] })));
  vi.stubGlobal("fetch", request);
  const tree = new CategoryTree([{ name: "Food", parent: null, key: null, kind: "expense", sortOrder: 0, hidden: false, expanded: true }]);
  const choose = vi.fn();
  render(<I18nProvider initial="en"><ReceiptSuggestion merchant="Fixture Coffee #1234" direction="purchase" tree={tree} choose={choose} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Preview AI category suggestion" }));
  expect(await screen.findByText(/Send “Fixture Coffee”.*BillieWeather-managed AI/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and request suggestion" }));
  const apply = await screen.findByRole("button", { name: "Use suggested category · Food" });
  expect(choose).not.toHaveBeenCalled();
  const [, init] = (request.mock.calls as unknown as Array<[string, RequestInit]>)[0];
  expect(JSON.parse(String(init.body))).toEqual({
    consent: true, categories: ["Food"], items: [{ key: "1", description: "Fixture Coffee", direction: "out" }],
  });
  fireEvent.click(apply);
  expect(choose).toHaveBeenCalledWith("Food");
});
