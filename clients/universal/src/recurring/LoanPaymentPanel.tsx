// A loan repayment schedule's payment on the Recurring & Bills page. Website: the next payment's split as the
// Financing Engine returns it (never computed here). Desktop: payments recorded as "allocation pending" (the
// device has no loan terms), each allocated once the person types the interest from the lender's statement.
import { useEffect, useState } from "react";
import { centsToDecimalString, decimalToCents } from "@billie/finance-core";
import type { RecurringBackend } from "./backend";
import type { AllocationResult, PendingLoanRepayment } from "./loanRepayment";
import { AllocationError } from "./allocationError";
import { loanPaymentCopy } from "./loanPaymentMessages";
import type { LoanPaymentInfo } from "./model";

type Money = (amount: string | null, currency: string) => string;

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));

/** Typed amount -> integer cents, or null for blank / not a number (never 0 by default). */
function cents(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(trimmed)) return null;
  try {
    const value = decimalToCents(trimmed.replace(",", "."));
    return Number.isSafeInteger(value) ? value : null;
  } catch {
    return null;
  }
}

export function LoanBadge({ info, locale }: { info: LoanPaymentInfo | null | undefined; locale: string }) {
  if (!info) return null;
  const c = loanPaymentCopy(locale);
  const attention = info.status === "incomplete" || info.status === "pending_allocation";
  return <span className={"rb-badge rb-badge-loan" + (attention ? " rb-badge-attention" : "")} data-loan-status={info.status}>{c.badge}</span>;
}

