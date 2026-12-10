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

/** AI Insight 2.0 §9: an original, Material-inspired thumb (not copied from any icon set), replacing
 * the native 👍/👎 emoji glyphs so every platform renders an identical, theme-aware mark instead of
 * each OS's own emoji font. `down` mirrors the same path vertically rather than drawing a second one.
 * `filled` distinguishes the already-chosen rating in the "rated" view; the accessible name always
 * comes from the surrounding button's own `aria-label`, never from this decorative SVG. */
function ThumbIcon({ down, filled }: { down?: boolean; filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"
      style={down ? { transform: "scaleY(-1)" } : undefined}
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 10.5v9.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3Zm0 0 4.4-7.1a1.8 1.8 0 0 1 3.2 1.2V9h3.6a2 2 0 0 1 1.92 2.58l-2.19 7.4A2 2 0 0 1 17.08 20.5H8" />
    </svg>
  );
}

/** Thumbs up/down + reason codes + optional free text. Submitting is idempotent on the server, so a
 * double-click or a retry after a flaky network never double-counts. */
export function FeedbackControls({card, copy, onRate, onWithdraw}: Props) {
  const [picking, setPicking] = useState<InsightRating | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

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
    setFailed(false);
    try {
      await onRate(picking, reasons, note);
      setPicking(null);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const errorNote = failed ? <p className="fic-action-failed" role="alert">{copy.actionFailed ?? "That didn't work. Please try again."}</p> : null;

  if (card.feedback && picking === null) {
    return (
      <div className="fic-feedback fic-feedback-done">
        <ThumbIcon down={card.feedback.rating !== "helpful"} filled />
        <span className="bw-caption">{card.feedback.rating === "helpful" ? copy.helpful : copy.notHelpful}</span>
        <button type="button" className="bw-chat-clear" onClick={() => startPicking(card.feedback!.rating === "helpful" ? "not_helpful" : "helpful")}>{copy.changeRating}</button>
        <button type="button" className="bw-chat-clear" disabled={busy} onClick={() => { setBusy(true); setFailed(false); Promise.resolve(onWithdraw()).catch(() => setFailed(true)).finally(() => setBusy(false)); }}>{copy.withdrawRating}</button>
        {errorNote}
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
          <button type="button" className="bw-chat-clear" onClick={() => { setFailed(false); setPicking(null); }}>{copy.cancel}</button>
        </div>
        {errorNote}
      </div>
    );
  }

  return (
    <div className="fic-feedback">
      <button type="button" className="fic-thumb" aria-label={copy.helpful} onClick={() => startPicking("helpful")}><ThumbIcon /></button>
      <button type="button" className="fic-thumb" aria-label={copy.notHelpful} onClick={() => startPicking("not_helpful")}><ThumbIcon down /></button>
    </div>
  );
}
