import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RecurringBackend, RuleDraft } from "./backend";
import { EMPTY_FILTERS, matchesExpenseGroup, type Direction, type Filters, type Frequency, type MatchSuggestion, type Period, type RuleRow, type Suggestion, type Summary, type ViewStyle } from "./model";
import { RecurringList, type ListFormats } from "./RecurringList";
import { RecurringCalendar } from "./RecurringCalendar";
import { RecurringCharts } from "./RecurringCharts";
import { QuickAddRecurring, type AccountOption, type Template } from "./QuickAddRecurring";
import { RecurringAssistant } from "./RecurringAssistant";
import { RecurringEmptyState } from "./RecurringEmptyState";
import { pageCopy } from "./recurringMessages";
import "./recurring.css";
import { LoanPaymentPanel } from "./LoanPaymentPanel";

export interface PageData {
  financingEntry?: { url: string; label: string };
  rules: RuleRow[];
  summary: Summary;
  suggestionsCount: number;
  /** Optional: absent for a backend that doesn't implement smart-match reconciliation yet. */
  matchSuggestionsCount?: number;
  accounts: AccountOption[];
  categories: string[];
  locale: string;
  today: string;
  hasTransactionHistory: boolean;
  editUrlTemplate?: string; // Rails edit_finance_recurring_rule_path(__ID__) fallback, "__ID__" replaced
}

function useFormats(locale: string): ListFormats {
  const cache = useMemo(() => new Map<string, Intl.NumberFormat>(), [locale]);
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }), [locale]);
  return {
    money: (amount, currency) => {
      if (amount === null) return "—";
      let f = cache.get(currency);
      if (!f) { try { f = new Intl.NumberFormat(locale, { style: "currency", currency }); } catch { f = new Intl.NumberFormat(locale); } cache.set(currency, f); }
      return f.format(Number(amount));
    },
    date: (iso) => (iso ? dateFmt.format(new Date(iso + "T00:00:00Z")) : "—"),
  };
}

