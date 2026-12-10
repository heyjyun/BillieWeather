// Accounts & Assets, shared by the website (web/accounts.tsx) and the local client (pages/Accounts.tsx).
// Hierarchy: title + Add Account → one consolidated summary → Billie (contextual AI) → Quick Add (when
// opened) → the account list with its toolbar → fixed assets navigation. Selecting an account opens a
// detail drawer (deep link: #account-<id>), without leaving the list.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ActionPlan, ArgumentValue } from "@nlae/core";
import { AccountsTable, type TableActions, type TableContext } from "./AccountTable";
import { AccountAssistant } from "./AccountAssistant";
import { QuickAdd, type QuickDraft } from "./QuickAdd";
import { InstitutionIcon } from "./InstitutionIcon";
import { NativeBalanceList } from "./CurrencyBalances";
import { BackendError, newKey, type AccountBackend } from "./backend";
import { normalizeAmount } from "./fields";
import { accountMessages, fill } from "./messages";
import { pageCopy, type PageMessages } from "./pageMessages";
import { groupOf, shown, statusOf, type AccountRow } from "./model";
import "./page.css";

export interface ConsolidatedSummary {
  currency: string;
  /** Decimal strings in `currency`; null when nothing could be valued. */
  net: string | null;
  financial: string | null;
  liabilities: string | null;
  liquid: string | null;
  /** Every included balance was known and converted. */
  complete: boolean;
  unknown: number;
  unconverted: number;
  /** Imported accounts whose currency was never identified: left out until their owner chooses one. */
  needsCurrency?: number;
  override?: boolean;
  ratesAsOf?: string | null;
}

export interface RecentEntry { date: string; description: string; amount: number; currency: string }

export interface PageData {
  context: TableContext;
  rows: AccountRow[];
  summary: ConsolidatedSummary | null;
  currencies: string[];
  groups: Record<string, readonly string[]>;
  command: { product: string; tenant: string };
  fixedAssets?: { count: number; value: string | null; currency: string; url: string } | null;
  /** The Financing Engine for one loan account: `url` with "__ID__" replaced by the account id (website). Absent when
   * the person is not entitled to it. The desktop app passes `platform.openFinancing` instead. */
  financing?: { url: string } | null;
  recent?: Record<string, RecentEntry[]>;
  /** Text to start the assistant with (a "discover" suggestion links here with it). */
  suggestion?: string | null;
}

export interface PagePlatform {
  backend: AccountBackend;
  table: TableActions;
  statement(): void;
  edit(row: AccountRow): void;
  transactions(row: AccountRow): void;
  /** Saves the base (reporting) currency preference; the page reloads its data afterwards. */
  setBaseCurrency?(code: string): Promise<void>;
  /** Cash on hand (website profile field), when the platform has it. */
  updateCashOnHand?(amount: string): Promise<void>;
  openFixedAssets?(): void;
  /** Opens the Financing Engine for a loan account (the desktop app opens the website, whose account ids differ). */
  openFinancing?(row: AccountRow): void;
  /** Keeps Quick Add's fields (and whether it is open) as a draft; the desktop app's Manual Mode switch. */
  draft?: QuickDraft;
}

const HIDE_KEY = "billie.accounts.hidden.v1:";
/** Loan account types (base "loan" and its subtypes) that the Financing Engine works on; credit cards are not loans. */
export const LOAN_TYPES: readonly string[] = ["loan", "mortgage", "auto_loan", "personal_loan"];
export const isLoan = (type: string) => LOAN_TYPES.includes(type);
function usePageState<T>(_field: string, initial: T) { return useState(initial); }

function useFormats(locale: string, today: string) {
  return useMemo(() => {
    const cache = new Map<string, Intl.NumberFormat>();
    const fmt = (currency: string) => {
      let f = cache.get(currency);
      if (!f) { try { f = new Intl.NumberFormat(locale, { style: "currency", currency }); } catch { f = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }); } cache.set(currency, f); }
      return f;
    };
    const day = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
    const short = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
    return {
      money: (minor: number, currency: string) => fmt(currency).format(minor / 100),
      decimal: (value: string, currency: string) => fmt(currency).format(Number(value)),
      date: (iso: string) => (iso.slice(0, 4) === today.slice(0, 4) ? short : day).format(Date.parse(iso + "T00:00:00Z")),
    };
  }, [locale, today]);
}

