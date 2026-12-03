// Keep the Rails controls available until React commits its first successful render.
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { RecurringPage, type PageData } from "../src/recurring/RecurringPage";
import { pageCopy } from "../src/recurring/recurringMessages";
import { ruleFromJson, summaryFromJson, webRecurringBackend } from "./recurringBackend";

export function mountRecurring(host: HTMLElement) {
  const fallback = host.querySelector<HTMLElement>("[data-recurring-fallback]");
  const container = host.querySelector<HTMLElement>("[data-recurring-root]");
  if (!fallback || !container) return;
  const recover = () => {
    fallback.hidden = false;
    const c = pageCopy(document.documentElement.lang);
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    const retry = document.createElement("a");
    retry.href = location.href;
    retry.textContent = c.retry;
    notice.append(c.loadFailed + " ", retry);
    container.replaceChildren(notice);
  };
  try {
    const data = JSON.parse(host.dataset.page ?? "");
    const e = data.endpoints;
    const loanLink = fallback.querySelector<HTMLAnchorElement>("[data-open-financing]");
    const initial: PageData = {
      rules: data.rules.map(ruleFromJson), summary: summaryFromJson(data.summary),
      suggestionsCount: data.suggestions_count ?? 0, matchSuggestionsCount: data.match_suggestions_count ?? 0,
      accounts: data.accounts.map((a: { id: number | string; name: string; currency: string }) => ({ ...a, id: String(a.id) })),
      categories: data.categories ?? [], locale: data.locale, today: data.today,
      hasTransactionHistory: !!data.has_transaction_history, editUrlTemplate: data.edit_url_template,
      financingEntry: loanLink ? { url: loanLink.href, label: loanLink.textContent ?? "" } : undefined,
    };
    if (!e?.list || !e.update || !e.destroy || !e.toggle) throw new Error("Invalid recurring endpoints");
    const backend = webRecurringBackend({ ...e, postDue: e.post_due, nextSteps: e.next_steps, assistantStream: e.assistant_stream }, initial.accounts);
    function MountedPage() {
      useLayoutEffect(() => { fallback!.hidden = true; }, []);
      return <RecurringPage initial={initial} backend={backend} />;
    }
    const root = createRoot(container, { onUncaughtError: recover });
    root.render(<MountedPage />);
    return root;
  } catch {
    recover();
  }
}

const host = document.getElementById("recurring-bills");
if (host) mountRecurring(host);
