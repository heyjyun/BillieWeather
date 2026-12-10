// The Budgets homepage (spec §3), shared by every surface: the Mac/Windows apps mount it through
// pages/Budgets.tsx with a local-SQLite backend, the website through web/budgets.tsx with the Rails JSON
// backend (web/budgetsBackend.ts). This file knows nothing about either store: it renders from a
// BudgetsSnapshot and writes through the injected BudgetsBackend. Surface-specific pieces (the Billie
// conversation transport, the per-budget plan panel, personal-template storage) come in as slots.
//
// Visual hierarchy (§3): 1 compact header + New budget, 2 persistent Plan with Billie, 3 My Budgets,
// 4 searchable Template Library, 5 insights/monitoring/history (only once a budget exists, §4/§14).
// There is no permanently displayed creation form (§3.1): scope, period, method, amount and alert live
// in the New budget flow (§11) and the per-budget edit flow.
import { formatMoney, decimalToCents } from "@billie/finance-core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { useI18n, type Locale } from "../i18n";
import planningCopy from "../i18n/budgetPlanning.json";
import homeCopy from "../i18n/budgetsHome.json";
import templateCopy from "../i18n/budgetTemplates.json";
import { PLANNING_METHODS, type PlanningMethod } from "../services/budgetPlanning";
import {
  BUDGET_TEMPLATES, BUDGET_VIEWS, searchTemplates, templatesByCategory, TEMPLATE_CATEGORIES,
  type BudgetTemplate, type BudgetView, type TemplateCategory,
} from "../../../../packages/finance-core/src/budget/templates";
import { fold } from "../services/searchFold";
import "./budgetsHome.css";

/** System templates are English canonical data (finance-core); clients localize by id, falling back to
 * the English name/description for personal templates and any id the copy file doesn't cover (spec §5, §20). */
function localizedTemplate(template: BudgetTemplate, locale: Locale): { name: string; description: string } {
  const entry = (templateCopy as Record<string, Record<string, { name: string; description: string }>>)[locale]?.[template.id];
  return entry ?? { name: template.name, description: template.description };
}

export type BudgetLevel = "ok" | "warning" | "over";
export type LifecycleStatus = "draft" | "scheduled" | "active" | "paused" | "completed" | "archived";

export interface BudgetSummary {
  id: string;
  /** Localized scope label: the category, the project, or "All spending". */
  label: string;
  period: string;
  category: string | null;
  projectId: string | null;
  projectName: string | null;
  amountCents: number;
  alertPercent: number;
  /** Unknown on surfaces that don't store it with the budget row (local SQLite keeps it in the plan). */
  method?: PlanningMethod | null;
  status?: LifecycleStatus | null;
  from: string;
  to: string;
  spentCents: number;
  remainingCents: number;
  ratio: number | null;
  level: BudgetLevel;
  /** Entries that could not be valued in the book currency; > 0 means the totals are known-only. */
  missing: number;
  updatedAt?: string | null;
  /** The budget's own display view (§2.6/§15); unknown on surfaces that don't store it yet. */
  view?: BudgetView | null;
}
export interface ScopeOption { value: string; label: string; group: "total" | "category" | "project" | "tag" | "account"; depth?: number }
export interface PeriodOption { value: string; label: string }
export interface HistoryItem { id: string; at: string; budgetLabel: string; label: string; reason?: string | null }
/** A §18 notification event (over_limit, approaching_limit, forecast_over, deadline_upcoming,
 * recurring_upcoming, savings_milestone, funding_shortfall, period_review). `payload` carries only the
 * fields that kind uses: `amount` (a decimal-string major-unit amount), `threshold` (a percent) or `date`
 * (an ISO date) -- the same shape Finance::BudgetNotifications#evaluate writes. */
export interface NotificationItem { id: string; at: string; budgetLabel: string; kind: string; payload: { amount?: string; threshold?: number; date?: string } }
export interface BudgetFormDraft { method: PlanningMethod; period: string; scope: string; amount: string; alert: string }
export interface PersonalTemplateItem { id: string; name: string; description?: string | null; draft: Partial<BudgetFormDraft> }
export interface BudgetsSnapshot {
  budgets: BudgetSummary[];
  scopes: ScopeOption[];
  periods: PeriodOption[];
  currency: string;
  history?: HistoryItem[];
  notifications?: NotificationItem[];
  /** Personal templates the backend stores itself (Web). Surfaces with their own panel use slots.personalTemplates. */
  templates?: PersonalTemplateItem[];
}
export interface BudgetCreateInput { scope: string; period: string; method: PlanningMethod; amountCents: number; alertPercent: number }
export interface BudgetUpdateInput { period: string; amountCents: number; alertPercent: number }
export interface BudgetsBackend {
  load(): Promise<BudgetsSnapshot>;
  create(input: BudgetCreateInput): Promise<void>;
  update(id: string, input: BudgetUpdateInput): Promise<void>;
  remove(id: string): Promise<void>;
  templates?: { rename(id: string, name: string): Promise<void>; remove(id: string): Promise<void> };
  /** Persists the budget's own display view (§2.6/§15). Omitted on surfaces without the column yet (device sync: W8). */
  setView?(id: string, view: BudgetView): Promise<void>;
  /** Dismisses a §18 notification event. Omitted on surfaces without delivery yet (W8: device sync). */
  dismissNotification?(id: string): Promise<void>;
}
/** A backend failure; `detail` is an already-localized server message (e.g. a validation error). */
export class BudgetsBackendError extends Error {
  constructor(public readonly code: string, public readonly detail?: string) { super(code); }
}
export interface BillieSlotProps {
  heading: string; placeholder: string; suggestions: readonly string[]; seed: string | null; onSeedUsed: () => void;
  /** Call after the conversation or its draft workspace changed budgets, so My Budgets reloads. */
  onBudgetsChanged: () => void;
}
export interface BudgetsSlots {
  /** Plan with Billie (§3.2): the surface's existing Ask Billie conversation, never a second assistant. */
  billie: (props: BillieSlotProps) => ReactNode;
  /** The per-budget plan panel (allocate / transfer / goal / percentage / forecast / contributed / transition). */
  plan?: (budget: BudgetSummary) => ReactNode;
  personalTemplates?: (ctx: { draft: BudgetFormDraft; creating: boolean; use: (draft: BudgetFormDraft) => void }) => ReactNode;
  headerExtras?: ReactNode;
  /** Extra fields shown in the New budget flow (e.g. the app's month start day). */
  createExtras?: ReactNode;
  /** Surface-specific error translation; return null to fall back to the generic message. */
  errorMessage?: (error: unknown) => string | null;
}

