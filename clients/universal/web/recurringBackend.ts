// The website's RecurringBackend implementation: CSRF-protected fetch calls to the Rails JSON
// endpoints Finance::RecurringRulesController actually exposes (config/routes.rb's `recurring_rules`
// resource plus the existing `next_steps`/`assistant/stream` routes — no new routes were added, since
// config/routes.rb stayed claimed by another session throughout this build; see
// docs/architecture/recurring-bills-redesign.md's "Phase 1 as-built" notes):
//   - summary/suggestions are embedded in the `list` endpoint's response, not separate routes.
//   - skip/confirm reuse the existing `update` route via a top-level `occurrence_action` param.
//   - "confirm a suggestion" is a normal `create` with a draft built from the suggestion's own fields.
//   - "dismiss a suggestion" is a PATCH to the existing Ask Billie `next_steps` endpoint
//     (Finance::AssistantFeedback, key "discover:<dismissKey>").
// `command` (natural-language ACTION preview/confirm) is only wired up when the server payload supplies
// `commandEndpoints` — BillieCommand::Registry does not have recurring.* mutation commands registered
// yet (see the design doc's "Blockers" section), so until then it stays undefined and RecurringAssistant
// degrades to Q&A-only, by design.
import { BackendError, type CommandPreview, type RecurringBackend, type RuleDraft } from "../src/recurring/backend";
import type { AccountOption } from "../src/recurring/QuickAddRecurring";
import type { Filters, LoanPaymentInfo, MatchSuggestion, Period, RuleRow, Suggestion, Summary } from "../src/recurring/model";

export interface RecurringEndpoints {
  list: string; // GET (rules+summary+suggestions), POST (create)
  update: string; // "__ID__" placeholder — PATCH (field update, or occurrence_action: skip|confirm)
  destroy: string; // "__ID__" placeholder
  toggle: string; // "__ID__" placeholder
  postDue: string;
  nextSteps: string; // PATCH {key, value} — reused for suggestion dismissal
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

function query(filters: Filters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (filters.direction && filters.direction !== "all") params.set("direction", filters.direction);
  if (filters.category) params.set("category", filters.category);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.accountId) params.set("account_id", filters.accountId);
  if (filters.currency) params.set("currency", filters.currency);
  if (filters.frequency) params.set("frequency", filters.frequency);
  if (filters.status) params.set("status", filters.status);
  // date_from/date_to/amount_min/amount_max/personal_or_business: sent for forward-compatibility, but
  // Finance::RecurringRulesController#filtered_rules doesn't implement amount/date-range filtering yet
  // (deferred — see the design doc's Phase 1 "Deferred" list); the server silently ignores them today.
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  if (filters.amountMin) params.set("amount_min", filters.amountMin);
  if (filters.amountMax) params.set("amount_max", filters.amountMax);
  if (filters.personalOrBusiness) params.set("personal_or_business", filters.personalOrBusiness);
  return params.toString();
}

/** `recurring_rule` params exactly as Finance::RecurringRulesController#rule_params permits them. */
function draftToBody(draft: Partial<RuleDraft>) {
  return {
    recurring_rule: {
      name: draft.name, frequency: draft.frequency, interval: draft.interval, start_on: draft.startOn, end_on: draft.endOn ?? null,
      template: {
        kind: draft.kind, amount: draft.amount, account_id: draft.accountId, to_account_id: draft.toAccountId ?? null,
        category: draft.category ?? null, tag_names: draft.tags ?? [], merchant_name: draft.merchantName ?? null,
        note: draft.note ?? null, description: draft.description ?? null, destination_amount: draft.destinationAmount ?? null,
        fee: draft.fee ?? null, amount_kind: draft.amountKind, estimated_min: draft.estimatedMin ?? null,
        estimated_max: draft.estimatedMax ?? null, recording_method: draft.recordingMethod, personal_or_business: draft.personalOrBusiness ?? null,
        occurrences_limit: draft.occurrencesLimit ?? null,
      },
    },
  };
}

