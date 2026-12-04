// <ReportChart>: one report visualization on screen. The option comes from buildChartOption (pure), so
// switching visualization type only rebuilds the option from the same Dataset: nothing is fetched or
// recomputed. ECharts is loaded lazily (skeleton of the final size meanwhile), uses the SVG renderer,
// follows the document's light/dark theme (<html data-theme> or the OS setting, as tokens.css does),
// turns animation off under prefers-reduced-motion, resizes with its container and is disposed on
// unmount. Accessibility: the chart is role="img" with a summary aria-label; a visible button toggles
// a real data table (ChartDataTable) whose rows drill down by keyboard, like clicking a mark.
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
// Deep import: the @billie/reporting root also re-exports the export engine (pdf-lib), which charts must not bundle.
import * as studio from "../../../../../packages/reporting/src/studio";
import { ChartDataTable } from "./ChartDataTable";
import { mergeLabels, type ChartLabels } from "./model";
import { buildChart, kpiFigures, type ChartResult } from "./options";
import type { ChartTheme, ColorsFor } from "./palette";
import type { EChartsInstance } from "./echarts";
import "./charts.css";

export interface ReportChartProps {
  spec: studio.VisualizationSpec;
  query: studio.Query;
  dataset: studio.Dataset;
  currency: string;
  exponent: number;
  locale: string;
  title?: string;
  /** Plot height in px (default 320). The skeleton has the same size, so nothing jumps when it loads. */
  height?: number;
  onDrill?: (rowIndex: number) => void;
  labels?: Partial<ChartLabels>;
  colorsFor?: ColorsFor;
  /** Force a theme (exports, previews); default: the document's. */
  theme?: ChartTheme;
}

const DEFAULT_HEIGHT = 320;

function mediaQuery(query: string): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
}

function documentTheme(): ChartTheme {
  if (typeof document === "undefined") return "light";
  const forced = document.documentElement.getAttribute("data-theme");
  if (forced === "light" || forced === "dark") return forced;
  return mediaQuery("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
}

function subscribeTheme(callback: () => void): () => void {
  const media = mediaQuery("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", callback);
  const observer = typeof MutationObserver !== "undefined" && typeof document !== "undefined" ? new MutationObserver(callback) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => { media?.removeEventListener?.("change", callback); observer?.disconnect(); };
}

/** The document's current light/dark theme, updated live. */
export function useDocumentTheme(): ChartTheme {
  return useSyncExternalStore(subscribeTheme, documentTheme, () => "light");
}

function subscribeMotion(callback: () => void): () => void {
  const media = mediaQuery("(prefers-reduced-motion: reduce)");
  media?.addEventListener?.("change", callback);
  return () => media?.removeEventListener?.("change", callback);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, () => Boolean(mediaQuery("(prefers-reduced-motion: reduce)")?.matches), () => true);
}

/** Container width in px, rounded to 8 px so the option is not rebuilt on every pixel of a resize. */
function useWidth(): [(node: HTMLDivElement | null) => void, number | undefined] {
  const [width, setWidth] = useState<number | undefined>(undefined);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver((entries) => {
      const next = Math.round((entries[0]?.contentRect.width ?? 0) / 8) * 8;
      if (next > 0) setWidth((current) => (current === next ? current : next));
    });
    observer.current.observe(node);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, width];
}

