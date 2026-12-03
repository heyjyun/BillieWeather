// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {FeedbackControls} from "../src/insights/FeedbackControls";
import {insightsMessages} from "../src/i18n/insights";
import type {InsightCardData} from "../src/insights/types";

afterEach(cleanup);

const copy = insightsMessages.en!;

function card(overrides: Partial<InsightCardData> = {}): InsightCardData {
  return {
    id: "1", kind: "general", category: "cash_flow", priority: "medium", title: "t", description: "d",
    evidence: [], explanation: "e", impact: {}, recommended_action: null, context: {}, data_freshness: {},
    generated_at: "2026-12-03T00:00:00Z", confidence: null, feedback: null, action_state: "new", outcome_state: "pending",
    ...overrides,
  };
}

it("shows thumbs up/down when there is no feedback yet", () => {
  render(<FeedbackControls card={card()} copy={copy} onRate={vi.fn()} onWithdraw={vi.fn()} />);
  expect(screen.getByLabelText(copy.helpful)).toBeTruthy();
  expect(screen.getByLabelText(copy.notHelpful)).toBeTruthy();
});

it("picking helpful only offers positive reasons, and submits the selected ones with a note", async () => {
  const onRate = vi.fn().mockResolvedValue(undefined);
  render(<FeedbackControls card={card()} copy={copy} onRate={onRate} onWithdraw={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(copy.helpful));
  expect(screen.queryByText(copy.negativeReasons.too_repetitive)).toBeNull();
  fireEvent.click(screen.getByText(copy.positiveReasons.clear_explanation));
  fireEvent.change(screen.getByPlaceholderText(copy.notePlaceholder), {target: {value: "nice"}});
  fireEvent.click(screen.getByText(copy.submit));
  expect(onRate).toHaveBeenCalledWith("helpful", ["clear_explanation"], "nice");
});

it("picking not helpful only offers negative reasons", () => {
  render(<FeedbackControls card={card()} copy={copy} onRate={vi.fn()} onWithdraw={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(copy.notHelpful));
  expect(screen.queryByText(copy.positiveReasons.clear_explanation)).toBeNull();
  expect(screen.getByText(copy.negativeReasons.too_repetitive)).toBeTruthy();
});

it("an existing rating offers to change or withdraw instead of the thumbs again", () => {
  const onWithdraw = vi.fn().mockResolvedValue(undefined);
  render(<FeedbackControls card={card({feedback: {rating: "helpful", reasons: [], note: ""}})} copy={copy} onRate={vi.fn()} onWithdraw={onWithdraw} />);
  expect(screen.queryByLabelText(copy.helpful)).toBeNull();
  fireEvent.click(screen.getByText(copy.withdrawRating));
  expect(onWithdraw).toHaveBeenCalled();
});