export function AccountsPage({ data, platform, banner, openQuickAdd = false, headingRef }: { data: PageData; platform: PagePlatform; banner?: ReactNode; openQuickAdd?: boolean;
  /** The desktop app moves focus here when a page change would leave it nowhere. */ headingRef?: RefObject<HTMLHeadingElement | null> }) {
  const { context, rows, summary } = data;
  const copy = pageCopy(context.locale);
  const t = accountMessages[context.locale] ?? accountMessages.en;
  const f = useFormats(context.locale, context.today);
  const groupNames = t.groups as Record<string, string>;
  const hideKey = HIDE_KEY + context.storageKey;
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(hideKey) === "1"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem(hideKey, hidden ? "1" : "0"); } catch { /* keep in memory */ } }, [hidden, hideKey]);
  const real = rows.filter((r) => !r.readonly);
  const empty = real.length === 0;
  const [quick, setQuick] = (platform.draft?.use ?? usePageState)("open", openQuickAdd);
  const [notice, setNotice] = useState("");
  const quickRef = useRef<HTMLDivElement>(null);
  const screenshot = useRef<() => void>(() => {});
  const focusBillie = useRef<() => void>(() => {});
  const [detail, setDetail] = useState<string | null>(() => (typeof location !== "undefined" ? location.hash.match(/^#account-(.+)$/)?.[1] ?? null : null));

  // The drawer is part of browser history: Back closes it, a #account-<id> link opens it.
  useEffect(() => {
    const sync = () => setDetail(location.hash.match(/^#account-(.+)$/)?.[1] ?? null);
    addEventListener("popstate", sync);
    addEventListener("hashchange", sync);
    return () => { removeEventListener("popstate", sync); removeEventListener("hashchange", sync); };
  }, []);
  const openDetail = useCallback((row: AccountRow) => { history.pushState(null, "", `#account-${row.id}`); setDetail(row.id); }, []);
  const closeDetail = useCallback(() => {
    if (location.hash.startsWith("#account-")) history.back(); else setDetail(null);
  }, []);
  const openQuick = () => { setQuick(true); requestAnimationFrame(() => { quickRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); quickRef.current?.querySelector<HTMLInputElement>("input")?.focus(); }); };

  const env = useMemo(() => ({ rows, typeNames: context.typeNames, typeOrder: context.typeOrder, currency: context.primary, locale: context.locale,
    product: data.command.product, tenant: data.command.tenant, today: context.today }), [rows, context.typeNames, context.typeOrder, context.primary, context.locale, data.command.product, data.command.tenant, context.today]);
  const selected = rows.find((r) => r.id === detail) ?? null;
  const table = useMemo<TableActions>(() => ({ ...platform.table, open: openDetail }), [platform.table, openDetail]);

  return (
    <div className="aa-page">
      <header className="aa-header">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>{copy.title}</h1>
          <p>{copy.subtitle}</p>
        </div>
        <button type="button" className="bw-button bw-button-dark aa-add" aria-expanded={quick} aria-controls="aa-quick-add" onClick={openQuick}>
          <span aria-hidden="true">+</span> {copy.add}
        </button>
      </header>
      {banner}
      <p className="aa-sr" role="status" aria-live="polite">{notice}</p>
      {notice && <p className="aa-notice" role="status"><span aria-hidden="true">✓</span>{notice}<button type="button" aria-label={copy.assistant.close} onClick={() => setNotice("")}>×</button></p>}

      <Summary summary={summary} empty={empty} copy={copy} hidden={hidden} onHidden={setHidden} currencies={data.currencies} f={f} platform={platform} rows={real} />

      <AccountAssistant copy={copy} env={env} backend={platform.backend} groupNames={groupNames} groups={data.groups} currencies={data.currencies}
        learningKey={`billie.accounts.learned.v1:${data.command.tenant}`} empty={empty} money={f.money} initialText={data.suggestion ?? ""}
        methods={{ statement: platform.statement, manual: openQuick }} registerScreenshot={(open) => { screenshot.current = open; }} registerFocus={(focus) => { focusBillie.current = focus; }} />

      <div ref={quickRef} id="aa-quick-add">
        {quick && (
          <QuickAdd key={platform.draft?.generation ?? 0} draft={platform.draft} copy={copy} locale={context.locale} currency={context.primary} currencies={data.currencies} typeNames={context.typeNames} groups={data.groups} groupNames={groupNames}
            today={context.today} backend={platform.backend} onClose={() => setQuick(false)}
            onAdded={(message) => { setNotice(message); void platform.backend.refresh(); }}
            other={{ billie: () => focusBillie.current(), statement: platform.statement, screenshot: platform.backend.recognize ? () => screenshot.current() : undefined }} />
        )}
      </div>

      {!empty && (
        <AccountsTable rows={rows} summaries={[]} context={context} actions={table} hideBalances={hidden} summaryless />
      )}

      {data.fixedAssets && (
        <a className="aa-fixed" href={data.fixedAssets.url} onClick={(e) => { if (platform.openFixedAssets) { e.preventDefault(); platform.openFixedAssets(); } }}>
          <InstitutionIcon type="mortgage" />
          <span><strong>{copy.summary.fixedTitle}</strong>
            <small>{data.fixedAssets.count > 0 ? fill(copy.summary.fixedCount, { count: data.fixedAssets.count, value: data.fixedAssets.value && !hidden ? f.decimal(data.fixedAssets.value, data.fixedAssets.currency) : "—" }) : copy.summary.fixedNote}</small></span>
          <span className="aa-fixed-open">{copy.summary.fixedOpen} ›</span>
        </a>
      )}

      {selected && <AccountDrawer row={selected} copy={copy} t={t} f={f} context={context} env={env} recent={data.recent?.[selected.id]} platform={platform} hidden={hidden} financing={data.financing ?? null}
        groupName={groupNames[groupOf(selected)]} onClose={closeDetail} onNotice={setNotice} />}
    </div>
  );
}

function Summary({ summary, empty, copy, hidden, onHidden, currencies, f, platform, rows }: { summary: ConsolidatedSummary | null; empty: boolean; copy: PageMessages; hidden: boolean; onHidden(v: boolean): void;
  currencies: readonly string[]; f: ReturnType<typeof useFormats>; platform: PagePlatform; rows: AccountRow[] }) {
  const s = copy.summary;
  const [saving, setSaving] = useState(false);
  const value = (v: string | null | undefined, currency: string) => (hidden ? <span className="aa-masked" aria-label={s.hide}>••••••</span> : v === null || v === undefined ? <span aria-label="—">—</span> : f.decimal(v, currency));
  if (!summary) return null;
  const cur = summary.currency;
  const assets = Number(summary.financial ?? 0);
  const liquid = Number(summary.liquid ?? 0);
  const composition = !hidden && summary.complete && assets > 0 && liquid > 0 && liquid < assets && rows.length > 1;
  const choices = [...new Set([cur, ...rows.map((r) => r.currency), ...currencies])];
  return (
    <section className={"aa-summary" + (empty ? " aa-summary-empty" : "")} aria-label={s.label}>
      <div className="aa-summary-main">
        <div className="aa-net">
          <span className="aa-label">{s.net}</span>
          <strong className="aa-net-value" data-negative={Number(summary.net) < 0 || undefined}>{empty ? <span className="aa-muted">—</span> : value(summary.net, cur)}</strong>
          {!empty && !summary.complete && (
            <span className="aa-incomplete" title={[summary.unknown ? fill(s.unknown, { count: summary.unknown }) : "", summary.unconverted ? fill(s.unconverted, { count: summary.unconverted, currency: cur }) : "",
              summary.needsCurrency ? fill(s.needsCurrency, { count: summary.needsCurrency }) : ""].filter(Boolean).join(" ")}>
              <span aria-hidden="true">!</span>{s.incomplete}
            </span>
          )}
        </div>
        <div className="aa-summary-tools">
          <label className="aa-base" title={s.baseHelp}>
            <span>{s.base}</span>
            <select value={cur} disabled={!platform.setBaseCurrency || saving} aria-describedby="aa-base-help"
              onChange={async (e) => { if (!platform.setBaseCurrency) return; setSaving(true); try { await platform.setBaseCurrency(e.target.value); } finally { setSaving(false); } }}>
              {choices.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
          <span id="aa-base-help" className="aa-sr">{s.baseHelp}</span>
          <button type="button" className="aa-eye" aria-pressed={hidden} aria-label={hidden ? s.show : s.hide} title={hidden ? s.show : s.hide} onClick={() => onHidden(!hidden)}>
            {hidden
              ? <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z" /><path d="m3.5 3.5 13 13" /></svg>
              : <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z" /><circle cx="10" cy="10" r="2.4" /></svg>}
          </button>
        </div>
      </div>
      {empty ? <p className="aa-summary-note">{s.empty}</p> : (
        <>
          <dl className="aa-metrics">
            <div><dt>{s.financial}</dt><dd>{value(summary.financial, cur)}</dd></div>
            <div><dt>{s.liabilities}</dt><dd className="aa-liability">{value(summary.liabilities, cur)}</dd></div>
            <div><dt>{s.liquid}</dt><dd>{value(summary.liquid, cur)}</dd></div>
          </dl>
          {composition && (
            <div className="aa-composition" role="img" aria-label={`${s.composition}: ${s.liquidPart} ${Math.round((liquid / assets) * 100)}%, ${s.otherPart} ${Math.round(((assets - liquid) / assets) * 100)}%`}>
              <span className="aa-bar"><i style={{ width: `${(liquid / assets) * 100}%` }} /><i style={{ width: `${((assets - liquid) / assets) * 100}%` }} /></span>
              <span className="aa-legend"><span><i />{s.liquidPart} {Math.round((liquid / assets) * 100)}%</span><span><i />{s.otherPart} {Math.round(((assets - liquid) / assets) * 100)}%</span></span>
            </div>
          )}
          {(!summary.complete || summary.override || summary.ratesAsOf) && (
            <p className="aa-summary-note">
              {summary.unknown > 0 && <span>{fill(s.unknown, { count: summary.unknown })}</span>}
              {summary.unconverted > 0 && <span>{fill(s.unconverted, { count: summary.unconverted, currency: cur })}</span>}
              {(summary.needsCurrency ?? 0) > 0 && <span>{fill(s.needsCurrency, { count: summary.needsCurrency ?? 0 })}</span>}
              {summary.override && <span>{s.override}</span>}
              {summary.ratesAsOf && rows.some((r) => r.currency !== cur) && <span>{fill(s.ratesAsOf, { date: f.date(summary.ratesAsOf) })}</span>}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function plan(env: { product: string; tenant: string }, actionId: string, args: Record<string, ArgumentValue>): ActionPlan {
  return {
    protocol: "nlae/1", planId: `acd-${newKey().replace(/-/g, "")}`.slice(0, 40), input: `drawer:${actionId}`, status: "ready", scope: { product: env.product, tenant: env.tenant },
    intent: { actionId, confidence: 1 }, arguments: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { value: v, source: "edit" as const }])),
    notes: [], operations: [], ambiguity: { ambiguous: false, reasons: [] }, clarification: null,
  } as unknown as ActionPlan;
}

/** The Financing Engine entry for a loan account (website link, or the platform's opener); nothing for other accounts. */
export function FinancingEntry({ row, financing, open, label, hint }: { row: AccountRow; financing: { url: string } | null; open?: (row: AccountRow) => void; label: string; hint: string }) {
  if (row.readonly || row.archived || !isLoan(row.type) || !(financing || open)) return null;
  const href = financing ? financing.url.replace("__ID__", encodeURIComponent(row.id)) : "#";
  return (
    <section className="aa-financing">
      <a className="bw-button bw-button-outline" href={href} data-financing-entry="" onClick={(e) => { if (open) { e.preventDefault(); open(row); } }}>{label} ›</a>
      <small>{hint}</small>
    </section>
  );
}

function AccountDrawer({ row, copy, t, f, context, env, recent, platform, hidden, groupName, onClose, onNotice, financing }: {
  row: AccountRow; copy: PageMessages; t: (typeof accountMessages)["en"]; f: ReturnType<typeof useFormats>; context: TableContext; env: { product: string; tenant: string; today: string };
  recent?: RecentEntry[]; platform: PagePlatform; hidden: boolean; groupName: string; onClose(): void; onNotice(text: string): void; financing: { url: string } | null;
}) {
  const d = copy.drawer;
  const a = copy.assistant;
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(typeof document !== "undefined" ? document.activeElement : null);
  const [amount, setAmount] = useState("");
  const [asOf, setAsOf] = useState(context.today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);
  const status = statusOf(row, context.today);
  useEffect(() => {
    panel.current?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    addEventListener("keydown", key);
    const back = opener.current;
    return () => { removeEventListener("keydown", key); (back as HTMLElement | null)?.focus?.(); };
  }, [onClose]);
  // Keep keyboard focus inside the drawer while it is open.
  function trap(event: React.KeyboardEvent) {
    if (event.key !== "Tab" || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],input:not([disabled]),select,[tabindex='0']")];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  const value = shown(row);
  const money = (minor: number | null) => (hidden ? "••••••" : minor === null ? "—" : f.money(minor, row.currency));

  async function run(actionId: string, args: Record<string, ArgumentValue>, done: string) {
    setBusy(true);
    setError("");
    try {
      const preview = await platform.backend.preview(plan(env, actionId, args));
      if (!preview.ok) { setError(a.problems[preview.rejection?.summary.code ?? ""] ? fill(a.problems[preview.rejection!.summary.code], { ...(preview.rejection!.summary.vars ?? {}) }) : a.failed); return; }
      const result = await platform.backend.execute(preview.plan);
      if (result.status !== "succeeded") { setError(fill(a.problems[result.summary.code] ?? a.failed, { ...(result.summary.vars ?? {}) })); return; }
      await platform.backend.refresh();
      onNotice(done);
      setAmount("");
    } catch (e) {
      setError(e instanceof BackendError && e.kind === "network" ? a.network : a.failed);
    } finally { setBusy(false); }
  }

  return (
    <div className="aa-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="aa-drawer" role="dialog" aria-modal="true" aria-labelledby="aa-drawer-title" ref={panel} tabIndex={-1} onKeyDown={trap}>
        <header className="aa-drawer-head">
          <InstitutionIcon name={row.institution} type={row.type} />
          <div>
            <h2 id="aa-drawer-title">{row.name}</h2>
            <p>{[row.institution, row.last4 ? `•••• ${row.last4}` : null].filter(Boolean).join(" · ") || context.typeNames[row.type]}</p>
          </div>
          <button type="button" className="aa-drawer-close" aria-label={d.close} onClick={onClose}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15" /></svg></button>
        </header>
        <div className="aa-drawer-balance">
          <span>{row.liability ? d.owed : d.balance}</span>
          <strong className={value !== null && value < 0 ? "aa-negative" : undefined}>{money(value)}</strong>
          {row.equivalent && !hidden && row.equivalent.converted_amount && <small>≈ {f.decimal(row.equivalent.converted_amount, row.equivalent.converted_currency)}</small>}
          <span className={"at-status at-status-" + status}>{t.status[status]}</span>
        </div>
        <NativeBalanceList row={row} locale={context.locale} hidden={hidden} date={f.date} />
        <dl className="aa-facts">
          <div><dt>{d.institution}</dt><dd>{row.institution ?? "—"}</dd></div>
          <div><dt>{d.suffix}</dt><dd>{row.last4 ? `•••• ${row.last4}` : "—"}</dd></div>
          <div><dt>{d.currency}</dt><dd>{row.currency}</dd></div>
          <div><dt>{d.classification}</dt><dd>{groupName} · {context.typeNames[row.type] ?? row.type}</dd></div>
          <div><dt>{d.source}</dt><dd>{row.readonly ? d.cashNote : row.origin === "imported" ? d.sourceImported : d.sourceManual}</dd></div>
          <div><dt>{d.updated}</dt><dd>{row.confirmedOn ? f.date(row.confirmedOn) : d.notConfirmed}</dd></div>
        </dl>

        {!row.archived && (
          <form className="aa-update" onSubmit={(e) => {
            e.preventDefault();
            const v = normalizeAmount(amount);
            if (!v) return;
            if (row.readonly) { if (platform.updateCashOnHand) { setBusy(true); void platform.updateCashOnHand(v).then(() => onNotice(d.saved)).catch(() => setError(a.failed)).finally(() => setBusy(false)); } return; }
            void run("accounts.update_balance", { account: row.id, balance: { amountMinor: Math.round(Number(v) * 100), currency: row.currency, comparator: "eq" }, date: asOf }, d.saved);
          }}>
            <h3>{row.readonly ? d.editCash : d.updateBalance}</h3>
            <div className="aa-update-row">
              <label><span>{row.liability ? d.newOwed : d.newBalance} ({row.currency})</span><input className="qa-input" inputMode="decimal" value={amount} placeholder={copy.quick.balancePh} onChange={(e) => setAmount(e.target.value)} /></label>
              {!row.readonly && <label><span>{d.asOf}</span><input className="qa-input" type="date" value={asOf} max={context.today} onChange={(e) => setAsOf(e.target.value)} /></label>}
              <button type="submit" className="bw-button bw-button-dark" disabled={busy || !normalizeAmount(amount)} aria-busy={busy}>{busy ? copy.summary.saving : d.save}</button>
            </div>
            {error && <p className="qa-failure" role="alert">{error}</p>}
          </form>
        )}

        {!row.readonly && (
          <section className="aa-recent">
            <h3>{d.recent}</h3>
            {recent && recent.length ? (
              <ul>{recent.map((r, i) => <li key={i}><span>{r.description}<small>{f.date(r.date)}</small></span><b className={r.amount < 0 ? "aa-negative" : undefined}>{hidden ? "••••" : f.money(r.amount, r.currency)}</b></li>)}</ul>
            ) : <p className="aa-muted">{d.noRecent}</p>}
            <button type="button" className="qa-link" onClick={() => platform.transactions(row)}>{d.viewAll} ›</button>
          </section>
        )}

        <FinancingEntry row={row} financing={financing} open={platform.openFinancing} label={d.financing} hint={d.financingHint} />

        {!row.readonly && (
          <footer className="aa-drawer-actions">
            <button type="button" className="bw-button bw-button-outline" onClick={() => platform.edit(row)}>{d.edit}</button>
            {row.archived
              ? <button type="button" className="bw-button bw-button-outline" onClick={() => void platform.table.unarchive(row)}>{d.unarchive}</button>
              : <button type="button" className="bw-button bw-button-outline" onClick={() => setConfirm("archive")}>{d.archive}</button>}
            {row.canDelete && <button type="button" className="bw-button bw-button-outline aa-danger" onClick={() => setConfirm("delete")}>{d.remove}</button>}
          </footer>
        )}
        {confirm && (
          <div className="aa-confirm" role="alertdialog" aria-labelledby="aa-confirm-text">
            <p id="aa-confirm-text">{fill(confirm === "archive" ? d.archiveConfirm : d.removeConfirm, { name: row.name })}</p>
            <div className="ba-actions">
              <button type="button" className={"bw-button " + (confirm === "delete" ? "aa-danger-fill" : "bw-button-dark")} disabled={busy} onClick={() => {
                const kind = confirm;
                setConfirm(null);
                if (kind === "archive") void run("accounts.archive", { account: row.id }, fill(a.results.account_archived_done, { name: row.name })).then(onClose);
                else void platform.table.remove(row);
              }}>{confirm === "archive" ? d.archive : d.remove}</button>
              <button type="button" className="bw-button bw-button-outline" autoFocus onClick={() => setConfirm(null)}>{a.cancel}</button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
