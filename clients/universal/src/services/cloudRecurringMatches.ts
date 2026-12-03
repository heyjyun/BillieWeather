import { API_ORIGIN } from "./account";

export type CloudMatch = {
  rule: number; name: string; on: string; primary: number; companions: number[]; description: string;
  amount?: string; currency?: string; revision?: string
};
export type CloudMatchPage = { suggestions: CloudMatch[]; linked: CloudMatch[] };
export async function cloudRecurringMatches(token: string, decision?: "confirm" | "reject" | "unlink", row?: CloudMatch): Promise<CloudMatchPage> {
  const body = decision && row ? { decision, rule: row.rule, on: row.on, primary: row.primary, companions: row.companions, revision: row.revision } : undefined;
  const res = await fetch(API_ORIGIN + "/api/client/v1/finance/recurring-matches", {
    method: body ? "POST" : "GET",
    headers: { Accept: "application/json", Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, credentials: "omit", cache: "no-store", redirect: "error"
  });
  if (!res.ok) throw new Error("match_changed");
  return await res.json() as CloudMatchPage;
}
