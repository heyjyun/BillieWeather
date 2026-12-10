import { AsyncButton, InlineFeedback, StatusIndicator, useInteractionCopy } from "./components/Interaction";
import type { QuickEntry } from "./services/quickEntry";
import { icons } from "@billie/design-tokens";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { emailOwnerKey, ownerKeyFor } from "./services/databases";
import { AccountProvider, useAccount } from "./hooks/useAccount";
import { useReceivablesAnalysis } from "./components/receivables/availability";
import receivablesMessages from "./i18n/receivables.json";
import { FinanceProvider, useFinance } from "./hooks/useFinance";
import { I18nProvider, useI18n } from "./i18n";
import { Dashboard } from "./pages/Dashboard";
import { SignedOut } from "./pages/SignedOut";
import { AccountMenu } from "./components/AccountMenu";
import { ModeProvider, useMode, type Mode } from "./hooks/useMode";
import { SyncStatus } from "./components/SyncStatus";
import { SyncNotices } from "./components/SyncNotices";
import { ConnectionStatus } from "./components/ConnectionStatus";
import { NextStep } from "./components/NextStep";
import { HistoryControls } from "./components/HistoryControls";
import { CommandCenter } from "./components/CommandCenter";
import type { TransactionFilter } from "./commands/handlers";
import type { TransactionKind } from "@billie/shared-types";
import {
  clampSidebarWidth, saveSidebarMode, savedSidebarLastVisibleMode, saveSidebarWidth, useSidebarLayout, useSidebarMode, useSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX,
} from "./services/theme";
import { subscribeDeepLinks, type DeepLinkRoute } from "./services/deepLink";
import { markWelcomeDone, shouldShowWelcome } from "./services/onboarding";
import { Welcome } from "./pages/Welcome";
import { BrandMark } from "./components/BrandMark";
import { ModuleUnavailable } from "./components/ModuleUnavailable";
import { ModuleIcon } from "./components/ModuleIcon";
import { ModulesProvider, useModules } from "./hooks/useModules";
import { AskBillieFloating } from "./components/AskBilliePanel";
import { DEVELOPER_AI } from "./services/ai/contract";
import { useDeveloperAiSwitch } from "./components/ai/devSwitch";
import { moduleById, settingsCategory, type ModuleDefinition, type ModuleId } from "@billie/shared-types";

// Load secondary workspaces when opened, so startup does not parse the import/report/editor UI.
const Categories = lazy(() => import("./pages/Categories").then((module) => ({ default: module.Categories })));
const Data = lazy(() => import("./pages/Data").then((module) => ({ default: module.Data })));
const Import = lazy(() => import("./pages/Import").then((module) => ({ default: module.Import })));
const Reports = lazy(() => import("./pages/Reports").then((module) => ({ default: module.Reports })));
const Settings = lazy(() => import("./pages/Settings").then((module) => ({ default: module.Settings })));
const Transactions = lazy(() => import("./pages/Transactions").then((module) => ({ default: module.Transactions })));
const Accounts = lazy(() => import("./pages/Accounts").then((module) => ({ default: module.Accounts })));
const Recurring = lazy(() => import("./pages/Recurring").then((module) => ({ default: module.Recurring })));
const Budgets = lazy(() => import("./pages/Budgets").then((module) => ({ default: module.Budgets })));
const Lists = lazy(() => import("./pages/Lists").then((module) => ({ default: module.Lists })));
const Manual = lazy(() => import("./pages/Manual").then((module) => ({ default: module.Manual })));
const Receipt = lazy(() => import("./pages/Receipt").then((module) => ({ default: module.Receipt })));
const FeatureLibrary = lazy(() => import("./pages/FeatureLibrary").then((module) => ({ default: module.FeatureLibrary })));
const AddSync = lazy(() => import("./pages/AddSync").then((module) => ({ default: module.AddSync })));
const FinancialDataHub = lazy(() => import("./pages/FinancialDataHub").then((module) => ({ default: module.FinancialDataHub })));
const Assistant = lazy(() => import("./pages/Assistant").then((module) => ({ default: module.Assistant })));
// AI Insight 2.0 Financial Intelligence Center (For You / History / Learning). Not yet reachable from
// the sidebar or Dashboard's "insight" action — those touch packages/shared-types/schema/module-catalog.json
// (claimed by another session at the time this landed) and pages/Dashboard.tsx respectively; this page is
// ready for either to point at it once free.
const Insights = lazy(() => import("./pages/Insights").then((module) => ({ default: module.Insights })));
// Receivables Risk (read-only, docs/architecture/receivables-risk.md): a tab of Reports, shown only when the server has the feature on.
const Receivables = lazy(() => import("./pages/Receivables").then((module) => ({ default: module.Receivables })));
// Tax Department (docs/architecture/tax-department.md): native pages on the tax-snapshot/1 API, cached per account for offline use.
const TaxOverview = lazy(() => import("./pages/tax/TaxOverview").then((module) => ({ default: module.TaxOverview })));
const TaxProfile = lazy(() => import("./pages/tax/TaxProfile").then((module) => ({ default: module.TaxProfile })));
const TaxPlanning = lazy(() => import("./pages/tax/TaxPlanning").then((module) => ({ default: module.TaxPlanning })));
const TaxPreparation = lazy(() => import("./pages/tax/TaxPreparation").then((module) => ({ default: module.TaxPreparation })));
const TaxComingSoon = lazy(() => import("./pages/tax/TaxComingSoon").then((module) => ({ default: module.TaxComingSoon })));
// AI Connections exists only in BillieWeather Mac Dev App (docs/architecture/ai-architecture-v2.md §2). DEVELOPER_AI is
// replaced at build time, so public builds have neither the page nor its sidebar entry, not even as a chunk.
const AiConnections = DEVELOPER_AI ? lazy(() => import("./pages/AiConnections").then((module) => ({ default: module.AiConnections }))) : null;
const DevAiNavItem = DEVELOPER_AI ? lazy(() => import("./components/ai/DevNavItem")) : null;

