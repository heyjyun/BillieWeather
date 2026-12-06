// A billie-response/1 payload as Finance::BillieResponse#present returns it for a stored turn (synthetic values).
export type StoredResponse = { version: string; degraded: boolean; blocks: { type: string; v?: number; data?: unknown; ref?: string }[] };
export const STORED_RESPONSE: StoredResponse = {
  version: "billie-response/1",
  degraded: false,
  blocks: [
    { type: "markdown", ref: "answer" },
    { type: "monthly_comparison", v: 1, data: { labels: ["Month", "Income", "Expenses"], currency: "USD", monthly: [{ month: "2026-10-01", income: "17.01", expenses: "4.09" }] } },
    { type: "forecast", v: 1, data: { currency: "USD", days: 30, current_balance: "100.00", projected_balance: "-12.50", first_shortfall: { date: "2026-12-20", balance: "-12.50" },
      title: "Cash-flow forecast, 30 days", labels: { current: "Current balance", projected: "Projected balance", shortfall: "First shortfall", none: "No shortfall projected" } } },
    { type: "sources", v: 1, data: { items: [{ url: "/app/transactions?category=Food", label: "Food in October" }], title: "Sources" } },
    { type: "proposal", v: 1, data: { action: "transactions.categorize", summary: "categorize · Coffee", status: "confirmed", status_label: "Confirmed",
      note: "Historical record. Nothing changes from this conversation; review changes in BillieWeather." } },
    { type: "clarification", v: 1, data: { question: "Which account?", options: ["Checking", "Savings"], title: "Billie needs one detail" } },
    { type: "notices", v: 1, data: { texts: ["Collection probabilities are uncalibrated estimates, not guarantees."] } },
    { type: "disclaimer", v: 1, data: { text: "General information assuming US tax rules." } },
  ],
};
