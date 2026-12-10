// Receivables Intelligence 2.0 write actions on Desktop (parity with the website): recording a
// payment, a payment promise or its miss, a collection hold or its release, confirming/rejecting/
// deferring a suggested payment match, and prediction feedback tied to the exact snapshot shown.
// Every action here is a deliberate, explicitly confirmed step (never automatic) and never contacts
// the customer — see ./writeApi.ts for the network layer and its privacy note.
import { useId, useRef, useState, type ReactNode } from "react";
import { interpolate, useI18n } from "../../i18n";
import messages from "../../i18n/receivables.json";
import type { ReceivableInvoice, ReceivablesPendingMatch } from "./api";
import {
  ReceivablesWriteError, confirmMatchCandidate, deferMatchCandidate, markPromiseMissed, placeCollectionHold,
  newPaymentRequestId, recordPayment, recordPaymentPromise, rejectMatchCandidate, releaseCollectionHold, submitPredictionFeedback,
} from "./writeApi";

type Labels = (typeof messages)["en"];

function errorMessage(labels: Labels, error: unknown): string {
  if (error instanceof ReceivablesWriteError) {
    if (error.code === "invalid") return interpolate(labels.actions.errors.invalid, { detail: error.details?.join(", ") ?? "" });
    return labels.actions.errors[error.code];
  }
  return labels.actions.errors.failed;
}