import { LocalCryptoPortfolio } from "./components/LocalCryptoPortfolio";
import { LocalAssetsAndLoans } from "./components/LocalAssetsAndLoans";
import { SharedClassificationReconnect } from "./settings/SharedAccountClassification";
import { WebsiteBookEditor } from "./components/WebsiteBookEditor";

export type Page = "dashboard" | "manual" | "transactions" | "accounts" | "fixedAssets" | "categories" | "recurring" | "budgets" | "lists" | "import" | "receipt" | "dataHub" | "reports" | "data" | "settings" | "features" | "addSync" | "assistant" | "ai-connections" | "receivables" | "insights"
  | "taxOverview" | "taxProfile" | "taxPlanning" | "taxPreparation" | "taxAdvisor" | "taxFiling";

/**
 * Which Feature Library module each page belongs to (packages/shared-types/schema/module-catalog.json).
 * A page opens when one of its modules is usable in the app (available), whatever the sidebar shows; the
 * sidebar is navigation only. Settings and the Feature Library itself are system pages and always open.
 * AI Connections (Mac Dev App only) is not a module: its page checks the device-local switch itself.
 */
export const PAGE_MODULES: Record<Page, readonly ModuleId[]> = {
  dashboard: ["overview"], transactions: ["transactions"], manual: ["transactions"], import: ["financial_data_hub"], receipt: ["financial_data_hub"], dataHub: ["financial_data_hub"], addSync: ["transactions"],
  assistant: ["ai_assistant"], insights: ["ai_assistant"], accounts: ["accounts"], fixedAssets: ["fixed_assets"], categories: ["categories"], lists: ["categories"], recurring: ["recurring"], budgets: ["budgets"], reports: ["reports"],
  data: ["data_management"], settings: [], features: [], "ai-connections": [], receivables: ["reports"],
  taxOverview: ["tax_overview"], taxProfile: ["tax_profile"], taxPlanning: ["tax_planning"], taxPreparation: ["tax_preparation"], taxAdvisor: ["tax_advisor"], taxFiling: ["tax_filing"],
};

