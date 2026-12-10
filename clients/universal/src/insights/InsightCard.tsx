import {useEffect, useState} from "react";
import {CardView, INITIAL, PANEL_STRINGS, reduce, type CommandEvent, type PanelState} from "@billie/commands";
import type {InsightCardData, InsightRating} from "./types";
import type {InsightsCopy} from "../i18n/insights";
import {FeedbackControls} from "./FeedbackControls";

// Web gets its copy from Rails (data-copy JSON), which may predate `actionFailed`.
const FALLBACK_ACTION_FAILED = "That didn't work. Please try again.";

interface Props {
  card: InsightCardData;
  copy: InsightsCopy;
  locale: string;
  onEvent: (kind: "opened" | "evidence_reviewed" | "deferred" | "dismissed") => Promise<void>;
  onRate: (rating: InsightRating, reasons: string[], note: string) => Promise<void>;
  onWithdrawRating: () => Promise<void>;
  formatMoney: (amountCents: number, currency: string) => string;
  /** Only called when card.recommended_action.steps is present — see revealWhy()/the button below for
   * the advisory-only (no steps) case, which is unchanged. */
  onProposeAction?: () => Promise<{events: CommandEvent[]; card: InsightCardData}>;
  onConfirmAction?: (executionId: string, token: string, acknowledged: boolean) => Promise<{events: CommandEvent[]; card: InsightCardData}>;
  onActionCardUpdated?: (card: InsightCardData) => void;
}

/** One persistent, individually identifiable insight — never an unstructured text blob. Compact by
 * design: evidence and the "why am I seeing this" explanation are disclosed, not always-open panels. */