function ruleFromJson(j: any): RuleRow {
  return {
    id: String(j.id), uuid: j.uuid, name: j.name, kind: j.kind, category: j.category ?? null, tags: j.tag_names ?? [],
    merchantName: j.merchant_name ?? null, accountId: String(j.account_id), toAccountId: j.to_account_id ? String(j.to_account_id) : null,
    currency: j.currency, amount: j.amount ?? null, amountKind: j.amount_kind ?? "fixed", estimatedMin: j.estimated_min ?? null,
    estimatedMax: j.estimated_max ?? null, frequency: j.frequency, interval: j.interval ?? 1, startOn: j.start_on, endOn: j.end_on ?? null,
    lastMatchOn: j.last_match_on ?? null, occurrencesLimit: j.occurrences_limit ?? null, occurrencesPosted: j.occurrences_posted ?? null, nextOn: j.next_on ?? null, paused: !!j.paused, scheduleStatus: j.schedule_status ?? "active",
    recordingMethod: j.recording_method ?? "smart_match", personalOrBusiness: j.personal_or_business ?? null, note: j.note ?? null,
    description: j.description ?? null, upcoming: j.upcoming ?? [], fixedAssetCashFlowId: j.fixed_asset_cash_flow_id ? String(j.fixed_asset_cash_flow_id) : null,
    loanPayment: loanPaymentFromJson(j.loan_payment),
  };
}

/** Rails `loan_payment` (Finance::Financing::LoanPayments, 34cc63bc) as given: amounts are the server's, never recomputed. */
export function loanPaymentFromJson(j: any): LoanPaymentInfo | null {
  if (!j || typeof j !== "object" || j.loan_account_id == null) return null;
  const text = (value: unknown) => (value == null || value === "" ? null : String(value));
  const status = ["ok", "incomplete", "unsupported"].includes(j.status) ? j.status : "incomplete";
  return {
    loanAccountId: String(j.loan_account_id), date: text(j.date), status, basis: text(j.basis), principal: text(j.principal),
    interest: text(j.interest), fees: text(j.fees), escrow: text(j.escrow), dayCount: text(j.day_count), financingUrl: text(j.financing_url),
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
    signature: j.signature, dismissKey: String(j.dismiss_key), name: j.name, kind: j.kind, category: j.category ?? null,
    accountId: j.account_id != null ? String(j.account_id) : null, estimatedAmount: j.estimated_amount ?? null,
    amountRange: j.amount_range ? { min: String(j.amount_range.min), max: String(j.amount_range.max) } : null,
    frequency: j.frequency, interval: j.interval ?? 1, nextExpectedDate: j.next_expected_date ?? null,
    confidence: j.confidence ?? null, supportingTransactionIds: (j.supporting_transaction_ids ?? []).map(String),
  };
}

function matchSuggestionFromJson(j: any): MatchSuggestion {
  return {
    signature: j.signature, dismissKey: String(j.dismiss_key), ruleId: String(j.rule_id), ruleName: j.rule_name,
    date: j.date, transactionId: String(j.transaction_id), transactionLabel: j.transaction_label,
    transactionAmount: String(j.transaction_amount), currency: j.currency, confidence: j.confidence,
    alternativeCount: j.alternative_count ?? 0,
    partialWithIds: (j.partial_with_ids ?? []).map(String), combinedAmount: j.combined_amount != null ? String(j.combined_amount) : null,
  };
}

