import { nextOccurrence } from "@billie/finance-core";
// Shared types for the Recurring & Bills page (web and, later, the desktop client). Mirrors the
// JSON contract in docs/architecture/recurring-bills-redesign.md — keep both in sync.
export type Kind = "expense" | "income" | "transfer";
export type Direction = "all" | Kind;
export type AmountKind = "fixed" | "variable" | "estimated" | "unknown";
export type RecordingMethod = "smart_match" | "auto_record" | "confirm_before_recording" | "forecast_only";
export type ScheduleStatus = "active" | "paused" | "ended";
// Canonical backend values only (Finance::Domain::FREQUENCIES / packages/finance-core's schema): the
// server stores frequency + a plain integer interval, nothing richer. "Every 2 weeks", "quarterly",
// "twice a month" etc. are QuickAddRecurring UI presets that resolve down to one of these four plus an
// interval (or, for "twice a month" — not representable by a single interval — two linked rules);
// never add a new value here without a matching Finance::Domain::FREQUENCIES / schema change.
export type Frequency = "daily" | "weekly" | "monthly" | "yearly";
export type Period = "this_month" | "next_month" | "quarter" | "annual" | "custom";
export type ViewStyle = "list" | "calendar" | "chart";
export type PersonalOrBusiness = "personal" | "business";

export interface RuleRow {
  id: string;
  uuid: string;
  name: string;
  kind: Kind;
  category: string | null;
  tags: string[];
  merchantName: string | null;
  accountId: string;
  toAccountId: string | null;
  currency: string;
  /** Decimal string, e.g. "1500.00"; null when amountKind is "unknown". */
  amount: string | null;
  destinationAmount?: string | null;
  fee?: string | null;
  amountKind: AmountKind;
  estimatedMin: string | null;
  estimatedMax: string | null;
  frequency: Frequency;
  interval: number;
  startOn: string;
  endOn: string | null;
  occurrencesLimit: number | null;
  /** Entries already posted toward occurrencesLimit; null (or absent) when the schedule is open-ended. */
  lastMatchOn?: string | null;
  occurrencesPosted?: number | null;
  nextOn: string | null;
  paused: boolean;
  scheduleStatus: ScheduleStatus;
  recordingMethod: RecordingMethod;
  personalOrBusiness: PersonalOrBusiness | null;
  note: string | null;
  description: string | null;
  /** Next few scheduled ISO dates, as computed server-side. */
  upcoming: string[];
  fixedAssetCashFlowId: string | null;
  /**
   * A loan repayment schedule's next payment as the Financing Engine allocates it (website: Rails
   * `loan_payment`, Finance::Financing::LoanPayments), or the desktop's pending-allocation state
   * (src/recurring/loanRepayment.ts). Absent for every other schedule. Clients display it; they never split.
   */
  loanPayment?: LoanPaymentInfo | null;
}

/**
 * ok: split known (website) · incomplete: interest unknown, "Mark as paid" is refused, record it on Financing ·
 * pending_allocation: desktop payments recorded without touching the loan, waiting for their interest ·
 * local: desktop schedule with nothing pending (occurrences will be recorded as pending, never as principal).
 */
export interface LoanPaymentInfo {
  loanAccountId: string;
  date: string | null;
  status: "ok" | "incomplete" | "unsupported" | "pending_allocation" | "local";
  basis: string | null;
  principal: string | null;
  interest: string | null;
  fees: string | null;
  escrow: string | null;
  dayCount: string | null;
  financingUrl: string | null;
  pendingCount?: number;
}

export interface SummaryBucket { total: string | null; estimated: boolean }
export interface Summary {
  period: Period;
  from: string;
  to: string;
  currency: string;
  income: SummaryBucket;
  expenses: SummaryBucket;
  transfers: SummaryBucket;
  netCashFlow: SummaryBucket;
}

export interface Suggestion {
  signature: string;
  /** Opaque key for the dismissal endpoint (Finance::AssistantFeedback "discover:<dismissKey>"); not the signature. */
  dismissKey: string;
  name: string;
  kind: Kind;
  category: string | null;
  accountId: string | null;
  estimatedAmount: string | null;
  amountRange: { min: string; max: string } | null;
  frequency: Frequency;
  interval: number;
  nextExpectedDate: string | null;
  confidence: number | null;
  supportingTransactionIds: string[];
}

