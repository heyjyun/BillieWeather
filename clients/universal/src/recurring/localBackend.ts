// The desktop client's RecurringBackend (macOS / Windows): the same RecurringPage component as the
// website, backed by the device's local SQLite ledger (services/ledger.ts) instead of Rails JSON.
// Field-for-field parity with web/recurringBackend.ts's contract — see
// docs/architecture/recurring-bills-redesign.md's "Phase 4 (desktop parity)" section for what differs:
//   - `suggestions()` returns [] today. Finance::RecurringDetector's heuristics (grouping transactions
//     by merchant/amount/category and inferring a schedule) are not reimplemented against the local
//     ledger in this pass — a deliberate scope cut, not an oversight. confirmSuggestion/dismissSuggestion
//     stay implemented for interface parity but are unreachable while suggestions() is always empty.
//   - `command` stays undefined: there is no local Billie Command engine on desktop (same reason the
//     website's is undefined today — recurring.* isn't registered in BillieCommand::Registry yet).
//   - `ask` calls the server's non-streaming website-ledger endpoint (services/aiConversation.ts) and
//     delivers the whole answer as a single onToken call — desktop has no SSE stream for this.
import { decimalToCents, centsToDecimalString, type TransactionKind } from "@billie/finance-core";
import { askWebsiteLedger, type ChatMessage } from "../services/aiConversation";
import { fetchAiStatus } from "../services/aiStatus";
import { BackendError, type RecurringBackend, type RuleDraft } from "./backend";
import type { AccountOption } from "./QuickAddRecurring";
import { nextOccurrence } from "@billie/finance-core";
import type { Filters, Kind, Period, RuleRow, ScheduleStatus, Suggestion, Summary } from "./model";
import { NEVER_AUTO_POST_RECORDING_METHODS, type RecurringRecordingMethod, type RecurringRule, type RecurringSummary, type RecurringSummaryPeriod, type RecurringTemplate } from "../services/ledger";

type Ledger = {
  recurringRules(): Promise<RecurringRule[]>;
  saveRecurringRule(input: { id?: number; name: string; template: RecurringTemplate; frequency: RuleDraft["frequency"]; interval?: number; startOn: string; endOn?: string | null; autoPost?: boolean }): Promise<number>;
  setRecurringPaused(id: number, paused: boolean): Promise<void>;
  deleteRecurringRule(id: number): Promise<void>;
  skipOccurrence(id: number): Promise<void>;
  confirmOccurrence(id: number, today?: string): Promise<boolean>;
  postDue(today?: string, options?: { onlyAuto?: boolean; ruleIds?: number[] }): Promise<number>;
  recurringSummary(period: RecurringSummaryPeriod, from: string | null, to: string | null, today?: string): Promise<RecurringSummary>;
};

function scheduleStatusOf(rule: RecurringRule, today: string): ScheduleStatus {
  if (rule.paused) return "paused";
  if (rule.endOn && rule.endOn < today) return "ended";
  return "active";
}

/** The next `count` occurrence dates from `rule.nextOn` (the next not-yet-posted/skipped date), capped at `endOn`. */
function upcomingDates(rule: RecurringRule, count = 3): string[] {
  if (rule.paused || !rule.nextOn) return [];
  if (rule.endOn && rule.nextOn > rule.endOn) return [];
  const dates = [rule.nextOn];
  let date = rule.nextOn;
  while (dates.length < count) {
    const next = nextOccurrence(rule.startOn, date, rule.frequency, rule.interval);
    if (rule.endOn && next > rule.endOn) break;
    dates.push(next);
    date = next;
  }
  return dates;
}

function ruleRowFromLocal(rule: RecurringRule, currencyOf: (accountId: number) => string, today: string): RuleRow {
  const t = rule.template;
  const unknownAmount = (t.amountKind ?? "fixed") === "unknown";
  return {
    id: String(rule.id), uuid: rule.uuid, name: rule.name, kind: t.kind as Kind, category: t.category ?? null,
    tags: t.tags ?? [], merchantName: t.merchant ?? null, accountId: String(t.accountId), toAccountId: t.toAccountId != null ? String(t.toAccountId) : null,
    currency: currencyOf(t.accountId), amount: unknownAmount ? null : centsToDecimalString(t.amountCents),
    amountKind: t.amountKind ?? "fixed", estimatedMin: t.estimatedMinCents != null ? centsToDecimalString(t.estimatedMinCents) : null,
    estimatedMax: t.estimatedMaxCents != null ? centsToDecimalString(t.estimatedMaxCents) : null,
    frequency: rule.frequency, interval: rule.interval, startOn: rule.startOn, endOn: rule.endOn, occurrencesLimit: null,
    nextOn: rule.nextOn, paused: rule.paused, scheduleStatus: scheduleStatusOf(rule, today), recordingMethod: t.recordingMethod ?? "smart_match",
    personalOrBusiness: t.personalOrBusiness ?? null, note: t.note ?? null, description: t.description ?? null,
    upcoming: upcomingDates(rule),
    // Fixed-asset cash-flow linkage (Finance::FixedAssetCashFlow#recurring_rule_id) has no desktop
    // equivalent table yet; this field stays null on every desktop-created/edited rule.
    fixedAssetCashFlowId: null,
  };
}