export function LoanPaymentPanel({ info, ruleId, currency, locale, money, backend, onChanged }: {
  info: LoanPaymentInfo; ruleId: string; currency: string; locale: string; money: Money; backend: RecurringBackend; onChanged?: () => void;
}) {
  const c = loanPaymentCopy(locale);
  const actions = backend.loanRepayments;
  const [pending, setPending] = useState<PendingLoanRepayment[]>([]);
  const [last, setLast] = useState<AllocationResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!actions) return;
    let live = true;
    void actions.pending(ruleId).then((items) => { if (live) setPending(items); });
    return () => { live = false; };
  }, [actions, ruleId, reload, info.pendingCount]);

  const refresh = () => { setReload((value) => value + 1); onChanged?.(); };
  const parts = (["principal", "interest", "fees", "escrow"] as const).filter((part) => part === "principal" || part === "interest" || (info[part] != null && Number(info[part]) > 0));

  if (ruleId === "manual" && !pending.length && !notice) return null;
  return (
    <section className="rb-loan-panel" aria-label={c.title} data-loan-status={info.status}>
      <h3>{c.title}</h3>
      {(info.status === "ok" || (info.status === "local" && info.basis === "schedule")) && (
        <>
          <p className="bw-caption">{c.nextSplit}{info.date ? ` · ${info.date}` : ""}</p>
          <dl className="rb-detail-grid rb-loan-split">
            {parts.map((part) => (
              <div key={part} className="rb-loan-part" data-loan-part={part}>
                <dt>{c[part]}</dt>
                <dd>{money(info[part], currency)}{part === "interest" && info.basis === "schedule" && <span className="rb-estimated-tag" title={c.estimatedHelp}> {c.estimated}</span>}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {(info.status === "incomplete" || info.status === "unsupported") && (
        <p className="rb-loan-warning" role="status">{c.incomplete}</p>
      )}
      {(info.status === "local" || info.status === "pending_allocation") && <p className="bw-caption">{c.local}</p>}
      {actions && pending.length > 0 && (
        <div className="rb-loan-pending" data-loan-pending={pending.length}>
          <h4>{c.pendingTitle}</h4>
          <p className="bw-caption">{fill(c.pendingCount, { count: pending.length })}</p>
          <ul role="list">
            {pending.map((item) => (
              <PendingRow key={item.entryId} item={item} c={c} money={money} onDone={(result, text) => { setLast(result); setNotice(text); refresh(); }}
                onError={(text) => setNotice(text)} actions={actions} refresh={refresh} />
            ))}
          </ul>
        </div>
      )}
      {notice && <p className="bw-caption" role="status" data-loan-notice="">{notice}</p>}
      {actions && last && (
        <button type="button" className="bw-button bw-button-small bw-button-outline" data-loan-undo=""
          onClick={() => void actions.undo(last).then(() => { setLast(null); setNotice(c.undone); refresh(); })}>{c.undo}</button>
      )}
      {info.financingUrl || actions ? (
        <a className="bw-text-link" data-loan-financing="" href={info.financingUrl ?? "#"}
          onClick={(event) => { if (actions) { event.preventDefault(); actions.openFinancing(); } }}>{c.openFinancing} ›</a>
      ) : null}
    </section>
  );
}

function PendingRow({ item, c, money, onDone, onError, actions, refresh }: {
  item: PendingLoanRepayment; c: ReturnType<typeof loanPaymentCopy>; money: Money;
  onDone(result: AllocationResult, text: string): void; onError(text: string): void;
  actions: NonNullable<RecurringBackend["loanRepayments"]>; refresh(): void;
}) {
  const [interest, setInterest] = useState("");
  const [fees, setFees] = useState("");
  const [escrow, setEscrow] = useState("");
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [bankRows, setBankRows] = useState<Array<{ id: number; bookedOn: string; amountCents: number }>>([]);
  useEffect(() => {
    if (!actions.bankCandidates || item.bankRowId != null) return;
    let live = true;
    void actions.bankCandidates(item).then((rows) => { if (live) setBankRows(rows); });
    return () => { live = false; };
  }, [actions, item]);
  const changeEvidence = async (rowId: number, unlink: boolean) => {
    setBusy(true);
    try {
      if (unlink) await actions.unlinkBankRow!(rowId);
      else await actions.linkBankRow!(item, rowId);
      refresh();
    } catch { onError(c.problems.failed); }
    finally { setBusy(false); }
  };
  const id = (field: string) => `loan-pending-${item.entryId}-${field}`;
  const submit = async () => {
    const interestCents = cents(interest);
    if (interestCents === null) { onError(c.interestRequired); return; }
    const feesCents = cents(fees);
    const escrowCents = cents(escrow);
    if ((fees.trim() && feesCents === null) || (escrow.trim() && escrowCents === null)) { onError(c.problems.negative_amount); return; }
    setBusy(true);
    try {
      const result = await actions.allocate(item, { interestCents, feesCents, escrowCents },
        { principal: c.principal, interest: c.interest, fees: c.fees, escrow: c.escrow }, verified);
      onDone(result, fill(c.allocated, { principal: money(centsToDecimalString(result.principalCents), item.currency) }));
    } catch (error) {
      onError(error instanceof AllocationError ? c.problems[error.problem] : c.problems.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="rb-loan-pending-item" data-pending-entry={item.entryId}>
      {item.bankRowId != null && actions.unlinkBankRow && <button type="button" disabled={busy} onClick={() => void changeEvidence(item.bankRowId!, true)}>{c.unlinkBank} #{item.bankRowId}</button>}
      {item.bankRowId == null && actions.linkBankRow && bankRows.map((row) => (
        <button key={row.id} type="button" disabled={busy} onClick={() => void changeEvidence(row.id, false)}>
          {c.linkBank} #{row.id} · {row.bookedOn} · {money(centsToDecimalString(row.amountCents), item.currency)}
        </button>
      ))}
      <label><input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} /> {c.verified}</label>
      <span>{item.loanName} · {fill(c.pendingItem, { date: item.on, amount: money(centsToDecimalString(item.paymentCents), item.currency) })}</span>
      <label htmlFor={id("interest")}>{c.interest}</label>
      <input id={id("interest")} inputMode="decimal" autoComplete="off" required value={interest} onChange={(e) => setInterest(e.target.value)} aria-describedby={id("help")} />
      <label htmlFor={id("fees")}>{c.fees}</label>
      <input id={id("fees")} inputMode="decimal" autoComplete="off" value={fees} onChange={(e) => setFees(e.target.value)} />
      <label htmlFor={id("escrow")}>{c.escrow}</label>
      <input id={id("escrow")} inputMode="decimal" autoComplete="off" value={escrow} onChange={(e) => setEscrow(e.target.value)} />
      <small className="bw-caption" id={id("help")}>{c.interestRequired}</small>
      <button type="button" className="bw-button bw-button-small bw-button-dark" disabled={busy} onClick={() => void submit()}>{c.allocate}</button>
    </li>
  );
}
