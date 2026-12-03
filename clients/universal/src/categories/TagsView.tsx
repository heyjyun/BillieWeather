// The "Tags" view switcher option: one slice per tag over the current filtered transaction set.
// spendingByTag() (model.ts) already guarantees the grand total counts a multi-tagged transaction once,
// even though it contributes to each of its tags' own slices.
import type { TransactionRow } from "./model";
import { spendingByTag } from "./model";
import type { Money } from "./CategoriesCharts";
import type { PageMessages } from "./categoriesMessages";
import { TagsEmptyState } from "./CategoriesEmptyState";

export function TagsView({ rows, c, money, currency, onSelectTag }: {
  rows: TransactionRow[]; c: PageMessages; money: Money; currency: string; onSelectTag: (tag: string) => void;
}) {
  const { slices, totalSpend } = spendingByTag(rows);
  if (!slices.length) return <TagsEmptyState c={c} />;
  const max = Math.max(1, ...slices.map((s) => s.amount));
  return (
    <div className="cat-tags-view">
      <p className="bw-caption">{money(totalSpend, currency)} {c.detail.eyebrow.toLowerCase()}</p>
      <ul className="cat-bar-list" aria-label={c.views.tags}>
        {slices.map((slice) => (
          <li key={slice.tag}>
            <button type="button" className="cat-bar-row" onClick={() => onSelectTag(slice.tag)}>
              <span className="cat-bar-name">{slice.tag} <small>{c.suggestions.matches.replace("{count}", String(slice.count))}</small></span>
              <span className="cat-bar-track" aria-hidden="true"><span style={{ width: `${(slice.amount / max) * 100}%` }} /></span>
              <strong>{money(slice.amount, currency)}</strong>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