function amountCents(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  try { return decimalToCents(value); } catch { return null; }
}

function draftTemplate(draft: Partial<RuleDraft>, base: RecurringTemplate | null): RecurringTemplate {
  const kind = (draft.kind ?? base?.kind) as TransactionKind;
  return {
    kind,
    amountCents: amountCents(draft.amount) ?? base?.amountCents ?? 0,
    accountId: draft.accountId !== undefined ? Number(draft.accountId) : base?.accountId ?? 0,
    toAccountId: draft.toAccountId !== undefined ? (draft.toAccountId ? Number(draft.toAccountId) : null) : base?.toAccountId ?? null,
    category: draft.category !== undefined ? draft.category ?? null : base?.category ?? null,
    description: draft.description !== undefined ? draft.description ?? null : base?.description ?? null,
    note: draft.note !== undefined ? draft.note ?? null : base?.note ?? null,
    merchant: draft.merchantName !== undefined ? draft.merchantName ?? null : base?.merchant ?? null,
    tags: draft.tags ?? base?.tags ?? [],
    amountKind: draft.amountKind ?? base?.amountKind ?? "fixed",
    estimatedMinCents: draft.estimatedMin !== undefined ? amountCents(draft.estimatedMin) : base?.estimatedMinCents ?? null,
    estimatedMaxCents: draft.estimatedMax !== undefined ? amountCents(draft.estimatedMax) : base?.estimatedMaxCents ?? null,
    recordingMethod: (draft.recordingMethod ?? base?.recordingMethod ?? "smart_match") as RecurringRecordingMethod,
    personalOrBusiness: draft.personalOrBusiness !== undefined ? draft.personalOrBusiness ?? null : base?.personalOrBusiness ?? null,
    // Cross-currency transfer execution is not wired into createEntry on desktop (see the file header
    // on services/ledger.ts's RecurringTemplate) — stored for forward-compatibility only, never posted.
    destinationAmountCents: draft.destinationAmount !== undefined ? amountCents(draft.destinationAmount) : base?.destinationAmountCents ?? null,
    feeCents: draft.fee !== undefined ? amountCents(draft.fee) : base?.feeCents ?? null,
  };
}

