import type { Frequency, Kind } from "./model";
import type { Template } from "./QuickAddRecurring";
import type { PageMessages } from "./recurringMessages";

const TEMPLATES: Array<{ key: keyof PageMessages["empty"]["templates"]; kind: Kind; category: string; frequency: Frequency }> = [
  { key: "salary", kind: "income", category: "Salary", frequency: "monthly" },
  { key: "freelance", kind: "income", category: "Freelance income", frequency: "monthly" },
  { key: "rent", kind: "expense", category: "Rent and housing", frequency: "monthly" },
  { key: "subscriptions", kind: "expense", category: "Subscriptions", frequency: "monthly" },
  { key: "utilities", kind: "expense", category: "Utilities", frequency: "monthly" },
  { key: "insurance", kind: "expense", category: "Insurance", frequency: "monthly" },
  { key: "loans", kind: "expense", category: "Loan payments", frequency: "monthly" },
  { key: "savings", kind: "transfer", category: "Savings contributions", frequency: "monthly" },
];

export function RecurringEmptyState({ c, hasTransactionHistory, onAddFirst, onDetect, onUseTemplate }: {
  c: PageMessages; hasTransactionHistory: boolean; onAddFirst: () => void; onDetect: () => void; onUseTemplate: (t: Template) => void;
}) {
  return (
    <div className="bw-empty-state rb-empty-state">
      <h3>{c.empty.heading}</h3>
      <p>{c.empty.description}</p>
      <div className="rb-empty-actions">
        <button type="button" className="bw-button bw-button-dark" onClick={onAddFirst}>{c.empty.addFirst}</button>
        {hasTransactionHistory ? (
          <button type="button" className="bw-button bw-button-outline" onClick={onDetect}>{c.empty.detect}</button>
        ) : null}
      </div>
      {!hasTransactionHistory && <p className="rb-empty-note">{c.empty.noHistory}</p>}
      <h4>{c.empty.templates.title}</h4>
      <div className="rb-template-grid">
        {TEMPLATES.map((t) => (
          <button type="button" key={t.key} className="bw-button bw-button-outline rb-template-card"
            onClick={() => onUseTemplate({ kind: t.kind, category: t.category, frequency: t.frequency })}>
            {c.empty.templates[t.key]}
          </button>
        ))}
      </div>
    </div>
  );
}
