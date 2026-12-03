// Original amount, bank settlement, Pending / Posted / Partially settled, the converted display amount ("≈" when
// estimated or market-converted) and the settlement rate with its source (docs/architecture/multi-currency-ledger.md
// §7). Same rules as app/views/finance/shared/_amount_details.html.erb. Read-only; advanced detail is expandable.
import { useEffect, useMemo, useState } from "react";
import type { FxSnapshot } from "@billie/finance-core";
import { displayConvert, type DisplayConversion } from "../../../../packages/finance-core/src/amounts";
import { multiCurrencyCopy } from "../i18n/multiCurrency";
import { entryAmounts, entryStatus, type EntryAmounts } from "../services/transactionAmounts";
import type { SqlDriver } from "../services/store";
import { awaitBankSettlement, postAsEntered, settlementReview, confirmLocalSettlement, rejectSettlementMatch, reverseLocalSettlement } from "../services/localSettlements";
import { FxCache } from "../services/fxCache";
import "../accounts/currency.css";

const DASH = "—";

export function StatusChip({ status, locale }: { status: ReturnType<typeof entryStatus>; locale: string }) {
  return <span className={"mc-status mc-status-" + status} data-entry-status={status}>{multiCurrencyCopy(locale).status[status]}</span>;
}

export function AmountDetails({ amounts, locale, displayCurrency, sheet, today }: { amounts: EntryAmounts; locale: string; displayCurrency: string | null; sheet: FxSnapshot | null; today: string }) {
  const c = multiCurrencyCopy(locale);
  const r = amounts.resolution;
  const money = useMemo(() => {
    const cache = new Map<string, Intl.NumberFormat>();
    return (amount: string | null, currency: string | null) => {
      if (amount === null) return DASH;
      if (!currency) return amount;
      let f = cache.get(currency);
      if (!f) { try { f = new Intl.NumberFormat(locale, { style: "currency", currency }); } catch { f = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }); } cache.set(currency, f); }
      return f.format(Number(amount));
    };
  }, [locale]);
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(iso + "T00:00:00Z"));
  let shown: DisplayConversion | null = null;
  try { shown = displayCurrency ? displayConvert(r, displayCurrency, sheet, today) : null; } catch { shown = null; }
  const status = entryStatus(r.bank_posting_status, r.settlement_status);
  const original = r.original.basis === "unknown" ? r.recorded : r.original;
  const settlement = r.settlement_status !== "not_required" ? r.confirmed : null;
  const rate = r.effective_rate;
  return (
    <section className="mc-amounts" aria-label={c.details.title}>
      <h3>{c.details.title} <StatusChip status={status} locale={locale} /></h3>
      <dl>
        <dt>{c.details.original}</dt>
        <dd data-testid="original-amount">{money(original.amount, original.currency)}{original.currency ? ` ${original.currency}` : ""}</dd>
        {settlement && <>
          <dt>{c.details.settlement}</dt>
          <dd data-testid="bank-settlement">{money(settlement.amount, settlement.currency)} {settlement.currency}{amounts.settledOn ? ` · ${date(amounts.settledOn)}` : ""}</dd>
        </>}
        {r.estimated && <>
          <dt>{c.details.estimated}</dt>
          <dd data-testid="estimated-amount">{money(r.estimated.amount, r.estimated.currency)}</dd>
        </>}
        {shown && (shown.market || shown.estimated) && <>
          <dt>{c.details.converted}</dt>
          <dd data-testid="converted-amount">{shown.amount === null ? DASH : `≈ ${money(shown.amount, shown.currency)}`}</dd>
        </>}
        {rate && <>
          <dt>{rate.source === "disclosed" ? c.details.bank_rate : c.details.effective_rate}</dt>
          <dd data-testid="settlement-rate">1 {rate.from} = {rate.rate} {rate.to}</dd>
        </>}
      </dl>
      <details>
        <summary>{c.details.advanced}</summary>
        <dl>
          <dt>{c.details.recorded}</dt><dd>{money(r.recorded.amount, r.recorded.currency)}</dd>
          <dt>{c.details.posting_status}</dt><dd>{c.posting[r.bank_posting_status]}</dd>
          <dt>{c.details.settlement_status}</dt><dd>{c.settlement[r.settlement_status]}</dd>
          {r.original.basis === "unknown" && <><dt>{c.details.original}</dt><dd>{c.details.original_unknown}</dd></>}
          {r.estimate_incomplete && <><dt>{c.details.estimated}</dt><dd>{c.details.estimate_incomplete}</dd></>}
          {shown?.components.map((component, i) => (
            <div key={i} style={{ display: "contents" }}>
              <dt>{component.kind === "estimated" ? c.details.estimated : c.details.confirmed}</dt>
              <dd>{money(component.amount, component.currency)}{component.converted_amount !== null && component.currency !== component.converted_currency ? ` · ≈ ${money(component.converted_amount, component.converted_currency)}` : ""}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

/** The display currency chosen on this device (settings "fx.preferences"), else the book currency. */
async function displayPreference(db: SqlDriver, fallback: string | null): Promise<string | null> {
  try {
    const [row] = await db.select<{ value: string }>("SELECT value FROM settings WHERE key='fx.preferences'");
    const parsed = row ? JSON.parse(String(row.value)) as { base_currency?: unknown } : null;
    return typeof parsed?.base_currency === "string" ? parsed.base_currency : fallback;
  } catch {
    return fallback;
  }
}

/** Loads the entry's facts, the display currency and the cached market sheet from this device's book. */
export function TransactionAmounts({ db, id, locale, fallbackCurrency, today, onPosted }: { onPosted?: () => Promise<void>; db: SqlDriver; id: number; locale: string; fallbackCurrency: string | null; today: string }) {
  const [state, setState] = useState<{ amounts: EntryAmounts; to: string | null; sheet: FxSnapshot | null } | null>(null);
  const [review, setReview] = useState<Awaited<ReturnType<typeof settlementReview>> | null>(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setState(null);
    setReview(null);
    setFailed(false);
    let live = true;
    void Promise.all([entryAmounts(db, id), displayPreference(db, fallbackCurrency), new FxCache(db).asOf(today).catch(() => null)])
      .then(([amounts, to, sheet]) => { if (live) setState(amounts ? { amounts, to, sheet } : null); });
    if (onPosted) void settlementReview(db,id).then(value => { if (live) setReview(value); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [db, id, fallbackCurrency, today, revision, !!onPosted]);
  if (!state) return null;
  const facts = state.amounts.resolution;
  async function perform(action: () => Promise<unknown>) {
    setSaving(true);
    setFailed(false);
    try {
      if (await action() === false) { setFailed(true); return; }
      setRevision((n) => n + 1);
      await onPosted?.();
    } catch { setFailed(true); }
    finally { setSaving(false); }
  }
  const c = multiCurrencyCopy(locale).review;
  return <>
    <AmountDetails amounts={state.amounts} locale={locale} displayCurrency={state.to} sheet={state.sheet} today={today} />
    {onPosted && review?.markable && <button type="button" disabled={saving} onClick={() => perform(() => awaitBankSettlement(db,id))}>{c.awaitBank}</button>}
    {onPosted && review?.editable && facts.settlement_status === "unsettled" && ["pending", "posted"].includes(facts.bank_posting_status) &&
      <button type="button" className="bw-button bw-button-outline" disabled={saving} onClick={() => perform(() => postAsEntered(db,id))}>{multiCurrencyCopy(locale).postAsEntered}</button>}
    {onPosted && review?.editable && <details>
      <summary>{c.title}</summary>
      {review.candidates.map(row => <div key={row.id}>
        <span>{row.day} · {row.description} · {row.amount} {row.currency} </span>
        <button type="button" disabled={saving} onClick={() => perform(() => confirmLocalSettlement(db,id,{source:row.id}))}>{c.confirm}</button>
        <button type="button" disabled={saving} onClick={() => perform(() => rejectSettlementMatch(db,id,row.id))}>{c.reject}</button>
      </div>)}
      <fieldset disabled={saving}><legend>{c.manual}</legend><form onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const get = (key: string) => String(data.get(key) ?? "").trim();
        void perform(() => confirmLocalSettlement(db,id,{amount:get("amount"),currency:get("currency").toUpperCase(),on:get("on"),rate:get("rate"),fee:get("fee")}));
      }}>
        <label>{c.amount} <input name="amount" required inputMode="decimal" /></label>
        <label>{c.currency} <input name="currency" required maxLength={3} defaultValue={fallbackCurrency ?? ""} /></label>
        <label>{c.on} <input name="on" type="date" required defaultValue={today} /></label>
        <label>{c.rate} <input name="rate" inputMode="decimal" /></label>
        <label>{c.fee} <input name="fee" inputMode="decimal" /></label>
        <button type="submit">{c.manual}</button>
      </form></fieldset>
    </details>}
    {onPosted && review?.settlementId !== undefined && <button type="button" disabled={saving}
      onClick={() => perform(() => reverseLocalSettlement(db,id,review.settlementId!))}>{c.reverse}</button>}
    {failed && <p role="alert">{multiCurrencyCopy(locale).postFailed}</p>}
  </>;
}
