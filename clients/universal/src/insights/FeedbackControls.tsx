import {useState} from "react";
import type {InsightCardData, InsightRating} from "./types";
import {POSITIVE_REASONS, NEGATIVE_REASONS} from "./types";
import type {InsightsCopy} from "../i18n/insights";

interface Props {
  card: InsightCardData;
  copy: InsightsCopy;
  onRate: (rating: InsightRating, reasons: string[], note: string) => Promise<void>;
  onWithdraw: () => Promise<void>;
}

/** Thumbs up/down + reason codes + optional free text. Submitting is idempotent on the server, so a
 * double-click or a retry after a flaky network never double-counts. */
export function FeedbackControls({card, copy, onRate, onWithdraw}: Props) {
  const [picking, setPicking] = useState<InsightRating | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const reasonList = picking === "helpful" ? POSITIVE_REASONS : NEGATIVE_REASONS;
  const reasonLabels = picking === "helpful" ? copy.positiveReasons : copy.negativeReasons;

  function startPicking(rating: InsightRating) {
    setReasons([]);
    setNote("");
    setPicking(rating);
  }

  function toggleReason(reason: string) {
    setReasons((current) => (current.includes(reason) ? current.filter((r) => r !== reason) : [...current, reason]));
  }

  async function submit() {
    if (!picking || busy) return;
    setBusy(true);
    try {
      await onRate(picking, reasons, note);
      setPicking(null);
    } finally {
      setBusy(false);
    }
  }

  if (card.feedback && picking === null) {
    return (
      <div className="fic-feedback fic-feedback-done">
        <span className="bw-caption">{card.feedback.rating === "helpful" ? copy.helpful : copy.notHelpful}</span>
        <button type="button" className="bw-chat-clear" onClick={() => startPicking(card.feedback!.rating === "helpful" ? "not_helpful" : "helpful")}>{copy.changeRating}</button>
        <button type="button" className="bw-chat-clear" disabled={busy} onClick={() => { setBusy(true); onWithdraw().finally(() => setBusy(false)); }}>{copy.withdrawRating}</button>
      </div>
    );
  }

  if (picking) {
    return (
      <div className="fic-feedback fic-feedback-picking">
        <div className="fic-reasons" role="group" aria-label={copy.addDetail}>
          {reasonList.map((reason) => (
            <button key={reason} type="button" className={`bw-pill fic-reason${reasons.includes(reason) ? " fic-reason-selected" : ""}`} aria-pressed={reasons.includes(reason)} onClick={() => toggleReason(reason)}>
              {reasonLabels[reason]}
            </button>
          ))}
        </div>
        <label className="bw-sr-only" htmlFor={`fic-note-${card.id}`}>{copy.notePlaceholder}</label>
        <textarea id={`fic-note-${card.id}`} className="fic-note" rows={2} maxLength={2000} placeholder={copy.notePlaceholder} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="fic-feedback-actions">
          <button type="button" className="bw-button bw-button-dark" disabled={busy} onClick={submit}>{copy.submit}</button>
          <button type="button" className="bw-chat-clear" onClick={() => setPicking(null)}>{copy.cancel}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="fic-feedback">
      <button type="button" className="fic-thumb" aria-label={copy.helpful} onClick={() => startPicking("helpful")}>👍</button>
      <button type="button" className="fic-thumb" aria-label={copy.notHelpful} onClick={() => startPicking("not_helpful")}>👎</button>
    </div>
  );
}