/** Transactions › Overview / All Transactions / Add & Sync, and the pages under each. */
const TRANSACTION_SECTIONS: Array<{ key: "overview" | "allTransactions" | "addSync"; page: Page; pages: Page[] }> = [
  { key: "overview", page: "dashboard", pages: ["dashboard"] },
  { key: "allTransactions", page: "transactions", pages: ["transactions"] },
  { key: "addSync", page: "addSync", pages: ["addSync", "import", "receipt", "manual"] },
];
const ADD_SYNC_TABS: Array<{ key: "import" | "receipt" | "manual"; page: Page }> = [{ key: "import", page: "import" }, { key: "receipt", page: "receipt" }, { key: "manual", page: "manual" }];

/** What to open on the Transactions page: a new entry of a kind, or the trash / review list. */
export interface TransactionIntent { entryKind?: TransactionKind; entryDraft?: QuickEntry; view?: "trash" | "review" | "organize" }

interface PageLocation { page: Page; part: string | null }

function Icon({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

// Sidebar panel glyphs for the Hide/Show buttons (Settings › Appearance › Sidebar Appearance, §3): a panel
// outline with an arrow pointing the direction the sidebar will move. Local to this file, not a shared token,
// since both are only ever used next to each other in the nav header and the main topline.
const SIDEBAR_HIDE_ICON = "M3 4h18v16H3z M9 4v16 M14 9l-3 3 3 3";
const SIDEBAR_SHOW_ICON = "M3 4h18v16H3z M9 4v16 M11 9l3 3-3 3";

/** Shared pointer/keyboard drag logic for the sidebar resize handle (App.tsx §1-2, docs/architecture/sidebar-navigation.md). */
function useSidebarResize(width: number) {
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const live = useRef<number | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, width };
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const maxAllowed = Math.min(SIDEBAR_WIDTH_MAX, typeof window === "undefined" ? SIDEBAR_WIDTH_MAX : window.innerWidth - 280);
    const next = Math.min(maxAllowed, Math.max(SIDEBAR_WIDTH_MIN, drag.current.width + (event.clientX - drag.current.x)));
    live.current = next;
    setLiveWidth(next);
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    if (live.current != null) saveSidebarWidth(live.current);
    live.current = null;
    setLiveWidth(null);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 24 : 8;
    if (event.key === "ArrowLeft") { event.preventDefault(); saveSidebarWidth(clampSidebarWidth(width - step)); }
    else if (event.key === "ArrowRight") { event.preventDefault(); saveSidebarWidth(clampSidebarWidth(width + step)); }
    else if (event.key === "Home") { event.preventDefault(); saveSidebarWidth(SIDEBAR_WIDTH_MIN); }
    else if (event.key === "End") { event.preventDefault(); saveSidebarWidth(SIDEBAR_WIDTH_MAX); }
  };
  return { displayWidth: liveWidth ?? width, dragging: liveWidth != null, onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onKeyDown, onDoubleClick: () => saveSidebarWidth(SIDEBAR_WIDTH_DEFAULT) };
}

/** The accounting mode switch. Switching keeps every record and any unfinished form input. */
function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  const { m } = useI18n();
  const x = m.ledger.mode;
  return (
    <div className="bw-mode-switch" role="group" aria-label={x.label}>
      <button type="button" className={mode === "default" ? "bw-mode-option is-active" : "bw-mode-option"} aria-pressed={mode === "default"} title={x.defaultHelp} onClick={() => onChange("default")}>{x.default}</button>
      <button type="button" className={mode === "manual" ? "bw-mode-option is-active is-manual" : "bw-mode-option"} aria-pressed={mode === "manual"} title={x.manualHelp} onClick={() => onChange("manual")}><Icon d={icons.transactions} /><span>{x.manual}</span></button>
    </div>
  );
}

