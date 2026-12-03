import { developmentRequest } from "../account";

export type LearningScope = "tenant" | "global";
export type InsightPattern = "pattern/net_outflow" | "pattern/spending_growth";
export type RunId = string | number;
export interface Candidate { version: number; state: string; evidence_count: number; origin?: string; rule_kind?: string; public_merchant?: string; category_key?: string }
export interface LearningState {
  scope: LearningScope; mode: string; request_run_id?: RunId; request_run_status?: string;
  last_successful_local_learning_at: string | null; last_successful_cloud_learning_at: string | null;
  last_successful_learning_at: string | null; next_cloud_learning_due_at: string | null; cloud_retry_after?: string | null; cloud_retry_held?: boolean; replayable_cloud_run_id?: string | null;
  learning_interval_seconds: number; active_learning_run_id: RunId | null; active_learning_source: string | null;
  learning_lease_expires_at: string | null; knowledge_version: number; last_processed_evidence_cursor: number;
  cloud_fallback_enabled: boolean; pending_evidence: number; candidates: Candidate[]; evidence: Record<string, number>;
  history: Array<{ id: RunId; source: string; status: string; started_at: string; completed_at: string | null;
    knowledge_version: number | null; restored_through?: number | null; replay_of?: string | null; cost_micros: number | null }>;
  metrics: { s0_coverage_delta: number | null; external_inference_reduction: number | null;
    local_cost_micros: number | null; cloud_cost_micros: number | null };
}

export type LearningCommand =
  | { action: "start"; request_id: string; replay_of?: string }
  | { action: "heartbeat"; run_id: RunId; accounting?: "personal_unmetered" }
  | { action: "cancel"; run_id: RunId }
  | { action: "complete"; run_id: RunId; accounting: "personal_unmetered" | "deterministic"; proposal: { action: "validate_candidates"; versions: number[]; pattern?: InsightPattern } }
  | { action: "configure"; learning_interval_seconds: number; cloud_fallback_enabled: boolean }
  | { action: "rollback"; version: number };

export async function learningRequest(token: string, scope: LearningScope, command?: LearningCommand) {
  let result: LearningState;
  if (command) {
    const { action, ...body } = command;
    result = await developmentRequest<LearningState>(`/learning/${action}`, { method: "POST", token, body: { scope, ...body } });
  } else {
    result = await developmentRequest<LearningState>(`/learning?scope=${scope}`, { method: "GET", token });
  }
  if (result?.scope !== scope || !Array.isArray(result.candidates) || !Array.isArray(result.history) || !result.metrics) {
    throw new Error("Invalid learning state");
  }
  return result;
}

/** Only version references from the frozen lease snapshot are eligible for validation. */
export function evaluateCandidates(candidates: Candidate[]) {
  const versions = new Set<number>();
  let observations = 0;
  for (const candidate of candidates) {
    if (versions.size >= 32 || !Number.isSafeInteger(candidate.version) || candidate.version < 1 || versions.has(candidate.version) ||
        !["candidate", "validated", "shadow"].includes(candidate.state) ||
        !Number.isSafeInteger(candidate.evidence_count) || candidate.evidence_count < 0) {
      throw new Error("Invalid candidate snapshot");
    }
    versions.add(candidate.version);
    observations += candidate.evidence_count;
  }
  return { versions: [...versions], observations, mean: versions.size ? observations / versions.size : null };
}
