import { ContextualCommandAssistant } from "../components/ContextualCommandAssistant";
import type { CategoriesBackend } from "./backend";
import type { PageMessages } from "./categoriesMessages";

export function CategoriesAssistant({ c, backend, locale, onActionCommitted }: {
  c: PageMessages; backend: CategoriesBackend; locale: string; onActionCommitted: () => void;
}) {
  const suggestions: Array<[string, string]> = [
    [c.assistant.suggestions.biggest, "what's my biggest category this month?"],
    [c.assistant.suggestions.uncategorized, "how many transactions need a category?"],
    [c.assistant.suggestions.create, "create a category called Pets"],
    [c.assistant.suggestions.trend, "is groceries higher than usual?"],
  ];

  return <ContextualCommandAssistant c={c} locale={locale} backend={backend} currentPage="categories"
    onActionCommitted={onActionCommitted} suggestions={suggestions} prefix="cat" />;
}