export function RecurringPage({ initial, backend }: { initial: PageData; backend: RecurringBackend }) {
  const c = pageCopy(initial.locale);
  const fmt = useFormats(initial.locale);

  const [rules, setRules] = useState(initial.rules);
  const [summary, setSummary] = useState(initial.summary);
  const [suggestionsCount, setSuggestionsCount] = useState(initial.suggestionsCount);
  const [matchSuggestionsCount, setMatchSuggestionsCount] = useState(initial.matchSuggestionsCount ?? 0);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [period, setPeriod] = useState<Period>("this_month");
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  const [viewStyle, setViewStyle] = useState<ViewStyle>("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [quickAdd, setQuickAdd] = useState<{ open: boolean; template: Template | null }>({ open: false, template: null });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RuleRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [matchSuggestions, setMatchSuggestions] = useState<MatchSuggestion[] | null>(null);
  const [matchReviewOpen, setMatchReviewOpen] = useState(false);
  // In-page confirmation, not window.confirm: it is asynchronous in the apps, so an `if` there always
  // takes the result as "yes" before the person has answered.
  const [confirmingDestroy, setConfirmingDestroy] = useState(false);
  useEffect(() => setConfirmingDestroy(false), [selectedId]);
  const reloadToken = useRef(0);

  const reloadRules = useCallback(async (next: Filters) => {
    const token = ++reloadToken.current;
    const result = await backend.list(next);
    if (token === reloadToken.current) { setRules(result.rules); setSuggestionsCount(result.suggestionsCount); setMatchSuggestionsCount(result.matchSuggestionsCount ?? 0); }
  }, [backend]);

  const reloadSummary = useCallback(async (p: Period, range: { from: string; to: string } | null) => {
    const s = await backend.summary(p, range?.from, range?.to);
    setSummary(s);
  }, [backend]);

  const [actionFailed, setActionFailed] = useState(false);
  const handleAction = (work: Promise<unknown>) => {
    setActionFailed(false);
    void work.catch(() => setActionFailed(true));
  };
  const [listFailed, setListFailed] = useState(false);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (filters === EMPTY_FILTERS && retry === 0 && reloadToken.current === 0) return;
    let live = true;
    void reloadRules(filters).then(() => { if (live) setListFailed(false); },
      () => { if (live) setListFailed(true); });
    return () => { live = false; };
  }, [filters, retry, reloadRules]);
  const summaryChanged = useRef(false);
  useEffect(() => {
    if (!summaryChanged.current && period === "this_month" && retry === 0) return;
    summaryChanged.current = true;
    let live = true;
    void backend.summary(period, customRange?.from, customRange?.to).then(value => {
      if (live) { setSummary(value); setSummaryFailed(false); }
    }, () => { if (live) setSummaryFailed(true); });
    return () => { live = false; };
  }, [backend, period, customRange, retry]);

  const visibleRules = useMemo(
    () => rules.filter((r) => matchesExpenseGroup(r.category, filters.expenseGroup)),
    [rules, filters.expenseGroup],
  );

  const setDirection = (direction: Direction) => setFilters((f) => ({ ...f, direction, expenseGroup: direction === "expense" ? f.expenseGroup : null }));

  const openQuickAdd = (template: Template | null = null) => { setEditing(null); setSaveError(null); setQuickAdd({ open: true, template }); };
  const closeQuickAdd = () => setQuickAdd({ open: false, template: null });

  const saveDraft = async (draft: RuleDraft) => {
    setSaving(true);
    setSaveError(null);
    try {
      // "Twice a month" isn't a single schedule the server can store (frequency+interval has no such
      // value) — it's created as two linked monthly rules, one per occurrence day.
      if (editing) await backend.update(editing.id, draft);
      else await backend.create({ ...draft, secondMonthlyDay: null });
      if (!editing && draft.secondMonthlyDay) {
        const start = new Date(draft.startOn + "T00:00:00Z");
        start.setUTCDate(draft.secondMonthlyDay);
        if (start <= new Date(draft.startOn + "T00:00:00Z")) start.setUTCMonth(start.getUTCMonth() + 1);
        await backend.create({ ...draft, name: `${draft.name} (${draft.secondMonthlyDay})`, startOn: start.toISOString().slice(0, 10), secondMonthlyDay: null });
      }
      closeQuickAdd();
      await reloadRules(filters);
      await reloadSummary(period, customRange);
    } catch {
      setSaveError(c.quickAdd.errors.amount);
    } finally {
      setSaving(false);
    }
  };

  const selected = rules.find((r) => r.id === selectedId) ?? null;

  const [history, setHistory] = useState<string[] | null>(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setHistory(null);
    setHistoryFailed(false);
    if (selected && backend.history) void backend.history(selected.id).then(dates => {
      if (live) setHistory(dates);
    }, () => { if (live) setHistoryFailed(true); });
    return () => { live = false; };
  }, [backend, selected, retry]);

  const runDetailAction = async (action: "toggle" | "skip" | "confirm" | "unlink" | "destroy") => {
    if (!selected) return;
    if (action === "toggle") await backend.toggle(selected.id);
    else if (action === "skip") await backend.skip(selected.id);
    else if (action === "confirm") await backend.confirmOccurrence(selected.id);
    else if (action === "unlink") { if (selected.lastMatchOn) await backend.unlinkMatch?.(selected.id, selected.lastMatchOn); }
    else { await backend.destroy(selected.id); setSelectedId(null); }
    await reloadRules(filters);
    await reloadSummary(period, customRange);
  };

  const openReview = async () => {
    setReviewOpen(true);
    if (!suggestions) setSuggestions(await backend.suggestions());
  };
  const confirmSuggestion = async (s: Suggestion) => { await backend.confirmSuggestion(s); setSuggestions((list) => list?.filter((x) => x.signature !== s.signature) ?? null); await reloadRules(filters); };
  const dismissSuggestion = async (s: Suggestion) => { await backend.dismissSuggestion(s); setSuggestions((list) => list?.filter((x) => x.signature !== s.signature) ?? null); };

  const openMatchReview = async () => {
    setMatchReviewOpen(true);
    if (!matchSuggestions) setMatchSuggestions((await backend.matchSuggestions?.()) ?? []);
  };
  const confirmMatchSuggestion = async (s: MatchSuggestion) => {
    await backend.confirmMatchSuggestion?.(s);
    setMatchSuggestions((await backend.matchSuggestions?.()) ?? []);
    await reloadRules(filters);
    await reloadSummary(period, customRange);
  };
  const dismissMatchSuggestion = async (s: MatchSuggestion) => {
    await backend.dismissMatchSuggestion?.(s);
    setMatchSuggestions((await backend.matchSuggestions?.()) ?? []);
  };

  const showEmptyState = rules.length === 0 && filters.direction === "all" && !filters.category && !filters.accountId;

  return (
    <div className="rb-page">
      <header className="bw-page-heading">
        <div>
          <h1>{c.title}</h1>
          <p className="bw-page-subtitle">{c.subtitle}</p>
        </div>
        <div className="bw-heading-actions">
          {initial.financingEntry && <a className="bw-button bw-button-outline" href={initial.financingEntry.url}
            data-open-financing="true" data-tool="loans">{initial.financingEntry.label}</a>}
          <button type="button" className="bw-button bw-button-dark" onClick={() => openQuickAdd(null)}>{c.add}</button>
        </div>
      </header>

      {actionFailed && <p role="alert">{c.actionFailed}</p>}
      {(listFailed || summaryFailed) && <p role="alert">{c.loadFailed} <button type="button" onClick={() => setRetry(n => n + 1)}>{c.retry}</button></p>}
      <RecurringAssistant locale={initial.locale} c={c} backend={backend} onActionCommitted={() => { handleAction(Promise.all([reloadRules(filters), reloadSummary(period, customRange)])); }} />

      {suggestionsCount > 0 && (
        <div className="bw-panel rb-context-bar">
          <span>{c.detection.reviewBar.replace("{count}", String(suggestionsCount))} — {c.detection.reviewHint}</span>
          <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => handleAction(openReview())}>{c.detection.review}</button>
        </div>
      )}

      {reviewOpen && (
        <section className="bw-panel rb-suggestions">
          {suggestions === null ? null : suggestions.length === 0 ? <p>{c.detection.noneFound}</p> : (
            <ul>
              {suggestions.map((s) => (
                <li key={s.signature} className="rb-suggestion-row">
                  <span>{s.name} — {s.frequency} — {s.estimatedAmount ?? (s.amountRange ? `${s.amountRange.min}–${s.amountRange.max}` : "?")}</span>
                  <span className="rb-suggestion-actions">
                    <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => handleAction(confirmSuggestion(s))}>{c.detection.confirm}</button>
                    <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => handleAction(dismissSuggestion(s))}>{c.detection.dismiss}</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {matchSuggestionsCount > 0 && (
        <div className="bw-panel rb-context-bar">
          <span>{c.matching.reviewBar.replace("{count}", String(matchSuggestionsCount))} — {c.matching.reviewHint}</span>
          <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => handleAction(openMatchReview())}>{c.matching.review}</button>
        </div>
      )}

      {matchReviewOpen && (
        <section className="bw-panel rb-suggestions">
          {matchSuggestions === null ? null : matchSuggestions.length === 0 ? <p>{c.matching.noneFound}</p> : (
            <ul>
              {matchSuggestions.map((s) => (
                <li key={s.signature} className="rb-suggestion-row">
                  <span>
                    {s.ruleName} — {fmt.date(s.date)} — {fmt.money(s.combinedAmount ?? s.transactionAmount, s.currency)} ({s.transactionLabel})
                    {s.partialWithIds.length > 0 && ` — ${c.matching.payments.replace("{ids}", [s.transactionId, ...s.partialWithIds].join(", "))}`}
                    {s.alternativeCount > 0 && ` — ${c.matching.alsoFound.replace("{count}", String(s.alternativeCount))}`}
                  </span>
                  <span className="rb-suggestion-actions">
                    <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => handleAction(confirmMatchSuggestion(s))}>{c.matching.confirm}</button>
                    <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => handleAction(dismissMatchSuggestion(s))}>{c.matching.dismiss}</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="rb-summary" aria-label={c.summary.income}>
        <select className="rb-period-select" value={period} onChange={(e) => setPeriod(e.target.value as Period)} aria-label={c.a11y.period}>
          {(["this_month", "next_month", "quarter", "annual", "custom"] as Period[]).map((p) => <option key={p} value={p}>{c.periods[p]}</option>)}
        </select>
        {period === "custom" && (
          <span className="rb-custom-range">
            <input type="date" value={customRange?.from ?? ""} onChange={(e) => setCustomRange((r) => ({ from: e.target.value, to: r?.to ?? e.target.value }))} />
            <input type="date" value={customRange?.to ?? ""} onChange={(e) => setCustomRange((r) => ({ from: r?.from ?? e.target.value, to: e.target.value }))} />
          </span>
        )}
        <div className="rb-summary-cards">
          {([
            ["income", summary.income], ["expenses", summary.expenses], ["transfers", summary.transfers], ["netCashFlow", summary.netCashFlow],
          ] as const).map(([key, bucket]) => (
            <div key={key} className="rb-summary-card">
              <span className="rb-summary-label">{c.summary[key]}</span>
              <strong>{bucket.total === null ? "—" : fmt.money(bucket.total, summary.currency)}</strong>
              {bucket.estimated && <span className="rb-estimated-tag">{c.summary.estimated}</span>}
            </div>
          ))}
        </div>
      </section>

      <nav className="bw-segmented rb-direction-nav" aria-label={c.nav.all}>
        {(["all", "income", "expense", "transfer"] as Direction[]).map((d) => (
          <button type="button" key={d} aria-current={filters.direction === d} className={filters.direction === d ? "is-active" : undefined} onClick={() => setDirection(d)}>
            {c.nav[d]}
          </button>
        ))}
      </nav>
      {filters.direction === "expense" && (
        <nav className="bw-segmented rb-subgroup-nav">
          {(["bills", "subscriptions", "insurance", "loans", "taxes"] as const).map((g) => (
            <button type="button" key={g} aria-current={filters.expenseGroup === g} className={filters.expenseGroup === g ? "is-active" : undefined}
              onClick={() => setFilters((f) => ({ ...f, expenseGroup: f.expenseGroup === g ? null : g }))}>
              {c.expenseGroups[g]}
            </button>
          ))}
        </nav>
      )}

      <div className="bw-filter-bar rb-filter-bar">
        <select value={filters.status ?? ""} onChange={(e) => setFilters((f) => ({ ...f, status: (e.target.value || null) as Filters["status"] }))} aria-label={c.filters.status}>
          <option value="">{c.filters.status}</option>
          <option value="active">{c.status.active}</option>
          <option value="paused">{c.status.paused}</option>
          <option value="ended">{c.status.ended}</option>
        </select>
        <select value={filters.accountId ?? ""} onChange={(e) => setFilters((f) => ({ ...f, accountId: e.target.value || null }))} aria-label={c.filters.account}>
          <option value="">{c.filters.account}</option>
          {initial.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <input placeholder={c.filters.category} value={filters.category ?? ""} onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value || null }))} />
        <details className="rb-filter-more">
          <summary>{c.filters.toggle}</summary>
          <div className="rb-filter-more-grid">
            <input placeholder={c.filters.tag} value={filters.tag ?? ""} onChange={(e) => setFilters((f) => ({ ...f, tag: e.target.value || null }))} />
            <select value={filters.currency ?? ""} onChange={(e) => setFilters((f) => ({ ...f, currency: e.target.value || null }))} aria-label={c.filters.currency}>
              <option value="">{c.filters.currency}</option>
              {[...new Set(initial.accounts.map((a) => a.currency))].map((cur) => <option key={cur} value={cur}>{cur}</option>)}
            </select>
            <select value={filters.frequency ?? ""} onChange={(e) => setFilters((f) => ({ ...f, frequency: (e.target.value || null) as Filters["frequency"] }))} aria-label={c.filters.frequency}>
              <option value="">{c.filters.frequency}</option>
              {(["daily", "weekly", "monthly", "yearly"] as Frequency[]).map((freq) => <option key={freq} value={freq}>{c.quickAdd.frequencyUnits[freq]}</option>)}
            </select>
            <select value={filters.personalOrBusiness ?? ""} onChange={(e) => setFilters((f) => ({ ...f, personalOrBusiness: (e.target.value || null) as Filters["personalOrBusiness"] }))}
              aria-label={c.filters.personalOrBusiness}>
              <option value="">{c.filters.personalOrBusiness}</option>
              <option value="personal">{c.filters.personalOrBusiness}: personal</option>
              <option value="business">{c.filters.personalOrBusiness}: business</option>
            </select>
            <label>{c.filters.dateFrom}<input type="date" value={filters.dateFrom ?? ""} onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value || null }))} /></label>
            <label>{c.filters.dateTo}<input type="date" value={filters.dateTo ?? ""} onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value || null }))} /></label>
            <label>{c.filters.amountMin}<input inputMode="decimal" placeholder={c.filters.amountMin} value={filters.amountMin ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, amountMin: e.target.value || null }))} /></label>
            <label>{c.filters.amountMax}<input inputMode="decimal" placeholder={c.filters.amountMax} value={filters.amountMax ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, amountMax: e.target.value || null }))} /></label>
            <button type="button" onClick={() => setFilters((f) => ({
              ...f, tag: null, currency: null, frequency: null, personalOrBusiness: null, dateFrom: null, dateTo: null, amountMin: null, amountMax: null,
            }))}>{c.filters.reset}</button>
          </div>
        </details>
      </div>

      <nav className="bw-segmented rb-view-nav" aria-label={c.a11y.view}>
        {(["list", "calendar", "chart"] as ViewStyle[]).map((v) => (
          <button type="button" key={v} aria-current={viewStyle === v} className={viewStyle === v ? "is-active" : undefined} onClick={() => setViewStyle(v)}>
            {c.views[v]}
          </button>
        ))}
      </nav>

      {backend.loanRepayments && (
        <LoanPaymentPanel ruleId="manual" currency={summary.currency} locale={initial.locale} money={fmt.money} backend={backend}
          info={{ status: "local", loanAccountId: "", date: null, basis: null, principal: null, interest: null, fees: null,
            escrow: null, dayCount: null, financingUrl: null }} />
      )}

      {showEmptyState ? (
        <RecurringEmptyState c={c} hasTransactionHistory={initial.hasTransactionHistory} onAddFirst={() => openQuickAdd(null)}
          onDetect={() => handleAction(openReview())} onUseTemplate={(t) => openQuickAdd(t)} />
      ) : viewStyle === "list" ? (
        <RecurringList locale={initial.locale} rows={visibleRules} c={c} fmt={fmt} selectedId={selectedId} onSelect={setSelectedId} />
      ) : viewStyle === "calendar" ? (
        <RecurringCalendar today={initial.today} rows={visibleRules} c={c} fmt={fmt} locale={initial.locale} />
      ) : (
        <RecurringCharts today={initial.today} rows={visibleRules} c={c} fmt={fmt} onSelectCategory={(cat) => setFilters((f) => ({ ...f, category: cat }))} />
      )}

      {selected && (
        <section className="bw-panel rb-detail">
          <div className="bw-panel-heading">
            <h2>{selected.name}</h2>
            <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setSelectedId(null)}>{c.detail.close}</button>
          </div>
          {selected.lastMatchOn && backend.unlinkMatch && (
            <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => handleAction(runDetailAction("unlink"))}>
              {c.matching.undo.replace("{date}", fmt.date(selected.lastMatchOn))}
            </button>
          )}
          <dl className="rb-detail-grid">
            <dt>{c.list.category}</dt><dd>{selected.category ?? "—"}</dd>
            <dt>{c.list.frequency}</dt><dd>{selected.frequency}</dd>
            <dt>{c.list.next}</dt><dd>{fmt.date(selected.nextOn)}</dd>
            <dt>{c.list.amount}</dt><dd>{selected.amount === null ? "—" : fmt.money(selected.amount, selected.currency)}</dd>
            <dt>{c.detail.accounts}</dt><dd>{initial.accounts.find((a) => a.id === selected.accountId)?.name ?? selected.accountId}{selected.toAccountId ? ` → ${initial.accounts.find((a) => a.id === selected.toAccountId)?.name ?? selected.toAccountId}` : ""}</dd>
            {selected.occurrencesLimit != null && (
              <><dt>{c.quickAdd.occurrencesLimit}</dt><dd>{selected.occurrencesPosted ?? 0} / {selected.occurrencesLimit}</dd></>
            )}
            {selected.tags.length > 0 && <><dt>{c.detail.tags}</dt><dd>{selected.tags.join(", ")}</dd></>}
            {selected.note && <><dt>{c.detail.notes}</dt><dd>{selected.note}</dd></>}
          </dl>
          {backend.history && <section><h3>{c.detail.history}</h3>
            {historyFailed ? <button type="button" onClick={() => setRetry(n => n + 1)}>{c.retry}</button> :
              history === null ? <p role="status">{c.loading}</p> : history.length ?
                <ul>{history.map(date => <li key={date}>{fmt.date(date)}</li>)}</ul> : <p>{c.noHistory}</p>}
          </section>}
          {selected.loanPayment && (
            <LoanPaymentPanel info={selected.loanPayment} ruleId={selected.id} currency={selected.currency} locale={initial.locale} money={fmt.money}
              backend={backend} onChanged={() => { handleAction(Promise.all([reloadRules(filters), reloadSummary(period, customRange)])); }} />
          )}
          <div className="rb-detail-actions">
            {initial.editUrlTemplate ? (
              <a className="bw-button bw-button-outline" href={initial.editUrlTemplate.replace("__ID__", selected.id)}>{c.detail.edit}</a>
            ) : <button type="button" className="bw-button bw-button-outline" onClick={() => {
              openQuickAdd(); setEditing(selected);
            }}>{c.detail.edit}</button>}
            <button type="button" className="bw-button bw-button-outline" onClick={() => handleAction(runDetailAction("toggle"))}>
              {selected.paused ? c.detail.resume : c.detail.pause}
            </button>
            <button type="button" className="bw-button bw-button-outline" disabled={selected.scheduleStatus !== "active"} onClick={() => handleAction(runDetailAction("skip"))}>{c.detail.skip}</button>
            <button type="button" className="bw-button bw-button-outline" disabled={selected.scheduleStatus !== "active" || !selected.nextOn || selected.nextOn > initial.today} onClick={() => handleAction(runDetailAction("confirm"))}>
              {selected.kind === "income" ? c.detail.confirmReceipt : c.detail.markPaid}
            </button>
            <button type="button" className="bw-button bw-button-danger-outline" onClick={() => setConfirmingDestroy(true)}>{c.detail.delete}</button>
          </div>
          {confirmingDestroy && (
            <div className="bw-confirm" role="alertdialog" aria-labelledby="rb-destroy-question" tabIndex={-1}
              onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setConfirmingDestroy(false); } }}>
              <p id="rb-destroy-question">{c.detail.deleteConfirm}</p>
              <button type="button" className="bw-button bw-button-danger" onClick={() => { setConfirmingDestroy(false); handleAction(runDetailAction("destroy")); }}>{c.detail.delete}</button>
              <button type="button" className="bw-link-button" autoFocus onClick={() => setConfirmingDestroy(false)}>{c.quickAdd.cancel}</button>
            </div>
          )}
        </section>
      )}

      <QuickAddRecurring open={quickAdd.open} onClose={closeQuickAdd} onSave={saveDraft} c={c}
        accounts={initial.accounts} categories={initial.categories} editing={editing} template={quickAdd.template} saving={saving} error={saveError} />
    </div>
  );
}
