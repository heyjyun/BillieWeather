// Development-only safety check beside the statement and receipt review (services/ocr/shadowReview.ts).
// Suggestions only: nothing here changes, blocks, accepts or saves anything. Outside Development every export renders nothing.
import { interpolate, useI18n } from "../../i18n";
import { shadowCopy, SHADOW_REASON_CODES, type ShadowCopy } from "../../i18n/shadowSafety";
import type { StructuredReadInfo } from "@billie/finance-core";
import type { ShadowNote, ShadowProposal, ShadowView } from "../../services/ocr/shadowReview";
import { shadowSafetyEnabled } from "../../services/ocr/shadowSafety";
import "./recognition.css";

const useShadowCopy = (): ShadowCopy => shadowCopy[useI18n().locale];

export const reasonText = (copy: ShadowCopy, code: string): string => ((SHADOW_REASON_CODES as readonly string[]).includes(code) ? copy.reasons[code as keyof ShadowCopy["reasons"]] : copy.generic);

const money = (minor: number | null, exponent: number): string => (minor === null ? "—" : (minor / 10 ** exponent).toFixed(exponent));

export function proposalText(copy: ShadowCopy, proposal: ShadowProposal, exponent: number): string {
  const vars = { row: proposal.row, last: proposal.last, from: money(proposal.fromMinor, exponent), to: money(proposal.toMinor, exponent), count: proposal.candidates, difference: money(Math.abs(proposal.differenceMinor), exponent) };
  switch (proposal.kind) {
    case "alternative_reading": return interpolate(copy.proposalReading, vars);
    case "sign_flip": return interpolate(copy.proposalSign, vars);
    case "remove_duplicate": return interpolate(copy.proposalDuplicate, vars);
    case "missing_row": return interpolate(copy.proposalMissing, vars);
    case "ambiguous": return interpolate(copy.proposalAmbiguous, vars);
    default: return interpolate(copy.proposalNone, vars);
  }
}

/** Notes attached to one draft row or receipt field. A date that is not pinned shows "Check this date". */
export function ShadowNotes({ notes }: { notes: readonly ShadowNote[] | undefined }) {
  const copy = useShadowCopy();
  if (!shadowSafetyEnabled() || !notes || notes.length === 0) return null;
  const dateCheck = notes.some((note) => note.dateCheck);
  return (
    <div className="bw-shadow-notes" data-shadow-notes="">
      {dateCheck && <strong className="bw-shadow-date" data-shadow-date-check="">{copy.checkDate}</strong>}
      <ul>
        {notes.map((note, index) => <li key={`${note.code}-${index}`} title={note.code || undefined}>{reasonText(copy, note.code)}</li>)}
      </ul>
    </div>
  );
}

export function ShadowSafetyPanel({ view, rowsShown }: { view: ShadowView | null; /** Statement: how many rows the draft shows, to say when notes cannot be attached. */ rowsShown?: number }) {
  const copy = useShadowCopy();
  if (!shadowSafetyEnabled() || !view) return null;
  const counts = Object.entries(view.counts).map(([decision, count]) => `${count} ${copy.decisions[decision as keyof ShadowCopy["decisions"]] ?? decision}`).join(", ");
  const comparison = view.legacyComparison ? (["total", "date", "currency"] as const).map((key) => `${copy.fields[key]}: ${copy.legacy[view.legacyComparison![key]]}`).join(", ") : null;
  const misaligned = view.kind === "statement" && rowsShown !== undefined && view.rowCount !== null && view.rowCount > rowsShown;
  const receiptNotes = view.kind === "receipt" ? (["total", "date", "currency", "receipt"] as const).filter((key) => view.fields[key].length > 0) : [];
  return (
    <aside className="bw-shadow-panel" aria-label={copy.header} data-shadow-panel="" data-ledger-write-authorized="false">
      <p><strong>{copy.header}</strong></p>
      {view.failed ? <p>{copy.failed}</p> : (
        <>
          <p data-shadow-decision={view.decision}>{interpolate(copy.decisionLabel, { decision: copy.decisions[view.decision] })}{counts ? ` · ${interpolate(copy.countsLabel, { counts })}` : ""}</p>
          <p className="bw-recognition-note">{copy.ledger}</p>
          {misaligned && <p className="bw-recognition-note">{interpolate(copy.misaligned, { found: view.rowCount ?? 0, shown: rowsShown ?? 0 })}</p>}
          {receiptNotes.length === 0 && view.kind === "receipt" && Object.keys(view.rows).length === 0 && <p className="bw-recognition-note">{copy.noNotes}</p>}
          {receiptNotes.map((key) => (
            <div key={key} data-shadow-field={key}><strong>{copy.fields[key === "receipt" ? "receipt" : key]}</strong> <ShadowNotes notes={view.fields[key]} /></div>
          ))}
          {view.proposals.length > 0 && (
            <div data-shadow-proposals="">
              <p><strong>{copy.proposalsTitle}</strong></p>
              <ul>{view.proposals.map((proposal, index) => <li key={index}>{proposalText(copy, proposal, view.exponent)}</li>)}</ul>
            </div>
          )}
          {view.unfamiliar.length > 0 && <p className="bw-recognition-note">{interpolate(copy.unfamiliar, { flags: view.unfamiliar.join(", ") })}</p>}
          {comparison && <p className="bw-recognition-note">{interpolate(copy.legacyTitle, { items: comparison })}</p>}
        </>
      )}
    </aside>
  );
}

/** Dev only: how the rows of an OCR statement draft were read, with the balance proof the document's own arithmetic gave. Read-only. */
export function StructuredReadNote({ info }: { info: StructuredReadInfo | null | undefined }) {
  const copy = useShadowCopy();
  if (!shadowSafetyEnabled() || !info) return null;
  const chain = info.constraints.find((item) => item.code === "running_balance");
  return (
    <p className="bw-muted" data-structured-read={info.used ? "used" : "fallback"} data-ledger-write-authorized="false">
      {info.used
        ? interpolate(copy.structuredUsed, { rows: info.rows, pages: info.pages.join(", "), held: chain?.held ?? 0, tested: chain?.tested ?? 0 })
        : interpolate(copy.structuredFallback, { reason: info.fallback ?? "" })}
    </p>
  );
}
