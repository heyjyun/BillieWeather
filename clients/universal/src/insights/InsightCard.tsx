import {useEffect, useState} from "react";
import type {InsightCardData, InsightRating} from "./types";
import type {InsightsCopy} from "../i18n/insights";
import {FeedbackControls} from "./FeedbackControls";

interface Props {
  card: InsightCardData;
  copy: InsightsCopy;
  onEvent: (kind: "opened" | "evidence_reviewed" | "deferred" | "dismissed") => Promise<void>;
  onRate: (rating: InsightRating, reasons: string[], note: string) => Promise<void>;
  onWithdrawRating: () => Promise<void>;
  formatMoney: (amountCents: number, currency: string) => string;
}

/** One persistent, individually identifiable insight — never an unstructured text blob. Compact by
 * design: evidence and the "why am I seeing this" explanation are disclosed, not always-open panels. */
export function InsightCard({card, copy, onEvent, onRate, onWithdrawRating, formatMoney}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [reviewedEvidence, setReviewedEvidence] = useState(false);
  const dismissed = card.action_state === "dismissed";

  useEffect(() => {
    if (!dismissed) void onEvent("opened");
    // Only once per card, when it first mounts already-visible — not on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  if (dismissed) return null;

  function revealWhy() {
    setShowWhy(true);
    if (!reviewedEvidence) { setReviewedEvidence(true); void onEvent("evidence_reviewed"); }
  }

  return (
    <article className={`bw-panel fic-card fic-priority-${card.priority}`} aria-labelledby={`fic-title-${card.id}`}>
      <div className="fic-card-head">
        <span className={`bw-badge fic-badge-${card.priority}`}>{copy.priority[card.priority]}</span>
        <h3 id={`fic-title-${card.id}`}>{card.title}</h3>
      </div>
      <p className="fic-description">{card.description}</p>
      {card.impact.amount_cents != null && card.impact.currency ? (
        <p className="fic-impact">{formatMoney(card.impact.amount_cents, card.impact.currency)}</p>
      ) : null}
      {card.confidence != null ? <span className="bw-caption fic-confidence">{Math.round(card.confidence * 100)}%</span> : null}

      <div className="fic-card-actions">
        {card.recommended_action ? (
          // Today's recommended_action is advisory text (Finance::InsightGenerator produces a
          // {title, body} suggestion, not a structured, executable command) — there is nothing server-
          // side to actually initiate yet. Expanding the detail panel is honest about what this button
          // does; claiming "action_initiated" here would be an unverified self-report of progress that
          // never happened, exactly what the owner's instructions warn against. Once the generator (or
          // whatever replaces it) emits a real executable action, wire this through BillieCommand's
          // confirmation flow and Finance::InsightActionTracking instead.
          <button type="button" className="bw-button bw-button-dark" onClick={revealWhy}>
            {card.recommended_action.label}
          </button>
        ) : null}
        <button type="button" className="bw-chat-clear" onClick={() => (showWhy ? setShowWhy(false) : revealWhy())}>
          {copy.whyAmISeeingThis}
        </button>
        <button type="button" className="bw-chat-clear" onClick={() => void onEvent("deferred")}>{copy.later}</button>
        <button type="button" className="bw-chat-clear" onClick={() => void onEvent("dismissed")}>{copy.dismiss}</button>
      </div>

      {showWhy ? (
        <div className="fic-why" role="region" aria-label={copy.whyAmISeeingThis}>
          <p>{card.explanation}</p>
          {card.evidence.length > 0 ? (
            <dl className="fic-evidence">
              {card.evidence.map((item, index) => (
                <div key={index}><dt>{item.label}</dt><dd>{item.value}</dd></div>
              ))}
            </dl>
          ) : null}
          {card.data_freshness.as_of ? (
            <p className="bw-caption">{copy.freshnessAsOf} {new Date(card.data_freshness.as_of).toLocaleDateString()}{card.data_freshness.coverage ? ` · ${card.data_freshness.coverage}` : ""}</p>
          ) : null}
          <button type="button" className="bw-chat-clear" onClick={() => setExpanded((v) => !v)}>{expanded ? copy.cancel : copy.reviewAction}</button>
        </div>
      ) : null}

      <FeedbackControls card={card} copy={copy} onRate={onRate} onWithdraw={onWithdrawRating} />
    </article>
  );
}
