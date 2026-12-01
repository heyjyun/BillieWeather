import { developmentRequest } from "../account";
import { isTauri } from "../platform";
import { DEVELOPER_AI } from "./contract";
import { developerAiOn } from "./router";

export type Tier = "S1" | "S2" | "S3";
export type Family = "decision" | "flash-lite" | "flash" | "pro";
export interface LayerSettings {
  family: Family; model: string; enabled: boolean; project: string;
  requests_per_minute: number; monthly_requests: number; monthly_tokens: number; monthly_cost_micros: number;
}
export interface LayerStats {
  attempts: number; quota_exhausted: number; actual_cost_reports: number; failure_rate: number | null;
  requests: number; blocked: number; successes: number; failures: number; rate_limited: number; success_rate: number | null;
  input_tokens: number | null; output_tokens: number | null; estimated_tokens: number | null;
  estimated_cost_micros: number | null; actual_cost_micros: number | null;
  latency_ms: { mean: number | null; p50: number | null; p95: number | null; p99: number | null };
  estimated_billing_units: Record<string, number>; token_reports: number; cost_estimates: number;
  billing_units: Record<string, number>; mean_confidence: number | null; validated_outcomes: number;
  classification_accuracy: number | null; learning_promotions: number;
}
export interface LayerMetrics {
  days: number; live: LayerStats; simulated: LayerStats;
  history: Array<{ date: string; simulated: boolean; requests: number; s0_decisions: number; learned_decisions: number; external_decisions: number; learning_promotions: number;
    input_tokens: number | null; output_tokens: number | null; estimated_cost_micros: number | null; actual_cost_micros: number | null }>;
}
export interface LayerSystem extends LayerSettings {
  tier: Tier; provider: string; reference: string; configured: boolean; source: string | null; metrics: LayerMetrics | null;
}
export interface DevelopmentRegistry { systems: LayerSystem[]; live_enabled: boolean }

export function listDevelopmentLayers(token: string) {
  return developmentRequest<DevelopmentRegistry>("/credential_registry", { method: "GET", token });
}
export function saveDevelopmentLayer(token: string, tier: Tier, settings: LayerSettings, secret?: string) {
  const { model, family, enabled, project, requests_per_minute, monthly_requests, monthly_tokens, monthly_cost_micros } = settings;
  return developmentRequest<DevelopmentRegistry>(`/credential_registry/layers/${tier}`, { method: "PUT", token,
    body: { model, family, enabled, project, requests_per_minute, monthly_requests, monthly_tokens, monthly_cost_micros, ...(secret ? { secret } : {}) } });
}
export function deleteDevelopmentLayerKey(token: string, tier: Tier) {
  return developmentRequest<DevelopmentRegistry>(`/credential_registry/${tier}`, { method: "DELETE", token });
}

export async function layerKeychain(tier: Tier, action: "status" | "remove" | "save", secret?: string) {
  if (!DEVELOPER_AI || !isTauri() || !developerAiOn()) throw new Error("Mac Dev Keychain unavailable");
  const { invoke } = await import("@tauri-apps/api/core");
  const command = { status: "baie_layer_keychain_status", remove: "baie_layer_keychain_remove", save: "baie_layer_keychain_save" }[action];
  return invoke<{ configured: boolean }>(command, action === "save" ? { tier, secret } : { tier });
}

export function fetchDevelopmentMetrics(token: string) {
  return developmentRequest<Record<string, Record<string, number | string | null>>>("/intelligence", { method: "GET", token });
}