/** A question shown inline before a consequential action actually runs. Escape/Cancel does nothing. */
function Confirm({ question, confirmLabel, cancelLabel, pending, onConfirm, onCancel }: { question: string; confirmLabel: string; cancelLabel: string; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  return (
    <div className="bw-confirm" role="alertdialog" aria-labelledby={id} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <p id={id}>{question}</p>
      <button type="button" className="bw-button" disabled={pending} onClick={onConfirm}>{confirmLabel}</button>
      <button type="button" className="bw-link-button" disabled={pending} onClick={onCancel}>{cancelLabel}</button>
    </div>
  );
}

function Panel({ label, onCancel, children }: { label: string; onCancel: () => void; children: ReactNode }) {
  return (
    <div className="bw-confirm" role="dialog" aria-label={label} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      {children}
    </div>
  );
}

type InvoiceOpen = "payment" | "promise" | "promiseMissed" | "hold" | "releaseHold" | "feedback" | null;

export function InvoiceActions({ invoice, token, onChanged }: { invoice: ReceivableInvoice; token: string; onChanged: () => void }) {
  const { locale } = useI18n();
  const labels = messages[locale as keyof typeof messages];
  const a = labels.actions;
  const [open, setOpen] = useState<InvoiceOpen>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setPending(true);
    setError(null);
    try {
      await action();
      setOpen(null);
      setStatus(success);
      onChanged();
    } catch (err) {
      setError(errorMessage(labels, err));
    } finally {
      setPending(false);
    }
  };

  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  // One request id per payment the person is trying to record: a retry of the same amount and date (after a
  // network error, or a second tap) sends the id of the first attempt, so the server records it once. Changing
  // the amount or the date makes it a different payment, with a new id.
  const paymentRequest = useRef<{ id: string; payment: string } | null>(null);
  const paymentRequestId = () => {
    const payment = `${invoice.id}|${paymentAmount.trim()}|${paymentDate}`;
    if (paymentRequest.current?.payment !== payment) paymentRequest.current = { id: newPaymentRequestId(), payment };
    return paymentRequest.current.id;
  };
  const [promiseDate, setPromiseDate] = useState("");
  const [promiseAmount, setPromiseAmount] = useState("");
  const [promiseNote, setPromiseNote] = useState("");
  const [holdReason, setHoldReason] = useState("");
  const [holdUntil, setHoldUntil] = useState("");
  const [feedbackVerdict, setFeedbackVerdict] = useState<"accurate" | "too_optimistic" | "too_pessimistic" | "off">("accurate");
  const [feedbackNote, setFeedbackNote] = useState("");

  const hasActivePromise = Boolean(invoice.promised_payment_on);
  const onHold = Boolean(invoice.collection_hold_until) || invoice.classification === "temporary_non_collection";
  const snapshotId = invoice.prediction_snapshot_id;

  return (
    <div className="bw-receivable-actions" data-invoice-id={invoice.id}>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="bw-button-row">
        <button type="button" className="bw-link-button" onClick={() => setOpen("payment")}>{a.recordPayment}</button>
        {hasActivePromise
          ? <button type="button" className="bw-link-button" onClick={() => setOpen("promiseMissed")}>{a.markPromiseMissed}</button>
          : <button type="button" className="bw-link-button" onClick={() => setOpen("promise")}>{a.recordPromise}</button>}
        {onHold
          ? <button type="button" className="bw-link-button" onClick={() => setOpen("releaseHold")}>{a.releaseHold}</button>
          : <button type="button" className="bw-link-button" onClick={() => setOpen("hold")}>{a.placeHold}</button>}
        <button type="button" className="bw-link-button" disabled={!snapshotId} title={snapshotId ? undefined : a.feedbackUnavailable} onClick={() => setOpen("feedback")}>{a.giveFeedback}</button>
      </div>

      {open === "payment" && (
        <Panel label={a.recordPayment} onCancel={() => setOpen(null)}>
          <label>{a.paymentAmountLabel}<input type="text" inputMode="decimal" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} /></label>
          <label>{a.paymentDateLabel}<input type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></label>
          <label>{a.paymentNoteLabel}<input type="text" value={paymentNote} onChange={(event) => setPaymentNote(event.target.value)} /></label>
          <button type="button" className="bw-button" disabled={pending || !paymentAmount} onClick={() => run(
            async () => {
              await recordPayment(token, invoice.id, { amount: paymentAmount, receivedOn: paymentDate || undefined, note: paymentNote || undefined, clientRequestId: paymentRequestId() });
              paymentRequest.current = null; // recorded: an equal payment entered later is a new one
            },
            a.paymentSuccess,
          )}>{a.paymentSubmit}</button>
          <button type="button" className="bw-link-button" disabled={pending} onClick={() => setOpen(null)}>{a.cancel}</button>
        </Panel>
      )}

      {open === "promise" && (
        <Panel label={a.recordPromise} onCancel={() => setOpen(null)}>
          <label>{a.promiseDateLabel}<input type="date" value={promiseDate} onChange={(event) => setPromiseDate(event.target.value)} /></label>
          <label>{a.promiseAmountLabel}<input type="text" inputMode="decimal" value={promiseAmount} onChange={(event) => setPromiseAmount(event.target.value)} /></label>
          <label>{a.promiseNoteLabel}<input type="text" value={promiseNote} onChange={(event) => setPromiseNote(event.target.value)} /></label>
          <button type="button" className="bw-button" disabled={pending || !promiseDate} onClick={() => run(
            () => recordPaymentPromise(token, invoice.id, { on: promiseDate, amount: promiseAmount || undefined, note: promiseNote || undefined }),
            a.promiseSuccess,
          )}>{a.promiseSubmit}</button>
          <button type="button" className="bw-link-button" disabled={pending} onClick={() => setOpen(null)}>{a.cancel}</button>
        </Panel>
      )}

      {open === "promiseMissed" && (
        <Confirm question={interpolate(a.markPromiseMissedQuestion, { customer: invoice.customer_name })} confirmLabel={a.markPromiseMissedConfirm}
          cancelLabel={a.cancel} pending={pending} onCancel={() => setOpen(null)}
          onConfirm={() => run(() => markPromiseMissed(token, invoice.id), a.promiseMissedSuccess)} />
      )}

      {open === "hold" && (
        <Panel label={a.placeHold} onCancel={() => setOpen(null)}>
          <label>{a.holdReasonLabel}<input type="text" value={holdReason} onChange={(event) => setHoldReason(event.target.value)} /></label>
          <label>{a.holdUntilLabel}<input type="date" value={holdUntil} onChange={(event) => setHoldUntil(event.target.value)} /></label>
          <button type="button" className="bw-button" disabled={pending || !holdReason} onClick={() => run(
            () => placeCollectionHold(token, invoice.id, { reason: holdReason, until: holdUntil || undefined }),
            a.holdSuccess,
          )}>{a.holdSubmit}</button>
          <button type="button" className="bw-link-button" disabled={pending} onClick={() => setOpen(null)}>{a.cancel}</button>
        </Panel>
      )}

      {open === "releaseHold" && (
        <Confirm question={interpolate(a.releaseHoldQuestion, { customer: invoice.customer_name })} confirmLabel={a.releaseHoldConfirm}
          cancelLabel={a.cancel} pending={pending} onCancel={() => setOpen(null)}
          onConfirm={() => run(() => releaseCollectionHold(token, invoice.id), a.releaseHoldSuccess)} />
      )}

      {open === "feedback" && snapshotId && (
        <Panel label={a.giveFeedback} onCancel={() => setOpen(null)}>
          <p>{interpolate(a.feedbackIntro, { customer: invoice.customer_name })}</p>
          <fieldset>
            {(["accurate", "too_optimistic", "too_pessimistic", "off"] as const).map((verdict) => (
              <label key={verdict}>
                <input type="radio" name={`feedback-verdict-${invoice.id}`} checked={feedbackVerdict === verdict} onChange={() => setFeedbackVerdict(verdict)} />
                {a.feedbackVerdict[verdict]}
              </label>
            ))}
          </fieldset>
          <label>{a.feedbackNoteLabel}<input type="text" value={feedbackNote} onChange={(event) => setFeedbackNote(event.target.value)} /></label>
          <button type="button" className="bw-button" disabled={pending} onClick={() => run(
            () => submitPredictionFeedback(token, { predictionSnapshotId: snapshotId, verdict: feedbackVerdict, note: feedbackNote || undefined }),
            a.feedbackSuccess,
          )}>{a.feedbackSubmit}</button>
          <button type="button" className="bw-link-button" disabled={pending} onClick={() => setOpen(null)}>{a.cancel}</button>
        </Panel>
      )}
    </div>
  );
}

