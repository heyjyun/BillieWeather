import { ContextualCommandAssistant } from "../components/ContextualCommandAssistant";
import type { RecurringBackend } from "./backend";
import type { PageMessages } from "./recurringMessages";

export function RecurringAssistant({ c, backend, locale, onActionCommitted }: {
  c: PageMessages; backend: RecurringBackend; locale: string; onActionCommitted: () => void;
}) {
  const suggestions: Array<[string, string]> = Object.values(c.assistant.suggestions).map(label => [label, label]);
  return <ContextualCommandAssistant c={c} backend={backend} locale={locale} onActionCommitted={onActionCommitted}
    currentPage="recurring" suggestions={suggestions} prefix="rb" />;
}
