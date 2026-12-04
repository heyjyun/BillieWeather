// The contextual block inspector: basic fields first (title, annotation, content), advanced chart options in
// an expander. Lives in the Builder's content area as a collapsible region (never over the app sidebar).
import { useId } from "react";
import { studio } from "@billie/reporting";
import type { BuilderMessages } from "./messages";
import { blockLabel, issueText } from "./labels";
import { MetricPicker, QueryEditor, VisualizationPicker } from "./QueryEditor";
import type { VisualizationOption } from "./model";

type Block = studio.Block;

export interface InspectorProps {
  block: Block | null;
  m: BuilderMessages;
  issues: studio.Issue[];
  vizOptions: (query: studio.Query) => VisualizationOption[];
  onChange: (next: Block) => void;
  onVisualization: (block: Extract<Block, { type: "chart" }>, type: studio.VisualizationId) => void;
  exportFormats: studio.ExportFormatId[];
  onExportBlock: (block: Block, format: studio.ExportFormatId) => void;
}

export function Inspector({ block, m, issues, vizOptions, onChange, onVisualization, exportFormats, onExportBlock }: InspectorProps) {
  const id = useId();
  if (!block) return <p className="rb-muted">{m.ui.noSelection}</p>;
  const set = <K extends string>(key: K, value: unknown) => onChange({ ...block, [key]: value } as Block);
  const text = (key: "title" | "description", value: string) => set(key, value === "" ? undefined : value);

  return (
    <div className="rb-inspector-body">
      <h2 className="rb-inspector-heading">{m.blocks[block.type]} · {blockLabel(block, m)}</h2>
      {issues.length > 0 && (
        <div className="rb-issues" role="alert">
          <strong>{m.ui.blockIssues}</strong>
          <ul>{issues.map((issue, i) => <li key={i}>{issueText(issue, m)}</li>)}</ul>
        </div>
      )}
      {block.type !== "divider" && (
        <div className="rb-field">
          <label htmlFor={`${id}-title`}>{m.ui.blockTitle}</label>
          <input id={`${id}-title`} type="text" maxLength={studio.LIMITS.titleLength} value={block.title ?? ""} onChange={(event) => text("title", event.target.value)} />
        </div>
      )}
      {block.type === "heading" && (
        <div className="rb-field-group">
          <div className="rb-field">
            <label htmlFor={`${id}-text`}>{m.ui.text}</label>
            <input id={`${id}-text`} type="text" maxLength={studio.LIMITS.titleLength} value={block.text} onChange={(event) => set("text", event.target.value)} />
          </div>
          <div className="rb-field">
            <label htmlFor={`${id}-level`}>{m.ui.headingLevel}</label>
            <select id={`${id}-level`} value={block.level} onChange={(event) => set("level", Number(event.target.value))}>
              {[1, 2, 3].map((level) => <option key={level} value={level}>H{level}</option>)}
            </select>
          </div>
        </div>
      )}
      {block.type === "text" && (
        <div className="rb-field">
          <label htmlFor={`${id}-body`}>{m.ui.text}</label>
          <textarea id={`${id}-body`} rows={6} maxLength={studio.LIMITS.textLength} value={block.text} onChange={(event) => set("text", event.target.value)} />
        </div>
      )}
      {block.type === "metric" && (
        <>
          <MetricPicker value={block.metrics} max={6} onChange={(metrics) => set("metrics", metrics)} m={m} legend={m.ui.metrics} />
          <label className="rb-check">
            <input type="checkbox" checked={block.comparison === true} onChange={(event) => set("comparison", event.target.checked || undefined)} />
            <span>{m.ui.showComparison}</span>
          </label>
        </>
      )}
      {(block.type === "chart" || block.type === "table" || block.type === "pivot") && (
        <QueryEditor query={block.query} onChange={(query) => set("query", query)} m={m} />
      )}
      {block.type === "chart" && (
        <>
          <VisualizationPicker options={vizOptions(block.query)} value={block.visualization.type} onChange={(type) => onVisualization(block, type)} m={m} />
          <details className="rb-advanced">
            <summary>{m.ui.advanced}</summary>
            <label className="rb-check">
              <input type="checkbox" checked={block.visualization.options?.legend ?? true}
                onChange={(event) => set("visualization", { ...block.visualization, options: { ...block.visualization.options, legend: event.target.checked } })} />
              <span>{m.ui.legend}</span>
            </label>
            <label className="rb-check">
              <input type="checkbox" checked={block.visualization.options?.dataLabels ?? false}
                onChange={(event) => set("visualization", { ...block.visualization, options: { ...block.visualization.options, dataLabels: event.target.checked } })} />
              <span>{m.ui.dataLabels}</span>
            </label>
            <div className="rb-field">
              <label htmlFor={`${id}-norm`}>{m.ui.normalize}</label>
              <select id={`${id}-norm`} value={block.visualization.options?.normalize ?? "none"}
                onChange={(event) => set("visualization", { ...block.visualization, options: { ...block.visualization.options, normalize: event.target.value } })}>
                <option value="none">{m.ui.normalizeNone}</option>
                <option value="percent_of_total">{m.ui.normalizePercent}</option>
                <option value="index_to_max">{m.ui.normalizeIndex}</option>
              </select>
            </div>
            {block.visualization.type === "sankey" && (
              <label className="rb-check">
                <input type="checkbox" checked={block.visualization.options?.conceptual ?? false}
                  onChange={(event) => set("visualization", { ...block.visualization, options: { ...block.visualization.options, conceptual: event.target.checked } })} />
                <span>{m.ui.conceptual}</span>
              </label>
            )}
          </details>
        </>
      )}
      {block.type === "transactions" && (
        <div className="rb-field">
          <label htmlFor={`${id}-limit`}>{m.ui.rows}</label>
          <input id={`${id}-limit`} type="number" min={1} max={studio.LIMITS.transactionRows} value={block.limit}
            onChange={(event) => set("limit", Math.max(1, Math.min(studio.LIMITS.transactionRows, Number(event.target.value) || 1)))} />
        </div>
      )}
      {block.type === "section" && (
        <div className="rb-field">
          <label htmlFor={`${id}-section`}>{m.ui.section}</label>
          <select id={`${id}-section`} value={block.section} onChange={(event) => set("section", event.target.value)}>
            {studio.SECTIONS.map((section) => <option key={section} value={section}>{m.sections[section]}</option>)}
          </select>
        </div>
      )}
      {block.type === "ai_commentary" && <p className="rb-muted">{m.ui.aiPlaceholderBlock}</p>}
      {block.type !== "divider" && (
        <div className="rb-field">
          <label htmlFor={`${id}-desc`}>{m.ui.blockDescription}</label>
          <textarea id={`${id}-desc`} rows={3} maxLength={studio.LIMITS.titleLength * 4} value={block.description ?? ""} onChange={(event) => text("description", event.target.value)} />
        </div>
      )}
      {exportFormats.length > 0 && (block.type === "chart" || block.type === "table" || block.type === "pivot" || block.type === "metric") && (
        <BlockExport formats={exportFormats} m={m} onExport={(format) => onExportBlock(block, format)} />
      )}
    </div>
  );
}

function BlockExport({ formats, m, onExport }: { formats: studio.ExportFormatId[]; m: BuilderMessages; onExport: (format: studio.ExportFormatId) => void }) {
  const id = useId();
  return (
    <form className="rb-inline-actions" onSubmit={(event) => {
      event.preventDefault();
      onExport(new FormData(event.currentTarget).get("format") as studio.ExportFormatId);
    }}>
      <div className="rb-field">
        <label htmlFor={`${id}-fmt`}>{m.ui.exportFormat}</label>
        <select id={`${id}-fmt`} name="format" defaultValue={formats[0]}>
          {formats.map((format) => <option key={format} value={format}>{format.toUpperCase()}</option>)}
        </select>
      </div>
      <button type="submit" className="rb-button">{m.ui.exportBlock}</button>
    </form>
  );
}