export function PendingMatchActions({ match, token, onChanged }: { match: ReceivablesPendingMatch; token: string; onChanged: () => void }) {
  const { locale } = useI18n();
  const labels = messages[locale as keyof typeof messages];
  const a = labels.actions;
  const [open, setOpen] = useState<"confirm" | "reject" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setPending(true);
    setError(null);
    try {
      await action();
      setOpen(null);
      setStatus(success);
      onChanged();
    } catch (err) {
      setError(errorMessage(labels, err));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="bw-receivable-match-actions" data-match-id={match.id}>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {!open && (
        <div className="bw-button-row">
          <button type="button" className="bw-link-button" onClick={() => setOpen("confirm")}>{a.confirmMatch}</button>
          <button type="button" className="bw-link-button" onClick={() => setOpen("reject")}>{a.rejectMatch}</button>
          <button type="button" className="bw-link-button" disabled={pending} onClick={() => run(() => deferMatchCandidate(token, match.id), a.matchDeferredSuccess)}>{a.deferMatch}</button>
        </div>
      )}
      {open === "confirm" && (
        <Confirm question={interpolate(a.confirmMatchQuestion, { customer: match.customer_name })} confirmLabel={a.confirmMatch} cancelLabel={a.cancel}
          pending={pending} onCancel={() => setOpen(null)} onConfirm={() => run(() => confirmMatchCandidate(token, match.id), a.matchConfirmedSuccess)} />
      )}
      {open === "reject" && (
        <Confirm question={a.rejectMatchQuestion} confirmLabel={a.rejectMatch} cancelLabel={a.cancel}
          pending={pending} onCancel={() => setOpen(null)} onConfirm={() => run(() => rejectMatchCandidate(token, match.id), a.matchRejectedSuccess)} />
      )}
    </div>
  );
}
