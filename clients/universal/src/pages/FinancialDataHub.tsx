// Financial Data Hub (spec financial-data-hub-20261203 §3-4): the single "ADD & SYNC" destination,
// replacing the separate Statement Import and Receipt Scan nav entries (packages/shared-types/schema/
// module-catalog.json, module `financial_data_hub`). Four equal ingestion modes — Import, Scan, Paste,
// Connect — share one inline workspace: switching modes changes which tab panel is shown, it never
// navigates to a different page. Import and Scan embed the existing, unchanged Statement Import
// (pages/Import.tsx) and Receipt Scan (pages/Receipt.tsx) pages. Paste runs pasted rows through the
// same universal import pipeline those pages use (services/pasteImport.ts), with the same
// preview-before-commit review. Connect has no backend wired into this page yet, so it says so
// plainly instead of pretending to work (never fabricate a completed import, scan, paste or connection).
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PageHeading } from "../components/common";
import { ModuleIcon } from "../components/ModuleIcon";
import { PlanWithBillie } from "../components/PlanWithBillie";
import { ImportPreview } from "../components/ImportPreview";
import { ocrWorkflowEnabled } from "../services/ocrFeature";
import { commitDraft, importContext, ImportBlockedError } from "../services/universalImport";
import { createPastedDraft } from "../services/pasteImport";
import { allCategories, ImportPipelineError, type ImportContext, type ImportDraft } from "@billie/finance-core";
import { openFailure } from "../services/databases";
import { useFinance } from "../hooks/useFinance";
import type { FinanceStore } from "../services/store";
import { interpolate, useI18n } from "../i18n";
import { financialDataHubCopy } from "../i18n/financialDataHub";
import "./financialDataHub.css";

const Import = lazy(() => import("./Import").then((module) => ({ default: module.Import })));
const Receipt = lazy(() => import("./Receipt").then((module) => ({ default: module.Receipt })));

// The pasted-rows statement always uses this literal filename (services/pasteImport.ts) — the only
// marker, today, that distinguishes a pasted import from a real uploaded file in import history.
const PASTED_ROWS_FILENAME = "pasted-rows.csv";

function tablistKeyDown<T extends string>(order: T[], current: T, select: (next: T, focusTab?: boolean) => void) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    const index = order.indexOf(current);
    const last = order.length - 1;
    const target = event.key === "ArrowRight" ? (index === last ? 0 : index + 1) : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (target === null) return;
    event.preventDefault();
    select(order[target], true);
  };
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="bw-hub-metric">
      <p className="bw-hub-metric-value">{value}</p>
      <p className="bw-caption">{label}</p>
    </div>
  );
}

type OverviewTab = "overview" | "connections" | "history" | "reviewQueue";
type ImportHistory = Awaited<ReturnType<FinanceStore["importHistory"]>>;

