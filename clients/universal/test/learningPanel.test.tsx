// @vitest-environment jsdom
import {cleanup, render, screen, waitFor, fireEvent} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {LearningPanel} from "../src/insights/LearningPanel";
import {insightsMessages} from "../src/i18n/insights";
import type {InsightsClient, LearningOverview} from "../src/insights/types";

afterEach(cleanup);

const copy = insightsMessages.en!;

function overview(overrides: Partial<LearningOverview> = {}): LearningOverview {
  return {
    confirmed_knowledge: [], pending_candidates: [], standing_observations: [], learning_history: [],
    insight_feedback_summary: {helpful: 0, not_helpful: 0},
    ...overrides,
  };
}

function client(data: LearningOverview, rejectResult?: LearningOverview): InsightsClient {
  return {
    listCards: vi.fn(), recordEvent: vi.fn(), rate: vi.fn(), withdrawRating: vi.fn(),
    getLearning: vi.fn().mockResolvedValue(data),
    rejectCandidate: vi.fn().mockResolvedValue(rejectResult ?? data),
    proposeAction: vi.fn(), confirmAction: vi.fn(),
  };
}

it("shows the empty state when Billie has learned nothing yet", async () => {
  render(<LearningPanel client={client(overview())} copy={copy} />);
  await waitFor(() => expect(screen.getByText(copy.learningEmpty)).toBeTruthy());
});

it("renders confirmed knowledge and pending candidates in separate sections, never mixing them", async () => {
  const data = overview({
    confirmed_knowledge: [{match_key: "coffee shop", category: "Dining", state: "active", evidence_count: 3, source: "evaluation", version: 2, since: "2026-11-01T00:00:00Z", expires_at: null, provenance: "Learned from 3 transactions you categorized yourself."}],
    pending_candidates: [{match_key: "zorblax atelier", category: "Shopping", state: "candidate", evidence_count: 1, source: "user", version: 1, since: "2026-12-01T00:00:00Z", expires_at: null, provenance: "Learned from 1 transaction you categorized yourself."}],
  });
  render(<LearningPanel client={client(data)} copy={copy} />);
  await waitFor(() => expect(screen.getByText("coffee shop")).toBeTruthy());
  expect(screen.getByText("zorblax atelier")).toBeTruthy();
  expect(screen.getByText(copy.learningConfirmedTitle)).toBeTruthy();
  expect(screen.getByText(copy.learningPendingTitle)).toBeTruthy();
  expect(screen.getByText(copy.learningReject)).toBeTruthy();
});

it("rejecting a pending candidate calls the client and re-renders with the result", async () => {
  const pending = overview({pending_candidates: [{match_key: "zorblax atelier", category: "Shopping", state: "candidate", evidence_count: 1, source: "user", version: 1, since: "2026-12-01T00:00:00Z", expires_at: null, provenance: "p"}]});
  const afterReject = overview();
  const theClient = client(pending, afterReject);
  render(<LearningPanel client={theClient} copy={copy} />);
  await waitFor(() => expect(screen.getByText(copy.learningReject)).toBeTruthy());
  fireEvent.click(screen.getByText(copy.learningReject));
  expect(theClient.rejectCandidate).toHaveBeenCalledWith("zorblax atelier");
  await waitFor(() => expect(screen.getByText(copy.learningEmpty)).toBeTruthy());
});

it("shows the insight feedback summary counts", async () => {
  const data = overview({insight_feedback_summary: {helpful: 4, not_helpful: 1}});
  render(<LearningPanel client={client(data)} copy={copy} />);
  await waitFor(() => expect(screen.getByText(`${copy.helpful}: 4 · ${copy.notHelpful}: 1`)).toBeTruthy());
});

it("shows an empty-state fallback when the client is not yet available", () => {
  render(<LearningPanel client={null} copy={copy} />);
  expect(screen.getByRole("status")).toBeTruthy();
});
