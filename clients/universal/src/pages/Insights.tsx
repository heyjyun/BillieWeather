import {useCallback, useEffect, useMemo, useState} from "react";
import "../insights/insightsPage.css";
import {useI18n} from "../i18n";
import {useInsightsCopy} from "../i18n/insights";
import {InsightCard} from "../insights/InsightCard";
import {createInsightsClient, InsightsApiError} from "../insights/api";
import type {InsightCardData, InsightEventKind, InsightRating} from "../insights/types";
import {LearningPanel} from "../insights/LearningPanel";
import {PageHeading} from "../components/common";
import {openAskBillie, setAskBilliePlaceholder} from "../components/AskBilliePanel";
import {loadToken} from "../services/session";
import {fetchInsightSuggestion} from "../services/insightSuggestion";

type View = "for_you" | "history" | "learning";

function formatMoney(amountCents: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {style: "currency", currency}).format(amountCents / 100);
}

/** Financial Intelligence Center: For You / History / Learning. Desktop (Tauri) page — the Web
 * equivalent is clients/universal/web/insights.tsx, sharing the InsightCard/FeedbackControls
 * components but talking to the Rails session-based /app/insights/* routes instead of the bearer-token
 * ones used here (see insights/api.ts). Since AI Insight 2.0 (2026-12-04) this is the app's one AI
 * Insight page — packages/shared-types/schema/module-catalog.json's ai_assistant module and the
 * Dashboard's "insight" quick action both land here, matching Web, instead of the retired
 * pages/Assistant.tsx cards. */
