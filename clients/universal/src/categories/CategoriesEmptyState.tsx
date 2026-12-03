// Clean, not-scary empty states, same tone/structure as src/recurring/RecurringEmptyState.tsx.
import type { PageMessages } from "./categoriesMessages";

export function CategoriesEmptyState({ c, onAddFirst }: { c: PageMessages; onAddFirst: () => void }) {
  return (
    <div className="bw-empty-state cat-empty-state">
      <h3>{c.empty.heading}</h3>
      <p>{c.empty.description}</p>
      <button type="button" className="bw-button bw-button-dark" onClick={onAddFirst}>{c.empty.addFirst}</button>
    </div>
  );
}

export function TagsEmptyState({ c }: { c: PageMessages }) {
  return (
    <div className="bw-empty-state cat-empty-state">
      <h3>{c.emptyTags.heading}</h3>
      <p>{c.emptyTags.description}</p>
    </div>
  );
}
