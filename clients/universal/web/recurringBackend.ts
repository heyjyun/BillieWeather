// The website's RecurringBackend implementation: CSRF-protected fetch calls to the Rails JSON
// endpoints documented in docs/architecture/recurring-bills-redesign.md, plus the existing Ask Billie
// SSE endpoint for Q&A. `command` (natural-language ACTION preview/confirm) is only wired up when the
// server payload supplies `commandEndpoints` — BillieCommand::Registry does not have recurring.* mutation
// commands registered yet (see the design doc's "Blockers" section), so until then it stays undefined
// and RecurringAssistant degrades to Q&A-only, by design.
import { BackendError, type CommandPreview, type RecurringBackend, type RuleDraft } from "../src/recurring/backend";
import type { Filters, Period, RuleRow, Suggestion, Summary } from "../src/recurring/model";

export interface RecurringEndpoints {
  list: string; summary: string; create: string;
  update: string; // "__ID__" placeholder
  destroy: string; // "__ID__" placeholder
  toggle: string; // "__ID__" placeholder
  postDue: string;
  skip: string; // "__ID__" placeholder
  confirm: string; // "__ID__" placeholder
  suggestions: string;
  confirmSuggestion: string; // "__SIGNATURE__" placeholder
  dismissSuggestion: string; // "__SIGNATURE__" placeholder
  assistantStream: string;
  commandPreview?: string;
  commandConfirm?: string; // "__ID__" placeholder
}

const csrf = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";
const withId = (template: string, id: string, token = "__ID__") => template.replace(token, encodeURIComponent(id));

async function jsonCall<T>(url: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...init,
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json", "X-CSRF-Token": csrf() } : {}), ...init.headers },
    });
  } catch {
    throw new BackendError("network");
  }
  if (response.status === 404) throw new BackendError("not_found", 404);
  if (response.status === 422) throw new BackendError("invalid", 422);
  if (!response.ok) throw new BackendError("failed", response.status);
  try { return (await response.json()) as T; } catch { return undefined as T; }
}

function query(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.direction && filters.direction !== "all") params.set("direction", filters.direction);
  if (filters.category) params.set("category", filters.category);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.accountId) params.set("account_id", filters.accountId);
  if (filters.currency) params.set("currency", filters.currency);
  if (filters.frequency) params.set("frequency", filters.frequency);
  if (filters.status) params.set("status", filters.status);
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  if (filters.amountMin) params.set("amount_min", filters.amountMin);
  if (filters.amountMax) params.set("amount_max", filters.amountMax);
  if (filters.personalOrBusiness) params.set("personal_or_business", filters.personalOrBusiness);
  return params.toString();
}

function draftToBody(draft: Partial<RuleDraft>) {
  return {
    frequency: draft.frequency, interval: draft.interval, start_on: draft.startOn, end_on: draft.endOn ?? null,
    occurrences_limit: draft.occurrencesLimit ?? null, paused: false,
    template: {
      kind: draft.kind, amount: draft.amount, account_id: draft.accountId, to_account_id: draft.toAccountId ?? null,
      category: draft.category ?? null, tags: draft.tags ?? [], merchant_name: draft.merchantName ?? null,
      note: draft.note ?? null, description: draft.description ?? null, destination_amount: draft.destinationAmount ?? null,
      fee: draft.fee ?? null, amount_kind: draft.amountKind, estimated_min: draft.estimatedMin ?? null,
      estimated_max: draft.estimatedMax ?? null, recording_method: draft.recordingMethod, personal_or_business: draft.personalOrBusiness ?? null,
    },
  };
}

function ruleFromJson(j: any): RuleRow {
  return {
    id: String(j.id), uuid: j.uuid, name: j.name, kind: j.kind, category: j.category ?? null, tags: j.tags ?? [],
    merchantName: j.merchant_name ?? null, accountId: String(j.account_id), toAccountId: j.to_account_id ? String(j.to_account_id) : null,
    currency: j.currency, amount: j.amount ?? null, amountKind: j.amount_kind ?? "fixed", estimatedMin: j.estimated_min ?? null,
    estimatedMax: j.estimated_max ?? null, frequency: j.frequency, interval: j.interval ?? 1, startOn: j.start_on, endOn: j.end_on ?? null,
    occurrencesLimit: j.occurrences_limit ?? null, nextOn: j.next_on ?? null, paused: !!j.paused, scheduleStatus: j.schedule_status ?? "active",
    recordingMethod: j.recording_method ?? "smart_match", personalOrBusiness: j.personal_or_business ?? null, note: j.note ?? null,
    description: j.description ?? null, upcoming: j.upcoming ?? [], fixedAssetCashFlowId: j.fixed_asset_cash_flow_id ? String(j.fixed_asset_cash_flow_id) : null,
  };
}

