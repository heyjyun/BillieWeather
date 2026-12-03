import { API_ORIGIN } from "./account";

type Match = { id: number; amount: string; currency: string; description: string; on: string; revision: string };
type Entry = {
  id: number; account: number; description: string; on: string; currency: string; revision: string; partial: boolean;
  bank_rows: { id: number; description: string; day: string; currency: string; amount: string; revision: string }[]; original: { amount: string; currency: string } | null; matches: Match[]
};
export type SettlementPage = { entries: Entry[]; settlements: Omit<Match, "description">[]; next_before: number | null; next_after: number | null };

export type SettlementCommand = {
  decision: "confirm" | "reject" | "record" | "reverse" | "group" | "as_entered"; id: number; revision: string; link?: number; source_revision?: string; source?: number;
  amount?: string; currency?: string; on?: string; rate?: string; fee?: string; partial?: boolean; original_portion?: string;
  parts?: { id: number; revision: string; amount: string }[];
};

export async function cloudSettlementReview(token: string, command?: SettlementCommand, before?: number, after?: number): Promise<SettlementPage> {
  const payload = command && {
    decision: command.decision, id: command.id, revision: command.revision, link: command.link, source: command.source,
    source_revision: command.source_revision, amount: command.amount, currency: command.currency, on: command.on, rate: command.rate,
    fee: command.fee, partial: command.partial, original_portion: command.original_portion,
    parts: command.parts?.map(({id,revision,amount})=>({id,revision,amount})),
  };
  const response = await fetch(API_ORIGIN + "/api/client/v1/finance/settlements" + (before ? "?before=" + before : after ? "?after=" + after : ""), {
    method: command ? "POST" : "GET", headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(command ? { "Content-Type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined, credentials: "omit", cache: "no-store", redirect: "error",
  });
  if (!response.ok) throw new Error("review_changed");
  return await response.json() as SettlementPage;
}