function Shell() {
  const initialPage = "dashboard";
  const { m, locale } = useI18n();
  const { account, offline, getToken } = useAccount();
  const { mode, manual, setMode } = useMode();
  const modules = useModules();
  const [developerAi] = useDeveloperAiSwitch();
  const [{ page, part: focus }, setLocation] = useState<PageLocation>({ page: initialPage, part: null });
  const navigation = useRef<{ current: PageLocation; back: PageLocation[]; forward: PageLocation[] }>({
    current: { page: initialPage, part: null }, back: [], forward: [],
  });
  const [transactionIntent, setTransactionIntent] = useState<{ key: number; intent: TransactionIntent } | null>(null);
  // A filter set by a typed command ("show coffee last month"); `key` remounts the page with it.
  const [transactionFilter, setTransactionFilter] = useState<{ key: number; filter: TransactionFilter } | null>(null);
  // A Build-with-AI request set by a typed command ("open a report about rent"); `key` remounts Reports with it.
  const [reportsRequest, setReportsRequest] = useState<{ key: number; text: string } | null>(null);
  const openLocation = (location: PageLocation, filter?: TransactionFilter, intent?: TransactionIntent, reportsText?: string) => {
    navigation.current.current = location;
    if (!location.part && document.scrollingElement) document.scrollingElement.scrollTop = 0;
    setTransactionFilter(filter ? { key: Date.now(), filter } : null);
    setTransactionIntent(intent ? { key: Date.now(), intent } : null);
    setReportsRequest(reportsText ? { key: Date.now(), text: reportsText } : null);
    setLocation(location);
  };
  const go = (target: Page, requestedPart: string | null = null, filter?: TransactionFilter, intent?: TransactionIntent, reportsText?: string) => {
    // The Feature Library is Settings › Features & Sidebar, as on the website.
    const next: Page = target === "features" ? "settings" : target;
    const part = target === "features" ? "features" : requestedPart;
    const history = navigation.current;
    if (history.current.page !== next || history.current.part !== part) {
      history.back.push(history.current);
      history.forward = [];
    }
    openLocation({ page: next, part }, filter, intent, reportsText);
  };
  const moveInHistory = (direction: "back" | "forward") => {
    const history = navigation.current;
    const previous = history[direction].pop();
    if (!previous) return false;
    history[direction === "back" ? "forward" : "back"].push(history.current);
    openLocation(previous);
    return true;
  };
  const pageOpen = (target: Page) => PAGE_MODULES[target].length === 0 || PAGE_MODULES[target].some((id) => modules.usable(id));
  // The module whose page this is, when none of its modules is built for the app (a guard: today every mapped module is).
  const blocked: ModuleDefinition | null = pageOpen(page) ? null : moduleById(PAGE_MODULES[page][0]) ?? null;
  const inReports = !blocked && PAGE_MODULES[page][0] === "reports";
  const receivablesToken = inReports && !offline ? getToken() : null;
  const { data: receivables, refresh: refreshReceivables } = useReceivablesAnalysis(receivablesToken);
  const openModule = (module: ModuleDefinition) => {
    const target = module.destination.app as Page | null;
    if (target) go(target);
  };
  const moduleActive = (module: ModuleDefinition) => {
    if (module.id === "transactions" && section && PAGE_MODULES[page].every((id) => !modules.inSidebar(id))) return true;
    return PAGE_MODULES[page].includes(module.id);
  };
  const settingsActive = page === "settings" || page === "features" || (page === "data" && !modules.inSidebar("data_management"));
  const section = blocked ? null : TRANSACTION_SECTIONS.find((item) => item.pages.includes(page)) ?? null;
  // A module opened while it is not in the sidebar (from Settings or the Feature Library): nothing in the
  // sidebar is highlighted, so say where this is and lead back. The sidebar itself is never changed.
  // Pages under Transactions keep their section tabs instead.
  const offSidebar: ModuleDefinition | null = blocked || section || PAGE_MODULES[page].length === 0 || PAGE_MODULES[page].some((id) => modules.inSidebar(id)) ? null
    : moduleById(PAGE_MODULES[page][0]) ?? null;
  const { persistent, ownerKey, activeDatabaseId, transactions, statements } = useFinance();
  const [welcome, setWelcome] = useState(() => shouldShowWelcome({
    ownerKey, registeredAt: account?.registeredAt ?? null, hasData: transactions.length > 0 || statements.length > 0,
  }));
  const finishWelcome = (target: Page) => {
    if (ownerKey) markWelcomeDone(ownerKey);
    setWelcome(false);
    go(target);
  };
  // billieweather:// links and #/capture/… open one screen; they never save or send anything.
  const goRef = useRef(go);
  const moveInHistoryRef = useRef(moveInHistory);
  moveInHistoryRef.current = moveInHistory;
  const toggleSidebarRef = useRef<() => void>(() => {});
  const toggleSidebarHiddenRef = useRef<() => void>(() => {});
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (!event.altKey && (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "e") {
        event.preventDefault();
        goRef.current("transactions", null, undefined, { entryKind: "expense" });
        return;
      }
      // §4 Cmd/Ctrl+B (Expanded/Icons Only) and Cmd/Ctrl+Shift+B (Hide/show): never while typing.
      const inField = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]");
      if (!event.altKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        if (inField) return;
        event.preventDefault();
        (event.shiftKey ? toggleSidebarHiddenRef : toggleSidebarRef).current();
        return;
      }
      if (event.shiftKey || event.ctrlKey || inField) return;
      const macHistory = event.metaKey && !event.altKey;
      const altHistory = event.altKey && !event.metaKey;
      const back = (macHistory && event.key === "[") || (altHistory && event.key === "ArrowLeft");
      const forward = (macHistory && event.key === "]") || (altHistory && event.key === "ArrowRight");
      if ((back || forward) && moveInHistoryRef.current(back ? "back" : "forward")) event.preventDefault();
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
  goRef.current = go;
  useLayoutEffect(() => {
    const open = (route: DeepLinkRoute) => {
      if (route === "settings" || route.startsWith("settings/")) goRef.current("settings", settingsCategory(route.split("/")[1]));
      else if (route === "capture/receipt") goRef.current("receipt");
      else if (route === "capture/expense") goRef.current("transactions", null, undefined, { entryKind: "expense" });
    };
    return subscribeDeepLinks(open);
  }, []); // the initial route is applied once, on mount
  // The open Settings tab is kept in the address as #/settings/<tab>, so a reload (browser preview) opens it again.
  useEffect(() => {
    const hash = typeof window === "undefined" ? "" : window.location.hash;
    const wanted = page === "settings" ? `#/settings/${settingsCategory(focus)}` : "";
    if (hash === wanted || (!wanted && !hash.startsWith("#/settings"))) return;
    try { window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + wanted); } catch { /* not allowed here: nothing to keep */ }
  }, [page, focus]);
  const moduleButton = (module: ModuleDefinition) => {
    const label = m.modules.names[module.id];
    const active = moduleActive(module) && !settingsActive;
    return (
      <li key={module.id}>
        <button type="button" className={active ? "bw-nav-item is-active" : "bw-nav-item"} title={collapsed ? label : undefined} aria-current={active ? "page" : undefined} data-module={module.id} onClick={() => openModule(module)}>
          <ModuleIcon name={module.icon} /><span>{label}</span>
        </button>
      </li>
    );
  };
  const sidebarMode = useSidebarMode();
  const sidebarWidth = useSidebarWidth();
  const sidebarLayout = useSidebarLayout();
  const collapsed = sidebarMode === "compact";
  const sidebarHidden = sidebarMode === "hidden";
  const toggleSidebar = () => saveSidebarMode(sidebarMode === "expanded" ? "compact" : "expanded");
  const toggleSidebarHidden = () => saveSidebarMode(sidebarHidden ? savedSidebarLastVisibleMode() : "hidden");
  toggleSidebarRef.current = toggleSidebar;
  toggleSidebarHiddenRef.current = toggleSidebarHidden;
  const resize = useSidebarResize(sidebarWidth);
  const x = m.modules.appearance;
  return (
    <div className={`bw-app${collapsed ? " is-collapsed" : ""}${sidebarHidden ? " is-hidden" : ""}${resize.dragging ? " is-resizing" : ""}${manual ? " is-manual-mode" : ""}`} data-mode={mode}
      style={sidebarMode === "expanded" ? ({ "--bw-sidebar-width": `${resize.displayWidth}px` } as CSSProperties) : undefined}>
      <button type="button" className="bw-skip" onClick={() => document.getElementById("main")?.focus()}>{m.nav.skip}</button>
      <nav className="bw-nav" id="bw-nav" aria-label={m.nav.main}>
        <div className="bw-nav-head">
          <div className="bw-brand"><BrandMark /><span className="bw-brand-name">BillieWeather</span></div>
          <div className="bw-nav-head-actions">
            <button type="button" className="bw-nav-toggle" aria-controls="bw-nav" aria-expanded={!collapsed} aria-label={collapsed ? m.nav.expand : m.nav.collapse} title={collapsed ? m.nav.expand : m.nav.collapse} onClick={toggleSidebar}>
              <Icon d={icons.collapse} />
            </button>
            <button type="button" className="bw-nav-hide" aria-label={x.hide_sidebar} title={x.hide_sidebar} onClick={toggleSidebarHidden}>
              <Icon d={SIDEBAR_HIDE_ICON} />
            </button>
          </div>
        </div>
        {sidebarMode === "expanded" && (
          <div className={resize.dragging ? "bw-nav-resize is-active" : "bw-nav-resize"} role="separator" aria-orientation="vertical" aria-label={x.resize_sidebar} aria-valuenow={Math.round(resize.displayWidth)} aria-valuemin={SIDEBAR_WIDTH_MIN} aria-valuemax={SIDEBAR_WIDTH_MAX}
            tabIndex={0} onPointerDown={resize.onPointerDown} onPointerMove={resize.onPointerMove} onPointerUp={resize.onPointerUp} onPointerCancel={resize.onPointerCancel} onKeyDown={resize.onKeyDown} onDoubleClick={resize.onDoubleClick} />
        )}
        {/* Sidebar: the modules the person shows (Feature Library), by category, then Settings (always, last). The
            same in both modes. Modules not listed here still work; they open from Settings and the Feature Library.
            Category headings are labels, not a level; Settings › Appearance › Sidebar layout hides them on this device
            (Flat). Entries and order are the same in both layouts; empty categories are left out. */}
        <ul id="module-nav" data-sidebar-layout={sidebarLayout}>
          {modules.sidebarGroups.map((group) => (
            <li key={group.id} className="bw-nav-group" data-nav-group={group.id}>
              {sidebarLayout === "grouped" && !collapsed && <span className="bw-nav-group-title" id={`nav-group-${group.id}`}>{group.name ?? m.modules.groups[group.id as keyof typeof m.modules.groups] ?? group.id}</span>}
              <ul role="group" aria-labelledby={sidebarLayout === "grouped" && !collapsed ? `nav-group-${group.id}` : undefined}>
                {group.modules.map(moduleButton)}
              </ul>
            </li>
          ))}
          {/* AI Connections (Mac Dev App only), for authenticated Development operators or enabled personal connections. */}
          {DevAiNavItem && (developerAi || (account?.developmentOperator && !offline)) && <Suspense fallback={null}><DevAiNavItem active={page === "ai-connections"} collapsed={collapsed} open={() => go("ai-connections")} /></Suspense>}
        </ul>
        <div className="bw-nav-bottom">
          <ul className="bw-system-nav">
            <li>
              <button type="button" className={settingsActive ? "bw-nav-item is-active" : "bw-nav-item"} title={collapsed ? m.modules.nav.settings : undefined} aria-current={settingsActive ? "page" : undefined} onClick={() => go("settings")}>
                <Icon d={icons.settings} /><span>{m.modules.nav.settings}</span>
              </button>
            </li>
          </ul>
          {account && <AccountMenu openManage={() => go("settings", "account")} />}
        </div>
      </nav>
      <main className="bw-main" id="main" tabIndex={-1}>
        {!persistent && <p className="bw-preview-banner">{m.preview}</p>}
        <div className="bw-topline">
          <div className="bw-topline-start">
            {sidebarHidden && <button type="button" className="bw-sidebar-restore" aria-label={x.show_sidebar} title={x.show_sidebar} onClick={toggleSidebarHidden}><Icon d={SIDEBAR_SHOW_ICON} /></button>}
            <HistoryControls />
          </div>
          <ModeSwitch mode={mode} onChange={setMode} />{manual && <span className="bw-sr-only" id="manual-mode-badge">{m.ledger.mode.manualOn}</span>}
        </div>
        <CommandCenter go={go} />
        <ConnectionStatus />
        <SyncStatus />
        <SyncNotices />
        <Suspense fallback={<div className="bw-boot"><StatusIndicator>{m.boot.opening}</StatusIndicator></div>}>
        {section && page !== "dashboard" && (
          <div className="bw-section-tabs" id="transactions-tabs">
            <div className="bw-tabs" role="group" aria-label={m.modules.nav.sections}>
              {TRANSACTION_SECTIONS.map((item) => (
                <button key={item.key} type="button" className={section.key === item.key ? "bw-tab is-active" : "bw-tab"} aria-current={section.key === item.key ? "page" : undefined} onClick={() => go(item.page)}>{m.modules.sections[item.key]}</button>
              ))}
            </div>
            {section.key === "addSync" && (
              <div className="bw-subtabs" role="group" aria-label={m.modules.sections.addSync}>
                {ADD_SYNC_TABS.map((item) => (
                  <button key={item.key} type="button" className={page === item.page ? "bw-subtab is-active" : "bw-subtab"} aria-current={page === item.page ? "page" : undefined} onClick={() => go(item.page)}>{m.modules.sections[item.key]}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {!blocked && PAGE_MODULES[page][0] === "categories" && (
          <div className="bw-section-tabs" id="module-tabs">
            <div className="bw-tabs" role="group" aria-label={m.modules.names.categories}>
              {(["categories", "lists"] as const).map((target) => (
                <button key={target} type="button" className={page === target ? "bw-tab is-active" : "bw-tab"} aria-current={page === target ? "page" : undefined} onClick={() => go(target)}>{target === "categories" ? m.nav.categories : m.ledger.nav.lists}</button>
              ))}
            </div>
          </div>
        )}
        {inReports && (receivables || page === "receivables") && (
          <div className="bw-section-tabs" id="module-tabs">
            <div className="bw-tabs" role="group" aria-label={m.modules.names.reports}>
              {(["reports", "receivables"] as const).map((target) => (
                <button key={target} type="button" className={page === target ? "bw-tab is-active" : "bw-tab"} aria-current={page === target ? "page" : undefined} disabled={target === "receivables" && !receivables} onClick={() => go(target)}>{target === "reports" ? m.modules.names.reports : receivablesMessages[locale].title}</button>
              ))}
            </div>
          </div>
        )}
        {offSidebar && (
          <p className="bw-page-context" id="page-context" data-module={offSidebar.id}>
            <button type="button" className="bw-link-button" onClick={() => go("settings")}>{m.modules.nav.settings}</button>
            <span aria-hidden="true">/</span><strong>{m.modules.names[offSidebar.id]}</strong>
            <span className="bw-caption">{m.modules.library.hiddenStillWorks}</span>
          </p>
        )}
        <SharedClassificationReconnect />
        {blocked ? <ModuleUnavailable module={blocked} openLibrary={() => go("features")} /> : (
        <>
        {page === "dashboard" && <>
          <Dashboard go={go} focus={focus} />
          {welcome && <Welcome embedded name={account?.nickname} onStart={() => finishWelcome("import")} onExplore={() => finishWelcome("dashboard")} />}
        </>}
        {page === "manual" && <Manual go={go} />}
        {page === "transactions" && <Transactions key={`${transactionFilter?.key ?? 0}-${transactionIntent?.key ?? 0}`} preset={transactionFilter?.filter} intent={transactionIntent?.intent} />}
        {page === "accounts" && <Accounts suggestion={focus?.startsWith("discover-") ? focus.slice(9) : undefined} create={focus === "new"} adjustId={focus?.startsWith("adjust-") ? Number(focus.slice(7)) : undefined} onStatement={() => go("import")}
          navigate={(target, accountId) => go("transactions", null, { accountId }, target === "entry" ? { entryKind: "expense" } : undefined)} />}
        {page === "fixedAssets" && <><h1>{m.modules.names.fixed_assets}</h1><LocalAssetsAndLoans /><WebsiteBookEditor page="fixed-assets" /><WebsiteBookEditor page="financing" /></>}
        {page === "categories" && <Categories key={focus ?? ""} focus={focus} />}
        {page === "recurring" && <Recurring key={focus ?? ""} focus={focus} />}
        {page === "budgets" && <Budgets key={focus ?? ""} focus={focus} />}
        {page === "lists" && <Lists />}
        {page === "import" && <Import onReceipt={() => go("receipt")} />}
        {page === "receipt" && <Receipt />}
        {page === "dataHub" && <FinancialDataHub />}
        {page === "reports" && <Reports key={reportsRequest?.key ?? 0} initialTab={focus} initialRequest={reportsRequest?.text} />}
        {page === "receivables" && <Receivables data={receivables} token={receivablesToken} onChanged={refreshReceivables} />}
        {["dashboard", "accounts", "reports"].includes(page) && <LocalCryptoPortfolio key={JSON.stringify([ownerKey, activeDatabaseId, page])} editable={page === "accounts"} />}
        {page === "data" && <Data focus={focus} />}
        {page === "settings" && <Settings go={go} openModule={openModule} focus={focus} />}
        {page === "features" && <FeatureLibrary open={openModule} />}
        {page === "addSync" && <AddSync openImport={() => go("import")} openReceipt={() => go("receipt")} openEntry={(entryDraft) => go("transactions", null, undefined, { entryKind: entryDraft?.kind ?? "expense", entryDraft })} openManual={() => go("manual")} />}
        {page === "assistant" && <Assistant />}
        {page === "insights" && <Insights />}
        {page === "taxOverview" && <TaxOverview open={(target) => go(target)} />}
        {page === "taxProfile" && <TaxProfile />}
        {page === "taxPlanning" && <TaxPlanning />}
        {page === "taxPreparation" && <TaxPreparation />}
        {page === "taxAdvisor" && <TaxComingSoon module="tax_advisor" />}
        {page === "taxFiling" && <TaxComingSoon module="tax_filing" />}
        {page === "ai-connections" && AiConnections && <AiConnections openSettings={(category) => go("settings", category)} />}
        {["dashboard","transactions","accounts","categories","recurring","budgets","reports","assistant","insights","settings","import"].includes(page) && <NextStep page={page} focus={focus} go={go} />}
        </>
        )}
        </Suspense>
        <footer className="bw-footer">{m.footer}</footer>
      </main>
      {/* Ask Billie: the same floating assistant as the website, on every signed-in page (server AI only). */}
      {account && <AskBillieFloating openSettings={() => go("settings", "privacy")} />}
    </div>
  );
}

function Gate() {
  const copy = useInteractionCopy();
  const { status, account, getToken, offline, reconnect, reconnecting, signOut, adding } = useAccount();
  const { m } = useI18n();
  // Which account owns the databases this session may open (review P0-1). A new key remounts the
  // provider, so switching accounts never keeps another account's database open.
  const [keys, setKeys] = useState<{ owner: string; email: string; identity: string } | null>(null);
  const ownerId = account?.ownerId ?? null;
  const email = account?.email ?? null;
  const identity = JSON.stringify([ownerId, email]);
  useEffect(() => {
    if (!email) {
      setKeys(null);
      return;
    }
    let cancelled = false;
    Promise.all([ownerKeyFor({ ownerId, email }), emailOwnerKey(email)]).then(([owner, emailKey]) => { if (!cancelled) setKeys({ owner, email: emailKey, identity }); });
    return () => { cancelled = true; };
  }, [ownerId, email, identity]);
  if (status === "loading") return <div className="bw-boot"><StatusIndicator>{m.boot.opening}</StatusIndicator></div>;
  if (status === "unverified") return <main className="bw-login"><section className="bw-login-card">
    <InlineFeedback tone="error">{copy.connection}</InlineFeedback>
    <AsyncButton className="bw-button bw-button-dark" pending={reconnecting} loadingLabel={copy.checking} onClick={reconnect}>{m.connection.retry}</AsyncButton>
    <button className="bw-link-button" onClick={signOut}>{m.settings.signOut}</button>
  </section></main>;
  if (status === "signedOut") return <SignedOut />;
  // Add another account: the sign-in page, with the current session and every remembered account untouched.
  if (adding) return <SignedOut adding />;
  // A switch commits only after the server confirms the target; the new owner key then remounts the data tree below,
  // and until its key is ready the "Opening" screen shows, so the previous account's name or data never flashes.
  if (!keys || keys.identity !== identity) return <div className="bw-boot"><StatusIndicator>{m.boot.opening}</StatusIndicator></div>;
  return <FinanceProvider key={keys.owner} ownerKey={keys.owner} emailKey={keys.email}><ModulesProvider key={keys.owner} ownerKey={keys.owner} accountId={ownerId} getToken={getToken} offline={offline}><ModeProvider><Shell /></ModeProvider></ModulesProvider></FinanceProvider>;
}

export default function App() {
  return <I18nProvider><AccountProvider><Gate /></AccountProvider></I18nProvider>;
}
