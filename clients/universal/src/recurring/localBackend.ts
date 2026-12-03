import { assistantState, saveAssistantChoice } from "../services/assistantPreferences";
import type { FinanceStore } from "../services/store";
// The desktop client's RecurringBackend (macOS / Windows): the same RecurringPage component as the
// website, backed by the device's local SQLite ledger (services/ledger.ts) instead of Rails JSON.
// Field-for-field parity with web/recurringBackend.ts's contract — see
// docs/architecture/recurring-bills-redesign.md's "Phase 4 (desktop parity)" section for what differs:
//   - `suggestions()` ports Finance::RecurringDetector's grouping heuristic (see detectSuggestions
//     below) against `ledgerEntries()` rather than ActiveRecord. Two honest divergences, because
//     ledgerEntries() (deliberately kept out of this file's edit scope — see the comment on
//     detectSuggestions) exposes neither `description` nor `recurring_rule_id`: the group-by falls
//     back to category instead of a normalized description when there is no merchant, and "already
//     has a rule" is approximated by matching a candidate group's (account, kind, merchant-or-category)
//     signature against existing rules' own templates, rather than a persisted transaction<->rule link.
//   - The website command gateway writes to the server ledger. Local books do not expose it.
//   - `ask` calls the server's non-streaming website-ledger endpoint (services/aiConversation.ts) and
//     delivers the whole answer as a single onToken call — desktop has no SSE stream for this.
import { decimalToCents, centsToDecimalString, type TransactionKind } from "@billie/finance-core";
import { askWebsiteLedger, type ChatMessage } from "../services/aiConversation";
import { fetchAiStatus } from "../services/aiStatus";
import { BackendError, type RecurringBackend, type RuleDraft } from "./backend";
import type { AccountOption } from "./QuickAddRecurring";
import { nextOccurrence } from "@billie/finance-core";
import type { Filters, Frequency, Kind, MatchSuggestion, Period, RuleRow, ScheduleStatus, Suggestion, Summary } from "./model";
import { NEVER_AUTO_POST_RECORDING_METHODS, type PendingMatch, type RecurringRecordingMethod, type RecurringRule, type RecurringSummary, type RecurringSummaryPeriod, type RecurringTemplate } from "../services/ledger";
import type { DenominatedEntry } from "../services/fxLedger";

type Ledger = {
  recurringRules(): Promise<RecurringRule[]>;
  saveRecurringRule(input: { id?: number; name: string; template: RecurringTemplate; frequency: RuleDraft["frequency"]; interval?: number; startOn: string; endOn?: string | null; autoPost?: boolean }): Promise<number>;
  setRecurringPaused(id: number, paused: boolean): Promise<void>;
  deleteRecurringRule(id: number): Promise<void>;
  skipOccurrence(id: number): Promise<void>;
  confirmOccurrence(id: number, today?: string): Promise<boolean>;
  postDue(today?: string, options?: { onlyAuto?: boolean; ruleIds?: number[] }): Promise<number>;
  recurringSummary(period: RecurringSummaryPeriod, from: string | null, to: string | null, today?: string): Promise<RecurringSummary>;
  // Already public on LedgerStore (services/ledger.ts) — declared here only to keep this file's own
  // narrow view of what it depends on, not an addition to that file's surface.
  ledgerEntries(): Promise<DenominatedEntry[]>;
  pendingMatches(today?: string): Promise<PendingMatch[]>;
  confirmMatch(ruleId: number, date: string, transactionId: number, today?: string, partialWithIds?: number[]): Promise<void>;
  dismissMatch(ruleId: number, date: string, ids: number[]): Promise<void>;
  unlinkMatch(ruleId: number, date: string): Promise<void>;
};

const MIN_OCCURRENCES = 3;
const LOOKBACK_DAYS = 400;

