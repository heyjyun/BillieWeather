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
import {webInsightsClient} from "./insightsBackend";

type View = "for_you" | "history" | "learning";

function Root({copy, currencyLocale}: {copy: InsightsCopy; currencyLocale: string}) {
  const client = webInsightsClient();
  const [view, setView] = useState<View>("for_you");
  const [cards, setCards] = useState<InsightCardData[] | null>(null);

  const refresh = useCallback(async (next: View) => {
    if (next === "learning") return;
    const fetched = await client.listCards(next === "history" ? "history" : "for_you").catch(() => []);
    setCards(fetched);
    for (const card of fetched) void client.recordEvent(card.id, "displayed");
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

  return (
    <div className="fic-page">
      <nav className="fic-tabs" aria-label="Insights views">
        {(["for_you", "history", "learning"] as View[]).map((v) => (
          <button key={v} type="button" className={`bw-pill${view === v ? " fic-tab-active" : ""}`} aria-current={view === v} onClick={() => setView(v)}>
            {v === "for_you" ? copy.forYou : v === "history" ? copy.history : copy.learning}
          </button>
        ))}
      </nav>
      {view === "learning" ? (
        <LearningPanel client={client} copy={copy} />
      ) : cards === null || cards.length === 0 ? (
        <p className="bw-caption">{copy.empty}</p>
      ) : (
        <div className="fic-card-list">
          {cards.map((card) => (
            <InsightCard key={card.id} card={card} copy={copy} formatMoney={formatMoney}
              onEvent={(kind) => handleEvent(card, kind)}
              onRate={(rating, reasons, note) => handleRate(card, rating, reasons, note)}
              onWithdrawRating={() => handleWithdraw(card)} />
          ))}
        </div>
      )}
    </div>
  );
}

const root = document.getElementById("insight-cards");
if (root) {
  const copy = JSON.parse(root.dataset.copy || "{}") as InsightsCopy;
  const currencyLocale = root.dataset.locale || "en";
  createRoot(root).render(<Root copy={copy} currencyLocale={currencyLocale} />);
}
