// Copy for the Recurring & Bills page. English only for now — follow src/accounts/pageMessages.ts's
// `Record<string, PageMessages>` shape when the other five supported languages (zh-CN, zh-TW, ja, ko,
// es) are translated; pageCopy() already falls back to English for any locale not listed here, so
// nothing breaks in the meantime, but non-English users see English text on this page until then.
import type { Frequency } from "./model";

const en = {
  title: "Recurring & Bills",
  subtitle: "Manage recurring income, expenses, and transfers. Stay ahead of your financial commitments.",
  add: "Add recurring",
  nav: { all: "All", income: "Income", expense: "Expenses", transfer: "Transfers" },
  expenseGroups: { bills: "Bills", subscriptions: "Subscriptions", insurance: "Insurance", loans: "Loans", taxes: "Taxes" },
  views: { list: "List", calendar: "Calendar", chart: "Chart" },
  periods: { this_month: "This month", next_month: "Next month", quarter: "Quarterly", annual: "Annual estimate", custom: "Custom period" },
  summary: {
    income: "Recurring Income", expenses: "Recurring Expenses", transfers: "Recurring Transfers", netCashFlow: "Net Recurring Cash Flow",
    estimated: "Estimated", from: "From {from}", to: "to {to}",
  },
  filters: {
    toggle: "Filters", category: "Category", tag: "Tag", account: "Account", currency: "Currency", frequency: "Frequency",
    status: "Schedule status", dateFrom: "From date", dateTo: "To date", amountMin: "Min amount", amountMax: "Max amount",
    personalOrBusiness: "Personal / business", apply: "Apply filters", reset: "Reset",
  },
  list: {
    name: "Name", category: "Category", frequency: "Frequency", next: "Next", amount: "Amount", status: "Status", schedule: "Schedule", actions: "Actions",
    noneMatch: "No recurring entries match these filters.", every: "Every {count} {unit}",
  },
  status: {
    upcoming: "Upcoming", expected: "Expected", estimated: "Estimated", due: "Due", overdue: "Overdue",
    pendingConfirmation: "Pending confirmation", received: "Received", paid: "Paid", matched: "Matched", skipped: "Skipped",
    active: "Active", paused: "Paused", ended: "Ended",
  },
  detail: {
    title: "Details", edit: "Edit", pause: "Pause", resume: "Resume", skip: "Skip next occurrence",
    confirmReceipt: "Confirm receipt", markPaid: "Mark as paid", match: "Match transaction", end: "End schedule",
    delete: "Delete schedule", ask: "Ask Billie", close: "Close details", upcoming: "Upcoming occurrences", history: "Historical transactions",
    expectedAnnual: "Expected annual {kind}", accounts: "Accounts", tags: "Tags", notes: "Notes",
    deleteConfirm: "End this schedule? Past transactions are kept.",
  },
  empty: {
    heading: "Make recurring finances effortless",
    description: "Set up your regular income and payments once, and let Billie help you keep track.",
    addFirst: "Add your first recurring entry",
    detect: "Detect from existing transactions",
    noHistory: "Billie can detect recurring patterns once you import or record some transactions.",
    templates: {
      title: "Quick start",
      salary: "Salary & income", freelance: "Freelance & client payments", rent: "Rent & housing", subscriptions: "Subscriptions",
      utilities: "Utilities", insurance: "Insurance", loans: "Loan payments", savings: "Savings transfers",
    },
  },
  detection: {
    reviewBar: "{count} recurring transactions detected", reviewHint: "Review suggested schedules from your transaction history.",
    review: "Review suggestions", dismiss: "Dismiss", confirm: "Confirm", bulkConfirm: "Confirm selected", confidence: "Confidence",
    noneFound: "No new recurring patterns found.",
  },
  matching: {
    reviewBar: "{count} transactions may match your recurring bills", reviewHint: "Confirm a match to link it instead of recording a new entry.",
    review: "Review matches", dismiss: "Not a match", confirm: "Confirm match", confidence: "Confidence",
    noneFound: "No pending matches right now.", alsoFound: "+{count} other possible match",
  },
  quickAdd: {
    title: "Add recurring", kind: { expense: "Expense", income: "Income", transfer: "Transfer" },
    name: "Name", amount: "Amount", currency: "Currency", frequency: "Recurrence", nextDate: "Next scheduled date",
    account: "Account", fromAccount: "From account", toAccount: "To account", category: "Category",
    // UI presets only — each resolves to the server's actual {frequency, interval} (or, for twice_monthly,
    // two linked monthly rules). Keep in sync with QuickAddRecurring's PRESET_SCHEDULES.
    presets: {
      daily: "Daily", weekly: "Weekly", biweekly: "Every two weeks", twice_monthly: "Twice a month",
      monthly: "Monthly", quarterly: "Every 3 months", yearly: "Yearly", custom: "Custom",
    },
    // The server's actual Finance::Domain::FREQUENCIES base units, for list/calendar display via frequencyText().
    frequencyUnits: { daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" },
    frequencyUnitPlural: { daily: "days", weekly: "weeks", monthly: "months", yearly: "years" },
    customUnit: "Unit", customInterval: "Every",
    secondOccurrenceNote: "Twice a month is created as two linked monthly entries (day {a} and day {b}).",
    more: "Additional details", amountKind: "Amount type", amountKinds: { fixed: "Fixed", variable: "Variable", estimated: "Estimated", unknown: "Unknown" },
    estimatedRange: "Estimated range", startDate: "Start date", endDate: "End date", occurrencesLimit: "Number of occurrences",
    reminders: "Reminder preferences", remindersSoon: "Coming soon", recordingMethod: "Recording method",
    recordingMethods: {
      smart_match: "Smart Match (recommended)", auto_record: "Auto Record", confirm_before_recording: "Confirm Before Recording", forecast_only: "Forecast Only",
    },
    tags: "Tags", notes: "Notes", personalOrBusiness: "Purpose", personal: "Personal", business: "Business",
    cancel: "Cancel", save: "Save", saving: "Saving…",
    errors: { name: "Enter a name.", amount: "Enter an amount, or set amount kind to Unknown.", account: "Choose an account.", toAccount: "Choose a destination account." },
  },
  assistant: {
    title: "Ask Billie", placeholder: "Add recurring income, track expenses, or plan future payments…",
    suggestions: {
      addIncome: "Add recurring income", addExpense: "Add recurring expense", scheduleTransfer: "Schedule a transfer",
      detect: "Detect recurring transactions", review: "Review upcoming bills",
    },
    send: "Send", thinking: "Thinking…", confirm: "Confirm", cancel: "Cancel",
    actionUnavailable: "Billie can answer questions about your recurring entries now; acting on requests like this is coming soon.",
  },
  contextBar: {
    reviewNeeded: "{count} recurring transactions need review.", priceIncrease: "Your {name} increased by {percent}%.",
    paymentLate: "Your expected {name} has not arrived.", renewingSoon: "{count} subscriptions are renewing this week.",
    cashRisk: "Your upcoming expenses may exceed your available balance.", later: "Later", dismiss: "Dismiss",
  },
};

export type PageMessages = typeof en;
const pageMessages: Record<string, PageMessages> = { en };
export const pageCopy = (locale: string): PageMessages => pageMessages[locale] ?? en;

/** "Weekly" for interval 1, "Every 2 weeks" for interval > 1 — the server's frequency+interval, in words. */
export function frequencyText(c: PageMessages, frequency: Frequency, interval: number): string {
  if (interval <= 1) return c.quickAdd.frequencyUnits[frequency];
  return c.list.every.replace("{count}", String(interval)).replace("{unit}", c.quickAdd.frequencyUnitPlural[frequency]);
}
