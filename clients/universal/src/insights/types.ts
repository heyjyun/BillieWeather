// Matches docs/architecture/ai-insight-2-contract.md. Shared by the desktop app (src/pages/Insights.tsx,
// via api.ts / client_api/v1) and the Web bundle (web/insights.tsx, via web/insightsBackend.ts, same-origin
// session + CSRF). Neither transport is referenced here — these are plain data shapes only (CommandEvent
// is itself just a data shape — see packages/billie-commands/src/web/commandClient.ts).
import type {CommandEvent} from "@billie/commands";

export type InsightPriority = "high" | "medium" | "low";
export type InsightActionState = "new" | "reviewed" | "action_initiated" | "action_completed" | "action_failed" | "deferred" | "dismissed" | "restored";
export type InsightOutcomeState = "pending" | "observed" | "verified";
// Client-reported UI events only. action_initiated/action_completed/action_failed/outcome_observed/
// outcome_verified are server-only (Finance::InsightActionTracking / Finance::InsightOutcomes) and are
// rejected by the API if a client sends them — see CLIENT_EVENT_KINDS in insight_cards_controller.rb.
export type InsightEventKind = "displayed" | "opened" | "evidence_reviewed" | "deferred" | "dismissed" | "restored";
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

// A command.recategorize-shaped BillieCommand registry step — see BillieCommand::Protocol.sanitize_step.
export interface InsightActionStep {
  intent: string;
  parameters: Record<string, string>;
}

export interface InsightRecommendedAction {
  type: string;
  label: string;
  detail?: string;
  requires_confirmation: boolean;
  /** Present only for the one deterministic, non-AI insight type with a real executable action
   * (Finance::CategorizationInsights → transaction.recategorize). Absent everywhere else: the action
   * stays advisory-only, same as before this field existed. */
  steps?: InsightActionStep[];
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

// Mirrors Finance::LearningCenter.overview (app/services/finance/learning_center.rb). Confirmed and
// pending are disjoint buckets on purpose — a pending candidate must never render as confirmed.
export interface LearningKnowledgeItem {
  match_key: string;
  category: string;
  state: string;
  evidence_count: number;
  source: string;
  version: number;
  since: string;
  expires_at: string | null;
  provenance: string;
}

export interface LearningPatternItem {
  match_key: string;
  label: string;
  state: string;
  since: string;
  expires_at: string | null;
}

export interface LearningHistoryItem {
  version: number;
  match_key: string;
  category: string | null;
  state: string;
  source: string;
  occurred_at: string;
}

export interface LearningOverview {
  confirmed_knowledge: LearningKnowledgeItem[];
  pending_candidates: LearningKnowledgeItem[];
  standing_observations: LearningPatternItem[];
  learning_history: LearningHistoryItem[];
  insight_feedback_summary: {helpful: number; not_helpful: number};
}

export interface InsightsClient {
  listCards(view: "for_you" | "history", filters?: Record<string, string>): Promise<InsightCardData[]>;
  recordEvent(id: string, kind: InsightEventKind): Promise<void>;
  rate(id: string, rating: InsightRating, reasons: string[], note: string): Promise<InsightFeedback>;
  withdrawRating(id: string): Promise<void>;
  getLearning(): Promise<LearningOverview>;
  rejectCandidate(matchKey: string): Promise<LearningOverview>;
  /** Proposes a card's recommended_action.steps through BillieCommand::Gateway#propose — same pipeline,
   * validator and risk policy as any typed command. Only called when `steps` is present. */
  proposeAction(id: string): Promise<{events: CommandEvent[]; card: InsightCardData}>;
  confirmAction(id: string, executionId: string, token: string, acknowledged: boolean): Promise<{events: CommandEvent[]; card: InsightCardData}>;
}
