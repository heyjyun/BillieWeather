import { developerAiOn } from "./router";
import { developmentRequest } from "../account";

export interface DevelopmentCredential {
  id: number; provider: string; has_secret: boolean; verified_at?: string | null; monthly_requests: number; updated_at: string;
}
export interface LayerAssignment {
  ref: number; model: string; enabled: boolean; monthly_requests: number; monthly_tokens: number; monthly_cost_micros: number;
}
export interface DevelopmentRegistry {
  records: DevelopmentCredential[]; layers: Record<string, LayerAssignment>; provider_caps: Record<string, number>; live_enabled: boolean;
}

export function developmentRegistry(token: string, action: "list" | "save" | "remove" | "assign", body: Record<string, unknown> = {}) {
  const path = action === "remove" ? `/credential_registry/${Number(body.id)}` :
    action === "assign" ? `/credential_registry/layers/${encodeURIComponent(String(body.tier))}` : "/credential_registry";
  return developmentRequest<DevelopmentRegistry>(path, { method: { list: "GET", save: "POST", remove: "DELETE", assign: "PUT" }[action],
    token, body: action === "save" || action === "assign" ? body : undefined });
}

export function testDevelopmentLayer(token: string, tier: string, ref: number, model: string, revision: string) {
  if (!developerAiOn()) throw new Error("Development AI Connections is disabled");
  return developmentRequest<{ status: string; verified_at: string }>("/credential_registry/verify", { method: "POST",
    token, body: { tier, ref, model, revision, consent: true } });
}

export function fetchDevelopmentMetrics(token: string) {
  return developmentRequest<Record<string, Record<string, number | string | null>>>("/intelligence", { method: "GET", token });
}