function isoDaysAgo(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** A stable, non-cryptographic identifier (djb2) — these back a dedup/dismiss key, never a security digest. */
function hashKey(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

function groupKey(entry: Pick<DenominatedEntry, "merchant" | "category">): string {
  const merchant = entry.merchant?.trim();
  return merchant ? `merchant:${merchant.toLowerCase()}` : `category:${(entry.category ?? "").toLowerCase()}`;
}

function existingRuleKey(rule: RecurringRule): string {
  const t = rule.template;
  return `${t.accountId}\u0000${t.kind}\u0000${groupKey({ merchant: t.merchant ?? null, category: t.category ?? "" })}`;
}

/** Finance::RecurringDetector#frequency_for, ported (median_gap in whole days). */
function frequencyFor(medianGap: number): [Frequency, number] | null {
  if (medianGap <= 2) return ["daily", 1];
  if (medianGap <= 10) return ["weekly", 1];
  if (medianGap <= 20) return ["weekly", 2];
  if (medianGap <= 45) return ["monthly", 1];
  if (medianGap <= 135) return ["monthly", Math.round(medianGap / 30)];
  if (medianGap <= 420) return ["yearly", 1];
  return null;
}

function suggestionFor(accountId: number, kind: Kind, group: string, rows: DenominatedEntry[]): Suggestion | null {
  const dates = rows.map((r) => r.occurredOn).sort();
  const gaps: number[] = [];
  for (let i = 1; i < dates.length; i += 1) gaps.push(daysBetween(dates[i - 1], dates[i]));
  if (gaps.length === 0) return null;
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)];
  if (medianGap <= 0) return null;
  const tolerance = Math.max(medianGap * 0.3, 4);
  if (!gaps.every((g) => Math.abs(g - medianGap) <= tolerance)) return null;
  const frequencyAndInterval = frequencyFor(medianGap);
  if (!frequencyAndInterval) return null;
  const [frequency, interval] = frequencyAndInterval;

  const amounts = rows.map((r) => Math.abs(r.amountMinor));
  const min = Math.min(...amounts);
  const max = Math.max(...amounts);
  const mean = amounts.reduce((sum, v) => sum + v, 0) / amounts.length;
  const variable = max > 0 && (max - min) / max > 0.02;

  const avgDeviation = gaps.reduce((sum, g) => sum + Math.abs(g - medianGap), 0) / gaps.length / Math.max(medianGap, 1);
  const consistency = Math.min(Math.max(1 - avgDeviation, 0), 1);
  const confidence = Math.round((consistency * 0.7 + Math.min(rows.length / 6, 1) * 0.3) * 100) / 100;

  const byDateAsc = [...rows].sort((a, b) => a.occurredOn.localeCompare(b.occurredOn));
  const sample = byDateAsc.at(-1)!;
  const signature = hashKey(`${accountId}|${kind}|${group}`);
  return {
    signature, dismissKey: signature,
    name: (sample.merchant?.trim() || sample.category || "Recurring").slice(0, 60),
    kind, category: sample.category ?? null, accountId: String(accountId),
    estimatedAmount: centsToDecimalString(Math.round(mean)),
    amountRange: variable ? { min: centsToDecimalString(min), max: centsToDecimalString(max) } : null,
    frequency, interval,
    nextExpectedDate: nextOccurrence(dates[0], dates[dates.length - 1], frequency, interval),
    confidence, supportingTransactionIds: byDateAsc.slice(-10).map((r) => String(r.id)),
  };
}

/**
 * Finance::RecurringDetector, ported: groups live expense/income/transfer entries (not already
 * matching an existing rule's own template) by (account, kind, merchant-or-category), and proposes a
 * schedule for any group with >= MIN_OCCURRENCES at a roughly consistent interval. Read-only; never
 * creates a rule itself (confirmSuggestion below does, through the same validated path as a manual
 * create).
 */
function detectSuggestions(entries: DenominatedEntry[], rules: RecurringRule[], today: string): Suggestion[] {
  const cutoff = isoDaysAgo(today, LOOKBACK_DAYS);
  const groups = new Map<string, { accountId: number; kind: Kind; group: string; rows: DenominatedEntry[] }>();
  for (const entry of entries) {
    if (entry.deleted || entry.accountId === null) continue;
    if (entry.kind !== "expense" && entry.kind !== "income" && entry.kind !== "transfer") continue;
    if (entry.occurredOn < cutoff || entry.occurredOn > today) continue;
    const accountId = Number(entry.accountId);
    const group = groupKey(entry);
    const mapKey = `${accountId}\u0000${entry.kind}\u0000${group}`;
    const bucket = groups.get(mapKey);
    if (bucket) bucket.rows.push(entry);
    else groups.set(mapKey, { accountId, kind: entry.kind, group, rows: [entry] });
  }

  const existing = new Set(rules.map(existingRuleKey));
  const suggestions: Suggestion[] = [];
  for (const [mapKey, { accountId, kind, group, rows }] of groups) {
    if (rows.length < MIN_OCCURRENCES || existing.has(mapKey)) continue;
    const suggestion = suggestionFor(accountId, kind, group, rows);
    if (suggestion) suggestions.push(suggestion);
  }
  return suggestions.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
}

