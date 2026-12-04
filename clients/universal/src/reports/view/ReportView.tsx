// The one renderer of a finished report: (definition, result, mode) → a readable, professionally formatted
// document. Used by the General Report, the Library preview, the Builder preview and snapshot views, on
// screen and in print. It renders every block type and the standard sections from their datasets; it never
// computes a figure (the engine did) and never invents one: a section without data is omitted and listed
// with the reason, a chart that would mislead is not drawn.
import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import { studio } from "@billie/reporting";
import { ChartDataTable, ReportChart } from "../deps";
import { useReportsText, type ReportsText } from "../i18n";
import { FormatMenu } from "../ui/controls";
import type { ReportErrorKind } from "../useReport";
import { cellText, chartDataset, columnLabel, formatNumber, isNumericColumn, noteText, rangeText, unitOf, type FormatContext } from "./format";
import { SECTION_DATASET_ORDER, datasetView } from "./sectionSpecs";

type ReportDefinition = studio.ReportDefinition;
type ReportResult = studio.ReportResult;
type Dataset = studio.Dataset;
type SectionResult = studio.SectionResult;
type Block = studio.Block;

export type ReportViewState = "ready" | "loading" | "empty" | "error" | "offline" | "disabled";

export interface ReportViewProps {
  definition: ReportDefinition;
  result: ReportResult | null;
  mode: "screen" | "print";
  /** Accepted for the Builder integration shape; the view follows the app locale. */
  locale?: string;
  loading?: boolean;
  error?: ReportErrorKind | null;
  disabled?: boolean;
  onRetry?: () => void;
  /** Optional AI commentary for the General Report (not part of the definition). */
  commentary?: { text: string; layer: "S2" | "S3" } | null;
  /** Rendered under the header (toolbar-dependent notices). */
  notice?: ReactNode;
  /** Hide the document header (the host already shows the title). */
  hideHeader?: boolean;
  /** Rows shown per table before "show more" on screen. */
  tableRows?: number;
  /**
   * Per-block export (screen mode only): each chart, table and section dataset gets an Export menu with the
   * registry's block-scoped formats that fit it (images only for charts). `dataset` is the section dataset key.
   */
  onExportBlock?: (blockId: string, format: studio.ExportFormatId, dataset?: string) => void;
  exportBusy?: boolean;
}

/** Block-scoped formats (registry/exports.json), images only where a chart is drawn. */
const BLOCK_FORMATS = studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("block")).map((entry) => entry.id);
const TABLE_FORMATS = BLOCK_FORMATS.filter((id) => id !== "png" && id !== "svg");
export function blockExportFormats(chart: boolean): studio.ExportFormatId[] { return chart ? BLOCK_FORMATS : TABLE_FORMATS; }

type ExportHook = { onExport?: (format: studio.ExportFormatId, dataset?: string) => void; busy?: boolean };

function BlockExport({ name, chart, dataset, ctx, hook }: { name: string; chart: boolean; dataset?: string; ctx: FormatContext; hook: ExportHook }) {
  if (!hook.onExport) return null;
  const onExport = hook.onExport;
  return (
    <div className="rs-block-export">
      <FormatMenu compact formats={blockExportFormats(chart)} t={ctx.t} busy={hook.busy} label={ctx.t.c.toolbar.exportBlock}
        ariaLabel={ctx.t.f(ctx.t.c.toolbar.exportBlockNamed, { name })} onSelect={(format) => onExport(format, dataset)} />
    </div>
  );
}

const isSection = (value: Dataset | SectionResult | undefined): value is SectionResult => Boolean(value && "section" in value);
const pointMetric = (id: string) => studio.metric(id)?.kind === "balance";

