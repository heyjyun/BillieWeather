// B6: the ranked candidates a receipt could belong to, each with the reasons in plain words and the person's controls
// (not this one / consider again / undo). Confirming is the dialog's own button: this list never links anything by itself.
import type { RankedResult, ReconcileReason } from "@billie/finance-core";
import { formatMoney } from "@billie/finance-core";
import { interpolate, useI18n } from "../../i18n";

type Describe = (id: number | string) => { date: string; description: string; amount: string } | null;

export function reasonText(reason: ReconcileReason, copy: Record<string, string>, currency: string, locale = "en"): string {
  const p = reason.params ?? {};
  const money = (minor: unknown) => (typeof minor === "number" ? formatMoney(minor, currency, locale) : "");
  return interpolate(copy[reason.code] ?? reason.code, { ...p, amount: money(p.minor), difference: money(p.differenceMinor) } as Record<string, string | number>);
}

export function ReconcileList({ ranked, describe, currency, canUndo, onConfirm, onReject, onReconsider, onUndo, busy }: {
  ranked: RankedResult; describe: Describe; currency: string; canUndo: boolean; busy: boolean;
  onConfirm: (ids: Array<number | string>) => void; onReject: (ids: Array<number | string>) => void; onReconsider: (ids: Array<number | string>) => void; onUndo: () => void;
}) {
  const { m, locale } = useI18n();
  const c = m.receipt.reconcile;
  if (ranked.candidates.length === 0 && ranked.blocked.length === 0 && !canUndo) return null;
  return (
    <section className="bw-reconcile" aria-label={c.title} data-reconcile>
      <h3>{c.title}</h3>
      <ol className="bw-simple-list">
        {ranked.candidates.map((item) => {
          const rows = item.ids.map((id) => describe(id)).filter((row): row is NonNullable<typeof row> => row !== null);
          return (
            <li key={item.ids.join("+")} data-state={item.state} data-level={item.level}>
              <strong>{rows.map((row) => `${row.date} · ${row.description} · ${row.amount}`).join(" + ")}</strong>{" "}
              <span className="bw-muted">{item.state === "suggested" ? c.level[item.level] : item.state === "rejected" ? c.rejected : c.confirmed}</span>
              <ul className="bw-simple-list">{item.reasons.map((reason, i) => <li key={i} data-reason={reason.code}><small>{reasonText(reason, c.reasons, currency, locale)}</small></li>)}</ul>
              <div className="bw-actions">
                {item.state === "suggested" && <button type="button" className="bw-button bw-button-dark" disabled={busy} onClick={() => onConfirm(item.ids)}>{c.confirm}</button>}
                {item.state === "suggested" && <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => onReject(item.ids)}>{c.reject}</button>}
                {item.state === "rejected" && <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => onReconsider(item.ids)}>{c.reconsider}</button>}
              </div>
            </li>
          );
        })}
      </ol>
      {ranked.blocked.map((item) => {
        const row = describe(item.id);
        return row && <small key={String(item.id)} className="bw-muted" data-blocked>{`${row.date} · ${row.description} · ${row.amount}: ${item.reason === "already_linked_to_this_receipt" ? c.linkedOwn : c.linkedOther}`}</small>;
      })}
      {canUndo && <div className="bw-actions"><button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={onUndo}>{c.undo}</button></div>}
      <small className="bw-muted">{c.note}</small>
    </section>
  );
}
