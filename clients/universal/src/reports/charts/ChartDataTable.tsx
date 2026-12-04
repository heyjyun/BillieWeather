// The accessible alternative to every chart, and the renderer of the table and pivot visualizations:
// a real <table> with a <caption>, scoped headers and right-aligned tabular numbers. Rows are
// keyboard-focusable and drill down on Enter/Space, the same as clicking a chart mark.
import { useMemo, type KeyboardEvent } from "react";
// Deep import: the @billie/reporting root also re-exports the export engine (pdf-lib), which charts must not bundle.
import * as studio from "../../../../../packages/reporting/src/studio";
import { formatFull, keyLabel, mergeLabels, resolveColumns, unitOf, type ChartLabels } from "./model";

type Dataset = studio.Dataset;
type Query = studio.Query;

export interface ChartDataTableProps {
  query: Query;
  dataset: Dataset;
  currency: string;
  exponent: number;
  locale: string;
  caption: string;
  labels?: Partial<ChartLabels>;
  /** Pivot: first dimension down, second across, one metric in the cells. */
  pivot?: boolean;
  onDrill?: (rowIndex: number) => void;
  id?: string;
}

export function ChartDataTable(props: ChartDataTableProps) {
  const { query, dataset, currency, exponent, locale, caption, pivot, onDrill, id } = props;
  const labels = useMemo(() => mergeLabels(props.labels), [props.labels]);
  const fmt = { currency, exponent, locale };
  const columns = useMemo(() => resolveColumns(query, dataset), [query, dataset]);
  const drillable = Boolean(onDrill);
  const rowProps = (rowIndex: number) => drillable ? {
    tabIndex: 0,
    className: "rc-table-row rc-table-row--drill",
    onClick: () => onDrill?.(rowIndex),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onDrill?.(rowIndex); }
    },
  } : { className: "rc-table-row" };

  if (pivot && columns.dims.length === 2 && columns.metrics.length >= 1) {
    const metric = columns.metrics[0];
    const rowsKeys: string[] = [];
    const colKeys: string[] = [];
    const cells = new Map<string, { value: number | null; rowIndex: number }>();
    dataset.rows.forEach((row, rowIndex) => {
      const a = String(row[columns.dims[0].index] ?? "");
      const b = String(row[columns.dims[1].index] ?? "");
      if (!rowsKeys.includes(a)) rowsKeys.push(a);
      if (!colKeys.includes(b)) colKeys.push(b);
      const value = row[metric.index];
      cells.set(JSON.stringify([a, b]), { value: typeof value === "number" ? value : null, rowIndex });
    });
    return (
      <div className="rc-table-wrap">
        <table className="rc-table" id={id}>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{labels.dimension(columns.dims[0].ref.id)}</th>
              {colKeys.map((key) => <th scope="col" key={key} className="rc-num">{keyLabel(columns.dims[1].ref, key, labels, locale)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rowsKeys.map((a) => (
              <tr key={a} className="rc-table-row">
                <th scope="row">{keyLabel(columns.dims[0].ref, a, labels, locale)}</th>
                {colKeys.map((b) => {
                  const cell = cells.get(JSON.stringify([a, b]));
                  const text = formatFull(cell?.value ?? null, metric.unit, fmt);
                  return (
                    <td key={b} className="rc-num">
                      {cell && drillable ? <button type="button" className="rc-cell-button" onClick={() => onDrill?.(cell.rowIndex)}>{text}</button> : text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const headers = dataset.columns.map((column) => {
    if (column.kind === "dimension") return labels.dimension(column.ref);
    if (column.kind === "comparison") return labels.comparisonOf(labels.metric(column.ref));
    if (column.kind === "change") return `${labels.metric(column.ref)} · ${labels.change}`;
    return labels.metric(column.ref);
  });
  const firstDim = dataset.columns.findIndex((column) => column.kind === "dimension");
  return (
    <div className="rc-table-wrap">
      <table className="rc-table" id={id}>
        <caption>{caption}</caption>
        <thead>
          <tr>{dataset.columns.map((column, i) => <th scope="col" key={column.key} className={column.kind === "dimension" ? undefined : "rc-num"}>{headers[i]}</th>)}</tr>
        </thead>
        <tbody>
          {dataset.rows.map((row, rowIndex) => (
            <tr key={rowIndex} {...rowProps(rowIndex)}>
              {dataset.columns.map((column, c) => {
                if (column.kind === "dimension") {
                  const dim = columns.dims.find((entry) => entry.index === c);
                  const text = keyLabel(dim?.ref ?? { id: column.ref as studio.DimensionId }, String(row[c] ?? ""), labels, locale);
                  return c === firstDim ? <th scope="row" key={column.key}>{text}</th> : <td key={column.key}>{text}</td>;
                }
                const value = typeof row[c] === "number" ? (row[c] as number) : null;
                return <td key={column.key} className="rc-num">{formatFull(value, unitOf(column), fmt, column.kind === "change")}</td>;
              })}
            </tr>
          ))}
        </tbody>
        {Object.keys(dataset.totals).length > 0 && columns.dims.length > 0 ? (
          <tfoot>
            <tr>
              {dataset.columns.map((column, c) => {
                if (column.kind === "dimension") return c === firstDim ? <th scope="row" key={column.key}>{labels.total}</th> : <td key={column.key} />;
                const total = dataset.totals[column.key] ?? (column.kind === "metric" ? dataset.totals[column.ref] : undefined);
                return <td key={column.key} className="rc-num">{total === undefined ? "" : formatFull(total, unitOf(column), fmt)}</td>;
              })}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
