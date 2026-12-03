// Matches docs/architecture/ai-insight-2-contract.md. Shared by the desktop app (src/pages/Insights.tsx,
// via api.ts / client_api/v1) and the Web bundle (web/insights.tsx, via web/insightsBackend.ts, same-origin
// session + CSRF). Neither transport is referenced here — these are plain data shapes only.

export type InsightPriority = "high" | "medium" | "low";
export type InsightActionState = "new" | "reviewed" | "action_initiated" | "action_completed" | "action_failed" | "deferred" | "dismissed" | "restored";
export type InsightOutcomeState = "pending" | "observed" | "verified";
export type InsightEventKind = "displayed" | "opened" | "evidence_reviewed" | "action_initiated" | "action_completed" | "action_failed" | "deferred" | "dismissed" | "restored";
export type InsightRating = "helpful" | "not_helpful";

export const POSITIVE_REASONS = ["accurate_information", "relevant_to_my_goals", "actionable_advice", "new_information", "clear_explanation", "other"] as const;
export const NEGATIVE_REASONS = ["incorrect_information", "not_relevant_to_me", "already_knew_this", "unrealistic_suggestion", "too_repetitive", "poor_timing", "unclear_explanation", "other"] as const;
export type PositiveReason = (typeof POSITIVE_REASONS)[number];
export type NegativeReason = (typeof NEGATIVE_REASONS)[number];

export interface InsightEvidenceItem {
  label: string;
  value: string;
}

export interface InsightImpact {
  amount_cents?: number;
  currency?: string;
  direction?: "savings" | "cost" | "risk" | "neutral";
}

export interface InsightRecommendedAction {
  type: string;
  label: string;
  requires_confirmation: boolean;
}

export interface InsightDataFreshness {
  as_of?: string;
  coverage?: string;
}

export interface InsightFeedback {
  rating: InsightRating;
  reasons: string[];
  note: string;
}

export interface InsightCardData {
  id: string;
  kind: string;
  category: string | null;
  priority: InsightPriority;
  title: string;
  description: string;
  evidence: InsightEvidenceItem[];
  explanation: string;
  impact: InsightImpact;
  recommended_action: InsightRecommendedAction | null;
  context: Record<string, unknown>;
  data_freshness: InsightDataFreshness;
  generated_at: string;
  confidence: number | null;
  feedback: InsightFeedback | null;
  action_state: InsightActionState;
  outcome_state: InsightOutcomeState;
}

export interface InsightsClient {
  listCards(view: "for_you" | "history", filters?: Record<string, string>): Promise<InsightCardData[]>;
  recordEvent(id: string, kind: InsightEventKind): Promise<void>;
  rate(id: string, rating: InsightRating, reasons: string[], note: string): Promise<InsightFeedback>;
  withdrawRating(id: string): Promise<void>;
}