export function localBackend(options: { ledger: Ledger; accounts: () => AccountOption[]; today: () => string; getToken: () => string | null }): RecurringBackend {
  const currencyOf = (accountId: number) => options.accounts().find((a) => a.id === String(accountId))?.currency ?? options.accounts()[0]?.currency ?? "USD";
  const rowFor = async (id: string): Promise<RuleRow> => {
    const rule = (await options.ledger.recurringRules()).find((r) => String(r.id) === id);
    if (!rule) throw new BackendError("not_found", 404);
    return ruleRowFromLocal(rule, currencyOf, options.today());
  };

  return {
    async list(filters: Filters) {
      const today = options.today();
      let rows = (await options.ledger.recurringRules()).map((rule) => ruleRowFromLocal(rule, currencyOf, today));
      if (filters.direction !== "all") rows = rows.filter((r) => r.kind === filters.direction);
      if (filters.category) rows = rows.filter((r) => r.category === filters.category);
      if (filters.accountId) rows = rows.filter((r) => r.accountId === filters.accountId);
      if (filters.currency) rows = rows.filter((r) => r.currency === filters.currency);
      if (filters.frequency) rows = rows.filter((r) => r.frequency === filters.frequency);
      if (filters.status) rows = rows.filter((r) => r.scheduleStatus === filters.status);
      if (filters.personalOrBusiness) rows = rows.filter((r) => r.personalOrBusiness === filters.personalOrBusiness);
      if (filters.tag) rows = rows.filter((r) => r.tags.some((tag) => tag.toLowerCase().includes(filters.tag!.toLowerCase())));
      // date_from/date_to/amount_min/amount_max: deferred, same as web/recurringBackend.ts's `query()`.
      rows.sort((a, b) => Number(a.paused) - Number(b.paused) || (a.nextOn ?? "9999-99-99").localeCompare(b.nextOn ?? "9999-99-99") || a.name.localeCompare(b.name));
      return { rules: rows, suggestionsCount: 0 };
    },
    async summary(period: Period, from?: string, to?: string): Promise<Summary> {
      return options.ledger.recurringSummary(period, from ?? null, to ?? null, options.today());
    },
    async create(draft: RuleDraft) {
      const id = await options.ledger.saveRecurringRule({
        name: draft.name, template: draftTemplate(draft, null), frequency: draft.frequency, interval: draft.interval,
        startOn: draft.startOn, endOn: draft.endOn ?? null, autoPost: !NEVER_AUTO_POST_RECORDING_METHODS.has(draft.recordingMethod),
      });
      return rowFor(String(id));
    },
    async update(id: string, draft: Partial<RuleDraft>) {
      const existing = (await options.ledger.recurringRules()).find((r) => String(r.id) === id);
      if (!existing) throw new BackendError("not_found", 404);
      await options.ledger.saveRecurringRule({
        id: existing.id, name: draft.name ?? existing.name, template: draftTemplate(draft, existing.template),
        frequency: draft.frequency ?? existing.frequency, interval: draft.interval ?? existing.interval,
        startOn: draft.startOn ?? existing.startOn, endOn: draft.endOn !== undefined ? draft.endOn ?? null : existing.endOn,
        autoPost: existing.autoPost,
      });
      return rowFor(id);
    },
    async destroy(id: string) {
      await options.ledger.deleteRecurringRule(Number(id));
    },
    async toggle(id: string) {
      const existing = (await options.ledger.recurringRules()).find((r) => String(r.id) === id);
      if (!existing) throw new BackendError("not_found", 404);
      await options.ledger.setRecurringPaused(existing.id, !existing.paused);
      return rowFor(id);
    },
    async skip(id: string) {
      await options.ledger.skipOccurrence(Number(id));
      return rowFor(id);
    },
    async confirmOccurrence(id: string) {
      const posted = await options.ledger.confirmOccurrence(Number(id), options.today());
      if (!posted) throw new BackendError("invalid", 422);
      return rowFor(id);
    },
    async postDue() {
      await options.ledger.postDue(options.today());
    },
    // Finance::RecurringDetector's deterministic pattern detection is not reimplemented against the
    // local ledger in this pass (see the file header) — an honest empty list rather than a half build.
    async suggestions(): Promise<Suggestion[]> {
      return [];
    },
    async confirmSuggestion(suggestion: Suggestion) {
      const accounts = options.accounts();
      const draft: RuleDraft = {
        name: suggestion.name, kind: suggestion.kind, amount: suggestion.estimatedAmount,
        currency: accounts.find((a) => a.id === suggestion.accountId)?.currency ?? accounts[0]?.currency ?? "USD",
        accountId: suggestion.accountId ?? accounts[0]?.id ?? "", toAccountId: null, category: suggestion.category, tags: [],
        amountKind: suggestion.amountRange ? "estimated" : "fixed", estimatedMin: suggestion.amountRange?.min ?? null,
        estimatedMax: suggestion.amountRange?.max ?? null, recordingMethod: "smart_match",
        frequency: suggestion.frequency, interval: suggestion.interval, startOn: suggestion.nextExpectedDate ?? options.today(),
      };
      const id = await options.ledger.saveRecurringRule({
        name: draft.name, template: draftTemplate(draft, null), frequency: draft.frequency, interval: draft.interval,
        startOn: draft.startOn, endOn: null, autoPost: true,
      });
      return rowFor(String(id));
    },
    // No local dismissal store exists (and none is needed while suggestions() is always empty).
    async dismissSuggestion() {},
    async ask(text: string, onToken: (chunk: string) => void, signal?: AbortSignal) {
      const token = options.getToken();
      if (!token) throw new BackendError("unavailable");
      const status = await fetchAiStatus(token, undefined, signal);
      // Same gate as components/AskBilliePanel.tsx's Conversation: a question is never sent until the
      // person has explicitly allowed Ask Billie once (permission !== "not_configured"/"denied") — the
      // server enforces whether financial context is attached, but the first-use consent decision is ours.
      if (!status?.conversation || status.askBillie?.permission !== "allowed" || !status.askBillie.available) throw new BackendError("unavailable");
      const messages: ChatMessage[] = [{ role: "user", content: text }];
      const result = await askWebsiteLedger(token, status.conversation.route_key, messages, signal ?? new AbortController().signal);
      onToken(result.answer);
    },
  };
}
