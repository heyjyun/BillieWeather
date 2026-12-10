// @vitest-environment jsdom
// Receivables Risk page and API client (src/pages/Receivables.tsx). The server is mocked; no network.
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { fetchReceivables, type ReceivablesAnalysis } from "../src/components/receivables/api";
import { useReceivablesAnalysis } from "../src/components/receivables/availability";
import { PAGE_MODULES } from "../src/App";
import { I18nProvider } from "../src/i18n";
import receivablesMessages from "../src/i18n/receivables.json";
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

it("shows pending payment matches, a payment promise, customer intelligence and prediction performance read-only", () => {
  const withIntelligence: ReceivablesAnalysis = {
    ...analysis,
    status: "ok",
    invoices: [{ ...analysis.invoices[0], promised_payment_on: "2026-12-10" }],
    customers: [{ id: 1, name: "Synthetic Client", outstanding: "500.00", risk_level: "high", confidence: "low",
      history: { status: "sufficient", settled_count: 6 },
      intelligence: { promise_fulfillment_rate: 0.75, write_off_rate: 0, recent_behavior: "deteriorating", observations: [{ key: "typical_delay", params: { low: 2, high: 8 } }] } }],
    pending_payment_matches: [{ id: 9, invoice_id: 1, customer_name: "Synthetic Client", transaction_description: "Incoming wire", transaction_amount: "500.00", transaction_booked_on: "2026-11-29" }],
    evaluation: {
      model_version: "baseline-heuristic-v1", generated_predictions: 12, scored_predictions: 10, prediction_coverage: 0.8333,
      by_horizon: {
        "30": { status: "ok", sample_size: 10, brier_score: 0.18, predicted_collection_rate: 0.7, observed_collection_rate: 0.6, estimated_loss: "50.00", realized_loss: "20.00" },
        "60": { status: "insufficient_data", sample_size: 3 },
        "90": { status: "insufficient_data", sample_size: 3 },
      },
    },
  };
  render(<I18nProvider initial="en"><Receivables data={withIntelligence} /></I18nProvider>);
  expect(screen.getByText(/Payment matches to review \(1\)/)).toBeTruthy();
  expect(screen.getByText(/Promised Dec 10, 2026/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Customer Intelligence" })).toBeTruthy();
  expect(screen.getByText(/Recent payments have been later than usual for this customer/)).toBeTruthy();
  expect(screen.getByText(/75% of payment promises kept/)).toBeTruthy();
  expect(screen.getByText(/Typically pays 2–8 days late/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Prediction Performance & Learning" })).toBeTruthy();
  expect(screen.getByText(/10 of 12 predictions were scored/)).toBeTruthy();
  expect(screen.getByText(/Brier score: 0.18/)).toBeTruthy();
  expect(screen.getByText(/60-day outlook: Not enough resolved predictions yet to measure performance./)).toBeTruthy();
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
  expect(result.current.data).toBeNull();
  expect(spy).not.toHaveBeenCalled();

  rerender({ token: "synthetic-token" });
  await waitFor(() => expect(result.current.data).toEqual(analysis));
  rerender({ token: null });
  expect(result.current.data).toBeNull();

  spy.mockResolvedValue(new Response("{}", { status: 404 }));
  rerender({ token: "different-token" });
  expect(result.current.data).toBeNull();
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  expect(result.current.data).toBeNull();
});

it("refresh() re-fetches the analysis, e.g. after a write action", async () => {
  const spy = respond(200, analysis);
  const { result } = renderHook(() => useReceivablesAnalysis("synthetic-token"));
  await waitFor(() => expect(result.current.data).toEqual(analysis));
  expect(spy).toHaveBeenCalledTimes(1);

  result.current.refresh();
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
});

describe("write actions (Desktop parity with the website)", () => {
  const withActionableState: ReceivablesAnalysis = {
    ...analysis,
    status: "ok",
    invoices: [{ ...analysis.invoices[0], prediction_snapshot_id: 42 }],
    pending_payment_matches: [{ id: 9, invoice_id: 1, customer_name: "Synthetic Client", transaction_description: "Incoming wire", transaction_amount: "500.00", transaction_booked_on: "2026-11-29" }],
  };

  it("records a payment only after the amount is entered and the action is explicitly submitted (not on a single click)", async () => {
    const onChanged = vi.fn();
    const spy = respond(200, { invoice: { id: 1, promised_payment_on: null, promised_payment_amount: null, collection_hold_until: null, hold_reason: null } });
    render(<I18nProvider initial="en"><Receivables data={withActionableState} token="synthetic-token" onChanged={onChanged} /></I18nProvider>);

    fireEvent.click(screen.getAllByText("Record payment")[0]);
    // Opening the form alone must not have sent anything yet — a real amount and an explicit submit are required.
    expect(spy).not.toHaveBeenCalled();
    const amountInput = screen.getByLabelText("Amount received") as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: "200.00" } });

    fireEvent.click(screen.getByText("Record payment", { selector: "button.bw-button" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const [url, init] = spy.mock.calls[0];
    expect(String(url)).toContain("/api/client/v1/finance/receivable_invoices/1/payment");
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ amount: "200.00" });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await screen.findByText("Payment recorded.")).toBeTruthy();
  });

  // PWA-156: the answer to a recorded payment can be lost. The retry must carry the first attempt's id, so the
  // server records the payment once; a different payment, or an equal one entered after a success, gets a new id.
  it("retries a payment with the same client request id, and uses a new id for a different or a later payment", async () => {
    const ok = () => new Response(JSON.stringify({ invoice: { id: 1, promised_payment_on: null, promised_payment_amount: null, collection_hold_until: null, hold_reason: null } }), { status: 200 });
    const spy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("network")).mockRejectedValueOnce(new TypeError("network"))
      .mockImplementation(async () => ok());
    render(<I18nProvider initial="en"><Receivables data={withActionableState} token="synthetic-token" onChanged={() => {}} /></I18nProvider>);
    const sentId = (call: number) => (JSON.parse((spy.mock.calls[call][1] as RequestInit).body as string) as { client_request_id: string }).client_request_id;
    const submit = async (calls: number) => {
      fireEvent.click(screen.getByText("Record payment", { selector: "button.bw-button" }));
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect((screen.queryByText("Record payment", { selector: "button.bw-button" }) as HTMLButtonElement | null)?.disabled).not.toBe(true));
    };

    fireEvent.click(screen.getAllByText("Record payment")[0]);
    fireEvent.change(screen.getByLabelText("Amount received"), { target: { value: "200.00" } });
    await submit(1); // lost
    await submit(2); // lost again
    expect(sentId(0)).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,63}$/);
    expect(sentId(1)).toBe(sentId(0));

    fireEvent.change(screen.getByLabelText("Amount received"), { target: { value: "150.00" } });
    await submit(3); // a different payment, recorded
    expect(sentId(2)).not.toBe(sentId(0));
    expect(await screen.findByText("Payment recorded.")).toBeTruthy();

    fireEvent.click(screen.getAllByText("Record payment")[0]);
    await submit(4); // the same amount again, entered after the success: a second instalment, not a retry
    expect(sentId(3)).not.toBe(sentId(2));
  });

  it("sends prediction feedback tied to the exact snapshot id shown for that invoice, never a stale or guessed one", async () => {
    const spy = respond(201, { id: 7 });
    render(<I18nProvider initial="en"><Receivables data={withActionableState} token="synthetic-token" onChanged={() => {}} /></I18nProvider>);
    fireEvent.click(screen.getByText("Prediction feedback"));
    fireEvent.click(screen.getByText("Send feedback"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const [, init] = spy.mock.calls[0];
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ prediction_snapshot_id: 42, verdict: "accurate" });
  });

  it("disables prediction feedback when the invoice has no prediction snapshot yet, instead of guessing one", () => {
    const noSnapshot: ReceivablesAnalysis = { ...withActionableState, invoices: [{ ...withActionableState.invoices[0], prediction_snapshot_id: null }] };
    render(<I18nProvider initial="en"><Receivables data={noSnapshot} token="synthetic-token" onChanged={() => {}} /></I18nProvider>);
    expect((screen.getByText("Prediction feedback") as HTMLButtonElement).disabled).toBe(true);
  });

  it("confirming a suggested payment match requires a second explicit confirmation step", async () => {
    const spy = respond(200, { status: "confirmed", payment_id: 55 });
    const onChanged = vi.fn();
    render(<I18nProvider initial="en"><Receivables data={withActionableState} token="synthetic-token" onChanged={onChanged} /></I18nProvider>);
    fireEvent.click(screen.getByText("Confirm match"));
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("alertdialog").querySelector("button.bw-button")!);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(String(spy.mock.calls[0][0])).toContain("/receivable_match_candidates/9/confirm");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("does not show write actions when no token is available (e.g. offline)", () => {
    render(<I18nProvider initial="en"><Receivables data={withActionableState} token={null} onChanged={() => {}} /></I18nProvider>);
    expect(screen.queryByText("Record payment")).toBeNull();
    expect(screen.queryByText("Confirm match")).toBeNull();
  });

  it("localizes write-action labels in all six supported locales", () => {
    const locales = ["en", "es", "ja", "ko", "zh-CN", "zh-TW"] as const;
    for (const locale of locales) {
      const { unmount } = render(<I18nProvider initial={locale}><Receivables data={withActionableState} token="synthetic-token" onChanged={() => {}} /></I18nProvider>);
      const label = receivablesMessages[locale].actions.recordPayment;
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      unmount();
    }
  });
});
