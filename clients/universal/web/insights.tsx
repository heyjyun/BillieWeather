// Rails serves a plain, already-localized fallback inside #insight-cards first (the cards and
// generate-analysis forms already in app/views/finance/insights/show.html.erb); this takes over for
// interactivity (feedback, Later/Dismiss, the For You/History tabs) once it loads — same
// progressive-enhancement convention as web/accounts.tsx. Copy comes from Rails (already localized for
// the signed-in person's locale), not a client-side dictionary, via the container's data-copy JSON.
import {createRoot} from "react-dom/client";
import {useCallback, useEffect, useState} from "react";
import {InsightCard} from "../src/insights/InsightCard";
import type {InsightCardData, InsightEventKind, InsightRating} from "../src/insights/types";
import type {InsightsCopy} from "../src/i18n/insights";
import {LearningPanel} from "../src/insights/LearningPanel";
import {InsightList} from "../src/insights/InsightList";
import {webInsightsClient} from "./insightsBackend";
import {newlyDisplayed} from "../src/insights/displayedOnce";

type View = "for_you" | "history" | "learning";

// The page has exactly one conversation: the global Ask Billie widget when the layout renders it (Rails
// then omits the embedded chat — see app/views/finance/insights/show.html.erb), otherwise that embedded
// #ask-billie chat. Only the widget's public DOM contract (its launcher button) is used here.
const askBillieWidget = () => document.querySelector<HTMLElement>("[data-ask-billie-widget]");

function openAskBillie() {
  const widget = askBillieWidget();
  if (widget) {
    const launcher = widget.querySelector<HTMLButtonElement>("[data-abw-launcher]");
    if (launcher && launcher.getAttribute("aria-expanded") !== "true") launcher.click();
    return;
  }
  const input = document.getElementById("ask-billie-input");
  input?.scrollIntoView?.({behavior: "smooth", block: "center"});
  input?.focus({preventScroll: true});
}

// Same as Desktop's pages/Insights.tsx: open Ask Billie on arriving, with the personalized suggestion as
// the input's gray placeholder (never its value). The widget's module script may set itself up after this
// bundle runs, so wait for it rather than racing it.
function openWidgetOnArrival(suggestion: string | undefined) {
  const run = () => {
    const widget = askBillieWidget();
    if (widget?.dataset.abwReady !== "1") return;
    const input = widget.querySelector<HTMLTextAreaElement>("[data-abw-input]");
    if (suggestion && input) input.placeholder = suggestion;
    openAskBillie();
  };
  if (askBillieWidget()?.dataset.abwReady === "1") run();
  else window.addEventListener("load", run, {once: true});
}

function Root({copy, currencyLocale}: {copy: InsightsCopy; currencyLocale: string}) {
  const client = webInsightsClient();
  const [view, setView] = useState<View>("for_you");
  const [cards, setCards] = useState<InsightCardData[] | null>(null);

  const refresh = useCallback(async (next: View) => {
    if (next === "learning") return;
    const fetched = await client.listCards(next === "history" ? "history" : "for_you").catch(() => []);
    setCards(fetched);
    // Recorded once per card per browser-tab session (src/insights/displayedOnce.ts), not on every page load.
    for (const id of newlyDisplayed(window.location.origin, fetched)) void client.recordEvent(id, "displayed");
  }, [client]);

  useEffect(() => { void refresh(view); }, [view, refresh]);

  const formatMoney = (cents: number, currency: string) => new Intl.NumberFormat(currencyLocale, {style: "currency", currency}).format(cents / 100);

  async function handleEvent(card: InsightCardData, kind: Exclude<InsightEventKind, "displayed" | "restored">) {
    await client.recordEvent(card.id, kind);
    if (kind === "dismissed" || kind === "deferred") setCards((current) => current?.filter((c) => c.id !== card.id) ?? current);
  }
  async function handleRate(card: InsightCardData, rating: InsightRating, reasons: string[], note: string) {
    const feedback = await client.rate(card.id, rating, reasons, note);
    setCards((current) => current?.map((c) => (c.id === card.id ? {...c, feedback} : c)) ?? current);
  }
  async function handleWithdraw(card: InsightCardData) {
    await client.withdrawRating(card.id);
    setCards((current) => current?.map((c) => (c.id === card.id ? {...c, feedback: null} : c)) ?? current);
  }
  function handleActionCardUpdated(updated: InsightCardData) {
    setCards((current) => current?.map((c) => (c.id === updated.id ? updated : c)) ?? current);
  }

  return (
    <div className="fic-page">
      <nav className="fic-tabs" aria-label="Insights views">
        {(["for_you", "history", "learning"] as View[]).map((v) => (
          <button key={v} type="button" className={`bw-pill${view === v ? " fic-tab-active" : ""}`} aria-current={view === v} onClick={() => { if (v !== view) { setCards(null); setView(v); } }}>
            {v === "for_you" ? copy.forYou : v === "history" ? copy.history : copy.learning}
          </button>
        ))}
      </nav>
      {view === "learning" ? (
        <LearningPanel client={client} copy={copy} />
      ) : (
        <InsightList view={view} cards={cards} copy={copy} onAskBillie={openAskBillie}
          renderCard={(card) => (
            <InsightCard key={card.id} card={card} copy={copy} locale={currencyLocale} formatMoney={formatMoney}
              onEvent={(kind) => handleEvent(card, kind)}
              onRate={(rating, reasons, note) => handleRate(card, rating, reasons, note)}
              onWithdrawRating={() => handleWithdraw(card)}
              onProposeAction={() => client.proposeAction(card.id)}
              onConfirmAction={(executionId, token, acknowledged) => client.confirmAction(card.id, executionId, token, acknowledged)}
              onActionCardUpdated={handleActionCardUpdated} />
          )} />
      )}
    </div>
  );
}

/** Exported for tests. `#insight-cards` has no meaningful server-rendered fallback of its own (the
 * real no-JS fallback is the separate analysis_summary/chat sections elsewhere on the page — see the
 * comment above), so on any mount failure this leaves the container showing the same localized empty
 * copy a signed-in person with no insights yet would see, rather than a half-rendered tree or a
 * JS-throws-and-everything-stops failure that could take the rest of the page down with it. */
export function mountInsights(host: HTMLElement) {
  let copy: InsightsCopy | undefined;
  try {
    copy = JSON.parse(host.dataset.copy || "{}") as InsightsCopy;
  } catch {
    copy = undefined;
  }
  if (!copy) return;
  const showSafeEmpty = () => { host.textContent = copy!.empty ?? ""; };
  const currencyLocale = host.dataset.locale || "en";
  try {
    createRoot(host, { onUncaughtError: showSafeEmpty }).render(<Root copy={copy} currencyLocale={currencyLocale} />);
    openWidgetOnArrival(host.dataset.askSuggestion || undefined);
  } catch {
    showSafeEmpty();
  }
}

const root = document.getElementById("insight-cards");
if (root) mountInsights(root);
