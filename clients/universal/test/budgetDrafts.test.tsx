// @vitest-environment jsdom
// Budget draft workspace in "Plan with Billie" (components/BudgetDraftWorkspace.tsx, services/budgetDrafts.ts):
// instant totals while editing, server check + preview, the explicit confirmation gate (tick + click),
// stale edits blocking activation, idempotent retry key, save draft, reject, undo, and the HTTP backend.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetDraftWorkspace } from "../src/components/BudgetDraftWorkspace";
import { PlanWithBillie } from "../src/components/PlanWithBillie";
import { I18nProvider } from "../src/i18n";
import { httpBudgetDraftBackend } from "../web/budgetDraftsBackend";
import { localTotals, toMinor, type BudgetDraftBackend, type DraftPlan, type DraftResponse } from "../src/services/budgetDrafts";

vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));
afterEach(cleanup);

const checkedPlan: DraftPlan = { method: "category", period: "month", amount: "600.00", currency: "USD", scope: "", alert_percent: "90",
  lines: [{ label: "Market", amount: "400.00", kind: "spending" }, { label: "Bulk", amount: "150.00", kind: "spending" }] };
const proposal: DraftResponse = { ok: true, plan: checkedPlan, token: "tok-1", activatable: true, expires_at: "2026-12-03T12:30:00Z", warnings: [],
  preview: { amount: "600.00", currency: "USD", period: "month", current_period: { spent: "45.00", remaining: "555.00" },
    totals: { unallocated: "50.00" }, allocations: [{ label: "Market", planned: "400.00", actual: "45.00" }, { label: "Bulk", planned: "150.00", actual: "0.00" }] } };