function scheduleStatusOf(rule: RecurringRule, today: string): ScheduleStatus {
  if (rule.paused) return "paused";
  if (rule.endOn && rule.endOn < today) return "ended";
  if (rule.template.occurrencesLimit != null && (rule.occurrencesPosted ?? 0)>=rule.template.occurrencesLimit) return "ended";
  return "active";
}

/** The next `count` occurrence dates from `rule.nextOn` (the next not-yet-posted/skipped date), capped at `endOn`. */
function upcomingDates(rule: RecurringRule, count = 3): string[] {
  if (rule.paused || !rule.nextOn) return [];
  if (rule.endOn && rule.nextOn > rule.endOn) return [];
  if (rule.template.occurrencesLimit != null) count=Math.min(count,rule.template.occurrencesLimit-(rule.occurrencesPosted??0));
  if (count<=0) return [];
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
    destinationAmount: t.destinationAmountCents == null ? null : centsToDecimalString(t.destinationAmountCents),
    fee: t.feeCents == null ? null : centsToDecimalString(t.feeCents),
    currency: currencyOf(t.accountId), amount: unknownAmount ? null : centsToDecimalString(t.amountCents),
    amountKind: t.amountKind ?? "fixed", estimatedMin: t.estimatedMinCents != null ? centsToDecimalString(t.estimatedMinCents) : null,
    estimatedMax: t.estimatedMaxCents != null ? centsToDecimalString(t.estimatedMaxCents) : null,
    frequency: rule.frequency, interval: rule.interval, startOn: rule.startOn, endOn: rule.endOn, occurrencesLimit: t.occurrencesLimit ?? null, occurrencesPosted: rule.occurrencesPosted ?? 0,
    lastMatchOn: rule.lastMatchOn, nextOn: rule.nextOn, paused: rule.paused, scheduleStatus: scheduleStatusOf(rule, today), recordingMethod: t.recordingMethod ?? "smart_match",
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
    occurrencesLimit: draft.occurrencesLimit === undefined ? base?.occurrencesLimit ?? null : draft.occurrencesLimit,
    destinationAmountCents: draft.destinationAmount !== undefined ? amountCents(draft.destinationAmount) : base?.destinationAmountCents ?? null,
    feeCents: draft.fee !== undefined ? amountCents(draft.fee) : base?.feeCents ?? null,
  };
}

