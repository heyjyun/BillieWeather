// Billie Credits for the apps (contract billie-credits/1, docs/architecture/billie-credits-api.md). Read-only:
// the apps show the signed-in owner's own wallet; rewards are issued by the server after review.
import { API_ORIGIN } from "./account";

export interface CreditSummary {
  contract: "billie-credits/1";
  available: number; reserved: number; consumed: number; issued: number;
  pending_rewards: number; pending_claims: number;
  breakdown: Array<{ source: string; issued: number; available: number; reserved: number; consumed: number }>;
  expiry: { enabled: boolean; next_expiring_at: string | null };
  membership: { founding_member: boolean; contribution_rewards: boolean };
  contributions: { earned: number; validated: number; issued: number };
  get_credits: { available: boolean; reason: string };
}
export interface CreditEntry { id: string; kind: string; units: number; source: string; feature: string | null; created_at: string }
export interface RewardClaimView { id: string; status: string; quoted_units: number; approved_units: number | null; created_at: string }
export interface CreditCenter { summary: CreditSummary; entries: CreditEntry[]; rewards: RewardClaimView[] }

/** null: Billie Credits is not available on this server (feature off) or the request failed. */
export async function fetchCreditCenter(token: string, signal?: AbortSignal): Promise<CreditCenter | null> {
  const get = async <T,>(path: string): Promise<T | null> => {
    const response = await fetch(`${API_ORIGIN}/api/client/v1/credits${path}`, {
      signal, cache: "no-store", credentials: "omit", headers: { Accept: "application/json", Authorization: "Bearer " + token },
    });
    return response.ok ? (await response.json() as T) : null;
  };
  try {
    const [summary, entries, rewards] = await Promise.all([
      get<CreditSummary>(""), get<{ entries: CreditEntry[] }>("/entries?limit=20"), get<{ rewards: RewardClaimView[] }>("/rewards"),
    ]);
    if (!summary || summary.contract !== "billie-credits/1") return null;
    return { summary, entries: entries?.entries ?? [], rewards: rewards?.rewards ?? [] };
  } catch {
    return null;
  }
}
