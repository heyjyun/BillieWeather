// The General Report tab: the registry's general_financial_report template as a readable report (not a
// dashboard), with a toolbar for the reporting period, comparison, currency, included sections, print
// preview and download. Preferences persist through backend.preferences/savePreferences. Works fully
// without an LLM; AI commentary is an optional button only when the backend offers it.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { studio } from "@billie/reporting";
import type { ReportPreferences, ReportsBackend } from "./backend";
import type { LoadFont } from "./deps";
import { downloadReport, reportFormats } from "./download";
import { useReportsText } from "./i18n";
import { ComparisonControl, CurrencyControl, FormatMenu, PeriodControl, SectionsControl } from "./ui/controls";
import { useReport } from "./useReport";
import { ReportView } from "./view/ReportView";

type ReportDefinition = studio.ReportDefinition;
type SectionId = studio.SectionId;

export const GENERAL_TEMPLATE = "general_financial_report";
export const DEFAULT_PREFERENCES: ReportPreferences = { period: { preset: "last_12_months" }, comparison: "previous_period", currency: "base", hiddenSections: [] };

/** The General Report definition for a person's preferences (hidden sections removed; data quality always kept). */
export function generalDefinition(preferences: ReportPreferences): ReportDefinition {
  const definition = studio.definitionFromTemplate(GENERAL_TEMPLATE);
  definition.period = preferences.period;
  definition.comparison = preferences.comparison;
  definition.currency = preferences.currency;
  definition.blocks = definition.blocks.filter((block) => block.type !== "section" || block.section === "data_quality" || !preferences.hiddenSections.includes(block.section));
  return definition;
}

export const GENERAL_SECTIONS: SectionId[] = studio.definitionFromTemplate(GENERAL_TEMPLATE).blocks.flatMap((block) => (block.type === "section" ? [block.section] : []));

export interface GeneralReportProps {
  backend: ReportsBackend;
  loadFont?: LoadFont;
  /** Rendered below the report (desktop: local business accounting; web: the server-rendered panel). */
  footer?: ReactNode;
  /** Opens the current General Report definition in the Report Builder. */
  onCustomize?: (definition: ReportDefinition) => void;
}

