// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type {CommandEvent} from "@billie/commands";
import {InsightCard} from "../src/insights/InsightCard";
import {insightsMessages} from "../src/i18n/insights";
import type {InsightCardData} from "../src/insights/types";

afterEach(cleanup);

const copy = insightsMessages.en!;
const formatMoney = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;

function card(overrides: Partial<InsightCardData> = {}): InsightCardData {
  return {
    id: "42", kind: "general", category: "cash_flow", priority: "high", title: "Spending up 20%", description: "Your dining spend rose.",
    evidence: [{label: "Last month", value: "$400"}], explanation: "Based on your last 2 statements.",
    impact: {amount_cents: 12000, currency: "USD", direction: "cost"}, recommended_action: {type: "review_budget", label: "Review budget", requires_confirmation: false},
    context: {}, data_freshness: {as_of: "2026-12-01T00:00:00Z", coverage: "last_90_days"},
    generated_at: "2026-12-03T00:00:00Z", confidence: null, feedback: null, action_state: "new", outcome_state: "pending",
    ...overrides,
  };
}

it("records an opened event once when the card mounts", () => {
  const onEvent = vi.fn().mockResolvedValue(undefined);
  render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  expect(onEvent).toHaveBeenCalledWith("opened");
  expect(onEvent).toHaveBeenCalledTimes(1);
});