export function ReportChart(props: ReportChartProps) {
  const { spec, query, dataset, currency, exponent, locale, title, onDrill, colorsFor } = props;
  const height = props.height ?? DEFAULT_HEIGHT;
  const documentThemeValue = useDocumentTheme();
  const theme = props.theme ?? documentThemeValue;
  const reducedMotion = useReducedMotion();
  const labels = useMemo(() => mergeLabels(props.labels), [props.labels]);
  const tableId = useId();
  const notesId = useId();
  const [tableOpen, setTableOpen] = useState(false);
  const [measure, width] = useWidth();

  // Only the option is rebuilt when the type, theme or labels change; the Dataset is used as given.
  const result: ChartResult = useMemo(
    () => buildChart({ spec, query, dataset, currency, exponent, locale, theme, title, colorsFor, labels: props.labels, animation: !reducedMotion, size: width ? { width, height } : undefined }),
    [spec, query, dataset, currency, exponent, locale, theme, title, colorsFor, props.labels, reducedMotion, width, height],
  );
  const caption = title ?? (result.kind === "refusal" ? labels.types[spec.type] ?? spec.type : result.summary);
  const table = (pivot: boolean) => (
    <ChartDataTable id={tableId} query={query} dataset={dataset} currency={currency} exponent={exponent} locale={locale} caption={caption} labels={props.labels} pivot={pivot} onDrill={onDrill} />
  );

  if (result.kind === "refusal") {
    return (
      <div className="rc-chart rc-chart--refused" role="note" data-refusal={result.codes.join(" ")}>
        <p className="rc-refusal">{labels.notes.refused}</p>
        {dataset.rows.length > 0 ? table(false) : null}
      </div>
    );
  }
  if (result.kind === "table") return <div className="rc-chart rc-chart--table">{table(result.type === "pivot")}</div>;

  const notes = result.notes.length ? (
    <ul className="rc-notes" id={notesId}>{result.notes.map((note) => <li key={note.key}>{note.text}</li>)}</ul>
  ) : null;
  const toggle = (
    <button type="button" className="rc-table-toggle" aria-expanded={tableOpen} aria-controls={tableId} onClick={() => setTableOpen((open) => !open)}>
      {tableOpen ? labels.hideTable : labels.showTable}
    </button>
  );

  if (spec.type === "kpi") {
    const figures = kpiFigures({ query, dataset, currency, exponent, locale, labels: props.labels });
    return (
      <div className="rc-chart rc-chart--kpi">
        {title ? <h3 className="rc-title">{title}</h3> : null}
        <dl className="rc-kpis" aria-label={result.summary}>
          {figures.map((figure) => (
            <div className="rc-kpi" key={figure.id}>
              <dt className="rc-kpi-label">{figure.label}</dt>
              <dd className="rc-kpi-value">{figure.value}</dd>
              {figure.change ? (
                <dd className="rc-kpi-change" data-direction={figure.direction ?? undefined}>
                  <span aria-hidden="true">{figure.direction === "up" ? "▲" : figure.direction === "down" ? "▼" : "■"} </span>
                  {figure.change}{figure.comparison ? ` · ${labels.comparisonOf(figure.comparison)}` : ""}
                </dd>
              ) : null}
            </div>
          ))}
        </dl>
        {notes}
      </div>
    );
  }

  return (
    <div className="rc-chart" ref={measure}>
      <EChartsView option={result.option} summary={result.summary} height={height} notesId={result.notes.length ? notesId : undefined} loadingLabel={labels.loading} onDrill={onDrill} />
      {notes}
      <div className="rc-actions">{toggle}</div>
      {tableOpen ? table(false) : null}
    </div>
  );
}

interface EChartsViewProps {
  option: ChartResult extends infer R ? (R extends { kind: "chart"; option: infer O } ? O : never) : never;
  summary: string;
  height: number;
  notesId?: string;
  loadingLabel: string;
  onDrill?: (rowIndex: number) => void;
}

function EChartsView({ option, summary, height, notesId, loadingLabel, onDrill }: EChartsViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsInstance | null>(null);
  const drill = useRef(onDrill);
  drill.current = onDrill;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | null = null;
    void import("./echarts").then(({ ensureEcharts }) => {
      if (disposed || !container.current) return;
      const echarts = ensureEcharts();
      const instance = echarts.init(container.current, null, { renderer: "svg" });
      chart.current = instance;
      instance.on("click", (params: { data?: unknown }) => {
        const rows = (params.data as { rows?: number[] } | undefined)?.rows;
        if (rows && rows.length === 1) drill.current?.(rows[0]);
      });
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => chart.current?.resize());
        observer.observe(container.current);
      }
      setReady(true);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    if (ready) chart.current?.setOption(option, { notMerge: true, lazyUpdate: false });
  }, [ready, option]);

  return (
    <div className="rc-plot" style={{ height }}>
      {!ready ? <div className="rc-skeleton" aria-hidden="true" data-testid="rc-skeleton" title={loadingLabel} /> : null}
      <div ref={container} className="rc-canvas" role="img" aria-label={summary} aria-describedby={notesId} aria-busy={!ready} tabIndex={0} />
    </div>
  );
}