const INITIAL_TEMPLATE_COUNT = 6;
const VIEW_KEY = "billie.budgets.view";
const EMPTY_DRAFT: BudgetFormDraft = { method: "simple", period: "month", scope: "", amount: "", alert: "90" };
const ACTIVE_STATES = new Set<string | null | undefined>([undefined, null, "active"]);
// Trend needs a closed-period history series this payload doesn't carry yet (W5 remaining scope, see
// BUDGET_MASTER_TASKS.md); every other §15 view renders from data already on BudgetSummary.
const SUPPORTED_VIEWS = BUDGET_VIEWS.filter((view) => view !== "trend");
// card and progress both render as the default compact bar below; the rest get BudgetVisualization.
const VISUALIZED_VIEWS = new Set<BudgetView>(["table", "pie", "bar", "timeline", "variance"]);

const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match));
const indent = (label: string, depth = 0) => `${"   ".repeat(depth)}${label}`;

/** Formats a date-only "YYYY-MM-DD" in the viewer's calendar. `new Date("YYYY-MM-DD")` parses as UTC midnight,
 * which toLocaleDateString shows as the previous day west of UTC; parse the parts as a local date instead. */
export function formatDateOnly(value: string, locale: Locale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return new Date(value).toLocaleDateString(locale);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(locale);
}

/** Builds a notification's display text from its `kind` template and whichever of `amount`/`threshold`/
 * `date` that kind's payload carries (Finance::BudgetNotifications#evaluate writes only the fields its
 * kind uses; `amount` crosses the wire as a decimal-string major-unit amount, same as everywhere else). */
function notificationMessage(item: NotificationItem, kinds: Record<string, string>, money: (cents: number) => string, locale: Locale): string {
  const { amount, threshold, date } = item.payload;
  const vars: Record<string, string | number> = { budget: item.budgetLabel };
  if (amount !== undefined) vars.amount = money(decimalToCents(amount));
  if (threshold !== undefined) vars.threshold = threshold;
  if (date !== undefined) vars.date = formatDateOnly(date, locale);
  return fill(kinds[item.kind] ?? item.kind, vars);
}