export function webRecurringBackend(endpoints: RecurringEndpoints, accounts: AccountOption[]): RecurringBackend {
  const currencyOf = (accountId: string | null) => accounts.find((a) => a.id === accountId)?.currency ?? accounts[0]?.currency ?? "USD";

  return {
    async list(filters: Filters) {
      const q = query(filters);
      const result = await jsonCall<{ rules: unknown[]; suggestions: unknown[]; match_suggestions: unknown[] }>(`${endpoints.list}${q ? `?${q}` : ""}`);
      return { rules: result.rules.map(ruleFromJson), suggestionsCount: result.suggestions.length, matchSuggestionsCount: result.match_suggestions.length };
    },
    async summary(period: Period, from?: string, to?: string) {
      const extra: Record<string, string> = { period };
      if (from) extra.from = from;
      if (to) extra.to = to;
      const q = query({ direction: "all" }, extra);
      const result = await jsonCall<{ summary: unknown }>(`${endpoints.list}?${q}`);
      return summaryFromJson(result.summary);
    },
    async create(draft: RuleDraft) {
      return ruleFromJson(await jsonCall(endpoints.list, { method: "POST", body: JSON.stringify(draftToBody(draft)) }));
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
      return ruleFromJson(await jsonCall(withId(endpoints.update, id), { method: "PATCH", body: JSON.stringify({ occurrence_action: "skip" }) }));
    },
    async confirmOccurrence(id: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.update, id), { method: "PATCH", body: JSON.stringify({ occurrence_action: "confirm" }) }));
    },
    async postDue() {
      await jsonCall<void>(endpoints.postDue, { method: "POST" });
    },
    async suggestions() {
      const result = await jsonCall<{ suggestions: unknown[] }>(endpoints.list);
      return result.suggestions.map(suggestionFromJson);
    },
    async confirmSuggestion(suggestion: Suggestion) {
      const draft: RuleDraft = {
        name: suggestion.name, kind: suggestion.kind, amount: suggestion.estimatedAmount, currency: currencyOf(suggestion.accountId),
        accountId: suggestion.accountId ?? accounts[0]?.id ?? "", toAccountId: null, category: suggestion.category, tags: [],
        amountKind: suggestion.amountRange ? "estimated" : "fixed", estimatedMin: suggestion.amountRange?.min ?? null,
        estimatedMax: suggestion.amountRange?.max ?? null, recordingMethod: "smart_match",
        frequency: suggestion.frequency, interval: suggestion.interval, startOn: suggestion.nextExpectedDate ?? new Date().toISOString().slice(0, 10),
      };
      return ruleFromJson(await jsonCall(endpoints.list, { method: "POST", body: JSON.stringify(draftToBody(draft)) }));
    },
    async dismissSuggestion(suggestion: Suggestion) {
      await jsonCall<void>(endpoints.nextSteps, {
        method: "PATCH",
        body: JSON.stringify({ key: `discover:${suggestion.dismissKey}`, value: { status: "dismissed" } }),
      });
    },
    async matchSuggestions() {
      const result = await jsonCall<{ match_suggestions: unknown[] }>(endpoints.list);
      return result.match_suggestions.map(matchSuggestionFromJson);
    },
    async confirmMatchSuggestion(suggestion: MatchSuggestion) {
      return ruleFromJson(await jsonCall(withId(endpoints.update, suggestion.ruleId), {
        method: "PATCH",
        body: JSON.stringify({ occurrence_action: "confirm_match", date: suggestion.date, transaction_id: suggestion.transactionId, partial_with_ids: suggestion.partialWithIds }),
      }));
    },
    async dismissMatchSuggestion(suggestion: MatchSuggestion) {
      await jsonCall(withId(endpoints.update, suggestion.ruleId), {
        method: "PATCH",
        body: JSON.stringify({ occurrence_action: "reject_match", date: suggestion.date, transaction_id: suggestion.transactionId, partial_with_ids: suggestion.partialWithIds }),
      });
    },
    async unlinkMatch(ruleId: string, date: string) {
      return ruleFromJson(await jsonCall(withId(endpoints.update, ruleId), {
        method: "PATCH",
        body: JSON.stringify({ occurrence_action: "unlink_match", date }),
      }));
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
