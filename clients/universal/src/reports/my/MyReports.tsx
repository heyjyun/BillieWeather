// Reports 2.0 — My Reports: saved definitions, personal templates, drafts, generated snapshots and export
// history in one place (export history is a sub-section, not a tab).
//
// Live Report vs Snapshot Report: a live report is a definition that runs again on current data; a snapshot
// is an immutable stored result. Regenerate runs a live report now and saves a NEW snapshot; an existing
// snapshot is never modified. Re-export from a snapshot uses its stored result (never recomputed); re-export
// from a live report uses a fresh run.
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { studio } from "@billie/reporting";
import { ReportsBackendError, type ExportRecord, type ReportsBackend, type SavedReport, type Snapshot, type SnapshotSummary } from "../backend";
import { exportAndRecord, useIntegrations, type ExportOutcome, type ReportsIntegrations } from "../builder/integrations";
import { fill, myReportsMessages, type MyReportsMessages } from "./messages";
import "./my.css";

type ReportDefinition = studio.ReportDefinition;

export interface MyReportsProps {
  backend: ReportsBackend;
  /** Opens a definition in the Report Builder; uuid is the saved report/template to edit, or null for a new one. */
  onOpenInBuilder: (definition: ReportDefinition, uuid: string | null) => void;
  integrations?: Partial<ReportsIntegrations>;
}

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; reports: SavedReport[]; snapshots: SnapshotSummary[]; exports: ExportRecord[] };
type Notice = { tone: "success" | "error" | "info"; text: string } | null;
type Show = "all" | "reports" | "templates" | "drafts";

const reportFormats = studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("report")).map((entry) => entry.id);

