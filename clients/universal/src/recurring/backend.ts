// The Recurring & Bills backend contract. The website (web/recurringBackend.ts) implements this against
// Rails JSON endpoints; a future desktop implementation backs it with local SQLite (store.ledger.*),
// same split as clients/universal/src/accounts/backend.ts vs web/accountsBackend.ts.
import type { AllocationParts, AllocationResult, PartLabels, PendingLoanRepayment } from "./loanRepayment";
import type { Filters, Frequency, Kind, MatchSuggestion, PersonalOrBusiness, Period, RecordingMethod, RuleRow, Suggestion, Summary } from "./model";

export class BackendError extends Error {
  constructor(readonly code: "network" | "timeout" | "invalid" | "failed" | "not_found" | "unavailable", readonly status?: number) {
    super(code);
    this.name = "BackendError";
  }
}

export interface RuleDraft {
  name: string;
  kind: Kind;
  amount: string | null;
  currency: string;
  accountId: string;
  toAccountId?: string | null;
  category?: string | null;
  tags?: string[];
  merchantName?: string | null;
  note?: string | null;
  description?: string | null;
  destinationAmount?: string | null;
  fee?: string | null;
  amountKind: "fixed" | "variable" | "estimated" | "unknown";
  estimatedMin?: string | null;
  estimatedMax?: string | null;
  recordingMethod: RecordingMethod;
  personalOrBusiness?: PersonalOrBusiness | null;
  frequency: Frequency;
  interval: number;
  startOn: string;
  endOn?: string | null;
  occurrencesLimit?: number | null;
  /**
   * UI-only: set by the "Twice a month" QuickAddRecurring preset, which isn't a single representable
   * schedule (the server only has frequency + interval). When set, the page creates this draft, then a
   * second linked monthly draft anchored on this day of month. Never sent to the server.
   */
  secondMonthlyDay?: number | null;
}

/** A generic, not-yet-committed action preview from the Billie Command engine (see RecurringAssistant). */
export interface CommandPreview {
  executionId: string;
  card: { type: string; label?: string; changes?: Array<{ field: string; before?: unknown; after?: unknown }>; [key: string]: unknown } | null;
  requiresConfirmation: boolean;
}

export interface RecurringBackend {
  /** matchSuggestionsCount is optional so a backend that doesn't implement smart-match reconciliation
   * yet (e.g. clients/universal/src/recurring/localBackend.ts) stays a valid RecurringBackend. */
  list(filters: Filters): Promise<{ rules: RuleRow[]; suggestionsCount: number; matchSuggestionsCount?: number }>;
  summary(period: Period, from?: string, to?: string): Promise<Summary>;
  create(draft: RuleDraft): Promise<RuleRow>;
  update(id: string, draft: Partial<RuleDraft>): Promise<RuleRow>;
  destroy(id: string): Promise<void>;
  toggle(id: string): Promise<RuleRow>;
  skip(id: string): Promise<RuleRow>;
  confirmOccurrence(id: string): Promise<RuleRow>;
  postDue(): Promise<void>;
  suggestions(): Promise<Suggestion[]>;
  confirmSuggestion(suggestion: Suggestion): Promise<RuleRow>;
  dismissSuggestion(suggestion: Suggestion): Promise<void>;
  /** Finance::RecurringMatcher's pending reconciliation candidates — a separate review bar from the
   * pattern-detection `suggestions()` above (different feature, different dismissal namespace). Optional
   * for the same reason as list()'s matchSuggestionsCount: not every backend implements this yet. */
  matchSuggestions?(): Promise<MatchSuggestion[]>;
  /** Links the suggested transaction to that occurrence instead of posting a new one. */
  confirmMatchSuggestion?(suggestion: MatchSuggestion): Promise<RuleRow>;
  dismissMatchSuggestion?(suggestion: MatchSuggestion): Promise<void>;
  /**
   * Undoes an already-confirmed (or auto-linked) match for one rule's occurrence — Finance::RecurringMatcher's
   * `unlink_match` occurrence action. Takes the rule id and occurrence date directly rather than a
   * `MatchSuggestion` (the occurrence is no longer a *pending* suggestion once linked, so there is no
   * suggestion object left to pass by the time this is relevant). Optional for the same reason as the
   * other matchSuggestions members: not every backend implements smart-match reconciliation yet.
   */
  unlinkMatch?(ruleId: string, date: string): Promise<RuleRow>;
  /**
   * Natural-language action preview/execute, through the same Billie Command engine as the global
   * assistant. `null` when this deployment hasn't wired recurring.* commands into the registry yet
   * (BillieCommand::Registry entries pending — see docs/architecture/recurring-bills-redesign.md) —
   * RecurringAssistant must degrade to Q&A-only when this is absent, not throw.
   */
  command?: {
    preview(text: string): Promise<CommandPreview>;
    confirm(executionId: string): Promise<void>;
  };
  /** Plain-language Q&A (Ask Billie), always available. */
  ask(text: string, onToken: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
  /**
   * Desktop only (src/recurring/loanRepayment.ts): loan payments recorded as "allocation pending" because
   * this device has no loan terms, and their allocation once the person enters the lender's interest. The
   * website allocates on its Financing page instead, so its backend leaves this out.
   */
  loanRepayments?: {
    pending(ruleId: string): Promise<PendingLoanRepayment[]>;
    allocate(pending: PendingLoanRepayment, parts: AllocationParts, labels?: PartLabels, statementVerified?: boolean): Promise<AllocationResult>;
    bankCandidates?(item: PendingLoanRepayment): Promise<Array<{ id: number; bookedOn: string; amountCents: number }>>;
    linkBankRow?(item: PendingLoanRepayment, rowId: number): Promise<void>;
    unlinkBankRow?(rowId: number): Promise<void>;
    undo(result: AllocationResult): Promise<void>;
    /** Opens the website's Financing page (loans tool). */
    openFinancing(): void;
  };
}
