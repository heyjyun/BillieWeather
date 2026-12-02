// The Tax Department's only network code (reviewed in test/privacy.test.ts). Every request goes to the
// BillieWeather server's Tax API (app/controllers/client_api/v1/tax_controller.rb and the assistant
// controller) with the signed-in person's bearer token, and only:
//   GET    tax                       the snapshot of one year/taxpayer (no body)
//   PATCH  tax/facts                 profile facts the person typed or chose, with the revision they saw
//   PATCH  tax/mappings              transaction ids + the tax treatment the person picked
//   POST   tax/scenarios / DELETE    a what-if (type, amount, optional name)
//   POST   tax/assistant (+ confirm) the person's typed question, year, taxpayer id, language and the
//                                    explicit AI-consent flag; then the proposal items they kept/edited
// Nothing else from the device (no ledger, no statements, no balances) is ever sent.
import { API_ORIGIN } from "../account";
import { parseSnapshot, type TaxSnapshot } from "./snapshot";

const TAX = `${API_ORIGIN}/api/client/v1/tax`;

export type TaxApiErrorCode = "offline" | "unauthorized" | "conflict" | "invalid" | "confirmation_required" | "not_found"
  | "rate_limited" | "ai_not_allowed" | "unavailable" | "unknown";

export class TaxApiError extends Error {
  constructor(readonly code: TaxApiErrorCode, readonly keys: string[] = []) {
    super(code);
    this.name = "TaxApiError";
  }
}

const KNOWN: readonly TaxApiErrorCode[] = ["conflict", "invalid", "confirmation_required", "not_found", "rate_limited", "ai_not_allowed", "unauthorized"];