// Financial Data Hub §10-12 (data quality, connections, history, review queue): real counts where the
// underlying record actually exists, and an honest "not yet available" state — never a guessed
// percentage or a fabricated empty-but-healthy status — for everything §10.2's coverage matrix, §8's
// Connect wiring and §12's review queue would need and don't have yet.
function DataActivity({ version }: { version: number }) {
  const { m, locale } = useI18n();
  const x = m.modules.addSync;
  const hub = financialDataHubCopy[locale].overview;
  const { store } = useFinance();
  const [summary, setSummary] = useState<{ statements: number; transactions: number } | null>(null);
  const [history, setHistory] = useState<ImportHistory | null>(null);
  const [sourceFilter, setSourceFilter] = useState<"all" | "import" | "paste">("all");
  const [tab, setTab] = useState<OverviewTab>("overview");
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabOrder: OverviewTab[] = ["overview", "connections", "history", "reviewQueue"];

  useEffect(() => {
    let live = true;
    void store.reportSummary().then((value) => { if (live) setSummary(value); });
    void store.importHistory().then((value) => { if (live) setHistory(value); });
    return () => { live = false; };
  }, [store, version]);

  const select = (next: OverviewTab, focusTab = false) => {
    setTab(next);
    if (focusTab) tabs.current[next]?.focus();
  };
  const sourceOf = (entry: ImportHistory[number]): "import" | "paste" => entry.filename === PASTED_ROWS_FILENAME ? "paste" : "import";
  const rows = (history ?? []).filter((entry) => sourceFilter === "all" || sourceOf(entry) === sourceFilter);

  return (
    <section className="bw-panel bw-hub-overview" aria-labelledby="hub-overview-heading">
      <h2 id="hub-overview-heading">{hub.heading}</h2>
      <div className="bw-tabs bw-hub-tabs" id="hub-overview-tabs" role="tablist" aria-label={hub.heading} onKeyDown={tablistKeyDown(tabOrder, tab, select)}>
        {tabOrder.map((entry) => {
          const active = entry === tab;
          return (
            <button key={entry} ref={(node) => { tabs.current[entry] = node; }} type="button" role="tab" id={`hub-overview-tab-${entry}`}
              aria-selected={active} aria-controls="hub-overview-panel" tabIndex={active ? 0 : -1} className={active ? "bw-tab is-active" : "bw-tab"}
              onClick={() => select(entry)}>
              {hub.tabs[entry]}
            </button>
          );
        })}
      </div>
      <div className="bw-hub-panel" id="hub-overview-panel" role="tabpanel" aria-labelledby={`hub-overview-tab-${tab}`}>
        {tab === "overview" && (
          <div className="bw-hub-metrics">
            <MetricTile label={hub.metrics.dataSources} value={summary ? String(summary.statements) : "…"} />
            <MetricTile label={hub.metrics.transactions} value={summary ? String(summary.transactions) : "…"} />
            <MetricTile label={hub.metrics.coverage} value={hub.metrics.unknown} />
            <MetricTile label={hub.metrics.needReview} value={hub.metrics.insufficientData} />
          </div>
        )}
        {tab === "connections" && (
          <div>
            <h3>{hub.connections.heading}</h3>
            <p>{x.connect.body}</p>
            <p className="bw-caption">{x.connect.note}</p>
          </div>
        )}
        {tab === "history" && (
          <div>
            <h3>{hub.history.heading}</h3>
            <label className="bw-hub-history-filter">
              {hub.history.filterLabel}
              <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value as "all" | "import" | "paste")}>
                <option value="all">{hub.history.filterAll}</option>
                <option value="import">{hub.history.sourceImport}</option>
                <option value="paste">{hub.history.sourcePaste}</option>
              </select>
            </label>
            {rows.length === 0 ? <p>{hub.history.empty}</p> : (
              <ul className="bw-hub-history-list">
                {rows.map((entry) => (
                  <li key={entry.batchId ?? `statement:${entry.statementIds.join(",")}`} className="bw-hub-history-row">
                    <span>{sourceOf(entry) === "paste" ? hub.history.sourcePaste : hub.history.sourceImport}</span>
                    <span>{entry.filename}</span>
                    <span>{new Date(entry.importedAt).toLocaleDateString(locale)}</span>
                    <span>{interpolate(hub.history.transactionsCount, { count: entry.transactionCount })}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="bw-caption">{hub.history.scanConnectNote}</p>
          </div>
        )}
        {tab === "reviewQueue" && (
          <div>
            <h3>{hub.reviewQueue.heading}</h3>
            <p className="bw-caption">{hub.reviewQueue.empty}</p>
          </div>
        )}
      </div>
    </section>
  );
}

function PasteWorkspace({ hub, onCommitted }: { hub: (typeof financialDataHubCopy)["en"]["paste"]; onCommitted: () => void }) {
  const { m } = useI18n();
  const u = m.universal;
  const { store, refresh, currency: deviceCurrency, customCategories } = useFinance();
  const [text, setText] = useState("");
  const [pending, setPending] = useState<{ draft: ImportDraft; context: ImportContext } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  function errorText(error: unknown): string {
    if (error instanceof ImportPipelineError) return u.errors[error.code] ?? m.import.genericError;
    if (error instanceof ImportBlockedError) return u.errors.blocked;
    const refused = openFailure(String((error as Error)?.message ?? error));
    return refused === "other" ? m.import.genericError : `${m.import.genericError} ${m.boot.failure[refused]}`;
  }

  async function preview() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const context = await importContext(store, null);
      const draft = await createPastedDraft(text, context, deviceCurrency ?? "USD");
      setPending({ draft, context });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(draft: ImportDraft) {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const result = await commitDraft(store, draft, pending.context);
      await refresh();
      const skipped = draft.rows.filter((row) => row.status !== "rejected").length - result.transactions;
      setMessage(interpolate(u.result, { file: draft.filename, count: result.transactions, skipped, rejected: draft.summary.rejected }));
      setPending(null);
      setText("");
      onCommitted();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setPending(null);
    setError(null);
  }

  if (pending) {
    return <ImportPreview key={pending.draft.fileSha256} draft={pending.draft} context={pending.context} categories={allCategories(customCategories)} busy={busy} error={error}
      onChange={(draft) => setPending((current) => current && { ...current, draft })} onConfirm={(draft) => void confirm(draft)} onCancel={cancel} />;
  }
  return (
    <section className="bw-panel" aria-labelledby="hub-paste-heading">
      <h2 id="hub-paste-heading">{hub.title}</h2>
      <p>{hub.body}</p>
      {message && <p className="bw-success-line" role="status">{message}</p>}
      {error && <p className="bw-field-error" role="alert">{error}</p>}
      <textarea className="bw-hub-paste-area" rows={8} placeholder={hub.placeholder} value={text} onChange={(event) => setText(event.target.value)}
        aria-describedby="hub-paste-note" disabled={busy} />
      <div className="bw-capability-actions">
        <button type="button" className="bw-button bw-button-dark" disabled={busy || text.trim() === ""} onClick={() => void preview()}>{hub.preview}</button>
      </div>
      <p className="bw-caption" id="hub-paste-note">{hub.note}</p>
    </section>
  );
}

type Tab = "import" | "scan" | "paste" | "connect";

export function FinancialDataHub() {
  const { m, locale } = useI18n();
  const x = m.modules.addSync;
  const hub = financialDataHubCopy[locale];
  const scanAvailable = ocrWorkflowEnabled("receipt");
  const tabOrder: Tab[] = scanAvailable ? ["import", "scan", "paste", "connect"] : ["import", "paste", "connect"];
  const [tab, setTab] = useState<Tab>("import");
  const [dataVersion, setDataVersion] = useState(0);
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const select = (next: Tab, focusTab = false) => {
    setTab(next);
    if (focusTab) tabs.current[next]?.focus();
  };
  const onKeyDown = tablistKeyDown(tabOrder, tab, select);

  const icon: Record<Tab, string> = { import: "upload", scan: "camera", paste: "file_check", connect: "link" };

  return (
    <div className="bw-financial-data-hub">
      <PageHeading eyebrow={x.eyebrow} title={m.modules.names.financial_data_hub} />
      <p className="bw-muted">{m.modules.descriptions.financial_data_hub}</p>
      <PlanWithBillie heading={hub.billie.heading} placeholder={hub.billie.placeholder} suggestions={hub.billie.suggestions} />
      <div className="bw-tabs bw-hub-tabs" id="hub-tabs" role="tablist" aria-label={m.modules.names.financial_data_hub} onKeyDown={onKeyDown}>
        {tabOrder.map((entry) => {
          const active = entry === tab;
          return (
            <button key={entry} ref={(node) => { tabs.current[entry] = node; }} type="button" role="tab" id={`hub-tab-${entry}`}
              aria-selected={active} aria-controls="hub-panel" tabIndex={active ? 0 : -1} className={active ? "bw-tab is-active" : "bw-tab"}
              data-hub-tab={entry} onClick={() => select(entry)}>
              <ModuleIcon name={icon[entry]} size={18} /> {hub.tabs[entry]}
            </button>
          );
        })}
      </div>
      <div className="bw-hub-panel" id="hub-panel" role="tabpanel" aria-labelledby={`hub-tab-${tab}`} data-hub-tab={tab}>
        <Suspense fallback={null}>
          {tab === "import" && <Import onReceipt={() => select("scan")} />}
          {tab === "scan" && scanAvailable && <Receipt />}
        </Suspense>
        {tab === "paste" && <PasteWorkspace hub={hub.paste} onCommitted={() => setDataVersion((value) => value + 1)} />}
        {tab === "connect" && (
          <section className="bw-panel" aria-labelledby="hub-connect-heading">
            <h2 id="hub-connect-heading">{x.connect.title}</h2>
            <p>{x.connect.body}</p>
            <p className="bw-caption">{x.connect.note}</p>
          </section>
        )}
      </div>
      <DataActivity version={dataVersion} />
    </div>
  );
}