/** A Finance::RecurringMatcher suggestion: a real transaction that plausibly already is a due occurrence,
 * but not confidently/unambiguously enough to link automatically (Recurring & Bills §13, "smart_match"). */
export interface MatchSuggestion {
  signature: string;
  /** Opaque key for the dismissal endpoint (Finance::AssistantFeedback "recurring:<dismissKey>") — a
   * different namespace than Suggestion.dismissKey ("discover:<dismissKey>"), so the two never collide. */
  dismissKey: string;
  ruleId: string;
  ruleName: string;
  date: string;
  transactionId: string;
  transactionLabel: string;
  transactionAmount: string;
  currency: string;
  confidence: number;
  /** How many other, less-confident candidates also exist for this same occurrence. */
  alternativeCount: number;
  /** Other transaction ids that, summed with transactionId's own amount, also matched the expected
   * amount — a partial-payment/installment combination (recurring/matching.ts's combinationCandidates(),
   * Finance::RecurringMatcher#combination_candidates). Confirming still only links transactionId: the
   * (recurring_rule_id, recurring_on, account) schema only allows one linked row per occurrence, so the
   * other member(s) stay ordinary, unlinked transactions rather than a second link. Empty for a normal
   * (non-combination) suggestion. */
  partialWithIds: string[];
  /** The combination's total amount (transactionAmount plus every partialWithIds member's amount),
   * formatted like transactionAmount — present only when partialWithIds is non-empty. */
  combinedAmount?: string | null;
}

export interface Filters {
  direction: Direction;
  expenseGroup?: "bills" | "subscriptions" | "insurance" | "loans" | "taxes" | null;
  category?: string | null;
  tag?: string | null;
  accountId?: string | null;
  currency?: string | null;
  frequency?: Frequency | null;
  status?: ScheduleStatus | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  amountMin?: string | null;
  amountMax?: string | null;
  personalOrBusiness?: PersonalOrBusiness | null;
}

export const EMPTY_FILTERS: Filters = { direction: "all" };

/** `+` for income, `-` for expense, `~` for transfer — never color-only. */
export function indicatorGlyph(kind: Kind): string {
  return kind === "income" ? "+" : kind === "expense" ? "−" : "↔";
}

export function indicatorClass(kind: Kind): string {
  return kind === "income" ? "rb-amount-income" : kind === "expense" ? "rb-amount-expense" : "rb-amount-transfer";
}

export function scheduleStatusLabel(status: ScheduleStatus): string {
  return status;
}

/** True when the rule's amount must never be rendered or submitted as a bare 0. */
export function isUnknownAmount(amountKind: AmountKind, amount: string | null): boolean {
  return amountKind === "unknown" || amount === null;
}

export function matchesExpenseGroup(category: string | null, group: Filters["expenseGroup"]): boolean {
  if (!group) return true;
  const c = (category ?? "").toLowerCase();
  switch (group) {
    case "bills": return /rent|housing|utilit|bill/.test(c);
    case "subscriptions": return /subscri|membership/.test(c);
    case "insurance": return /insuran/.test(c);
    case "loans": return /loan|installment/.test(c);
    case "taxes": return /tax/.test(c);
    default: return true;
  }
}

/** Scheduled dates in the displayed window, respecting skipped, paused and exhausted schedules. */
export function scheduledDates(rule: Pick<RuleRow, "nextOn" | "startOn" | "endOn" | "paused" | "frequency" | "interval" | "occurrencesLimit" | "occurrencesPosted">,
  from: string, through: string): string[] {
  if (rule.paused || !rule.nextOn || !rule.startOn) return [];
  const end = rule.endOn && rule.endOn < through ? rule.endOn : through;
  let remaining = rule.occurrencesLimit == null ? Infinity : rule.occurrencesLimit - (rule.occurrencesPosted ?? 0);
  let date = rule.nextOn;
  if (date < from && remaining === Infinity) {
    const previous = new Date(from + "T00:00:00Z");
    previous.setUTCDate(previous.getUTCDate() - 1);
    date = nextOccurrence(rule.startOn, previous.toISOString().slice(0, 10), rule.frequency, rule.interval);
  }
  const dates: string[] = [];
  while (date <= end && remaining > 0) {
    if (date >= from) dates.push(date);
    remaining--;
    date = nextOccurrence(rule.startOn, date, rule.frequency, rule.interval);
  }
  return dates;
}