/** "1,234.50" / "1234,5" -> cents; null for anything that isn't a positive amount with at most two decimals. */
export function amountToCents(text: string): number | null {
  const clean = text.replace(/\s/g, "");
  const normalized = /^\d+,\d{1,2}$/.test(clean) ? clean.replace(",", ".") : clean.replace(/,(?=\d{3}(\D|$))/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const cents = decimalToCents(normalized);
  return cents > 0 ? cents : null;
}

function readView(): "cards" | "list" {
  try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cards"; } catch { return "cards"; }
}

export function BudgetsHome({ backend, slots, initial, initialDraft = null, startCreating = false, initialPlanId = null, draftState }: {
  backend: BudgetsBackend;
  slots: BudgetsSlots;
  initial?: BudgetsSnapshot;
  initialDraft?: Partial<BudgetFormDraft> | null;
  startCreating?: boolean;
  initialPlanId?: string | null;
  /** Lets the app keep an unsent draft across page switches (hooks/useMode's useDraftState). */
  draftState?: [BudgetFormDraft, (next: BudgetFormDraft) => void];
}) {
  const { m, t, locale } = useI18n();
  const x = m.ledger.budgets;
  const h = homeCopy[locale];
  const p = planningCopy[locale];
  const [snapshot, setSnapshot] = useState<BudgetsSnapshot | null>(initial ?? null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const ownDraft = useState<BudgetFormDraft>({ ...EMPTY_DRAFT, ...(initialDraft ?? {}) });
  const [draft, setDraft] = draftState ?? ownDraft;
  const [creating, setCreating] = useState(startCreating || Boolean(initialDraft));
  const [fromTemplate, setFromTemplate] = useState<BudgetTemplate | null>(null);
  const [duplicatedFrom, setDuplicateFrom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [planId, setPlanId] = useState<string | null>(initialPlanId);
  const [seed, setSeed] = useState<string | null>(null);
  // Template library state.
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TemplateCategory | null>(null);
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  // My Budgets state (§13).
  const [budgetQuery, setBudgetQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [methodFilter, setMethodFilter] = useState("");
  const [periodFilter, setPeriodFilter] = useState("");
  const [sort, setSort] = useState<keyof typeof h.sorts>("recent");
  const [view, setView] = useState<"cards" | "list">(readView);
  const createRef = useRef<HTMLElement>(null);

  const reload = async () => setSnapshot(await backend.load());
  useEffect(() => {
    if (initial) return;
    let active = true;
    backend.load().then((value) => { if (active) setSnapshot(value); }).catch(() => { if (active) setStatus({ ok: false, text: h.failed }); });
    return () => { active = false; };
  }, [backend]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (creating) createRef.current?.scrollIntoView?.({ block: "nearest" }); }, [creating]);

  function describe(error: unknown) {
    return slots.errorMessage?.(error) ?? (error instanceof BudgetsBackendError && error.detail ? error.detail : h.failed);
  }

  async function act(action: () => Promise<unknown>, done?: () => void) {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      await reload();
      done?.();
      setStatus({ ok: true, text: m.ledger.common.saved });
      return true;
    } catch (error) {
      setStatus({ ok: false, text: describe(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault();
    const cents = amountToCents(draft.amount);
    if (!cents) return setStatus({ ok: false, text: m.ledger.problems.amount_required });
    const alert = Number(draft.alert) || 90;
    await act(() => backend.create({ scope: draft.scope, period: draft.period, method: draft.method, amountCents: cents, alertPercent: alert }), () => {
      setDraft({ ...draft, amount: "" });
      setCreating(false);
      setFromTemplate(null);
      setDuplicateFrom(null);
    });
  }

  function openCreate(next?: Partial<BudgetFormDraft>, template: BudgetTemplate | null = null) {
    setDraft({ ...EMPTY_DRAFT, ...draft, ...(next ?? {}) });
    setFromTemplate(template);
    setDuplicateFrom(null);
    setCreating(true);
    setEditingId(null);
  }

  function useTemplate(template: BudgetTemplate) {
    const periods = snapshot?.periods.map((option) => option.value) ?? ["month", "year"];
    openCreate({ method: template.recommendedMethod, period: periods.includes(template.recommendedPeriod) ? template.recommendedPeriod : periods[0] ?? "month", scope: "" }, template);
  }

  // Duplicate an existing budget (§5.4.4/§11): the same quick-create flow a template opens, prefilled
  // from this budget's own scope/period/method/amount/alert. The scope+period pair is unique, so the
  // person picks a new one before saving -- duplicateFrom just flags the panel's note, below.
  function duplicateBudget(budget: BudgetSummary) {
    const scope = budget.projectId ? `project:${budget.projectId}` : budget.category ? `category:${budget.category}` : "";
    openCreate({ method: budget.method ?? "simple", period: budget.period, scope, amount: (budget.amountCents / 100).toFixed(2), alert: String(budget.alertPercent) });
    setDuplicateFrom(budget.label);
  }

  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView?.({ block: "start" });
  const askBillie = (text: string | null) => { setSeed(text); scrollTo("plan-with-billie-heading"); };

  // Template library (§5): system catalog plus searchable personal templates.
  const results = useMemo(() => {
    const base = category ? templatesByCategory(category) : BUDGET_TEMPLATES;
    return query.trim() ? searchTemplates(query, base) : base.map((template) => ({ template, score: 0 }));
  }, [query, category]);
  const personal = useMemo(() => {
    const items = snapshot?.templates ?? [];
    if (category && category !== "custom") return [];
    const needle = fold(query.trim());
    return needle ? items.filter((item) => fold(`${item.name} ${item.description ?? ""}`).includes(needle)) : items;
  }, [snapshot?.templates, query, category]);
  const filtered = Boolean(query.trim() || category);
  const visibleTemplates = showAllTemplates || filtered ? results : results.slice(0, INITIAL_TEMPLATE_COUNT);

  const budgets = snapshot?.budgets ?? [];
  const hasBudgets = budgets.length > 0;
  const notifications = snapshot?.notifications ?? [];
  const billieSuggestions = hasBudgets ? x.billie.suggestionsActive : x.billie.suggestionsEmpty;
  const periodLabel = (value: string) => snapshot?.periods.find((option) => option.value === value)?.label ?? (x.templates.periods as Record<string, string>)[value] ?? value;
  const money = (cents: number) => formatMoney(cents, snapshot?.currency ?? "USD", locale);

  const shown = useMemo(() => {
    const needle = budgetQuery.trim().toLowerCase();
    const rows = budgets.filter((budget) =>
      (!needle || budget.label.toLowerCase().includes(needle)) &&
      (!statusFilter || budget.status === statusFilter) &&
      (!methodFilter || (budget.method ?? "simple") === methodFilter) &&
      (!periodFilter || budget.period === periodFilter));
    const by: Record<string, (a: BudgetSummary, b: BudgetSummary) => number> = {
      recent: (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      ending: (a, b) => a.to.localeCompare(b.to),
      name: (a, b) => a.label.localeCompare(b.label, locale),
      amount: (a, b) => b.amountCents - a.amountCents,
      remaining: (a, b) => a.remainingCents - b.remainingCents,
    };
    return [...rows].sort((a, b) => by[sort](a, b) || a.label.localeCompare(b.label, locale));
  }, [budgets, budgetQuery, statusFilter, methodFilter, periodFilter, sort, locale]);
  const statuses = [...new Set(budgets.map((budget) => budget.status).filter((value): value is LifecycleStatus => Boolean(value)))];
  const methods = [...new Set(budgets.map((budget) => budget.method ?? "simple"))];

  // Monitoring (§14/§16): only active budgets count; drafts, paused and archived never trigger alerts.
  const monitored = budgets.filter((budget) => ACTIVE_STATES.has(budget.status));
  const counts = {
    ok: monitored.filter((budget) => budget.level === "ok" && !budget.missing).length,
    warning: monitored.filter((budget) => budget.level === "warning").length,
    over: monitored.filter((budget) => budget.level === "over").length,
    insufficient: monitored.filter((budget) => budget.missing > 0 && budget.level === "ok").length,
  };
  const attention = monitored.filter((budget) => budget.level !== "ok").sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0];

  function chooseView(next: "cards" | "list") {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* the preference simply isn't remembered */ }
  }

  const statusLabel = (value: string) => { const label = (p as unknown as Record<string, unknown>)[value]; return typeof label === "string" ? label : value; };
  const methodLabel = (value: string) => (x.templates.methods as Record<string, string>)[value] ?? value;
  // Tag and account scopes (W12, §6.6/§8): a single-value §8 compound scope, offered the same way as
  // the legacy category/project scopes, since the server resolves all four from one `scope` string.
  const scopeGroupLabel = { category: m.ledger.entry.category, project: m.ledger.entry.project, tag: m.ledger.entry.tags, account: m.ledger.entry.account };
  const scopeOptions = (options: ScopeOption[]) => {
    const groups = (["category", "project", "tag", "account"] as const).map((group) => [group, options.filter((option) => option.group === group)] as const);
    return <>
      {options.filter((option) => option.group === "total").map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      {groups.map(([group, items]) => items.length > 0 && (
        <optgroup key={group} label={scopeGroupLabel[group]}>
          {items.map((option) => <option key={option.value} value={option.value}>{indent(option.label, option.depth)}</option>)}
        </optgroup>
      ))}
    </>;
  };

  return (
    <div className="bh-page">
      {/* 1. Compact header (§3.1). */}
      <header className="bw-page-heading bh-header">
        <div>
          <span className="bw-eyebrow">{x.eyebrow}</span>
          <h1 tabIndex={-1}>{x.title}</h1>
          <p className="bw-caption">{x.subtitle}</p>
        </div>
        <div className="bh-header-actions">
          {slots.headerExtras}
          <button type="button" className="bw-button bw-button-dark" aria-expanded={creating} aria-controls="budget-create" onClick={() => (creating ? setCreating(false) : openCreate())}>{creating ? x.cancel : x.newBudget}</button>
        </div>
      </header>
      <p className="bw-sr-only" role="status" aria-live="polite">{status?.text ?? ""}</p>
      {status && <p className={`bw-message ${status.ok ? "bw-message-ok" : "bw-message-error"}`} role={status.ok ? undefined : "alert"}>{status.text}</p>}

      {/* W4/§18: unread notification events (approaching/over limit, forecast, deadlines, milestones,
          funding shortfalls, period review), surfaced ahead of everything else since they're actionable. */}
      {notifications.length > 0 && (
        <section className="bw-panel bw-section-gap bh-notifications" aria-labelledby="budget-notifications-heading">
          <h2 id="budget-notifications-heading">{h.notifications.heading}</h2>
          <ul className="bh-notification-list">
            {notifications.map((item) => (
              <li key={item.id} className="bh-notification">
                <span>{notificationMessage(item, h.notifications.kinds, money, locale)}</span>
                {backend.dismissNotification && (
                  <button type="button" className="bw-link-button" disabled={busy} onClick={() => act(() => backend.dismissNotification!(item.id))}>{h.notifications.dismiss}</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 2. Persistent Plan with Billie (§3.2), whatever the budget state. */}
      {slots.billie({ heading: x.billie.heading, placeholder: x.billie.placeholder, suggestions: billieSuggestions, seed, onSeedUsed: () => setSeed(null), onBudgetsChanged: () => { void reload().catch(() => undefined); } })}

      {/* New budget flow (§11): opened on demand, never permanently displayed. */}
      {creating && (
        <section id="budget-create" ref={createRef} className="bw-panel bw-section-gap bh-create" aria-labelledby="budget-create-heading">
          <h2 id="budget-create-heading">{x.newBudget}</h2>
          {fromTemplate && <p className="bw-caption">{fill(h.fromTemplate, { name: localizedTemplate(fromTemplate, locale).name })}
            {!(snapshot?.periods ?? []).some((option) => option.value === fromTemplate.recommendedPeriod) && <> · {fill(h.periodHint, { period: periodLabel(fromTemplate.recommendedPeriod) })}</>}
          </p>}
          {duplicatedFrom && <p className="bw-caption">{fill(h.duplicatedFrom, { name: duplicatedFrom })}</p>}
          {slots.createExtras}
          <form id="budget-create-form" className="bw-form-grid" aria-label={x.addBudget} onSubmit={submitCreate}>
            <label className="bw-field"><span>{x.scope}</span>
              <select value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })}>{scopeOptions(snapshot?.scopes ?? [])}</select>
            </label>
            <label className="bw-field"><span>{x.period}</span>
              <select value={draft.period} onChange={(e) => setDraft({ ...draft, period: e.target.value })}>
                {(snapshot?.periods ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="bw-field"><span>{p.method}</span>
              <select value={draft.method} onChange={(e) => setDraft({ ...draft, method: e.target.value as PlanningMethod })}>
                {PLANNING_METHODS.map((key) => <option key={key} value={key}>{methodLabel(key)}</option>)}
              </select>
            </label>
            <label className="bw-field"><span>{m.ledger.entry.amount}</span><input inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} required /></label>
            <label className="bw-field"><span>{x.alert}</span><input type="number" min={1} max={100} value={draft.alert} onChange={(e) => setDraft({ ...draft, alert: e.target.value })} /></label>
            <button type="submit" className="bw-button" disabled={busy}>{x.addBudget}</button>
          </form>
        </section>
      )}

      {/* First-time experience (§4): planning-oriented, no zero-valued analytics. */}
      {snapshot && !hasBudgets && !creating && (
        <section className="bw-panel bw-section-gap bh-empty" aria-labelledby="budgets-empty-heading">
          <h2 id="budgets-empty-heading">{x.empty.title}</h2>
          <p className="bw-caption">{x.empty.body}</p>
          <div className="bw-actions">
            <button type="button" className="bw-button bw-button-dark" onClick={() => askBillie(null)}>{x.empty.withBillie}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => scrollTo("budget-templates-heading")}>{x.empty.exploreTemplates}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => openCreate()}>{x.empty.manually}</button>
          </div>
        </section>
      )}

      {/* 3. My Budgets (§13). */}
      {hasBudgets && (
        <section className="bw-panel bw-section-gap bh-mine" aria-labelledby="my-budgets-heading">
          <div className="bh-section-head">
            <h2 id="my-budgets-heading">{x.myBudgets}</h2>
            <div className="bh-controls" role="group" aria-label={x.myBudgets}>
              <label className="bh-control"><span className="bw-sr-only">{h.searchBudgets}</span><input type="search" placeholder={h.searchBudgets} value={budgetQuery} onChange={(e) => setBudgetQuery(e.target.value)} /></label>
              {statuses.length > 1 && <label className="bh-control"><span className="bw-sr-only">{h.filterStatus}</span>
                <select aria-label={h.filterStatus} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="">{h.filterStatus}: {h.any}</option>{statuses.map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}</select></label>}
              {methods.length > 1 && <label className="bh-control"><span className="bw-sr-only">{h.filterMethod}</span>
                <select aria-label={h.filterMethod} value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)}><option value="">{h.filterMethod}: {h.any}</option>{methods.map((value) => <option key={value} value={value}>{methodLabel(value)}</option>)}</select></label>}
              {new Set(budgets.map((budget) => budget.period)).size > 1 && <label className="bh-control"><span className="bw-sr-only">{h.filterPeriod}</span>
                <select aria-label={h.filterPeriod} value={periodFilter} onChange={(e) => setPeriodFilter(e.target.value)}><option value="">{h.filterPeriod}: {h.any}</option>{(snapshot?.periods ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>}
              <label className="bh-control"><span className="bw-sr-only">{h.sort}</span>
                <select aria-label={h.sort} value={sort} onChange={(e) => setSort(e.target.value as keyof typeof h.sorts)}>{(Object.keys(h.sorts) as (keyof typeof h.sorts)[]).map((key) => <option key={key} value={key}>{h.sorts[key]}</option>)}</select></label>
              <div className="bh-toggle" role="group" aria-label={h.view}>
                {(["cards", "list"] as const).map((key) => <button key={key} type="button" className="bw-button bw-button-small bw-button-outline" aria-pressed={view === key} onClick={() => chooseView(key)}>{h.views[key]}</button>)}
              </div>
            </div>
          </div>
          {shown.length === 0 ? <p className="bw-caption">{h.noBudgetMatch}</p> : (
            <ul className={view === "cards" ? "bh-budget-grid" : "bh-budget-list"}>
              {shown.map((budget) => {
                const percent = budget.ratio === null ? 100 : Math.round(budget.ratio * 100);
                const spent = t("ledger.budgets.spent", { spent: money(budget.spentCents), limit: money(budget.amountCents) });
                // Drafts (§12) are not monitored: no progress, no alert colour, a way back to the draft workspace.
                if (budget.status === "draft") return (
                  <li key={budget.id} className="bh-budget bh-draft" data-budget-id={budget.id}>
                    <div className="bh-budget-main">
                      <strong>{budget.label} <span className="bh-badge">{statusLabel("draft")}</span></strong>
                      <small className="bw-caption">{periodLabel(budget.period)}{budget.method && budget.method !== "simple" && <> · {methodLabel(budget.method)}</>}</small>
                      <small>{fill(h.draftPlanned, { amount: money(budget.amountCents) })}</small>
                    </div>
                    <div className="bh-budget-actions">
                      <button type="button" className="bw-link-button" onClick={() => scrollTo("plan-with-billie-heading")}>{h.resumeDraft}</button>
                      {slots.plan && <button type="button" className="bw-link-button" aria-expanded={planId === budget.id} onClick={() => setPlanId(planId === budget.id ? null : budget.id)}>{p.plan}</button>}
                      <button type="button" className="bw-link-button" onClick={() => duplicateBudget(budget)}>{h.duplicate}</button>
                      <button type="button" className="bw-link-button bw-danger" onClick={() => { setConfirmingId(budget.id); setEditingId(null); }}>{h.delete}</button>
                    </div>
                    {confirmingId === budget.id && (
                      <div className="bh-confirm" role="alertdialog" aria-labelledby={`budget-delete-${budget.id}`}>
                        <p id={`budget-delete-${budget.id}`}>{h.deleteConfirm}</p>
                        <button type="button" className="bw-button bw-button-small bw-button-danger-outline" disabled={busy} onClick={() => act(() => backend.remove(budget.id), () => setConfirmingId(null))}>{h.confirmDelete}</button>
                        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirmingId(null)}>{h.keep}</button>
                      </div>
                    )}
                    {slots.plan && planId === budget.id && <div className="bh-plan">{slots.plan(budget)}</div>}
                  </li>
                );
                return (
                  <li key={budget.id} className={`bh-budget bh-level-${budget.level}`} data-budget-id={budget.id}>
                    <div className="bh-budget-main">
                      <strong>{budget.label}</strong>
                      <small className="bw-caption">
                        {periodLabel(budget.period)} · {t("ledger.budgets.periodRange", { from: budget.from, to: budget.to })}
                        {budget.method && budget.method !== "simple" && <> · {methodLabel(budget.method)}</>}
                        {budget.status && budget.status !== "active" && <> · {statusLabel(budget.status)}</>}
                      </small>
                      {VISUALIZED_VIEWS.has(budget.view ?? "card") ? (
                        <BudgetVisualization budget={budget} view={budget.view as BudgetView} percent={percent} money={money} />
                      ) : (
                        <div className="bw-usage-bar bh-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)} aria-label={spent}>
                          <span className={budget.level === "over" ? "bw-usage-5" : budget.level === "warning" ? "bw-usage-3" : "bw-usage-1"} style={{ width: `${Math.min(100, percent)}%` }} />
                        </div>
                      )}
                      {budget.missing > 0 && <small role="status">{h.insufficient}</small>}
                      <small className={budget.level === "ok" ? "" : "bw-negative"}>
                        {spent} · {budget.remainingCents >= 0 ? t("ledger.budgets.left", { amount: money(budget.remainingCents) }) : t("ledger.budgets.over", { amount: money(-budget.remainingCents) })}
                      </small>
                    </div>
                    <div className="bh-budget-actions">
                      {slots.plan && <button type="button" className="bw-link-button" aria-expanded={planId === budget.id} onClick={() => setPlanId(planId === budget.id ? null : budget.id)}>{p.plan}</button>}
                      <button type="button" className="bw-link-button" aria-expanded={editingId === budget.id} onClick={() => { setEditingId(editingId === budget.id ? null : budget.id); setConfirmingId(null); }}>{h.edit}</button>
                      <button type="button" className="bw-link-button" onClick={() => duplicateBudget(budget)}>{h.duplicate}</button>
                      <button type="button" className="bw-link-button bw-danger" onClick={() => { setConfirmingId(budget.id); setEditingId(null); }}>{h.delete}</button>
                      {backend.setView && <label className="bh-view-as"><span className="bw-sr-only">{h.viewAs}</span>
                        <select aria-label={h.viewAs} value={budget.view ?? "card"} disabled={busy}
                          onChange={(e) => act(() => backend.setView!(budget.id, e.target.value as BudgetView))}>
                          {SUPPORTED_VIEWS.map((key) => <option key={key} value={key}>{h.viewModes[key as keyof typeof h.viewModes] ?? key}</option>)}
                        </select>
                      </label>}
                    </div>
                    {confirmingId === budget.id && (
                      <div className="bh-confirm" role="alertdialog" aria-labelledby={`budget-delete-${budget.id}`}>
                        <p id={`budget-delete-${budget.id}`}>{h.deleteConfirm}</p>
                        <button type="button" className="bw-button bw-button-small bw-button-danger-outline" disabled={busy} onClick={() => act(() => backend.remove(budget.id), () => setConfirmingId(null))}>{h.confirmDelete}</button>
                        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirmingId(null)}>{h.keep}</button>
                      </div>
                    )}
                    {editingId === budget.id && <BudgetEditForm budget={budget} periods={snapshot?.periods ?? []} busy={busy}
                      onCancel={() => setEditingId(null)}
                      onSave={(input) => act(() => backend.update(budget.id, input), () => setEditingId(null))}
                      onInvalid={() => setStatus({ ok: false, text: m.ledger.problems.amount_required })} />}
                    {slots.plan && planId === budget.id && <div className="bh-plan">{slots.plan(budget)}</div>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* 4. Searchable Template Library (§5). */}
      <section className="bw-panel bw-section-gap bh-templates" aria-labelledby="budget-templates-heading">
        <h2 id="budget-templates-heading">{x.templates.heading}</h2>
        <label className="bw-field">
          <span className="bw-sr-only">{x.templates.search}</span>
          <input type="search" value={query} placeholder={x.templates.search} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="bh-chips" role="group" aria-label={x.templates.heading}>
          <button type="button" className={category === null ? "bw-button bw-button-dark" : "bw-button bw-button-outline"} aria-pressed={category === null} onClick={() => setCategory(null)}>{x.templates.all}</button>
          {TEMPLATE_CATEGORIES.map((key) => (
            <button key={key} type="button" className={category === key ? "bw-button bw-button-dark" : "bw-button bw-button-outline"} aria-pressed={category === key} onClick={() => setCategory(key)}>{x.templates.categories[key]}</button>
          ))}
        </div>
        {visibleTemplates.length === 0 && personal.length === 0 ? (
          <div>
            <p>{x.templates.noMatch}</p>
            <button type="button" className="bw-button bw-button-outline" onClick={() => askBillie(query.trim() ? fill(h.customPrompt, { query: query.trim() }) : null)}>{x.templates.createCustom}</button>
          </div>
        ) : (
          <ul className="bh-template-grid">
            {personal.map((item) => <PersonalTemplateCard key={`p-${item.id}`} item={item} busy={busy} backend={backend}
              onUse={() => openCreate({ ...item.draft })} act={act} />)}
            {visibleTemplates.map(({ template }) => {
              const copy = localizedTemplate(template, locale);
              return (
                <li key={template.id} className="bw-library-card bh-template">
                  <span className="bh-template-icon" aria-hidden="true" data-icon={template.icon}>{copy.name.slice(0, 1)}</span>
                  <strong>{copy.name}</strong>
                  <p className="bw-caption">{copy.description}</p>
                  <small className="bw-caption">{x.templates.categories[template.category]} · {t("ledger.budgets.templates.hint", { method: methodLabel(template.recommendedMethod), period: (x.templates.periods as Record<string, string>)[template.recommendedPeriod] ?? template.recommendedPeriod })}</small>
                  <button type="button" className="bw-button bw-button-outline" onClick={() => useTemplate(template)}>{x.templates.use}</button>
                </li>
              );
            })}
          </ul>
        )}
        {!filtered && results.length > INITIAL_TEMPLATE_COUNT && (
          <button type="button" className="bw-link-button" onClick={() => setShowAllTemplates((was) => !was)}>{showAllTemplates ? x.templates.showLess : x.templates.viewAll}</button>
        )}
      </section>

      {slots.personalTemplates?.({ draft, creating, use: (next) => openCreate(next) })}

      {/* 5. Insights, monitoring and history (§3 item 5, §14) — only once a budget exists. */}
      {hasBudgets && (
        <section className="bw-panel bw-section-gap bh-insights" aria-labelledby="budget-insights-heading">
          <h2 id="budget-insights-heading">{h.insightsHeading}</h2>
          <ul className="bh-stats">
            <li className="bh-stat bh-level-ok"><strong>{counts.ok}</strong><span>{h.onTrack}</span></li>
            <li className="bh-stat bh-level-warning"><strong>{counts.warning}</strong><span>{h.approaching}</span></li>
            <li className="bh-stat bh-level-over"><strong>{counts.over}</strong><span>{h.over}</span></li>
            {counts.insufficient > 0 && <li className="bh-stat"><strong>{counts.insufficient}</strong><span>{h.insufficient}</span></li>}
          </ul>
          {attention && <p>{fill(h.attention, { name: attention.label, percent: attention.ratio === null ? "—" : Math.round(attention.ratio * 100) })}</p>}
          {monitored.length < budgets.length && <p className="bw-caption">{h.monitoringNote}</p>}
          {snapshot?.history && <>
            <h3>{h.history}</h3>
            {snapshot.history.length === 0 ? <p className="bw-caption">{h.noHistory}</p> : (
              <ol className="bh-history">{snapshot.history.map((item) => (
                <li key={item.id}><time dateTime={item.at}>{new Date(item.at).toLocaleDateString(locale)}</time> · {item.budgetLabel} · {item.label}{item.reason ? <> · {item.reason}</> : null}</li>
              ))}</ol>
            )}
          </>}
        </section>
      )}
    </div>
  );
}

function BudgetEditForm({ budget, periods, busy, onSave, onCancel, onInvalid }: {
  budget: BudgetSummary; periods: PeriodOption[]; busy: boolean;
  onSave: (input: BudgetUpdateInput) => void; onCancel: () => void; onInvalid: () => void;
}) {
  const { m, locale } = useI18n();
  const x = m.ledger.budgets;
  const h = homeCopy[locale];
  const [period, setPeriod] = useState(budget.period);
  const [amount, setAmount] = useState((budget.amountCents / 100).toFixed(2));
  const [alert, setAlert] = useState(String(budget.alertPercent));
  function submit(event: FormEvent) {
    event.preventDefault();
    const cents = amountToCents(amount);
    if (!cents) return onInvalid();
    onSave({ period, amountCents: cents, alertPercent: Number(alert) || budget.alertPercent });
  }
  return (
    <form className="bw-form-grid bh-edit" aria-label={`${h.edit}: ${budget.label}`} onSubmit={submit}>
      <p className="bw-caption bh-edit-note">{x.scope}: {budget.label}{budget.method ? <> · {(x.templates.methods as Record<string, string>)[budget.method] ?? budget.method}</> : null} — {h.scopeLocked}</p>
      <label className="bw-field"><span>{x.period}</span>
        <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periods.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      </label>
      <label className="bw-field"><span>{m.ledger.entry.amount}</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
      <label className="bw-field"><span>{x.alert}</span><input type="number" min={1} max={100} value={alert} onChange={(e) => setAlert(e.target.value)} /></label>
      <button type="submit" className="bw-button bw-button-small" disabled={busy}>{h.save}</button>
      <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onCancel}>{x.cancel}</button>
    </form>
  );
}

// The non-default §15 views for a single budget: table, pie, bar, timeline, variance. Each renders from
// figures already on BudgetSummary -- nothing here mutates the budget (§15 "switching views must not
// modify budget data").
function BudgetVisualization({ budget, view, percent, money }: { budget: BudgetSummary; view: BudgetView; percent: number; money: (cents: number) => string }) {
  const { locale } = useI18n();
  const h = homeCopy[locale];
  const p = planningCopy[locale];
  const clamped = Math.min(100, Math.max(0, percent));
  const levelClass = budget.level === "over" ? "bw-usage-5" : budget.level === "warning" ? "bw-usage-3" : "bw-usage-1";
  switch (view) {
    case "table":
      return (
        <table className="bh-view-table">
          <tbody>
            <tr><th scope="row">{p.planned}</th><td>{money(budget.amountCents)}</td></tr>
            <tr><th scope="row">{p.actual}</th><td>{money(budget.spentCents)}</td></tr>
            <tr><th scope="row">{p.remaining}</th><td>{money(budget.remainingCents)}</td></tr>
            <tr><th scope="row">{h.viewModes.progress}</th><td>{clamped}%</td></tr>
          </tbody>
        </table>
      );
    case "bar":
      return (
        <div className="bh-view-bar" role="img" aria-label={`${p.planned} ${money(budget.amountCents)}, ${p.actual} ${money(budget.spentCents)}`}>
          <div className="bh-view-bar-row"><span className="bh-view-bar-label">{p.planned}</span><span className="bh-bar-track"><span className="bh-bar-fill bw-usage-0" style={{ width: "100%" }} /></span><span>{money(budget.amountCents)}</span></div>
          <div className="bh-view-bar-row"><span className="bh-view-bar-label">{p.actual}</span><span className="bh-bar-track"><span className={`bh-bar-fill ${levelClass}`} style={{ width: `${clamped}%` }} /></span><span>{money(budget.spentCents)}</span></div>
        </div>
      );
    case "pie": {
      const slice = Math.min(100, percent);
      const color = budget.level === "over" ? "var(--bw-color-viz-2)" : budget.level === "warning" ? "var(--bw-color-viz-6)" : "var(--bw-color-viz-0)";
      return (
        <div className="bh-view-pie">
          <span className="bh-pie" style={{ "--bh-pie-slice": `${slice}%`, "--bh-pie-color": color } as CSSProperties}
            role="img" aria-label={`${p.spent} ${money(budget.spentCents)}, ${p.remaining} ${money(budget.remainingCents)}`} />
          <ul className="bh-pie-legend"><li>{p.spent}: {money(budget.spentCents)}</li><li>{p.remaining}: {money(budget.remainingCents)}</li></ul>
        </div>
      );
    }
    case "timeline": {
      const from = Date.parse(budget.from);
      const to = Date.parse(budget.to);
      const total = Math.max(1, to - from);
      const elapsed = Math.min(total, Math.max(0, Date.now() - from));
      const dayPct = (elapsed / total) * 100;
      const totalDays = Math.round(total / 86_400_000) + 1;
      const elapsedDays = Math.min(totalDays, Math.floor(elapsed / 86_400_000) + 1);
      return (
        <div className="bh-view-timeline">
          <div className="bh-timeline-track" role="img" aria-label={fill(h.periodElapsed, { day: elapsedDays, total: totalDays })}>
            <span className="bh-timeline-elapsed" style={{ width: `${dayPct}%` }} />
          </div>
          <small className="bw-caption">{fill(h.periodElapsed, { day: elapsedDays, total: totalDays })}</small>
        </div>
      );
    }
    case "variance": {
      const deltaCents = budget.spentCents - budget.amountCents;
      const pct = budget.amountCents > 0 ? Math.round((Math.abs(deltaCents) / budget.amountCents) * 100) : 0;
      const sign = deltaCents > 0 ? "+" : deltaCents < 0 ? "−" : "";
      return (
        <div className="bh-view-variance">
          <span>{p.planned}: {money(budget.amountCents)}</span>
          <span>{p.actual}: {money(budget.spentCents)}</span>
          <strong className={deltaCents > 0 ? "bw-negative" : ""}>{fill(h.varianceLine, { sign, amount: money(Math.abs(deltaCents)), percent: pct })}</strong>
        </div>
      );
    }
    default:
      return null;
  }
}

function PersonalTemplateCard({ item, busy, backend, onUse, act }: {
  item: PersonalTemplateItem; busy: boolean; backend: BudgetsBackend; onUse: () => void;
  act: (action: () => Promise<unknown>, done?: () => void) => Promise<boolean>;
}) {
  const { m, locale } = useI18n();
  const h = homeCopy[locale];
  const p = planningCopy[locale];
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(item.name);
  const templates = backend.templates;
  return (
    <li className="bw-library-card bh-template bh-template-personal">
      <span className="bh-template-icon" aria-hidden="true">★</span>
      <strong>{item.name}</strong>
      {item.description && <p className="bw-caption">{item.description}</p>}
      <small className="bw-caption">{h.myTemplate}</small>
      <button type="button" className="bw-button bw-button-outline" onClick={onUse}>{m.ledger.budgets.templates.use}</button>
      {templates && <div className="bh-template-actions">
        <button type="button" className="bw-link-button" aria-expanded={renaming} onClick={() => setRenaming(!renaming)}>{h.rename}</button>
        <button type="button" className="bw-link-button bw-danger" onClick={() => setConfirming(true)}>{h.delete}</button>
      </div>}
      {templates && renaming && <form className="bw-form-grid" onSubmit={(event) => { event.preventDefault(); void act(() => templates.rename(item.id, name.trim()), () => setRenaming(false)); }}>
        <label className="bw-field"><span>{p.template_name}</span><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button type="submit" className="bw-button bw-button-small" disabled={busy}>{h.save}</button>
      </form>}
      {templates && confirming && <div className="bh-confirm" role="alertdialog" aria-label={h.delete}>
        <button type="button" className="bw-button bw-button-small bw-button-danger-outline" disabled={busy} onClick={() => act(() => templates.remove(item.id), () => setConfirming(false))}>{h.delete}</button>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirming(false)}>{h.keep}</button>
      </div>}
    </li>
  );
}
