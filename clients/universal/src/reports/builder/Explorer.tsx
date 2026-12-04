// Visual Explorer (inside the Builder): pick one metric and one dimension and switch chart types live. The
// explorer's data definition only changes with the metric/dimension, so switching the chart type reuses the
// computed result. "Add to report" turns the current view into a regular chart block.
import { useId, useMemo, useState } from "react";
import { studio } from "@billie/reporting";
import type { ReportsBackend } from "../backend";
import type { ReportsIntegrations } from "./integrations";
import type { BuilderMessages } from "./messages";
import { DimensionPicker, VisualizationPicker } from "./QueryEditor";

export function Explorer({ backend, integrations, m, base, onAdd }: {
  backend: ReportsBackend; integrations: ReportsIntegrations; m: BuilderMessages;
  base: Pick<studio.ReportDefinition, "period" | "comparison" | "currency" | "filters">;
  onAdd: (block: { query: studio.Query; visualization: studio.VisualizationSpec }) => void;
}) {
  const id = useId();
  const [metric, setMetric] = useState<studio.MetricId>("total_spending");
  const [dimension, setDimension] = useState<studio.DimensionRef>({ id: "category", level: 1 });
  const query = useMemo<studio.Query>(() => ({ metrics: [metric], dimensions: [dimension], sort: dimension.id === "date" ? undefined : { by: "value", direction: "desc" } }), [metric, dimension]);
  const options = useMemo(() => integrations.compatibleVisualizations(query), [integrations, query]);
  const [chosen, setChosen] = useState<studio.VisualizationId>("bar");
  const type = options.find((option) => option.id === chosen)?.ok ? chosen : options.find((option) => option.ok)?.id ?? "table";
  // Data definition: identity changes with the query only, never with the chart type.
  const dataDefinition = useMemo<studio.ReportDefinition>(() => ({
    schema: studio.REPORT_SCHEMA, title: m.ui.explorer, period: base.period, comparison: base.comparison, currency: base.currency, filters: base.filters,
    blocks: [{ id: "explore", type: "chart", query, visualization: { type: "table" } }],
  }), [base.period, base.comparison, base.currency, base.filters, query, m.ui.explorer]);
  const state = integrations.useReport(backend, dataDefinition);
  const viewDefinition = useMemo(() => ({ ...dataDefinition, blocks: [{ id: "explore", type: "chart" as const, query, visualization: { type } }] }), [dataDefinition, query, type]);
  const View = integrations.ReportView;

  return (
    <div className="rb-explorer">
      <p className="rb-muted">{m.ui.explorerHelp}</p>
      <div className="rb-field-group">
        <div className="rb-field">
          <label htmlFor={`${id}-metric`}>{m.ui.metrics}</label>
          <select id={`${id}-metric`} value={metric} onChange={(event) => setMetric(event.target.value as studio.MetricId)}>
            {studio.METRICS.map((entry) => <option key={entry.id} value={entry.id}>{m.metrics[entry.id]}</option>)}
          </select>
        </div>
        <DimensionPicker label={m.ui.dimension} value={dimension} onChange={(ref) => ref && setDimension(ref)} m={m} allowNone={false} />
      </div>
      <VisualizationPicker options={options} value={type} onChange={setChosen} m={m} legend={m.ui.chartType} />
      <div className="rb-explorer-view" aria-busy={state.loading || undefined}>
        {View && state.result ? <View definition={viewDefinition} result={state.result} mode="screen" locale={backend.locale()} />
          : <p className="rb-muted">{state.loading ? m.ui.computing : state.error ? m.ui.previewError : m.ui.previewUnavailable}</p>}
      </div>
      <div className="rb-inline-actions">
        <button type="button" className="rb-button" onClick={() => onAdd({ query, visualization: { type } })}>{m.ui.addToReport}</button>
      </div>
    </div>
  );
}