export function ReportView(props: ReportViewProps) {
  const t = useReportsText();
  const { definition, result, mode } = props;
  const ctx: FormatContext = useMemo(() => ({ currency: result?.currency ?? "USD", exponent: result?.exponent ?? 2, locale: t.locale, t }), [result?.currency, result?.exponent, t]);
  const state: ReportViewState = props.disabled ? "disabled" : props.error === "offline" ? "offline" : props.error ? "error" : !result ? "loading" : "ready";
  const titleId = useId();

  if (state === "disabled") return <StateMessage tone="neutral" title={t.c.states.disabled} />;
  if (state === "offline" || state === "error") {
    return (
      <StateMessage tone="error" title={state === "offline" ? t.c.states.offline : t.c.states.error}>
        {props.onRetry ? <button type="button" className="bw-button bw-button-outline rs-control" onClick={props.onRetry}>{t.c.states.retry}</button> : null}
      </StateMessage>
    );
  }
  if (state === "loading" || !result) return <ReportSkeleton label={t.c.states.loading} blocks={definition.blocks.length} />;

  const exporter = mode === "screen" ? props.onExportBlock : undefined;
  const hookFor = (blockId: string): ExportHook => ({ onExport: exporter ? (format, dataset) => exporter(blockId, format, dataset) : undefined, busy: props.exportBusy });
  const omitted: Array<{ block: Block; notes: string[] }> = [];
  const rendered: ReactNode[] = [];
  let quality: ReactNode = null;
  for (const block of definition.blocks) {
    const data = result.blocks[block.id];
    if (block.type === "section") {
      if (!isSection(data) || !data.datasets) { omitted.push({ block, notes: (isSection(data) ? data.notes : []).map((note) => noteText(note, ctx)) }); continue; }
      const node = <SectionView key={block.id} block={block} section={data} result={result} ctx={ctx} mode={mode} tableRows={props.tableRows} hook={hookFor(block.id)} />;
      if (block.section === "data_quality") { quality = node; continue; }
      rendered.push(node);
      continue;
    }
    rendered.push(<BlockView key={block.id} block={block} data={data} result={result} ctx={ctx} mode={mode} tableRows={props.tableRows} hook={hookFor(block.id)} />);
  }
  const empty = rendered.length === 0;
  const incomplete = result.quality.missingRates > 0 || result.quality.truncated;

  return (
    <article className={`rs-report rs-report--${mode}`} aria-labelledby={titleId} aria-busy={props.loading ? true : undefined} data-stale={props.loading ? "true" : undefined}>
      {props.hideHeader ? <h2 id={titleId} className="bw-sr-only">{t.templateName(definition.template?.id ?? "", definition.title)}</h2> : (
        <header className="rs-report-header">
          <h2 id={titleId} className="rs-report-title">{definition.template && definition.title === studio.template(definition.template.id)?.definition.title ? t.templateName(definition.template.id, definition.title) : definition.title}</h2>
          <dl className="rs-report-meta">
            <div><dt>{t.c.report.period}</dt><dd>{rangeText(result.period, ctx)}</dd></div>
            {result.comparisonPeriod ? <div><dt>{t.x.comparison}</dt><dd>{rangeText(result.comparisonPeriod, ctx)}</dd></div> : null}
            <div><dt>{t.x.currency}</dt><dd>{result.currency}</dd></div>
          </dl>
          {mode === "print" ? <p className="rs-caption">{t.f(t.c.report.generated, { date: studio.formatDate(result.generatedAt.slice(0, 10), t.locale, "day") })}</p> : null}
        </header>
      )}
      {props.notice}
      {incomplete ? <p className="rs-callout rs-callout--warning" role="note">{t.c.states.partial}</p> : null}
      {empty ? (
        <StateMessage tone="neutral" title={t.c.states.emptyTitle}><p>{t.c.states.emptyBody}</p></StateMessage>
      ) : <div className="rs-blocks">{rendered}</div>}
      {props.commentary ? (
        <section className="rs-block rs-w-full rs-commentary" aria-label={t.c.ai.title}>
          <h3 className="rs-block-title">{t.c.ai.title}</h3>
          <p className="rs-commentary-text">{props.commentary.text}</p>
          <p className="rs-caption">{t.f(t.c.ai.disclosure, { layer: props.commentary.layer })}</p>
        </section>
      ) : null}
      {omitted.length > 0 ? (
        <section className="rs-omitted" aria-label={t.c.report.notIncluded}>
          <h3 className="rs-block-title">{t.c.report.notIncluded}</h3>
          <p className="rs-caption">{t.c.report.notIncludedBody}</p>
          <ul>
            {omitted.map(({ block, notes }) => (
              <li key={block.id}><strong>{block.type === "section" ? t.x.sections[block.section] : block.title ?? block.id}</strong>{notes.length ? `: ${notes.join(" ")}` : ""}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {quality}
    </article>
  );
}

// ------------------------------------------------------------------------------------------------
// Blocks

interface BlockProps { block: Block; data: Dataset | SectionResult | undefined; result: ReportResult; ctx: FormatContext; mode: "screen" | "print"; tableRows?: number; hook: ExportHook }

function widthClass(block: Block): string {
  const width = "width" in block && block.width ? block.width : "full";
  return `rs-w-${width}`;
}

function BlockView({ block, data, result, ctx, mode, tableRows, hook }: BlockProps) {
  const { t } = ctx;
  const title = block.title ? <h3 className="rs-block-title">{block.title}</h3> : null;
  const description = block.description ? <p className="rs-caption">{block.description}</p> : null;
  switch (block.type) {
    case "heading": {
      const Tag = (`h${Math.min(4, block.level + 1)}`) as "h2" | "h3" | "h4";
      return <Tag className={`rs-heading rs-heading--${block.level} rs-w-full`}>{block.text}</Tag>;
    }
    case "text": return <div className="rs-block rs-w-full rs-text">{title}{block.text.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}</div>;
    case "divider": return <hr className="rs-divider rs-w-full" />;
    case "ai_commentary":
      if (!block.content) return null;
      return (
        <section className="rs-block rs-w-full rs-commentary">
          <h3 className="rs-block-title">{block.title ?? t.c.ai.title}</h3>
          <p className="rs-commentary-text">{block.content.text}</p>
          <p className="rs-caption">{t.f(t.c.ai.disclosure, { layer: block.content.layer })}</p>
        </section>
      );
    default: break;
  }
  const dataset = data && !isSection(data) ? data : null;
  if (!dataset) {
    return <section className={`rs-block ${widthClass(block)}`}>{title}<p className="rs-caption">{t.c.states.unavailable}</p></section>;
  }
  const notes = <Notes notes={dataset.notes} ctx={ctx} overlapping={dataset.overlapping} />;
  const blockName = block.title ?? (block.type === "transactions" ? t.c.datasets.transactions : t.c.datasets.items);
  const exportMenu = dataset.rows.length > 0 ? <BlockExport name={blockName} chart={block.type === "chart"} ctx={ctx} hook={hook} /> : null;
  switch (block.type) {
    case "metric":
      return <section className={`rs-block ${widthClass(block)}`}>{title}{description}<MetricCards dataset={dataset} result={result} ctx={ctx} />{notes}</section>;
    case "chart":
      return (
        <section className={`rs-block ${widthClass(block)}`}>
          {title}{description}
          {dataset.rows.length === 0 ? <p className="rs-caption">{t.c.report.noRows}</p> : (
            <ReportChart spec={block.visualization} query={block.query} dataset={chartDataset(dataset)} currency={ctx.currency} exponent={ctx.exponent} locale={ctx.locale} title={block.title} labels={t.chart} theme={mode === "print" ? "light" : undefined} />
          )}
          {notes}{exportMenu}
        </section>
      );
    case "table": case "pivot":
      return (
        <section className={`rs-block ${widthClass(block)}`}>
          {title}{description}
          {dataset.rows.length === 0 ? <p className="rs-caption">{t.c.report.noRows}</p> : (
            <div className="rs-table-scroll"><ChartDataTable query={block.query} dataset={chartDataset(dataset)} currency={ctx.currency} exponent={ctx.exponent} locale={ctx.locale} caption={block.title ?? t.c.datasets.items} labels={t.chart} pivot={block.type === "pivot"} /></div>
          )}
          {notes}{exportMenu}
        </section>
      );
    case "transactions":
      return <section className="rs-block rs-w-full">{title ?? <h3 className="rs-block-title">{t.c.datasets.transactions}</h3>}<DataTable dataset={dataset} ctx={ctx} caption={block.title ?? t.c.datasets.transactions} mode={mode} rows={tableRows} />{notes}{exportMenu}</section>;
    default: return null;
  }
}

// ------------------------------------------------------------------------------------------------
// Sections

function datasetOrder(section: string, datasets: Record<string, Dataset>): string[] {
  const preferred = SECTION_DATASET_ORDER[section] ?? studio.SECTION_DATASETS[section as studio.SectionId] ?? [];
  const keys = Object.keys(datasets);
  return [...preferred.filter((key) => keys.includes(key)), ...keys.filter((key) => !preferred.includes(key))];
}

function SectionView({ block, section, result, ctx, mode, tableRows, hook }: { block: Extract<Block, { type: "section" }>; section: SectionResult; result: ReportResult; ctx: FormatContext; mode: "screen" | "print"; tableRows?: number; hook: ExportHook }) {
  const { t } = ctx;
  const datasets = section.datasets ?? {};
  const headingId = useId();
  const name = block.title ?? t.x.sections[block.section];
  const keys = datasetOrder(block.section, datasets);
  const single = keys.length === 1;
  return (
    <section className="rs-section rs-w-full" aria-labelledby={headingId} data-section={block.section}>
      <h3 id={headingId} className="rs-section-title">{name}</h3>
      {block.section === "executive_summary" && datasets.kpis ? <SummaryText dataset={datasets.kpis} result={result} ctx={ctx} /> : null}
      {keys.map((key) => {
        const dataset = datasets[key];
        const view = datasetView(block.section, key);
        const subtitle = single || view.kind === "kpis" ? null : <h4 className="rs-dataset-title">{(t.c.datasets as Record<string, string>)[key] ?? key}</h4>;
        const asOf = view.pointInTime ? <p className="rs-caption rs-asof">{t.f(t.c.report.asOf, { date: studio.formatDate(result.period.end, ctx.locale, "day") })}</p> : null;
        let body: ReactNode;
        if (dataset.rows.length === 0) body = <p className="rs-caption">{t.c.report.noRows}</p>;
        else if (view.kind === "kpis") body = <MetricCards dataset={dataset} result={result} ctx={ctx} />;
        else if (view.kind === "chart" && view.query && view.visualization) {
          body = (
            <>
              <ReportChart spec={{ type: view.visualization }} query={view.query} dataset={chartDataset(dataset)} currency={ctx.currency} exponent={ctx.exponent} locale={ctx.locale} title={`${name} · ${(t.c.datasets as Record<string, string>)[key] ?? key}`} labels={t.chart} theme={mode === "print" ? "light" : undefined} height={mode === "print" ? 260 : undefined} />
              {mode === "print" ? <DataTable dataset={dataset} ctx={ctx} caption={(t.c.datasets as Record<string, string>)[key] ?? key} mode={mode} rows={tableRows} /> : null}
            </>
          );
        } else body = <DataTable dataset={dataset} ctx={ctx} caption={`${name} · ${(t.c.datasets as Record<string, string>)[key] ?? key}`} mode={mode} rows={tableRows} />;
        const drawn = view.kind === "chart" && Boolean(view.query && view.visualization);
        return (
          <div key={key} className="rs-dataset" data-dataset={key}>
            {subtitle}{asOf}{body}
            <Notes notes={dataset.notes} ctx={ctx} overlapping={dataset.overlapping} />
            {dataset.rows.length > 0 && view.kind !== "kpis" ? <BlockExport name={`${name} · ${(t.c.datasets as Record<string, string>)[key] ?? key}`} chart={drawn} dataset={key} ctx={ctx} hook={hook} /> : null}
          </div>
        );
      })}
      <Notes notes={section.notes} ctx={ctx} />
      {block.section === "data_quality" ? <Methodology result={result} ctx={ctx} mode={mode} /> : null}
    </section>
  );
}

function SummaryText({ dataset, result, ctx }: { dataset: Dataset; result: ReportResult; ctx: FormatContext }) {
  const { t } = ctx;
  const row = dataset.rows[0];
  if (!row) return null;
  const value = (id: string): number | null => {
    const index = dataset.columns.findIndex((column) => column.kind === "metric" && column.ref === id);
    const cell = index >= 0 ? row[index] : null;
    return typeof cell === "number" ? cell : null;
  };
  const money = (minor: number | null) => formatNumber(minor, "money", ctx);
  const income = value("total_income");
  const spending = value("total_spending");
  const surplus = value("surplus");
  const rate = value("savings_rate");
  const worth = value("net_worth");
  const sentences: string[] = [];
  if (income !== null && spending !== null) sentences.push(t.f(t.c.report.summaryLead, { range: rangeText(result.period, ctx), income: money(income), spending: money(spending) }));
  if (surplus !== null) sentences.push(surplus >= 0 ? t.f(t.c.report.summarySurplus, { amount: money(surplus) }) : t.f(t.c.report.summaryDeficit, { amount: money(-surplus) }));
  if (rate !== null) sentences.push(t.f(t.c.report.summaryRate, { rate: formatNumber(rate, "percent", ctx) }));
  if (worth !== null) sentences.push(t.f(t.c.report.summaryNetWorth, { date: studio.formatDate(result.period.end, ctx.locale, "day"), amount: money(worth) }));
  return sentences.length ? <p className="rs-summary">{sentences.join(" ")}</p> : null;
}

// ------------------------------------------------------------------------------------------------
// Figures and tables

function MetricCards({ dataset, result, ctx }: { dataset: Dataset; result: ReportResult; ctx: FormatContext }) {
  const { t } = ctx;
  const row = dataset.rows[0] ?? [];
  const metrics = dataset.columns.map((column, index) => ({ column, index })).filter(({ column }) => column.kind === "metric");
  const find = (kind: string, ref: string, suffix = "") => dataset.columns.findIndex((column) => column.kind === kind && column.ref === ref && column.key.endsWith(suffix));
  const asOf = t.f(t.c.report.asOf, { date: studio.formatDate(result.period.end, ctx.locale, "day") });
  return (
    <dl className="rs-kpis">
      {metrics.map(({ column, index }) => {
        const value = typeof row[index] === "number" ? (row[index] as number) : null;
        const unit = unitOf(column);
        const comparisonIndex = find("comparison", column.ref);
        const changeIndex = find("change", column.ref, "__change");
        const comparison = comparisonIndex >= 0 && typeof row[comparisonIndex] === "number" ? (row[comparisonIndex] as number) : null;
        const change = changeIndex >= 0 && typeof row[changeIndex] === "number" ? (row[changeIndex] as number) : null;
        const label = column.ref === "surplus" && value !== null && value < 0 ? t.c.report.deficit : columnLabel(column, t);
        const point = pointMetric(column.ref);
        return (
          <div className="rs-kpi" key={column.key} data-metric={column.ref}>
            <dt className="rs-kpi-label">{label}</dt>
            <dd className="rs-kpi-value" data-negative={value !== null && value < 0 ? "true" : undefined}>{formatNumber(value, unit, ctx)}</dd>
            <dd className="rs-kpi-context">{point ? asOf : t.c.report.periodMetric}</dd>
            {comparison !== null ? (
              <dd className="rs-kpi-change">
                {change === null || change === 0 ? t.c.report.unchanged : t.f(change > 0 ? t.c.report.up : t.c.report.down, { value: formatNumber(Math.abs(change), unit, ctx) })}
                {" · "}{t.f(t.c.report.previous, { value: formatNumber(comparison, unit, ctx) })}
              </dd>
            ) : null}
          </div>
        );
      })}
    </dl>
  );
}

export function DataTable({ dataset, ctx, caption, mode, rows }: { dataset: Dataset; ctx: FormatContext; caption: string; mode: "screen" | "print"; rows?: number }) {
  const { t } = ctx;
  const limit = mode === "print" ? 500 : rows ?? 25;
  const [expanded, setExpanded] = useState(false);
  const visible = dataset.columns.map((column, index) => ({ column, index })).filter(({ column }) => !column.key.endsWith("__key") && column.key !== "id");
  const shown = expanded ? dataset.rows : dataset.rows.slice(0, limit);
  const hidden = dataset.rows.length - shown.length;
  const totals = Object.keys(dataset.totals).length > 0 && !dataset.overlapping ? dataset.totals : null;
  return (
    <div className="rs-table-wrap">
      <div className="rs-table-scroll" tabIndex={0} role="region" aria-label={caption}>
        <table className="rs-table">
          <caption className="bw-sr-only">{caption}</caption>
          <thead>
            <tr>{visible.map(({ column }) => <th key={column.key} scope="col" className={isNumericColumn(column) ? "rs-num" : undefined}>{columnLabel(column, t)}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((row, r) => (
              <tr key={r}>
                {visible.map(({ column, index }, c) => {
                  const text = cellText(dataset, row, index, ctx);
                  const numeric = isNumericColumn(column);
                  const negative = numeric && typeof row[index] === "number" && (row[index] as number) < 0;
                  return c === 0
                    ? <th key={column.key} scope="row" className={numeric ? "rs-num" : undefined}>{text}</th>
                    : <td key={column.key} className={numeric ? "rs-num" : undefined} data-negative={negative ? "true" : undefined}>{text}</td>;
                })}
              </tr>
            ))}
          </tbody>
          {totals ? (
            <tfoot>
              <tr>
                {visible.map(({ column }, c) => {
                  const total = dataset.totals[column.key];
                  if (c === 0) return <th key={column.key} scope="row">{t.x.total}</th>;
                  return <td key={column.key} className={isNumericColumn(column) ? "rs-num" : undefined}>{total === undefined || column.kind !== "metric" ? "" : formatNumber(total, unitOf(column), ctx)}</td>;
                })}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {mode === "screen" && (hidden > 0 || expanded) && dataset.rows.length > limit ? (
        <button type="button" className="bw-link-button rs-more" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
          {expanded ? t.c.report.less : t.f(t.c.report.more, { count: hidden })}
        </button>
      ) : null}
    </div>
  );
}

function Notes({ notes, ctx, overlapping }: { notes: Array<{ key: string; params?: Record<string, string | number> }>; ctx: FormatContext; overlapping?: boolean }) {
  const texts = notes.map((note) => noteText(note, ctx));
  if (overlapping) texts.push(ctx.t.c.report.overlapping);
  if (!texts.length) return null;
  return <ul className="rs-notes">{texts.map((text, i) => <li key={i}>{text}</li>)}</ul>;
}

function Methodology({ result, ctx, mode }: { result: ReportResult; ctx: FormatContext; mode: "screen" | "print" }) {
  const { t } = ctx;
  const notes = result.quality.notes.map((key) => noteText({ key }, ctx));
  return (
    <div className="rs-methodology">
      <h4 className="rs-dataset-title">{t.c.report.methodologyTitle}</h4>
      {t.x.methodology.paragraphs.map((text, i) => <p key={i}>{text}</p>)}
      {notes.length ? <ul className="rs-notes">{notes.map((text, i) => <li key={i}>{text}</li>)}</ul> : null}
      <p className="rs-caption">
        {t.f(t.x.methodology.calculationVersion, { version: result.calculationVersion })}
        {" · "}{t.f(t.x.methodology.provider, { provider: t.x.methodology.providers[result.provider] })}
        {mode === "print" ? <Fragment>{" · "}{t.f(t.x.methodology.factsDigest, { digest: result.factsDigest.slice(0, 16) })}</Fragment> : null}
      </p>
      {result.exchangeRates.length ? (
        <p className="rs-caption">{t.x.exchangeRates.title}: {result.exchangeRates.slice(0, 12).map((rate) => `${rate.from}→${rate.to} ${rate.rate} (${studio.formatDate(rate.on, ctx.locale, "day")})`).join(" · ")}{result.exchangeRates.length > 12 ? " …" : ""}</p>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// States

export function StateMessage({ tone, title, children }: { tone: "neutral" | "error"; title: string; children?: ReactNode }) {
  return (
    <div className={`rs-state rs-state--${tone}`} role={tone === "error" ? "alert" : "status"}>
      <p className="rs-state-title">{title}</p>
      {children}
    </div>
  );
}

/** Stable-size placeholder while a report is prepared (no layout shift when it arrives). */
export function ReportSkeleton({ label, blocks = 4 }: { label: string; blocks?: number }) {
  const count = Math.max(2, Math.min(4, blocks));
  return (
    <div className="rs-skeleton" role="status" aria-live="polite">
      <span className="bw-sr-only">{label}</span>
      <div className="rs-skeleton-header" aria-hidden="true" />
      <div className="rs-skeleton-kpis" aria-hidden="true">{[0, 1, 2, 3].map((i) => <div key={i} className="rs-skeleton-kpi" />)}</div>
      {Array.from({ length: count }, (_, i) => <div key={i} className="rs-skeleton-block" aria-hidden="true" />)}
    </div>
  );
}

export type { ReportsText };