export function Insights() {
  const {m, locale} = useI18n();
  const copy = useInsightsCopy();
  const [view, setView] = useState<View>("for_you");
  const [cards, setCards] = useState<InsightCardData[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);

  const client = useMemo(() => null as ReturnType<typeof createInsightsClient> | null, []);
  const [resolvedClient, setResolvedClient] = useState<ReturnType<typeof createInsightsClient> | null>(client);

  // §6: Ask Billie opens by default on entering AI Insight — the existing global floating panel
  // (components/AskBilliePanel.tsx), never a second chat implementation. Fires once per mount, so
  // navigating away and back reopens it (a fresh "visit"), but a tab switch inside this page (view
  // state below) never re-triggers it, and closing it here does not fight back open.
  useEffect(() => { openAskBillie(); }, []);

  useEffect(() => {
    let cancelled = false;
    void loadToken().then((token) => {
      if (cancelled) return;
      if (!token) { setUnavailable(true); return; }
      setResolvedClient(createInsightsClient(token));
      // §7: the same personalized, cached Finance::InsightSuggestion Web uses. Prefetched once per
      // visit, independent of the cards request above, and never blocks the rest of the page.
      void fetchInsightSuggestion(token).then((text) => { if (!cancelled) setSuggestion(text); });
    });
    return () => { cancelled = true; };
  }, []);

  // §7: shown as the floating panel's gray placeholder text, not a second, redundant card or banner —
  // so it is always editable and never overwrites anything already typed there. Set again once the
  // fetch above resolves, independent of openAskBillie() above, so a slow suggestion never delays
  // opening the panel and never fights back open a panel the person already dismissed this visit.
  // Cleared on leaving the page, so a different page's Ask Billie never shows AI Insight's own hint.
  useEffect(() => {
    setAskBilliePlaceholder(suggestion ?? undefined);
    return () => setAskBilliePlaceholder(undefined);
  }, [suggestion]);

  const refresh = useCallback(async (nextView: View) => {
    if (!resolvedClient || nextView === "learning") return;
    try {
      const fetched = await resolvedClient.listCards(nextView === "history" ? "history" : "for_you");
      setCards(fetched);
      setUnavailable(false);
      for (const card of fetched) void resolvedClient.recordEvent(card.id, "displayed");
    } catch (error) {
      setCards([]);
      setUnavailable(error instanceof InsightsApiError);
    }
  }, [resolvedClient]);

  useEffect(() => { void refresh(view); }, [view, refresh]);

  async function handleEvent(card: InsightCardData, kind: Exclude<InsightEventKind, "displayed" | "restored">) {
    if (!resolvedClient) return;
    await resolvedClient.recordEvent(card.id, kind);
    if (kind === "dismissed" || kind === "deferred") setCards((current) => current?.filter((c) => c.id !== card.id) ?? current);
  }

  async function handleRate(card: InsightCardData, rating: InsightRating, reasons: string[], note: string) {
    if (!resolvedClient) return;
    const feedback = await resolvedClient.rate(card.id, rating, reasons, note);
    setCards((current) => current?.map((c) => (c.id === card.id ? {...c, feedback} : c)) ?? current);
  }

  async function handleWithdraw(card: InsightCardData) {
    if (!resolvedClient) return;
    await resolvedClient.withdrawRating(card.id);
    setCards((current) => current?.map((c) => (c.id === card.id ? {...c, feedback: null} : c)) ?? current);
  }

  function handleActionCardUpdated(updated: InsightCardData) {
    setCards((current) => current?.map((c) => (c.id === updated.id ? updated : c)) ?? current);
  }

  return (
    <>
      <PageHeading eyebrow={m.modules.groups.intelligence} title={m.modules.names.ai_assistant} />
      <section className="bw-panel fic-page" aria-labelledby="insights-title">
      <h2 className="bw-sr-only" id="insights-title">{copy.forYou}</h2>
      <nav className="fic-tabs" aria-label="Insights views">
        {(["for_you", "history", "learning"] as View[]).map((v) => (
          <button key={v} type="button" className={`bw-pill${view === v ? " fic-tab-active" : ""}`} aria-current={view === v} onClick={() => setView(v)}>
            {v === "for_you" ? copy.forYou : v === "history" ? copy.history : copy.learning}
          </button>
        ))}
      </nav>

      {view === "for_you" && cards && cards.length > 0 ? (
        // §4 (visual/IA redesign): a glance at how many cards need attention before reading any one of
        // them — reuses the app's existing bw-metrics/bw-metric tiles (Dashboard, Financial Overview)
        // rather than inventing a new summary-strip component. Derived entirely from cards already
        // loaded above: no extra request, nothing fabricated.
        <div className="bw-metrics fic-summary">
          <div className="bw-metric">
            <span>{copy.summary.priority}</span>
            <strong>{cards.filter((c) => c.priority === "high").length}</strong>
          </div>
          <div className="bw-metric">
            <span>{copy.summary.actions}</span>
            <strong>{cards.filter((c) => c.recommended_action).length}</strong>
          </div>
          <div className="bw-metric">
            <span>{copy.summary.risksAndOpportunities}</span>
            <strong>{cards.filter((c) => c.impact.direction === "risk" || c.impact.direction === "savings").length}</strong>
          </div>
        </div>
      ) : null}

      {view === "learning" ? (
        <LearningPanel client={resolvedClient} copy={copy} />
      ) : unavailable ? (
        <p className="bw-caption">{copy.empty}</p>
      ) : cards === null ? (
        <p className="bw-caption" role="status">…</p>
      ) : cards.length === 0 ? (
        <p className="bw-caption">{copy.empty}</p>
      ) : (
        <div className="fic-card-list">
          {cards.map((card) => (
            <InsightCard
              key={card.id}
              card={card}
              copy={copy}
              locale={locale}
              formatMoney={(cents, currency) => formatMoney(cents, currency, locale)}
              onEvent={(kind) => handleEvent(card, kind)}
              onRate={(rating, reasons, note) => handleRate(card, rating, reasons, note)}
              onWithdrawRating={() => handleWithdraw(card)}
              onProposeAction={resolvedClient ? () => resolvedClient.proposeAction(card.id) : undefined}
              onConfirmAction={resolvedClient ? (executionId, token, acknowledged) => resolvedClient.confirmAction(card.id, executionId, token, acknowledged) : undefined}
              onActionCardUpdated={handleActionCardUpdated}
            />
          ))}
        </div>
      )}
      </section>
    </>
  );
}