async function request(method: "GET" | "PATCH" | "POST" | "DELETE", path: string, token: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${TAX}${path}`, {
      method,
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new TaxApiError("offline");
  }
  const payload = (await response.json().catch(() => null)) as { error?: string; keys?: unknown } | null;
  if (response.ok) return payload;
  if (response.status === 401) throw new TaxApiError("unauthorized");
  if (response.status === 409) throw new TaxApiError("conflict");
  if (response.status === 429) throw new TaxApiError("rate_limited");
  const code = typeof payload?.error === "string" && (KNOWN as readonly string[]).includes(payload.error) ? payload.error as TaxApiErrorCode : null;
  if (code) throw new TaxApiError(code, Array.isArray(payload?.keys) ? payload.keys.filter((key): key is string => typeof key === "string") : []);
  if (response.status === 404) throw new TaxApiError("not_found");
  if (response.status === 422) throw new TaxApiError("invalid");
  if (response.status >= 500) throw new TaxApiError("unavailable");
  throw new TaxApiError("unknown");
}

function snapshotOf(value: unknown): TaxSnapshot {
  const snapshot = parseSnapshot(value);
  if (!snapshot) throw new TaxApiError("unknown");
  return snapshot;
}

export interface TaxContext { year: number | null; subject: string | null; locale: string }

const query = ({ year, subject, locale }: TaxContext) => {
  const params = new URLSearchParams({ locale });
  if (year) params.set("year", String(year));
  if (subject) params.set("subject", subject);
  return `?${params.toString()}`;
};
const scope = ({ year, subject, locale }: TaxContext) => ({ year, subject, locale });

export async function fetchTaxSnapshot(token: string, context: TaxContext, signal?: AbortSignal): Promise<TaxSnapshot> {
  return snapshotOf(await request("GET", query(context), token, undefined, signal));
}

/** facts: key => value ("" leaves a fact unchanged); unknown: keys the person marked "I don't know". */
export async function saveTaxFacts(token: string, context: TaxContext, revision: number, facts: Record<string, string>, unknown: string[], confirmed: boolean): Promise<TaxSnapshot> {
  return snapshotOf(await request("PATCH", "/facts", token, { ...scope(context), revision, facts, unknown, confirmed }));
}

export async function classifyTransactions(token: string, context: TaxContext, revision: number, transactionIds: number[], taxClass: string, businessPct: number | null): Promise<TaxSnapshot> {
  return snapshotOf(await request("PATCH", "/mappings", token, { ...scope(context), revision, transaction_ids: transactionIds, tax_class: taxClass, business_pct: businessPct }));
}

export async function createTaxScenario(token: string, context: TaxContext, revision: number, type: string, amount: string, name: string): Promise<TaxSnapshot> {
  return snapshotOf(await request("POST", "/scenarios", token, { ...scope(context), revision, type, amount, name }));
}

export async function deleteTaxScenario(token: string, context: TaxContext, revision: number, id: string): Promise<TaxSnapshot> {
  return snapshotOf(await request("DELETE", `/scenarios/${encodeURIComponent(id)}`, token, { ...scope(context), revision }));
}

// ---- Billie in Tax (contract owned by the server's assistant controller) ---------------------------------

export interface AssistantAnswer {
  text: string; lines: Array<{ label: string; value: string }>; missing: string[]; sources: Array<{ title: string; url: string }>;
  status: string; disclaimer: string; explanation?: string | null; assumptions?: string[];
}
export interface ProposalItem {
  ref: string; label: string; field: string; type: "text" | "decimal" | "enum" | "boolean" | "date";
  options?: Array<{ value: string; label: string }>; value: unknown; before: unknown; selected: boolean;
  display?: string; consequential?: boolean; evidence?: string;
}
export interface AssistantProposal {
  id: string; action: "profile.update" | "transaction.review" | "scenario.create"; summary: string; revision: number; items: ProposalItem[];
}
export type AssistantReply =
  | { kind: "answer"; answer: AssistantAnswer }
  | { kind: "proposal"; proposal: AssistantProposal }
  | { kind: "clarification"; question: string }
  | { kind: "unsupported"; message: string };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function parseAssistantReply(value: unknown): AssistantReply {
  if (!isObject(value)) throw new TaxApiError("unknown");
  if (value.kind === "answer" && isObject(value.answer) && typeof value.answer.text === "string") {
    const answer = value.answer;
    return { kind: "answer", answer: { ...answer, text: answer.text as string, lines: Array.isArray(answer.lines) ? answer.lines as AssistantAnswer["lines"] : [],
      missing: Array.isArray(answer.missing) ? answer.missing as string[] : [], sources: Array.isArray(answer.sources) ? answer.sources as AssistantAnswer["sources"] : [],
      status: typeof answer.status === "string" ? answer.status : "", disclaimer: typeof answer.disclaimer === "string" ? answer.disclaimer : "" } };
  }
  if (value.kind === "proposal" && isObject(value.proposal) && typeof value.proposal.id === "string" && Array.isArray(value.proposal.items) && Number.isSafeInteger(value.proposal.revision)) {
    return { kind: "proposal", proposal: value.proposal as unknown as AssistantProposal };
  }
  if (value.kind === "clarification" && typeof value.question === "string") return { kind: "clarification", question: value.question };
  if (value.kind === "unsupported" && typeof value.message === "string") return { kind: "unsupported", message: value.message };
  throw new TaxApiError("unknown");
}

export async function askTaxAssistant(token: string, context: TaxContext, text: string, aiConsent: boolean): Promise<AssistantReply> {
  return parseAssistantReply(await request("POST", "/assistant", token, { text: text.slice(0, 2000), year: context.year, subject: context.subject, locale: context.locale, ai_consent: aiConsent }));
}

export async function confirmTaxProposal(token: string, proposal: AssistantProposal, items: Array<{ ref: string; value: unknown; selected: boolean }>): Promise<{ summary: string; revision: number }> {
  const body = await request("POST", `/assistant/${encodeURIComponent(proposal.id)}/confirm`, token, { revision: proposal.revision, items });
  if (!isObject(body) || body.kind !== "applied" || !Number.isSafeInteger(body.revision)) throw new TaxApiError("unknown");
  return { summary: typeof body.summary === "string" ? body.summary : "", revision: body.revision as number };
}