export function GeneralReport({ backend, loadFont, footer, onCustomize }: GeneralReportProps) {
  const t = useReportsText();
  const [preferences, setPreferences] = useState<ReportPreferences | null>(null);
  const [prefsFailed, setPrefsFailed] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [commentary, setCommentary] = useState<{ text: string; layer: "S2" | "S3"; basedOn: string } | null>(null);
  const [commentaryState, setCommentaryState] = useState<"idle" | "pending" | "unavailable">("idle");
  const today = backend.today();

  useEffect(() => {
    let live = true;
    backend.preferences().then((saved) => { if (live) setPreferences(saved ? { ...DEFAULT_PREFERENCES, ...saved } : DEFAULT_PREFERENCES); })
      .catch(() => { if (live) setPreferences(DEFAULT_PREFERENCES); });
    return () => { live = false; };
  }, [backend]);

  const update = useCallback((patch: Partial<ReportPreferences>) => {
    setPreferences((current) => {
      const next = { ...(current ?? DEFAULT_PREFERENCES), ...patch };
      backend.savePreferences(next).then(() => setPrefsFailed(false), () => setPrefsFailed(true));
      return next;
    });
  }, [backend]);

  const definition = useMemo(() => (preferences ? generalDefinition(preferences) : null), [preferences]);
  const report = useReport(backend, definition);
  const result = report.result;
  const base = report.facts?.currency ?? result?.currency ?? "USD";
  const currencies = useMemo(() => {
    const codes = new Set<string>([base]);
    for (const account of report.facts?.accounts ?? []) codes.add(account.originalCurrency);
    for (const rate of report.facts?.exchangeRates ?? []) codes.add(rate.from);
    return [...codes].filter((code) => /^[A-Z]{3}$/.test(code)).sort();
  }, [report.facts, base]);
  const factsEmpty = report.facts !== null && report.facts.transactions.length === 0 && !(report.facts.accounts?.length) && !(report.facts.balances?.length);

  useEffect(() => { if (commentary && result && commentary.basedOn !== result.factsDigest + result.period.end) setCommentary(null); }, [result, commentary]);

  /** Whole report (toolbar menu) or one block / section dataset (the view's per-block Export menus). */
  async function download(format: studio.ExportFormatId, blockId?: string, dataset?: string) {
    if (!definition || !result) return;
    setBusy(true);
    const names = t.c.formats as Record<string, string>;
    setStatus(t.f(t.c.toolbar.exporting, { format: names[format] ?? format }));
    const outcome = await downloadReport(backend, { definition, result, format, locale: t.locale, title: t.templateName(GENERAL_TEMPLATE, definition.title), labels: t.chart, blockId, dataset }, loadFont);
    setBusy(false);
    setStatus(outcome.status === "saved" ? t.f(t.c.toolbar.exported, { filename: outcome.filename })
      : outcome.status === "cancelled" ? t.c.toolbar.cancelled
      : outcome.code === "unsupported_format" ? t.c.toolbar.exportUnavailable
      : t.f(t.c.toolbar.exportFailed, { format: names[format] ?? format }));
  }

  async function addCommentary() {
    if (!backend.commentary || !definition || !result) return;
    setCommentaryState("pending");
    try {
      const reply = await backend.commentary({ definition, result, locale: t.locale });
      if (reply) { setCommentary({ ...reply, basedOn: result.factsDigest + result.period.end }); setCommentaryState("idle"); }
      else setCommentaryState("unavailable");
    } catch {
      setCommentaryState("unavailable");
    }
  }

  useEffect(() => {
    if (!printing) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setPrinting(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [printing]);

  if (!preferences || !definition) return <ReportView definition={studio.definitionFromTemplate(GENERAL_TEMPLATE)} result={null} mode="screen" />;

  const currencyNotice = preferences.currency !== "base" && preferences.currency !== base
    ? <p className="rs-callout" role="note">{t.f(t.c.toolbar.otherCurrency, { base, code: preferences.currency })}</p> : null;
  const view = (mode: "screen" | "print") => (
    <ReportView definition={definition} result={result} mode={mode} loading={report.loading} error={report.error} onRetry={report.refresh}
      commentary={commentary} notice={currencyNotice} exportBusy={busy} onExportBlock={(blockId, format, dataset) => { void download(format, blockId, dataset); }} />
  );

  if (printing) {
    return (
      <div className="rs-print-preview">
        <div className="rs-toolbar rs-print-toolbar" role="toolbar" aria-label={t.c.toolbar.print}>
          <button type="button" className="bw-button bw-button-dark rs-control" onClick={() => window.print()} disabled={!result}>{t.c.toolbar.printNow}</button>
          <button type="button" className="bw-button bw-button-outline rs-control" onClick={() => setPrinting(false)}>{t.c.toolbar.closePrint}</button>
        </div>
        <div className="rs-print-root">{view("print")}</div>
      </div>
    );
  }

  return (
    <div className="rs-general">
      <div className="rs-toolbar" role="group" aria-label={t.c.toolbar.label}>
        <PeriodControl value={preferences.period} today={today} t={t} onChange={(period) => update({ period })} />
        <ComparisonControl value={preferences.comparison} t={t} onChange={(comparison) => update({ comparison })} />
        <CurrencyControl value={preferences.currency} base={base} options={currencies} t={t} onChange={(currency) => update({ currency })} />
        <SectionsControl sections={GENERAL_SECTIONS} hidden={preferences.hiddenSections} t={t} onChange={(hiddenSections) => update({ hiddenSections })} />
        <div className="rs-toolbar-actions">
          {backend.commentary && result && !commentary ? (
            <button type="button" className="bw-button bw-button-outline rs-control" onClick={addCommentary} disabled={commentaryState === "pending"}>
              {commentaryState === "pending" ? t.c.ai.generating : t.c.ai.button}
            </button>
          ) : null}
          {onCustomize ? <button type="button" className="bw-button bw-button-outline rs-control" onClick={() => onCustomize(definition)}>{t.c.library.customize}</button> : null}
          <button type="button" className="bw-button bw-button-outline rs-control" onClick={() => setPrinting(true)} disabled={!result}>{t.c.toolbar.print}</button>
          <FormatMenu formats={reportFormats(definition)} onSelect={(format) => { void download(format); }} t={t} busy={busy || !result} />
        </div>
      </div>
      {prefsFailed ? <p className="rs-callout rs-callout--warning" role="status">{t.c.toolbar.prefsFailed}</p> : null}
      {commentaryState === "unavailable" ? <p className="rs-callout" role="status">{t.c.ai.unavailable}</p> : null}
      <p className="bw-sr-only" role="status" aria-live="polite">{status}</p>
      {status ? <p className="rs-caption rs-status" aria-hidden="true">{status}</p> : null}
      {factsEmpty && result ? (
        <div className="rs-state rs-state--neutral" role="status">
          <p className="rs-state-title">{t.c.states.emptyTitle}</p>
          <p>{t.c.states.emptyBody}</p>
        </div>
      ) : view("screen")}
      {footer ? <div className="rs-footer">{footer}</div> : null}
    </div>
  );
}