function backend(overrides: Partial<BudgetDraftBackend> = {}): BudgetDraftBackend {
  return {
    list: vi.fn(async () => []),
    load: vi.fn(async () => proposal),
    propose: vi.fn(async () => proposal),
    revise: vi.fn(async () => proposal),
    confirm: vi.fn(async ({ activate }) => ({ ok: true, undo_token: "undo-1", budget: { id: 7, name: null, status: activate ? "active" : "draft", method: "category", period: "month", amount: "600.0", version: "v" } } as DraftResponse)),
    reject: vi.fn(async () => ({ ok: true, code: "rejected" })),
    activate: vi.fn(async () => ({ ok: true })),
    discard: vi.fn(async () => ({ ok: true })),
    undo: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

const mount = (b: BudgetDraftBackend, onChanged = vi.fn()) => render(<I18nProvider><BudgetDraftWorkspace backend={b} onChanged={onChanged} /></I18nProvider>);

async function fillAndCheck() {
  fireEvent.click(screen.getByRole("button", { name: "Start a draft" }));
  fireEvent.change(screen.getByLabelText("Amount or funding"), { target: { value: "600" } });
  fireEvent.click(screen.getByRole("button", { name: "Add line" }));
  fireEvent.click(screen.getByRole("button", { name: "Add line" }));
  const labels = screen.getAllByLabelText("Line");
  const amounts = screen.getAllByLabelText("Amount");
  fireEvent.change(labels[0], { target: { value: "Market" } });
  fireEvent.change(amounts[0], { target: { value: "400" } });
  fireEvent.change(labels[1], { target: { value: "Bulk" } });
  fireEvent.change(amounts[1], { target: { value: "150" } });
}

describe("localTotals", () => {
  it("recalculates dependent totals per method with the shared engine", () => {
    expect(toMinor("1,200.5")).toBe(120050);
    expect(toMinor("1.234")).toBeNull();
    const category = localTotals({ method: "category", period: "month", amount: "600", lines: [{ label: "A", amount: "400" }, { label: "S", amount: "100", kind: "savings" }, { label: "?", amount: "" }] });
    expect(category).toMatchObject({ plannedMinor: 50000, unallocatedMinor: 10000, savingsMinor: 10000, invalidLines: 1, overAllocated: false });
    const zero = localTotals({ method: "zero_based", period: "month", amount: "100", lines: [{ label: "A", amount: "120" }] });
    expect(zero.overAllocated).toBe(true);
    const pct = localTotals({ method: "percentage", period: "month", amount: "5000", lines: [{ label: "N", percent: "50" }, { label: "S", percent: "20", kind: "savings" }] });
    expect(pct).toMatchObject({ plannedMinor: 350000, unallocatedMinor: 150000, savingsMinor: 100000, percentOver: false });
  });
});

describe("BudgetDraftWorkspace", () => {
  it("shows instant totals, checks on the server, and activates only after a real tick and click", async () => {
    const b = backend();
    const onChanged = vi.fn();
    mount(b, onChanged);
    await fillAndCheck();
    expect(screen.getByTestId("draft-planned").textContent).toBe("550.00");
    expect(screen.getByTestId("draft-unallocated").textContent).toBe("50.00");
    expect(b.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Check plan" }));
    await screen.findByText("Financial impact");
    expect(b.propose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("preview-amount").textContent).toContain("600.00");

    const activate = screen.getByRole("button", { name: "Confirm and activate" });
    expect(activate).toHaveProperty("disabled", true);
    fireEvent.click(activate);
    expect(b.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox"));
    expect(activate).toHaveProperty("disabled", false);
    fireEvent.click(activate);
    await screen.findByText("Budget activated.", { selector: "p.bw-message" });
    expect(b.confirm).toHaveBeenCalledWith(expect.objectContaining({ token: "tok-1", plan: checkedPlan, confirmed: true, activate: true }));
    expect(onChanged).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(b.undo).toHaveBeenCalledWith("undo-1"));
  });

  it("an edit after the check makes the proposal stale: no activation until checked again", async () => {
    const b = backend();
    mount(b);
    await fillAndCheck();
    fireEvent.click(screen.getByRole("button", { name: "Check plan" }));
    await screen.findByText("Financial impact");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getAllByLabelText("Amount")[0], { target: { value: "450" } });
    expect(screen.getByRole("alert").textContent).toContain("Check it again");
    expect(screen.getByRole("button", { name: "Confirm and activate" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", false);
    fireEvent.click(screen.getByRole("button", { name: "Check plan" }));
    await waitFor(() => expect(b.revise).toHaveBeenCalledWith("tok-1", expect.objectContaining({ method: "category" })));
  });

  it("a retried confirmation reuses the same idempotency key", async () => {
    const confirm = vi.fn(async (_input: Parameters<BudgetDraftBackend["confirm"]>[0]) => ({ ok: false, code: "failed" } as DraftResponse));
    const b = backend({ confirm });
    mount(b);
    await fillAndCheck();
    fireEvent.click(screen.getByRole("button", { name: "Check plan" }));
    await screen.findByText("Financial impact");
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    const keys = confirm.mock.calls.map((call) => call[0].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(confirm.mock.calls[0][0]).toMatchObject({ activate: false, confirmed: true });
  });

  it("shows server validation issues and blocks activation when not activatable", async () => {
    const b = backend({ propose: vi.fn(async () => ({ ...proposal, activatable: false, warnings: [{ field: "lines", code: "unknown_values" }] })) });
    mount(b);
    await fillAndCheck();
    fireEvent.click(screen.getByRole("button", { name: "Check plan" }));
    await screen.findByText(/Some costs are unknown/);
    expect(screen.getByRole("checkbox")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Confirm and activate" })).toHaveProperty("disabled", true);
  });

  it("reject drops the proposal without confirming; saved drafts open and discard with their version", async () => {
    const draft = { id: 3, name: "Trip", method: "envelope" as const, period: "year", amount: "4000.00", currency: "USD", version: "ver-3" };
    const b = backend({ list: vi.fn(async () => [draft]) });
    mount(b);
    await screen.findByText(/Trip/);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByText("Financial impact");
    expect(b.load).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(b.reject).toHaveBeenCalledWith("tok-1"));
    expect(b.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    await waitFor(() => expect(b.discard).toHaveBeenCalledWith(3, "ver-3"));
  });
});

describe("PlanWithBillie", () => {
  it("stays backward compatible: no draft workspace without a backend", () => {
    render(<I18nProvider><PlanWithBillie heading="Plan with Billie" placeholder="What are you planning for?" suggestions={[]} /></I18nProvider>);
    expect(screen.getByRole("heading", { name: "Plan with Billie" })).toBeTruthy();
    expect(screen.queryByText("Budget drafts")).toBeNull();
  });

  it("shows the draft workspace next to the conversation when given a backend", async () => {
    render(<I18nProvider><PlanWithBillie heading="Plan with Billie" placeholder="x" suggestions={[]} draftBackend={backend()} /></I18nProvider>);
    expect(await screen.findByText("Budget drafts")).toBeTruthy();
  });
});

describe("httpBudgetDraftBackend", () => {
  it("posts JSON to the draft endpoints and returns refusals as ok:false", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: false, code: "expired" }), { status: 410 }));
    const http = httpBudgetDraftBackend({ base: "/app/budget_drafts" }, fetchImpl as unknown as typeof fetch);
    const result = await http.confirm({ token: "t", plan: checkedPlan, idempotencyKey: "draft-1", confirmed: true, activate: true });
    expect(result).toEqual({ ok: false, code: "expired" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("/app/budget_drafts/confirm");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ token: "t", plan: checkedPlan, idempotency_key: "draft-1", confirmed: true, activate: true });
    await http.discard(3, "v");
    expect(fetchImpl.mock.calls[1][0]).toBe("/app/budget_drafts/3");
    expect(fetchImpl.mock.calls[1][1]?.method).toBe("DELETE");
  });
});
