// Rails serves the Budgets homepage host first (app/views/finance/budgets/index.html.erb): a data-page JSON
// payload, an empty [data-budgets-root] and a functionally complete no-JS fallback. This mounts the shared
// Universal homepage (src/pages/BudgetsHome.tsx) and hides the fallback once React has rendered; any
// failure restores the fallback with a reload link (same pattern as web/recurring.tsx).
//
// Plan with Billie on the website reuses the site's existing Ask Billie conversation (the global panel,
// public/ask-billie-widget.js, mounted by the layout): the inline panel hands the question to that panel
// instead of starting a second assistant. The plan panel is the server-rendered one (?plan=<id>), moved
// under its budget so its forms keep posting to Finance::BudgetsController#update.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider, isLocale, useI18n, type Locale } from "../src/i18n";
import homeCopy from "../src/i18n/budgetsHome.json";
import { BudgetsHome, type BillieSlotProps, type BudgetSummary } from "../src/pages/BudgetsHome";
import { BudgetDraftWorkspace } from "../src/components/BudgetDraftWorkspace";
import type { BudgetDraftBackend } from "../src/services/budgetDrafts";
import { httpBudgetDraftBackend } from "./budgetDraftsBackend";
import { draftFromJson, snapshotFromJson, webBudgetsBackend, withId, type BudgetsEndpoints } from "./budgetsBackend";

const WAIT_MS = 8000;

/** Opens the global Ask Billie panel and sends `question` through it once it accepts input. Never
 * bypasses its permission prompt: if sending stays disabled the question is left as the panel's draft. */
export function askGlobalBillie(question: string, doc: Document = document): boolean {
  const root = doc.querySelector<HTMLElement>("[data-ask-billie-widget]");
  const launcher = root?.querySelector<HTMLButtonElement>("[data-abw-launcher]");
  const panel = root?.querySelector<HTMLElement>("[data-abw-panel]");
  const input = root?.querySelector<HTMLTextAreaElement | HTMLInputElement>("[data-abw-input]");
  const form = root?.querySelector<HTMLFormElement>("[data-abw-form]");
  if (!root || !launcher || !panel || !input || !form) return false;
  if (panel.hidden || launcher.getAttribute("aria-expanded") !== "true") launcher.click();
  input.value = question;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const started = Date.now();
  const trySend = () => {
    if (!input.disabled) {
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      return;
    }
    if (Date.now() - started < WAIT_MS) setTimeout(trySend, 150);
  };
  trySend();
  return true;
}

function WebPlanWithBillie({ heading, placeholder, suggestions, seed, onSeedUsed, onBudgetsChanged, drafts }: BillieSlotProps & { drafts: BudgetDraftBackend | null }) {
  const { locale } = useI18n();
  const h = homeCopy[locale];
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (seed === null) return;
    setDraft(seed);
    input.current?.focus({ preventScroll: true });
    onSeedUsed();
  }, [seed]); // eslint-disable-line react-hooks/exhaustive-deps
  function send(question: string) {
    const text = question.trim();
    if (!text) return;
    if (askGlobalBillie(text)) { setDraft(""); setNote(h.billieSent); } else setNote(h.billieUnavailable);
  }
  return (
    <section className="bw-panel bh-billie-web bw-plan-with-billie" aria-labelledby="plan-with-billie-heading">
      <h2 id="plan-with-billie-heading">{heading}</h2>
      <form className="bh-billie-form" onSubmit={(event: FormEvent) => { event.preventDefault(); send(draft); }}>
        <label className="bw-sr-only" htmlFor="plan-with-billie-input">{heading}</label>
        <input ref={input} id="plan-with-billie-input" type="text" value={draft} placeholder={placeholder} maxLength={2000} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className="bw-button bw-button-dark" disabled={!draft.trim()}>{h.ask}</button>
      </form>
      <div className="bh-chips" role="group" aria-label={heading}>
        {suggestions.map((text) => <button key={text} type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => send(text)}>{text}</button>)}
      </div>
      {note && <p className="bw-caption" role="status">{note}</p>}
      {/* Billie's editable budget drafts (§9.4/§9.5): Agent C's shared workspace over /app/budget_drafts. */}
      {drafts && <BudgetDraftWorkspace backend={drafts} onChanged={onBudgetsChanged} />}
    </section>
  );
}

/** The server-rendered plan panel for this budget, adopted into the React tree; any other budget's plan
 * is one navigation away (?plan=<id>), since every plan form posts and redirects back there. */
function WebPlanPanel({ budget, source, planUrl }: { budget: BudgetSummary; source: HTMLElement | null; planUrl: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const available = source?.dataset.budgetsPlan === budget.id;
  useLayoutEffect(() => {
    if (available && slot.current && source) slot.current.appendChild(source);
  }, [available, source]);
  useEffect(() => {
    if (!available) window.location.assign(withId(planUrl, budget.id));
  }, [available, planUrl, budget.id]);
  return <div ref={slot} data-budget-plan-slot={budget.id} />;
}

export function mountBudgets(host: HTMLElement) {
  const fallback = host.querySelector<HTMLElement>("[data-budgets-fallback]");
  const container = host.querySelector<HTMLElement>("[data-budgets-root]");
  if (!fallback || !container) return;
  const planSource = host.querySelector<HTMLElement>("[data-budgets-plan]");
  const lang = (document.documentElement.lang || "en") as Locale;
  const recover = () => {
    fallback.hidden = false;
    if (planSource && !host.contains(planSource)) host.append(planSource);
    const c = homeCopy[isLocale(lang) ? lang : "en"];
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
    const e = data?.endpoints as BudgetsEndpoints | undefined;
    if (!e?.list || !e.create || !e.update || !e.destroy || !e.template || !e.plan || !e.dismiss_notification) throw new Error("Invalid budgets endpoints");
    const initial = snapshotFromJson(data);
    const locale: Locale = isLocale(data.locale) ? data.locale : isLocale(lang) ? lang : "en";
    const backend = webBudgetsBackend(e);
    const drafts = typeof data.endpoints.drafts === "string" ? httpBudgetDraftBackend({ base: data.endpoints.drafts }) : null;
    const draft = data.draft ? draftFromJson(data.draft) : null;
    const startCreating = new URLSearchParams(location.search).has("new");
    function MountedPage() {
      useLayoutEffect(() => { fallback!.hidden = true; }, []);
      return (
        <BudgetsHome backend={backend} initial={initial} initialDraft={draft} startCreating={startCreating}
          initialPlanId={typeof data.plan_id === "string" ? data.plan_id : null}
          slots={{
            billie: (props) => <WebPlanWithBillie {...props} drafts={drafts} />,
            plan: (budget) => <WebPlanPanel budget={budget} source={planSource} planUrl={e!.plan} />,
          }} />
      );
    }
    const root = createRoot(container, { onUncaughtError: recover });
    root.render(<I18nProvider initial={locale}><MountedPage /></I18nProvider>);
    return root;
  } catch {
    recover();
  }
}

const host = document.getElementById("budgets-home");
if (host) mountBudgets(host);
