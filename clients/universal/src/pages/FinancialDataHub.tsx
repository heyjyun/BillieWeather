// Financial Data Hub (spec financial-data-hub-20261203 §3-4): the single "ADD & SYNC" destination,
// replacing the separate Statement Import and Receipt Scan nav entries (packages/shared-types/schema/
// module-catalog.json, module `financial_data_hub`). Four equal ingestion modes — Import, Scan, Paste,
// Connect — share one inline workspace: switching modes changes which tab panel is shown, it never
// navigates to a different page. Import and Scan embed the existing, unchanged Statement Import
// (pages/Import.tsx) and Receipt Scan (pages/Receipt.tsx) pages. Paste runs pasted rows through the
// same universal import pipeline those pages use (services/pasteImport.ts), with the same
// preview-before-commit review. Connect has no backend wired into this page yet, so it says so
// plainly instead of pretending to work (never fabricate a completed import, scan, paste or connection).
import { lazy, Suspense, useRef, useState, type KeyboardEvent } from "react";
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
import { interpolate, useI18n } from "../i18n";
import { financialDataHubCopy } from "../i18n/financialDataHub";
import "./financialDataHub.css";

const Import = lazy(() => import("./Import").then((module) => ({ default: module.Import })));
const Receipt = lazy(() => import("./Receipt").then((module) => ({ default: module.Receipt })));

function PasteWorkspace({ hub }: { hub: (typeof financialDataHubCopy)["en"]["paste"] }) {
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
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const select = (next: Tab, focusTab = false) => {
    setTab(next);
    if (focusTab) tabs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabOrder.indexOf(tab);
    const last = tabOrder.length - 1;
    const target = event.key === "ArrowRight" ? (index === last ? 0 : index + 1) : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (target === null) return;
    event.preventDefault();
    select(tabOrder[target], true);
  };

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
        {tab === "paste" && <PasteWorkspace hub={hub.paste} />}
        {tab === "connect" && (
          <section className="bw-panel" aria-labelledby="hub-connect-heading">
            <h2 id="hub-connect-heading">{x.connect.title}</h2>
            <p>{x.connect.body}</p>
            <p className="bw-caption">{x.connect.note}</p>
          </section>
        )}
      </div>
    </div>
  );
}
