// Metrics, grouping (dimension, granularity, category level), sort/top and visualization choice for one
// query. Incompatible visualizations stay visible but disabled, each with the reason (registry rules).
import { useId } from "react";
import { studio } from "@billie/reporting";
import { fill, type BuilderMessages } from "./messages";
import { reasonText } from "./labels";
import type { VisualizationOption } from "./model";

type Query = studio.Query;
type DimensionRef = studio.DimensionRef;

const GRANULARITIES: studio.Granularity[] = ["day", "week", "month", "quarter", "year"];

export function MetricPicker({ value, onChange, m, legend, max = studio.LIMITS.metricsPerQuery }: {
  value: studio.MetricId[]; onChange: (next: studio.MetricId[]) => void; m: BuilderMessages; legend: string; max?: number;
}) {
  return (
    <fieldset className="rb-fieldset">
      <legend>{legend}</legend>
      <div className="rb-checks">
        {studio.METRICS.map((entry) => {
          const checked = value.includes(entry.id);
          return (
            <label key={entry.id} className="rb-check">
              <input type="checkbox" checked={checked} disabled={!checked && value.length >= max}
                onChange={() => onChange(checked ? value.filter((id) => id !== entry.id) : [...value, entry.id])} />
              <span>{m.metrics[entry.id]}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function DimensionPicker({ label, value, onChange, m, allowNone }: {
  label: string; value: DimensionRef | undefined; onChange: (next: DimensionRef | undefined) => void; m: BuilderMessages; allowNone: boolean;
}) {
  const id = useId();
  return (
    <div className="rb-field-group">
      <div className="rb-field">
        <label htmlFor={`${id}-dim`}>{label}</label>
        <select id={`${id}-dim`} value={value?.id ?? ""} onChange={(event) => {
          const next = event.target.value as studio.DimensionId | "";
          if (!next) return onChange(undefined);
          onChange(next === "date" ? { id: next, granularity: "month" } : next === "category" ? { id: next, level: 1 } : { id: next });
        }}>
          {allowNone && <option value="">{m.ui.none}</option>}
          {studio.DIMENSIONS.map((entry) => <option key={entry.id} value={entry.id}>{m.dimensions[entry.id]}</option>)}
        </select>
      </div>
      {value?.id === "date" && (
        <div className="rb-field">
          <label htmlFor={`${id}-gran`}>{m.ui.granularity}</label>
          <select id={`${id}-gran`} value={value.granularity ?? "month"} onChange={(event) => onChange({ ...value, granularity: event.target.value as studio.Granularity })}>
            {GRANULARITIES.map((g) => <option key={g} value={g}>{m.granularities[g]}</option>)}
          </select>
        </div>
      )}
      {value?.id === "category" && (
        <div className="rb-field">
          <label htmlFor={`${id}-level`}>{m.ui.categoryLevel}</label>
          <select id={`${id}-level`} value={String(value.level ?? 1)} onChange={(event) => onChange({ ...value, level: event.target.value === "leaf" ? "leaf" : (Number(event.target.value) as 1 | 2) })}>
            <option value="1">{m.ui.levelTop}</option>
            <option value="2">{m.ui.levelSecond}</option>
            <option value="leaf">{m.ui.levelLeaf}</option>
          </select>
        </div>
      )}
    </div>
  );
}

export function VisualizationPicker({ options, value, onChange, m, legend }: {
  options: VisualizationOption[]; value: studio.VisualizationId; onChange: (next: studio.VisualizationId) => void; m: BuilderMessages; legend?: string;
}) {
  const name = useId();
  return (
    <fieldset className="rb-fieldset">
      <legend>{legend ?? m.ui.visualization}</legend>
      <div className="rb-viz-grid" role="radiogroup" aria-label={legend ?? m.ui.visualization}>
        {options.map((option) => {
          const reasonId = `${name}-${option.id}-reason`;
          return (
            <label key={option.id} className="rb-viz" data-disabled={!option.ok || undefined}>
              <input type="radio" name={name} value={option.id} checked={value === option.id} disabled={!option.ok}
                aria-describedby={option.ok ? undefined : reasonId} onChange={() => onChange(option.id)} />
              <span className="rb-viz-name">{m.visualizations[option.id]}</span>
              {!option.ok && (
                <span id={reasonId} className="rb-viz-reason">
                  {fill(m.ui.unavailableBecause, { reason: option.reasons.map((code) => reasonText(code, m)).join("; ") })}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Grouping and ordering controls shared by chart, table and pivot blocks. */
export function QueryEditor({ query, onChange, m }: { query: Query; onChange: (next: Query) => void; m: BuilderMessages }) {
  const id = useId();
  const setDim = (index: 0 | 1, ref: DimensionRef | undefined) => {
    const dims = [...query.dimensions];
    if (ref) dims[index] = ref;
    else dims.splice(index, index === 0 ? dims.length : 1);
    onChange({ ...query, dimensions: dims.filter(Boolean).slice(0, 2) });
  };
  return (
    <div className="rb-query">
      <MetricPicker value={query.metrics} onChange={(metrics) => onChange({ ...query, metrics })} m={m} legend={m.ui.metrics} />
      <DimensionPicker label={m.ui.dimension} value={query.dimensions[0]} onChange={(ref) => setDim(0, ref)} m={m} allowNone />
      {query.dimensions[0] && <DimensionPicker label={m.ui.secondDimension} value={query.dimensions[1]} onChange={(ref) => setDim(1, ref)} m={m} allowNone />}
      <div className="rb-field-group">
        <div className="rb-field">
          <label htmlFor={`${id}-sort`}>{m.ui.sortBy}</label>
          <select id={`${id}-sort`} value={query.sort ? `${query.sort.by}:${query.sort.direction}` : ""} onChange={(event) => {
            const [by, direction] = event.target.value.split(":") as ["label" | "value", "asc" | "desc"];
            onChange({ ...query, sort: event.target.value ? { by, direction } : undefined });
          }}>
            <option value="">{m.ui.none}</option>
            <option value="value:desc">{m.ui.sortValue} · {m.ui.sortDesc}</option>
            <option value="value:asc">{m.ui.sortValue} · {m.ui.sortAsc}</option>
            <option value="label:asc">{m.ui.sortLabel} · {m.ui.sortAsc}</option>
            <option value="label:desc">{m.ui.sortLabel} · {m.ui.sortDesc}</option>
          </select>
        </div>
        <div className="rb-field">
          <label htmlFor={`${id}-top`}>{m.ui.topN}</label>
          <input id={`${id}-top`} type="number" min={1} max={studio.LIMITS.topN} value={query.top?.n ?? ""} onChange={(event) => {
            const n = Number(event.target.value);
            onChange({ ...query, top: event.target.value && Number.isInteger(n) ? { n, other: query.top?.other ?? true } : undefined });
          }} />
        </div>
      </div>
      {query.top && (
        <label className="rb-check">
          <input type="checkbox" checked={query.top.other} onChange={(event) => onChange({ ...query, top: { ...query.top!, other: event.target.checked } })} />
          <span>{m.ui.foldOther}</span>
        </label>
      )}
      <label className="rb-check">
        <input type="checkbox" checked={query.comparison === true} onChange={(event) => onChange({ ...query, comparison: event.target.checked || undefined })} />
        <span>{m.ui.showComparison}</span>
      </label>
    </div>
  );
}