export function MyReports({ backend, onOpenInBuilder, integrations: override }: MyReportsProps) {
  const integrations = useIntegrations(override);
  const locale = backend.locale();
  const m = myReportsMessages(locale);
  const id = useId();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [notice, setNotice] = useState<Notice>(null);
  const [running, setRunning] = useState<SavedReport | null>(null);
  const [openSnapshot, setOpenSnapshot] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [reports, snapshots, exports] = await Promise.all([backend.listReports(), backend.listSnapshots(), backend.listExports()]);
      setLoad({ state: "ready", reports, snapshots, exports });
    } catch {
      setLoad({ state: "error" });
    }
  }, [backend]);
  useEffect(() => { void refresh(); }, [refresh]);
  // Desktop only: a background cloud sync (sync.ts) can pull in, or resolve a conflict over, a report
  // this device did not just save itself while this tab is sitting open — refetch so the list stays live.
  useEffect(() => backend.onDataChanged?.(() => void refresh()), [backend, refresh]);

  const act = async (work: () => Promise<unknown>, success: string) => {
    try {
      await work();
      setNotice({ tone: "success", text: success });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof ReportsBackendError && error.code === "conflict" ? m.conflict : m.failed });
    }
    await refresh();
  };

  const formatTime = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
  };
  const formatDay = (iso: string | null) => (iso ? studio.formatDate(iso, locale) : m.allHistory);

  const needle = query.trim().toLocaleLowerCase(locale);
  const matches = (title: string) => !needle || title.toLocaleLowerCase(locale).includes(needle);

  const ready = load.state === "ready" ? load : null;
  const reports = useMemo(() => (ready ? ready.reports.filter((report) => matches(report.title) && (
    show === "all" || (show === "templates" && report.kind === "template") || (show === "drafts" && report.status === "draft") ||
    (show === "reports" && report.kind === "report" && report.status === "saved"))) : []), [ready, needle, show]); // eslint-disable-line react-hooks/exhaustive-deps
  const snapshots = useMemo(() => (ready && (show === "all" || show === "reports") ? ready.snapshots.filter((s) => matches(s.title)) : []), [ready, needle, show]); // eslint-disable-line react-hooks/exhaustive-deps
  const exports = useMemo(() => (ready ? ready.exports.filter((e) => matches(e.title) || matches(e.filename)) : []), [ready, needle]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportNotice = (outcome: ExportOutcome) =>
    setNotice({ tone: outcome === "saved" ? "success" : outcome === "failed" ? "error" : "info", text: { saved: m.exportSaved, cancelled: m.exportCancelled, unavailable: m.exportUnavailable, failed: m.exportFailed }[outcome] });

  return (
    <div className="mr">
      <div className="mr-toolbar">
        <div className="mr-field mr-search">
          <label htmlFor={`${id}-search`}>{m.search}</label>
          <input id={`${id}-search`} type="search" placeholder={m.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="mr-field">
          <label htmlFor={`${id}-show`}>{m.show}</label>
          <select id={`${id}-show`} value={show} onChange={(event) => setShow(event.target.value as Show)}>
            <option value="all">{m.all}</option>
            <option value="reports">{m.reports}</option>
            <option value="templates">{m.templates}</option>
            <option value="drafts">{m.drafts}</option>
          </select>
        </div>
      </div>

      {notice && <div className={`mr-notice mr-notice-${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</div>}

      {load.state === "loading" && <p className="mr-muted" role="status">{m.loading}</p>}
      {load.state === "error" && (
        <div className="mr-notice mr-notice-error" role="alert">
          <span>{m.error}</span>
          <button type="button" className="mr-button" onClick={() => { setLoad({ state: "loading" }); void refresh(); }}>{m.retry}</button>
        </div>
      )}

      {ready && (
        <>
          <section className="mr-section" aria-labelledby={`${id}-saved`}>
            <h2 id={`${id}-saved`} className="mr-section-title">{m.savedSection}</h2>
            <p className="mr-muted">{m.liveExplain}</p>
            {ready.reports.length === 0 ? <p className="mr-empty">{m.emptyReports}</p> : reports.length === 0 ? <p className="mr-empty">{m.noMatches}</p> : (
              <ul className="mr-list" role="list">
                {reports.map((report) => (
                  <ReportRow key={report.uuid} report={report} m={m} formatTime={formatTime}
                    onOpen={() => onOpenInBuilder(structuredClone(report.definition), report.uuid)}
                    onRun={() => setRunning(report)}
                    onRename={(title) => act(() => backend.saveReport({ ...report, title, definition: { ...report.definition, title } }), m.renamed)}
                    onDuplicate={() => act(() => backend.saveReport({
                      kind: report.kind, status: report.status, origin: report.origin, templateKey: report.templateKey,
                      title: fill(m.copyOf, { title: report.title }).slice(0, studio.LIMITS.titleLength),
                      definition: { ...structuredClone(report.definition), id: undefined, title: fill(m.copyOf, { title: report.title }).slice(0, studio.LIMITS.titleLength) },
                    }), m.duplicated)}
                    onDelete={() => act(() => backend.deleteReport(report.uuid), m.deleted)} />
                ))}
              </ul>
            )}
          </section>

          {running && (
            <LiveRun key={running.uuid} report={running} backend={backend} integrations={integrations} m={m} locale={locale}
              onClose={() => setRunning(null)}
              onSnapshot={(result) => act(() => backend.createSnapshot({ reportUuid: running.uuid, title: running.title, definition: running.definition, result }), m.snapshotSaved)}
              onExport={async (format, result) => {
                exportNotice(await exportAndRecord(backend, integrations, { definition: running.definition, result, format, title: running.title, reportUuid: running.uuid, snapshotUuid: null }));
                await refresh();
              }} />
          )}

          <section className="mr-section" aria-labelledby={`${id}-snaps`}>
            <h2 id={`${id}-snaps`} className="mr-section-title">{m.snapshotsSection}</h2>
            <p className="mr-muted">{m.immutable}</p>
            {ready.snapshots.length === 0 ? <p className="mr-empty">{m.emptySnapshots}</p> : snapshots.length === 0 ? <p className="mr-empty">{m.noMatches}</p> : (
              <ul className="mr-list" role="list">
                {snapshots.map((snapshot) => (
                  <SnapshotRow key={snapshot.uuid} summary={snapshot} m={m} backend={backend} integrations={integrations} locale={locale}
                    formatTime={formatTime} formatDay={formatDay} open={openSnapshot === snapshot.uuid}
                    onToggle={() => setOpenSnapshot((current) => (current === snapshot.uuid ? null : snapshot.uuid))}
                    onOpenInBuilder={(definition) => onOpenInBuilder({ ...structuredClone(definition), id: undefined }, null)}
                    onExport={async (format, full) => {
                      exportNotice(await exportAndRecord(backend, integrations, { definition: full.definition, result: full.result, format, title: full.title, reportUuid: full.reportUuid, snapshotUuid: full.uuid }));
                      await refresh();
                    }}
                    onDelete={() => act(() => backend.deleteSnapshot(snapshot.uuid), m.deleted)} />
                ))}
              </ul>
            )}
          </section>

          <section className="mr-section" aria-labelledby={`${id}-exports`}>
            <h2 id={`${id}-exports`} className="mr-section-title">{m.exportsSection}</h2>
            {ready.exports.length === 0 ? <p className="mr-empty">{m.emptyExports}</p> : exports.length === 0 ? <p className="mr-empty">{m.noMatches}</p> : (
              <div className="mr-table-wrap">
                <table className="mr-table" aria-labelledby={`${id}-exports`}>
                  <thead>
                    <tr>
                      <th scope="col">{m.filename}</th><th scope="col">{m.format}</th><th scope="col">{m.scope}</th><th scope="col">{m.source}</th>
                      <th scope="col">{m.size}</th><th scope="col">{m.status}</th><th scope="col">{m.date}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exports.map((record) => (
                      <tr key={record.uuid}>
                        <td>{record.filename}</td>
                        <td>{record.format.toUpperCase()}</td>
                        <td>{record.scope === "block" ? m.scopeBlock : m.scopeReport}</td>
                        <td>{record.snapshotUuid ? m.fromSnapshot : record.reportUuid ? m.fromLive : m.unknown}</td>
                        <td>{record.byteSize === null ? m.unknown : formatBytes(record.byteSize, locale)}</td>
                        <td>{record.status === "completed" ? m.completed : m.statusFailed}</td>
                        <td>{formatTime(record.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function formatBytes(bytes: number, locale: string): string {
  const units = ["byte", "kilobyte", "megabyte"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return new Intl.NumberFormat(locale, { style: "unit", unit: units[unit], unitDisplay: "short", maximumFractionDigits: unit ? 1 : 0 }).format(value);
}

function Badge({ kind, children }: { kind: "live" | "snapshot" | "template" | "draft"; children: string }) {
  return <span className={`mr-badge mr-badge-${kind}`}>{children}</span>;
}

function ConfirmDelete({ title, m, onConfirm, onCancel }: { title: string; m: MyReportsMessages; onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  return (
    <div className="mr-confirm" role="alertdialog" aria-labelledby={id}>
      <span id={id}>{fill(m.confirmDelete, { title })}</span>
      <div className="mr-actions">
        <button type="button" className="mr-button mr-button-danger" onClick={onConfirm}>{m.confirm}</button>
        <button type="button" className="mr-button" autoFocus onClick={onCancel}>{m.cancel}</button>
      </div>
    </div>
  );
}

function ReportRow({ report, m, formatTime, onOpen, onRun, onRename, onDuplicate, onDelete }: {
  report: SavedReport; m: MyReportsMessages; formatTime: (iso: string) => string;
  onOpen: () => void; onRun: () => void; onRename: (title: string) => void; onDuplicate: () => void; onDelete: () => void;
}) {
  const id = useId();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(report.title);
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="mr-row">
      <div className="mr-row-main">
        <div className="mr-row-title">
          <strong>{report.title}</strong>
          {report.kind === "template" ? <Badge kind="template">{m.template}</Badge> : <Badge kind="live">{m.live}</Badge>}
          {report.status === "draft" && <Badge kind="draft">{m.draft}</Badge>}
        </div>
        <span className="mr-muted">{fill(m.updated, { date: formatTime(report.updatedAt) })}</span>
      </div>
      {renaming ? (
        <form className="mr-actions" onSubmit={(event) => {
          event.preventDefault();
          const next = title.trim();
          if (next && next !== report.title) onRename(next.slice(0, studio.LIMITS.titleLength));
          setRenaming(false);
        }}>
          <div className="mr-field">
            <label htmlFor={`${id}-title`}>{m.newTitle}</label>
            <input id={`${id}-title`} type="text" maxLength={studio.LIMITS.titleLength} value={title} autoFocus onChange={(event) => setTitle(event.target.value)} />
          </div>
          <button type="submit" className="mr-button mr-button-primary">{m.save}</button>
          <button type="button" className="mr-button" onClick={() => { setTitle(report.title); setRenaming(false); }}>{m.cancel}</button>
        </form>
      ) : confirming ? (
        <ConfirmDelete title={report.title} m={m} onConfirm={() => { setConfirming(false); onDelete(); }} onCancel={() => setConfirming(false)} />
      ) : (
        <div className="mr-actions" role="group" aria-label={fill(m.actionsFor, { title: report.title })}>
          <button type="button" className="mr-button mr-button-primary" onClick={onOpen}>{m.open}</button>
          {report.kind === "report" && <button type="button" className="mr-button" onClick={onRun}>{m.run}</button>}
          <button type="button" className="mr-button" onClick={() => setRenaming(true)}>{m.rename}</button>
          <button type="button" className="mr-button" onClick={onDuplicate}>{m.duplicate}</button>
          <button type="button" className="mr-button mr-button-danger" onClick={() => setConfirming(true)}>{m.delete}</button>
        </div>
      )}
    </li>
  );
}

/** Runs a live report now (A's cached useReport) and offers "Save as new snapshot" and a fresh export. */
function LiveRun({ report, backend, integrations, m, locale, onClose, onSnapshot, onExport }: {
  report: SavedReport; backend: ReportsBackend; integrations: ReportsIntegrations; m: MyReportsMessages; locale: string;
  onClose: () => void; onSnapshot: (result: studio.ReportResult) => void; onExport: (format: studio.ExportFormatId, result: studio.ReportResult) => void;
}) {
  const state = integrations.useReport(backend, report.definition);
  const View = integrations.ReportView;
  const label = fill(m.liveRun, { title: report.title });
  useEffect(() => { backend.signal("report_generated", { reportUuid: report.uuid }); }, [backend, report.uuid]);
  return (
    <section className="mr-section mr-run" aria-label={label} aria-busy={state.loading || undefined}>
      <div className="mr-row-title">
        <h2 className="mr-section-title">{report.title}</h2>
        <Badge kind="live">{m.live}</Badge>
      </div>
      {state.result && View ? <View definition={report.definition} result={state.result} mode="screen" locale={locale} />
        : <p className="mr-muted" role="status">{state.loading ? m.running : state.error ? m.runFailed : m.runUnavailable}</p>}
      <div className="mr-actions">
        <button type="button" className="mr-button mr-button-primary" disabled={!state.result} onClick={() => state.result && onSnapshot(state.result)}>{m.saveSnapshot}</button>
        <ExportPicker m={m} disabled={!state.result} onExport={(format) => state.result && onExport(format, state.result)} />
        <button type="button" className="mr-button" onClick={onClose}>{m.close}</button>
      </div>
    </section>
  );
}

function ExportPicker({ m, disabled, onExport }: { m: MyReportsMessages; disabled?: boolean; onExport: (format: studio.ExportFormatId) => void }) {
  const id = useId();
  const [format, setFormat] = useState<studio.ExportFormatId>(reportFormats[0] ?? "pdf");
  return (
    <span className="mr-export">
      <label htmlFor={`${id}-fmt`} className="mr-sr-only">{m.format}</label>
      <select id={`${id}-fmt`} value={format} onChange={(event) => setFormat(event.target.value as studio.ExportFormatId)}>
        {reportFormats.map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
      </select>
      <button type="button" className="mr-button" disabled={disabled} onClick={() => onExport(format)}>{m.reexport}</button>
    </span>
  );
}

function SnapshotRow({ summary, m, backend, integrations, locale, formatTime, formatDay, open, onToggle, onOpenInBuilder, onExport, onDelete }: {
  summary: SnapshotSummary; m: MyReportsMessages; backend: ReportsBackend; integrations: ReportsIntegrations; locale: string;
  formatTime: (iso: string) => string; formatDay: (iso: string | null) => string; open: boolean; onToggle: () => void;
  onOpenInBuilder: (definition: ReportDefinition) => void; onExport: (format: studio.ExportFormatId, snapshot: Snapshot) => void; onDelete: () => void;
}) {
  const detailsId = useId();
  const [full, setFull] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The stored snapshot (definition + immutable result) is loaded once, only when needed.
  const loadFull = useCallback(async () => {
    if (full) return full;
    try {
      const loaded = await backend.snapshot(summary.uuid);
      setFull(loaded);
      return loaded;
    } catch {
      setFailed(true);
      return null;
    }
  }, [backend, full, summary.uuid]);
  useEffect(() => { if (open) void loadFull(); }, [open, loadFull]);
  const View = integrations.ReportView;
  const period = `${formatDay(summary.periodStart)} – ${formatDay(summary.periodEnd)}`;

  return (
    <li className="mr-row">
      <div className="mr-row-main">
        <div className="mr-row-title">
          <strong>{summary.title}</strong>
          <Badge kind="snapshot">{m.snapshot}</Badge>
        </div>
        <dl className="mr-meta">
          <div><dt>{m.period}</dt><dd>{period}</dd></div>
          <div><dt>{m.generatedAt}</dt><dd>{formatTime(summary.generatedAt)}</dd></div>
          <div><dt>{m.calcVersion}</dt><dd>{summary.calculationVersion}</dd></div>
          <div><dt>{m.currency}</dt><dd>{summary.currency}</dd></div>
        </dl>
      </div>
      {confirming ? (
        <ConfirmDelete title={summary.title} m={m} onConfirm={() => { setConfirming(false); onDelete(); }} onCancel={() => setConfirming(false)} />
      ) : (
        <div className="mr-actions" role="group" aria-label={fill(m.actionsFor, { title: summary.title })}>
          <button type="button" className="mr-button" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>{open ? m.hide : m.view}</button>
          <ExportPicker m={m} onExport={async (format) => { const loaded = await loadFull(); if (loaded) onExport(format, loaded); }} />
          <button type="button" className="mr-button" onClick={async () => { const loaded = await loadFull(); if (loaded) onOpenInBuilder(loaded.definition); }}>{m.open}</button>
          <button type="button" className="mr-button mr-button-danger" onClick={() => setConfirming(true)}>{m.delete}</button>
        </div>
      )}
      {open && (
        <div id={detailsId} className="mr-snapshot">
          {failed ? <p className="mr-notice mr-notice-error" role="alert">{m.failed}</p> : !full ? <p className="mr-muted" role="status">{m.loading}</p> : (
            <>
              <section aria-label={m.rates}>
                <h3 className="mr-subtitle">{m.rates}</h3>
                {full.result.exchangeRates.length === 0 ? <p className="mr-muted">{m.noRates}</p> : (
                  <ul className="mr-rates">
                    {full.result.exchangeRates.map((rate, i) => <li key={i}>{fill(m.rate, { from: rate.from, to: rate.to, rate: rate.rate, on: formatDay(rate.on), source: rate.source })}</li>)}
                  </ul>
                )}
              </section>
              {View ? <View definition={full.definition} result={full.result} mode="screen" locale={locale} /> : <StoredResult snapshot={full} locale={locale} />}
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** Used only when the shared ReportView is not wired in: the stored datasets, read-only. */
function StoredResult({ snapshot, locale }: { snapshot: Snapshot; locale: string }) {
  const ctx = { currency: snapshot.result.currency, exponent: snapshot.result.exponent, locale };
  return (
    <div className="mr-stored">
      {snapshot.definition.blocks.map((block) => {
        const data = snapshot.result.blocks[block.id];
        if (!data || !("columns" in data)) return null;
        return (
          <div key={block.id} className="mr-table-wrap">
            <table className="mr-table">
              <caption>{block.title ?? block.id}</caption>
              <thead><tr>{data.columns.map((column) => <th key={column.key} scope="col">{column.ref}</th>)}</tr></thead>
              <tbody>
                {data.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, c) => <td key={c}>{typeof cell === "number" ? studio.formatValue(cell, data.columns[c]?.unit === "ratio" ? "percent" : data.columns[c]?.unit, ctx) : cell ?? "—"}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