it("renders title, description, and formatted impact, but never a fabricated confidence number", () => {
  render(<InsightCard card={card()} copy={copy} locale="en" onEvent={vi.fn()} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  expect(screen.getByText("Spending up 20%")).toBeTruthy();
  expect(screen.getByText("Your dining spend rose.")).toBeTruthy();
  expect(screen.getByText("USD 120.00")).toBeTruthy();
  expect(screen.queryByText("%")).toBeNull();
});

it("renders a confidence badge only when a confidence value is actually present", () => {
  render(<InsightCard card={card({confidence: 0.87})} copy={copy} locale="en" onEvent={vi.fn()} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  expect(screen.getByText(`${copy.confidence} 87%`)).toBeTruthy();
});

it("'Why am I seeing this?' discloses the explanation and evidence, and records evidence_reviewed once", () => {
  const onEvent = vi.fn().mockResolvedValue(undefined);
  render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  fireEvent.click(screen.getByText(copy.whyAmISeeingThis));
  expect(screen.getByText("Based on your last 2 statements.")).toBeTruthy();
  expect(screen.getByText("Last month")).toBeTruthy();
  expect(onEvent).toHaveBeenCalledWith("evidence_reviewed");
  fireEvent.click(screen.getByText(copy.whyAmISeeingThis));
  fireEvent.click(screen.getByText(copy.whyAmISeeingThis));
  expect(onEvent.mock.calls.filter((call) => call[0] === "evidence_reviewed")).toHaveLength(1);
});

it("the recommended-action button reveals the why panel instead of fabricating an action_initiated event", () => {
  const onEvent = vi.fn().mockResolvedValue(undefined);
  render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  fireEvent.click(screen.getByText("Review budget"));
  expect(screen.getByText("Based on your last 2 statements.")).toBeTruthy();
  expect(onEvent).toHaveBeenCalledWith("evidence_reviewed");
  expect(onEvent).not.toHaveBeenCalledWith("action_initiated");
  // Clicking "Why am I seeing this?" afterwards doesn't double-count the evidence review.
  fireEvent.click(screen.getByText(copy.whyAmISeeingThis));
  expect(onEvent.mock.calls.filter((call) => call[0] === "evidence_reviewed")).toHaveLength(1);
});

it("Later and Dismiss record deferred/dismissed events, and Dismiss removes the card", () => {
  const onEvent = vi.fn().mockResolvedValue(undefined);
  const {rerender, container} = render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  fireEvent.click(screen.getByText(copy.later));
  expect(onEvent).toHaveBeenCalledWith("deferred");
  rerender(<InsightCard card={card({action_state: "dismissed"})} copy={copy} locale="en" onEvent={onEvent} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  expect(container.querySelector("article")).toBeNull();
});

it("a dismissed card never renders at all", () => {
  const {container} = render(<InsightCard card={card({action_state: "dismissed"})} copy={copy} locale="en" onEvent={vi.fn()} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney} />);
  expect(container.querySelector("article")).toBeNull();
});

// --- Executable actions (steps present): propose/confirm through BillieCommand::Gateway -----------

function executableCard(overrides: Partial<InsightCardData> = {}): InsightCardData {
  return card({
    recommended_action: {
      type: "categorize_merchant", label: 'Categorize "zorblax atelier" as Shopping', detail: "Billie noticed…", requires_confirmation: true,
      steps: [{intent: "transaction.recategorize", parameters: {query: "zorblax atelier", category: "Shopping"}}],
    },
    ...overrides,
  });
}

const confirmationRequired: CommandEvent = {
  event: "command.confirmation_required", execution_id: "exec-1", status: "confirmation",
  payload: {
    risk: "medium", confirmation: "confirm", undo: "available", token: "tok-1", expires_at: "2026-12-03T00:10:00Z",
    cards: [{type: "change", entity: "transactions", count: 3, query: "zorblax atelier", category: "Shopping", category_label: "Shopping", changes: []}],
  },
};
const completed: CommandEvent = {event: "command.completed", execution_id: "exec-1", status: "completed", payload: {committed: true}};
const failed: CommandEvent = {event: "command.failed", execution_id: "exec-1", status: "execution_error", params: {code: "execution_error"}, payload: {committed: false}};

it("an executable action proposes through the gateway and shows a real confirm step, never auto-executing", async () => {
  const onProposeAction = vi.fn().mockResolvedValue({events: [confirmationRequired], card: executableCard()});
  const onConfirmAction = vi.fn();
  render(<InsightCard card={executableCard()} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney}
    onProposeAction={onProposeAction} onConfirmAction={onConfirmAction} onActionCardUpdated={vi.fn()} />);
  fireEvent.click(screen.getByText('Categorize "zorblax atelier" as Shopping'));
  await waitFor(() => expect(onProposeAction).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Confirm")).toBeTruthy();
  expect(onConfirmAction).not.toHaveBeenCalled();
});

it("confirming an executable action calls confirmAction with the server-issued execution id and token, and reports the real outcome", async () => {
  const onProposeAction = vi.fn().mockResolvedValue({events: [confirmationRequired], card: executableCard()});
  const onActionCardUpdated = vi.fn();
  const onConfirmAction = vi.fn().mockResolvedValue({events: [completed], card: executableCard({action_state: "action_completed"})});
  render(<InsightCard card={executableCard()} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney}
    onProposeAction={onProposeAction} onConfirmAction={onConfirmAction} onActionCardUpdated={onActionCardUpdated} />);
  fireEvent.click(screen.getByText('Categorize "zorblax atelier" as Shopping'));
  await screen.findByText("Confirm");
  fireEvent.click(screen.getByText("Confirm"));
  await waitFor(() => expect(onConfirmAction).toHaveBeenCalledWith("exec-1", "tok-1", false));
  expect(await screen.findByText("Saved.")).toBeTruthy();
  expect(onActionCardUpdated).toHaveBeenLastCalledWith(executableCard({action_state: "action_completed"}));
});

it("a failed confirmation is shown honestly, never as success", async () => {
  const onProposeAction = vi.fn().mockResolvedValue({events: [confirmationRequired], card: executableCard()});
  const onConfirmAction = vi.fn().mockResolvedValue({events: [failed], card: executableCard({action_state: "action_failed"})});
  render(<InsightCard card={executableCard()} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney}
    onProposeAction={onProposeAction} onConfirmAction={onConfirmAction} onActionCardUpdated={vi.fn()} />);
  fireEvent.click(screen.getByText('Categorize "zorblax atelier" as Shopping'));
  await screen.findByText("Confirm");
  fireEvent.click(screen.getByText("Confirm"));
  expect(await screen.findByText("The change could not be saved.")).toBeTruthy();
  expect(screen.queryByText("Saved.")).toBeNull();
});

it("cancelling a proposed action abandons the local preview without ever calling confirmAction", async () => {
  const onProposeAction = vi.fn().mockResolvedValue({events: [confirmationRequired], card: executableCard()});
  const onConfirmAction = vi.fn();
  render(<InsightCard card={executableCard()} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={formatMoney}
    onProposeAction={onProposeAction} onConfirmAction={onConfirmAction} onActionCardUpdated={vi.fn()} />);
  fireEvent.click(screen.getByText('Categorize "zorblax atelier" as Shopping'));
  await screen.findByText("Confirm");
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.queryByText("Confirm")).toBeNull();
  expect(onConfirmAction).not.toHaveBeenCalled();
});
