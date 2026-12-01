// @vitest-environment jsdom
// Receivables Risk page and API client (src/pages/Receivables.tsx). The server is mocked; no network.
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { fetchReceivables, type ReceivablesAnalysis } from "../src/components/receivables/api";
import { useReceivablesAnalysis } from "../src/components/receivables/availability";
import { PAGE_MODULES } from "../src/App";
import { I18nProvider } from "../src/i18n";
import { Receivables } from "../src/pages/Receivables";

const analysis: ReceivablesAnalysis = {
  status: "insufficient_data", as_of: "2026-11-30", currency: "USD",
  totals: { total_receivables: "500.00", overdue: "500.00", expected_collections_90: "0.00", estimated_loss: null },
  aging: [], customers: [],
  invoices: [{ id: 1, number: "INV-7", customer_name: "Synthetic Client", currency: "USD", amount_due: "500.00", amount_due_base: "500.00",
    due_date: "2026-10-21", days_overdue: 40, classification: "overdue", probability_collect_30: null, probability_collect_60: null,
    probability_collect_90: null, estimated_collection_date: null, risk_level: "high", confidence: "insufficient_data", calibrated: false }],
  model: { name: "baseline-heuristic-v1", calibrated: false, minimum_settled_invoices: 3 },
};

const respond = (status: number, body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("returns null when the server has the feature off and sends the bearer token", async () => {
  const spy = respond(404, { error: "not_found" });
  expect(await fetchReceivables("synthetic-token")).toBeNull();
  const [, init] = spy.mock.calls[0];
  expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer synthetic-token" });
});

it("rejects an unexpected response shape", async () => {
  respond(200, { hello: "world" });
  await expect(fetchReceivables("synthetic-token")).rejects.toThrow();
});

it("shows the uncalibrated label, totals and insufficient-data probabilities", () => {
  render(<I18nProvider initial="en"><Receivables data={analysis} /></I18nProvider>);
  expect(screen.getByText(/baseline-heuristic-v1 · Uncalibrated estimate/)).toBeTruthy();
  expect(screen.getByText(/Not enough payment history yet/)).toBeTruthy();
  expect(screen.getAllByText("Insufficient data")).toHaveLength(2);
  expect(screen.getByText("Overdue (40 days overdue)")).toBeTruthy();
});

it("localizes the report in Simplified Chinese", () => {
  render(<I18nProvider initial="zh-CN"><Receivables data={analysis} /></I18nProvider>);
  expect(screen.getByRole("heading", { name: "应收账款风险" })).toBeTruthy();
  expect(screen.getByText("Synthetic Client · INV-7")).toBeTruthy();
});

it("exposes the report only after a successful response for the active session", async () => {
  expect(PAGE_MODULES.receivables).toEqual(["reports"]);
  const spy = respond(200, analysis);
  const initialProps: { token: string | null } = { token: null };
  const { result, rerender } = renderHook(({ token }) => useReceivablesAnalysis(token), {
    initialProps,
  });
  expect(result.current).toBeNull();
  expect(spy).not.toHaveBeenCalled();

  rerender({ token: "synthetic-token" });
  await waitFor(() => expect(result.current).toEqual(analysis));
  rerender({ token: null });
  expect(result.current).toBeNull();

  spy.mockResolvedValue(new Response("{}", { status: 404 }));
  rerender({ token: "different-token" });
  expect(result.current).toBeNull();
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  expect(result.current).toBeNull();
});
