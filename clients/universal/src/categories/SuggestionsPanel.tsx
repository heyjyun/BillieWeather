// The compact review bar's "AI Suggestions" action: preview-before-apply, never silent auto-apply.
// Every proposed change is shown; the person can deselect a row or edit its target category; only rows
// still checked when "Apply selected" is pressed are written, via CategoriesBackend#aiApply (which in
// turn calls Finance::AiCategorizer.apply!, itself only ever touching transactions nobody has already
// chosen a category for).
import { useState } from "react";
import type { AiPreviewResult } from "./backend";
import type { CategoryNode, SuggestionRow } from "./model";
import type { PageMessages } from "./categoriesMessages";
import { fill } from "./categoriesMessages";

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

export function SuggestionsPanel({ preview, tree, c, aiAvailable, serviceName, maxItems, busy, error, onConsent, onEditRow, onToggleRow, onApply, onClose }: {
  preview: AiPreviewResult | null; tree: CategoryNode[]; c: PageMessages; aiAvailable: boolean; serviceName: string; maxItems: number;
  busy: boolean; error: string | null;
  onConsent: () => void; onEditRow: (index: number, category: string) => void; onToggleRow: (index: number) => void;
  onApply: (rows: SuggestionRow[]) => void; onClose: () => void;
}) {
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const names = flatten(tree);

  if (!aiAvailable) {
    return (
      <section className="bw-panel cat-suggestions-panel" aria-label={c.suggestions.title}>
        <div className="bw-panel-heading"><h2>{c.suggestions.title}</h2><button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.close}</button></div>
        <p className="bw-caption">{c.suggestions.unavailable}</p>
      </section>
    );
  }

  if (!preview) {
    return (
      <section className="bw-panel cat-suggestions-panel" aria-label={c.suggestions.title}>
        <div className="bw-panel-heading"><h2>{c.suggestions.title}</h2><button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.close}</button></div>
        <label className="bw-checkbox-inline">
          <input type="checkbox" onChange={onConsent} />
          <span>{fill(c.suggestions.consent, { service: serviceName, max: maxItems })}</span>
        </label>
        {error && <p className="bw-message bw-message-error" role="alert">{error}</p>}
        <button type="button" className="bw-button bw-button-dark" disabled={busy} onClick={onConsent}>{busy ? c.suggestions.applying : c.suggestions.run}</button>
      </section>
    );
  }

  const toggle = (i: number) => { setChecked((set) => { const next = new Set(set); next.has(i) ? next.delete(i) : next.add(i); return next; }); onToggleRow(i); };
  const selectAll = () => setChecked(new Set(preview.rows.map((_, i) => i)));
  const selectNone = () => setChecked(new Set());
  const selected = preview.rows.filter((_, i) => checked.has(i));

  return (
    <section className="bw-panel cat-suggestions-panel" aria-label={c.suggestions.title}>
      <div className="bw-panel-heading"><h2>{c.suggestions.title}</h2><button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.close}</button></div>
      <p>{c.suggestions.intro}</p>
      {error && <p className="bw-message bw-message-error" role="alert">{error}</p>}
      {preview.rows.length === 0 ? <p>{c.suggestions.none}</p> : (
        <>
          <div className="cat-suggestions-toolbar">
            <button type="button" className="bw-link-button" onClick={selectAll}>{c.suggestions.selectAll}</button>
            <button type="button" className="bw-link-button" onClick={selectNone}>{c.suggestions.selectNone}</button>
          </div>
          <ul className="cat-suggestions-list">
            {preview.rows.map((row, i) => (
              <li key={row.text + row.direction} className="cat-suggestion-row">
                <label className="bw-checkbox-inline">
                  <input type="checkbox" checked={checked.has(i)} onChange={() => toggle(i)} />
                  <span>{row.text} <small>{c.suggestions.matches.replace("{count}", String(row.ids.length))} ({row.direction === "in" ? c.review.direction.in : c.review.direction.out})</small></span>
                </label>
                <select value={row.category} disabled={!checked.has(i)} onChange={(e) => onEditRow(i, e.target.value)}>
                  {names.filter((n) => !n.hidden).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.proposals > 0 && <p className="bw-caption">{fill(c.suggestions.proposalsNote, { count: preview.proposals })}</p>}
      <div className="bw-heading-actions">
        <button type="button" className="bw-button bw-button-dark" disabled={busy || selected.length === 0} onClick={() => onApply(selected)}>
          {busy ? c.suggestions.applying : c.suggestions.apply}
        </button>
        <button type="button" className="bw-button bw-button-outline" onClick={onClose}>{c.suggestions.cancel}</button>
      </div>
    </section>
  );
}