export function InsightCard({card, copy, locale, onEvent, onRate, onWithdrawRating, formatMoney, onProposeAction, onConfirmAction, onActionCardUpdated}: Props) {
  const [showWhy, setShowWhy] = useState(false);
  const [reviewedEvidence, setReviewedEvidence] = useState(false);
  const [commandState, setCommandState] = useState<PanelState | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [actionError, setActionError] = useState(false);
  const p = PANEL_STRINGS[locale] ?? PANEL_STRINGS.en;
  const dismissed = card.action_state === "dismissed";
  const hasExecutableAction = Boolean(card.recommended_action?.steps?.length);

  useEffect(() => {
    // Telemetry only: a failed "opened" event is not worth interrupting the person for, but must not be an unhandled rejection.
    if (!dismissed) void Promise.resolve(onEvent("opened")).catch(() => undefined);
    // Only once per card, when it first mounts already-visible — not on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  if (dismissed) return null;

  function revealWhy() {
    setShowWhy(true);
    if (!reviewedEvidence) { setReviewedEvidence(true); void Promise.resolve(onEvent("evidence_reviewed")).catch(() => undefined); }
  }

  // Dismiss/Later are user-visible actions: the page only removes the card after the call resolves, so on
  // failure the card stays and the person is told, instead of the click silently doing nothing.
  async function runCardEvent(kind: "deferred" | "dismissed") {
    setActionError(false);
    try {
      await onEvent(kind);
    } catch {
      setActionError(true);
    }
  }

  // Proposes this card's steps through BillieCommand::Gateway#propose — the exact same preview/
  // confirmation pipeline the command bar runs, reduced with the same `reduce` function (never a
  // second, parallel state machine). Nothing executes until the person confirms below.
  async function proposeForExecution() {
    if (!onProposeAction || commandBusy) return;
    setCommandBusy(true);
    try {
      const {events, card: updated} = await onProposeAction();
      let state = INITIAL;
      for (const event of events) state = reduce(state, {type: "event", event});
      setCommandState(state);
      setAcknowledged(false);
      onActionCardUpdated?.(updated);
    } finally {
      setCommandBusy(false);
    }
  }

  async function confirmExecution() {
    if (!onConfirmAction || !commandState?.executionId || !commandState.confirmation || commandBusy) return;
    setCommandBusy(true);
    try {
      const {events, card: updated} = await onConfirmAction(commandState.executionId, commandState.confirmation.token, acknowledged);
      let state = commandState;
      for (const event of events) state = reduce(state, {type: "event", event});
      setCommandState(state);
      onActionCardUpdated?.(updated);
    } finally {
      setCommandBusy(false);
    }
  }

  return (
    <article className={`bw-panel fic-card fic-priority-${card.priority}`} aria-labelledby={`fic-title-${card.id}`}>
      <div className="fic-card-head">
        <span className={`bw-badge fic-badge-${card.priority}`}>{copy.priority[card.priority]}</span>
        <h3 id={`fic-title-${card.id}`}>{card.title}</h3>
      </div>
      <p className="fic-description">{card.description}</p>
      {(card.impact.amount_cents != null && card.impact.currency) || card.confidence != null ? (
        <div className="fic-card-meta">
          {card.impact.amount_cents != null && card.impact.currency ? (
            <span className={`fic-impact fic-impact-${card.impact.direction ?? "neutral"}`}>{formatMoney(card.impact.amount_cents, card.impact.currency)}</span>
          ) : null}
          {card.confidence != null ? <span className="bw-caption fic-confidence">{copy.confidence} {Math.round(card.confidence * 100)}%</span> : null}
        </div>
      ) : null}

      <div className="fic-card-footer">
      <div className="fic-card-actions">
        {card.recommended_action ? (
          hasExecutableAction ? (
            // A real BillieCommand step (Finance::CategorizationInsights today). Proposes it through
            // the same pipeline the command bar uses; the confirm step below is what actually executes
            // it, and only after the person confirms.
            <button type="button" className="bw-button bw-button-dark" disabled={commandBusy || commandState?.phase === "confirm"} onClick={() => void proposeForExecution()}>
              {card.recommended_action.label}
            </button>
          ) : (
            // Advisory text only (Finance::InsightGenerator produces a {title, body} suggestion, not a
            // structured, executable command) — there is nothing server-side to actually initiate yet.
            // Expanding the detail panel is honest about what this button does; claiming
            // "action_initiated" here would be an unverified self-report of progress that never happened.
            <button type="button" className="bw-button bw-button-dark" onClick={revealWhy}>
              {card.recommended_action.label}
            </button>
          )
        ) : null}
        <button type="button" className="bw-chat-clear" onClick={() => (showWhy ? setShowWhy(false) : revealWhy())}>
          {copy.whyAmISeeingThis}
        </button>
        <button type="button" className="bw-chat-clear" onClick={() => void runCardEvent("deferred")}>{copy.later}</button>
        <button type="button" className="bw-chat-clear" onClick={() => void runCardEvent("dismissed")}>{copy.dismiss}</button>
      </div>
      <FeedbackControls card={card} copy={copy} onRate={onRate} onWithdraw={onWithdrawRating} />
      </div>
      {actionError ? <p className="fic-action-failed" role="alert">{copy.actionFailed ?? FALLBACK_ACTION_FAILED}</p> : null}

      {commandState && commandState.phase === "confirm" && commandState.confirmation ? (
        <div className="fic-action-confirm" data-confirm>
          <div className="bwc-cards">{commandState.cards.map((c, i) => <CardView key={i} card={c} p={p} locale={locale} />)}</div>
          {commandState.confirmation.risk === "high" ? <p className="bwc-danger-text">{p.confirm.high}</p> : null}
          {commandState.confirmation.level === "explicit" ? (
            <label className="bwc-ack">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> {p.confirm.acknowledge}
            </label>
          ) : null}
          <div className="fic-card-actions">
            <button type="button" className={`bw-button bw-button-small ${commandState.confirmation.risk === "high" ? "bw-button-danger" : "bw-button-dark"}`}
              disabled={commandBusy || (commandState.confirmation.level === "explicit" && !acknowledged)} onClick={() => void confirmExecution()}>
              {commandBusy ? p.confirm.saving : p.confirm.confirm}
            </button>
            <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={commandBusy} onClick={() => setCommandState(null)}>
              {p.confirm.cancel}
            </button>
          </div>
        </div>
      ) : null}
      {commandState && commandState.phase === "done" ? <p className="fic-action-ok">{p.done.saved}</p> : null}
      {commandState && commandState.phase === "failed" ? (
        <p className="fic-action-failed" role="alert">
          {(commandState.code && (p.failed.codes as Record<string, string>)[commandState.code]) || p.failed.title}
        </p>
      ) : null}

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
        </div>
      ) : null}

    </article>
  );
}