function summaryFromJson(j: any): Summary {
  return {
    period: j.period, from: j.from, to: j.to, currency: j.currency,
    income: j.income, expenses: j.expenses, transfers: j.transfers, netCashFlow: j.net_cash_flow,
  };
}

function suggestionFromJson(j: any): Suggestion {
  return {
    signature: j.signature, name: j.name, kind: j.kind, category: j.category ?? null, estimatedAmount: j.estimated_amount ?? null,
    amountRangeMin: j.amount_range_min ?? null, amountRangeMax: j.amount_range_max ?? null, frequency: j.frequency, interval: j.interval ?? 1,
    nextExpectedDate: j.next_expected_date ?? null, confidence: j.confidence ?? null, supportingTransactionIds: (j.supporting_transaction_ids ?? []).map(String),
  };
}

export function webRecurringBackend(endpoints: RecurringEndpoints): RecurringBackend {
  return {
    async list(filters: Filters) {
      const q = query(filters);
      const result = await jsonCall<{ rules: unknown[]; suggestions_count: number }>(`${endpoints.list}${q ? `?${q}` : ""}`);
      return { rules: result.rules.map(ruleFromJson), suggestionsCount: result.suggestions_count };
    },
    async summary(period: Period, from?: string, to?: string) {
      const params = new URLSearchParams({ period });
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      return summaryFromJson(await jsonCall(`${endpoints.summary}?${params.toString()}`));
    },
    async create(draft: RuleDraft) {
      return ruleFromJson(await jsonCall(endpoints.create, { method: "POST", body: JSON.stringify(draftToBody(draft)) }));
    },
    async update(id: string, draft: Partial<RuleDraft>) {
      return ruleFromJson(await jsonCall(withId(endpoints.update, id), { method: "PATCH", body: JSON.stringify(draftToBody(draft)) }));
    },
    async destroy(id: string) {
      await jsonCall<void>(withId(endpoints.destroy, id), { method: "DELETE" });
    },
    async toggle(id: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.toggle, id), { method: "PATCH" }));
    },
    async skip(id: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.skip, id), { method: "POST" }));
    },
    async confirmOccurrence(id: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.confirm, id), { method: "POST" }));
    },
    async postDue() {
      await jsonCall<void>(endpoints.postDue, { method: "POST" });
    },
    async suggestions() {
      const result = await jsonCall<{ suggestions: unknown[] }>(endpoints.suggestions);
      return result.suggestions.map(suggestionFromJson);
    },
    async confirmSuggestion(signature: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.confirmSuggestion, signature, "__SIGNATURE__"), { method: "POST" }));
    },
    async dismissSuggestion(signature: string) {
      await jsonCall<void>(withId(endpoints.dismissSuggestion, signature, "__SIGNATURE__"), { method: "POST" });
    },
    command: endpoints.commandPreview && endpoints.commandConfirm ? {
      async preview(text: string): Promise<CommandPreview> {
        const result = await jsonCall<any>(endpoints.commandPreview!, { method: "POST", body: JSON.stringify({ text, page: "recurring_rules" }) });
        return { executionId: result.execution_id, card: result.card ?? null, requiresConfirmation: !!result.requires_confirmation };
      },
      async confirm(executionId: string) {
        await jsonCall<void>(withId(endpoints.commandConfirm!, executionId), { method: "POST" });
      },
    } : undefined,
    async ask(text: string, onToken: (chunk: string) => void, signal?: AbortSignal) {
      let response: Response;
      try {
        response = await fetch(endpoints.assistantStream, {
          method: "POST", credentials: "same-origin", signal,
          headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-CSRF-Token": csrf() },
          body: JSON.stringify({ question: text, page: "recurring_rules" }),
        });
      } catch {
        throw new BackendError("network");
      }
      if (!response.ok || !response.body) throw new BackendError("failed", response.status);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const lines = block.split("\n");
          const event = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
          const data = lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
          if (!data) continue;
          try {
            const parsed = JSON.parse(data) as { text?: string; error?: string };
            if (event === "delta" && parsed.text) onToken(parsed.text);
            if (event === "error") throw new BackendError("failed");
          } catch {
            // malformed block, skip
          }
        }
      }
    },
  };
}
