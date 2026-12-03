// The compact review bar's "Review" action: an inline panel of uncategorized transactions with
// per-row accept/dismiss (model spec item 3). No AI call here — see SuggestionsPanel.tsx for the
// separate, AI-driven, preview-before-apply "AI Suggestions" flow. For a P2P-style row (Venmo/Zelle
// text in the description), this shows exactly what the transaction has — if that is only
// "Uncategorized", noDetail says so instead of inventing a counterparty or assuming a transfer.
// "Dismiss" only hides a row for the rest of this visit (no server round trip yet — see the
// DECISIONS section of the implementation report for why); it reappears after a full page reload.
import { useState } from "react";
import type { ReviewRow } from "./model";
import type { CategoryNode } from "./model";
import type { PageMessages } from "./categoriesMessages";

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

export function ReviewPanel({ rows, tree, c, money, busy, onAccept, onDismiss, onClose }: {
  rows: ReviewRow[] | null; tree: CategoryNode[]; c: PageMessages; money: (amount: string, currency: string | null) => string;
  busy: boolean; onAccept: (id: string, category: string) => void; onDismiss: (id: string) => void; onClose: () => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [choice, setChoice] = useState<Record<string, string>>({});
  const names = flatten(tree);
  const visible = (rows ?? []).filter((row) => !dismissed.has(row.id));

  const dismiss = (id: string) => { setDismissed((set) => new Set(set).add(id)); onDismiss(id); };

  return (
    <section className="bw-panel cat-review-panel" aria-label={c.review.title}>
      <div className="bw-panel-heading">
        <h2>{c.review.title}</h2>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.review.close}</button>
      </div>
      {rows === null ? null : visible.length === 0 ? <p>{c.review.empty}</p> : (
        <ul className="cat-review-list">
          {visible.map((row) => (
            <li key={row.id} className="cat-review-row">
              <div className="cat-review-main">
                <strong>{row.description}</strong>
                <small>
                  {row.bookedOn} · {money(row.amount, row.currency)} · {row.direction === "in" ? c.review.direction.in : c.review.direction.out}
                  {row.accountName ? ` · ${row.accountName}` : ""}
                </small>
                {row.note ? <small className="cat-review-note">{row.note}</small> : <small className="cat-review-note cat-review-none">{c.review.noDetail}</small>}
              </div>
              <div className="cat-review-actions">
                <select aria-label={c.review.chooseCategory} value={choice[row.id] ?? ""} onChange={(e) => setChoice((m) => ({ ...m, [row.id]: e.target.value }))}>
                  <option value="">{c.review.chooseCategory}</option>
                  {names.filter((n) => !n.hidden).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
                <button type="button" className="bw-button bw-button-small bw-button-dark" disabled={busy || !choice[row.id]} onClick={() => onAccept(row.id, choice[row.id])}>
                  {c.review.accept}
                </button>
                <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={() => dismiss(row.id)}>{c.review.dismiss}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
