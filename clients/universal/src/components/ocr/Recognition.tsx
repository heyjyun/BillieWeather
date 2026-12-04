// The shared recognition experience: an honest status while a document is read, cancel (button or
// Escape), automatic fallback shown as a status, and a failure panel that keeps the document so the
// person can retry or finish by hand without choosing the file again. Engines are never chosen by the
// person and are named only inside the optional "Technical details" disclosure.
import { useEffect, type ReactNode, type Ref } from "react";
import type { FieldCheck } from "@billie/finance-core";
import { interpolate, useI18n } from "../../i18n";
import { recognitionCopy, type RecognitionCopy } from "../../i18n/recognition";
import { StatusIndicator } from "../Interaction";
import type { RecognitionProgress } from "./progress";
import "./recognition.css";

export const useRecognitionCopy = (): RecognitionCopy => recognitionCopy[useI18n().locale];

export function stageText(copy: RecognitionCopy, progress: RecognitionProgress): string {
  if (progress.stage === "reading" && progress.page !== null && progress.total !== null && progress.total > 1) {
    return interpolate(copy.stage.readingPage, { page: progress.page, total: progress.total });
  }
  return copy.stage[progress.stage];
}

/** Live status while reading. Escape cancels while it is shown. */
export function RecognitionStatus({ progress, onCancel }: { progress: RecognitionProgress; onCancel: () => void }) {
  const copy = useRecognitionCopy();
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onCancel(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onCancel]);
  return (
    <div className="bw-recognition">
      <p className="bw-recognition-status" role="status" aria-live="polite" aria-atomic="true">
        <StatusIndicator>{stageText(copy, progress)}</StatusIndicator>
      </p>
      {progress.fallback && <p className="bw-recognition-note" role="status">{copy.stage.fallback}</p>}
      <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={onCancel} aria-keyshortcuts="Escape">{copy.cancel}</button>
      <small className="bw-recognition-note">{copy.cancelHint}</small>
    </div>
  );
}

/**
 * After a read: says when the on-device backup method produced it, and when part of it could not be
 * double-checked (then every read value is marked for review). Nothing is shown for an ordinary read.
 */
export function RecognitionNotices({ progress }: { progress: Pick<RecognitionProgress, "fallback" | "unverified"> }) {
  const copy = useRecognitionCopy();
  if (!progress.fallback && !progress.unverified) return null;
  return (
    <div className="bw-message bw-message-warn bw-recognition-notices" role="status" data-recognition-notice={[progress.fallback && "fallback", progress.unverified && "unverified"].filter(Boolean).join(" ")}>
      {progress.fallback && <p>{copy.stage.fallbackUsed}</p>}
      {progress.unverified && <p>{copy.stage.unverified}</p>}
    </div>
  );
}

/** A read that failed or was cancelled. The document stays; nothing was saved. */
export function RecognitionFailure({ message, fileName, onRetry, onManual, onDiscard, focusRef }: {
  message: string; fileName: string; onRetry?: () => void; onManual?: () => void; onDiscard: () => void; focusRef?: Ref<HTMLParagraphElement>;
}) {
  const copy = useRecognitionCopy();
  return (
    <section className="bw-panel bw-recognition-failure" aria-label={copy.failed}>
      <p ref={focusRef} tabIndex={-1} className="bw-message bw-message-error" role="alert">{message}</p>
      <p className="bw-caption">{interpolate(copy.keptFile, { name: fileName })} · {copy.kept}</p>
      <div className="bw-actions">
        {onRetry && <button type="button" className="bw-button bw-button-dark" onClick={onRetry}>{copy.retry}</button>}
        {onManual && <button type="button" className="bw-button bw-button-outline" onClick={onManual}>{copy.manual}</button>}
        <button type="button" className="bw-link-button" onClick={onDiscard}>{copy.discard}</button>
      </div>
    </section>
  );
}

/** Engine and source, only on request. */
export function RecognitionDiagnostics({ engine, source, pages, children }: { engine: string; source: keyof RecognitionCopy["source"]; pages?: number | null; children?: ReactNode }) {
  const copy = useRecognitionCopy();
  return (
    <details className="bw-diagnostics">
      <summary>{copy.diagnostics}</summary>
      <ul className="bw-simple-list">
        <li>{interpolate(copy.sourceLabel, { source: copy.source[source] })}</li>
        {source !== "manual" && <li>{interpolate(copy.engine, { engine })}</li>}
        {pages ? <li>{interpolate(copy.pages, { count: pages })}</li> : null}
        {children}
      </ul>
    </details>
  );
}

/** The financial check of one field, shown under it when it is not ok. */
export function CheckNote({ id, check }: { id: string; check: FieldCheck | null }) {
  const copy = useRecognitionCopy();
  if (!check || check.status === "ok") return <small id={id} hidden />;
  const reasons = check.reasons.map((reason) => (copy.reasons as Record<string, string>)[reason] ?? reason).join(" ");
  return <small id={id} className={`bw-check-note is-${check.status}`}>{copy.status[check.status]}: {reasons}</small>;
}