export function localBackend(options: { store: FinanceStore; ledger: Ledger; accounts: () => AccountOption[]; today: () => string; getToken: () => string | null }): RecurringBackend {
  const currencyOf = (accountId: number) => options.accounts().find((a) => a.id === String(accountId))?.currency ?? options.accounts()[0]?.currency ?? "USD";
  const rowFor = async (id: string): Promise<RuleRow> => {
    const rule = (await options.ledger.recurringRules()).find((r) => String(r.id) === id);
    if (!rule) throw new BackendError("not_found", 404);
    return ruleRowFromLocal(rule, currencyOf, options.today());
  };

  const discover = async (rules: RecurringRule[]) => {
    const [entries, feedback] = await Promise.all([options.ledger.ledgerEntries(), assistantState(options.store)]);
    return detectSuggestions(entries, rules, options.today()).filter(suggestion => {
      const choice = feedback["discover:" + suggestion.dismissKey];
      if (!choice || typeof choice !== "object") return true;
      return choice.status !== "dismissed" && !(choice.status === "deferred" && Number(choice.until) > Date.now());
    });
  };
  return {
    async list(filters: Filters) {
      const today = options.today();
      const rules = await options.ledger.recurringRules();
      let rows = rules.map((rule) => ruleRowFromLocal(rule, currencyOf, today));
      if (filters.direction !== "all") rows = rows.filter((r) => r.kind === filters.direction);
      if (filters.category) rows = rows.filter((r) => r.category === filters.category);
      if (filters.accountId) rows = rows.filter((r) => r.accountId === filters.accountId);
      if (filters.currency) rows = rows.filter((r) => r.currency === filters.currency);
      if (filters.frequency) rows = rows.filter((r) => r.frequency === filters.frequency);
      if (filters.status) rows = rows.filter((r) => r.scheduleStatus === filters.status);
      if (filters.personalOrBusiness) rows = rows.filter((r) => r.personalOrBusiness === filters.personalOrBusiness);
      if (filters.tag) rows = rows.filter((r) => r.tags.some((tag) => tag.toLowerCase().includes(filters.tag!.toLowerCase())));
      if (filters.dateFrom) rows = rows.filter(r=>r.nextOn !== null && r.nextOn>=filters.dateFrom!);
      if (filters.dateTo) rows = rows.filter(r=>r.nextOn !== null && r.nextOn<=filters.dateTo!);
      if (filters.amountMin?.trim() && Number.isFinite(Number(filters.amountMin))) rows=rows.filter(r=>r.amount!==null && Number(r.amount)>=Number(filters.amountMin));
      if (filters.amountMax?.trim() && Number.isFinite(Number(filters.amountMax))) rows=rows.filter(r=>r.amount!==null && Number(r.amount)<=Number(filters.amountMax));
      rows.sort((a, b) => Number(a.paused) - Number(b.paused) || (a.nextOn ?? "9999-99-99").localeCompare(b.nextOn ?? "9999-99-99") || a.name.localeCompare(b.name));
      const [discoveries, matches] = await Promise.all([discover(rules), options.ledger.pendingMatches(today)]);
      return { rules: rows, suggestionsCount: discoveries.length, matchSuggestionsCount: matches.length };
    },
    async history(id) {
      const entries = await options.store.recurringOccurrenceEntries([Number(id)]);
      return [...new Set(entries.filter(entry => !entry.deleted).map(entry => entry.on))].sort().reverse();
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
        autoPost: draft.recordingMethod && draft.recordingMethod !== existing.template.recordingMethod ? !NEVER_AUTO_POST_RECORDING_METHODS.has(draft.recordingMethod) : existing.autoPost,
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
    async suggestions(): Promise<Suggestion[]> {
      return discover(await options.ledger.recurringRules());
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
    async dismissSuggestion(suggestion) {
      await saveAssistantChoice(options.store, "discover:" + suggestion.dismissKey, {status:"dismissed"});
    },
    // Smart-match reconciliation (Finance::RecurringMatcher's desktop-local counterpart): pendingMatches()
    // does the actual scoring (recurring/matching.ts) and self-exclusion of already-dismissed occurrences;
    // this just shapes its output into the same MatchSuggestion contract web/recurringBackend.ts uses.
    async matchSuggestions(): Promise<MatchSuggestion[]> {
      const pending = await options.ledger.pendingMatches(options.today());
      return pending.map((p) => ({
        signature: `${p.ruleId}:${p.date}`, dismissKey: `${p.ruleId}:${p.date}`, ruleId: String(p.ruleId), ruleName: p.ruleName, date: p.date,
        transactionId: String(p.transactionId), transactionLabel: p.transactionLabel, transactionAmount: centsToDecimalString(p.transactionAmountCents),
        currency: p.currency, confidence: p.confidence, alternativeCount: p.alternativeCount,
        partialWithIds: p.partialWithIds.map(String), combinedAmount: p.combinedAmountCents != null ? centsToDecimalString(p.combinedAmountCents) : null,
      }));
    },
    async confirmMatchSuggestion(suggestion: MatchSuggestion) {
      await options.ledger.confirmMatch(Number(suggestion.ruleId), suggestion.date, Number(suggestion.transactionId), options.today(), suggestion.partialWithIds.map(Number));
      return rowFor(suggestion.ruleId);
    },
    async dismissMatchSuggestion(suggestion: MatchSuggestion) {
      await options.ledger.dismissMatch(Number(suggestion.ruleId), suggestion.date, [suggestion.transactionId, ...suggestion.partialWithIds].map(Number));
    },
    async unlinkMatch(ruleId: string, date: string) {
      await options.ledger.unlinkMatch(Number(ruleId), date);
      return rowFor(ruleId);
    },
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
