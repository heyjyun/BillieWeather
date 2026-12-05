// Reports 2.0 — the schema-driven Report Builder (docs/architecture/reports-2.md). Manual Builder (from a
// registry template or from scratch) and Build with AI both produce the same Report Definition; an AI result
// is loaded into the Manual Builder and is fully editable. Layout: configuration column · editable canvas ·
// collapsible block inspector, with preview/save/export actions in one aligned row.
import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { studio } from "@billie/reporting";
import { ReportsBackendError, type ReportsBackend, type ResolveOutcome, type SavedReport } from "../backend";
import { builderMessages, fill, type BuilderMessages } from "./messages";
import { blockLabel, explanationText, issueText } from "./labels";
import {
  ADDABLE_BLOCKS, WIDTHS, addBlock, blankDefinition, dataKey, duplicateBlock, issuesByBlock, moveBlock, newBlock, nextBlockId, removeBlock,
  resizable, resizeBlock, updateBlock, type AddableBlock,
} from "./model";
import { exportAndRecord, useIntegrations, type ExportOutcome, type ReportsIntegrations } from "./integrations";
import { Inspector } from "./Inspector";
import { Explorer } from "./Explorer";
import "./builder.css";

type ReportDefinition = studio.ReportDefinition;
type Block = studio.Block;

export interface ReportBuilderProps {
  backend: ReportsBackend;
  initialDefinition?: ReportDefinition;
  /** A saved report or personal template to edit; its revision is loaded for the conflict check. */
  initialUuid?: string;
  /** A Build-with-AI request to run immediately on mount (a BillieCommand navigation.open deep link). */
  initialRequest?: string;
  onSaved?: (saved: SavedReport) => void;
  /** Workstream integrations (A/C/E/F); defaults come from context, then honest fallbacks. */
  integrations?: Partial<ReportsIntegrations>;
}

type Status = { tone: "info" | "success" | "error"; text: string; conflict?: boolean } | null;
/** `refinement`: the outcome modified the already-loaded definition in place (studio.refine) rather than
 * replacing it with an unrelated one (a template/AI match) — so discarding restores exactly what was there,
 * without disturbing `saved`/the dirty flag the way starting over from a brand-new report should. */
type AiState = { outcome: ResolveOutcome; previous: ReportDefinition | null; refinement?: boolean } | null;

const PRESETS: studio.PeriodPresetId[] = ["this_month", "last_month", "last_3_months", "last_6_months", "last_12_months", "year_to_date", "last_year", "all_time", "custom"];
const COMPARISONS: studio.ComparisonKind[] = ["none", "previous_period", "previous_year"];
const reportFormats = studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("report")).map((entry) => entry.id);
const blockFormats = studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("block")).map((entry) => entry.id);

export function ReportBuilder({ backend, initialDefinition, initialUuid, initialRequest, onSaved, integrations: override }: ReportBuilderProps) {
  const integrations = useIntegrations(override);
  const m = builderMessages(backend.locale());
  const id = useId();
  const [mode, setMode] = useState<"manual" | "ai">("manual");
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [definition, setDefinition] = useState<ReportDefinition | null>(initialDefinition ? structuredClone(initialDefinition) : null);
  const [saved, setSaved] = useState<SavedReport | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState<AiState>(null);
  const modified = useRef(false);

  // Editing a saved report: load its stored revision (and definition when none was passed).
  useEffect(() => {
    if (!initialUuid) return;
    let live = true;
    backend.listReports().then((list) => {
      const found = list.find((report) => report.uuid === initialUuid);
      if (!live || !found) return;
      setSaved(found);
      if (!initialDefinition) setDefinition(structuredClone(found.definition));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [backend, initialUuid, initialDefinition]);

  const validation = useMemo(() => (definition ? studio.validateDefinition(definition) : { ok: false, issues: [] }), [definition]);
  const byBlock = useMemo(() => (definition ? issuesByBlock(definition, validation.issues) : new Map<string, studio.Issue[]>()), [definition, validation]);

  // The result depends only on the data parts of the definition; visualization/text edits keep the same
  // object identity here, so switching a chart type never refetches or recomputes.
  const key = definition ? dataKey(definition) : "";
  const dataDefinition = useMemo(() => definition, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const report = integrations.useReport(backend, dataDefinition);

  const change = (next: ReportDefinition) => {
    setDefinition(next);
    setStatus(null);
    if (!modified.current) {
      modified.current = true;
      backend.signal("report_modified", { reportUuid: saved?.uuid, templateId: next.template?.id });
    }
  };
  const announce = (text: string) => setAnnouncement(text);
  const load = (next: ReportDefinition, reset = true) => {
    setDefinition(next);
    setSelected(next.blocks[0]?.id ?? null);
    setStatus(null);
    if (reset) { setSaved(null); modified.current = false; }
  };

  const startFromTemplate = (templateId: string) => {
    load(studio.definitionFromTemplate(templateId));
    setAi(null);
    backend.signal("template_selected", { templateId });
  };
  const startFromScratch = () => { load(blankDefinition(m.ui.untitled)); setAi(null); };

  // ---- Build with AI: Level 0/1 deterministic first, Level 2 only when insufficient, Level 3 explained.
  // Editing an already-loaded definition tries studio.refine() first — a deterministic modification of
  // THIS definition ("make this a pie chart", "only last quarter", "add income") — before falling back to
  // studio.resolve()/AI, which treat the text as naming a different report entirely. refine() itself
  // recognizes "switch to the cash flow report" as the latter (delegating to resolve() internally) and
  // returns level 2 ("not a refinement I understood") for anything else it can't place, so only its
  // confident outcomes (a successful change, or an explicit, explained refusal) short-circuit the rest.
  const buildWithAi = async (text: string) => {
    const request = text.trim();
    if (!request) return;
    setBusy(true);
    setStatus(null);
    try {
      const [reports, features] = await Promise.all([backend.listReports().catch(() => []), backend.features().catch(() => [])]);
      const personalTemplates = reports.filter((r) => r.kind === "template");
      let outcome: ResolveOutcome | null = null;
      let refinement = false;
      if (definition) {
        const refined = studio.refine(definition, request, { locale: backend.locale(), today: backend.today(), personalTemplates, features, blockId: selected ?? undefined });
        if (refined.level < 2 || refined.level === 3) { outcome = refined; refinement = refined.level < 2; }
      }
      if (outcome === null && integrations.resolve) {
        outcome = (await integrations.resolve(request, { locale: backend.locale(), today: backend.today(), personalTemplates, features })) ?? null;
      }
      const sufficient = outcome !== null && outcome.level < 2 && outcome.definition !== null;
      // Level 3 (from refine() or the client resolver) is an explicit, final refusal (unsupported
      // capability, unavailable data, not a report request) — never re-ask the server model something
      // already explained.
      const explicitlyRefused = outcome !== null && outcome.level === 3;
      if (!sufficient && !explicitlyRefused && backend.generateDefinition) {
        try {
          const generated = await backend.generateDefinition({ text: request, locale: backend.locale(), context: { templates: studio.TEMPLATES.map((t) => t.id) } });
          if (generated) { outcome = generated; refinement = false; }
        } catch {
          setStatus({ tone: "error", text: m.ui.aiFailed });
          return;
        }
      }
      if (!outcome) {
        setAi({ outcome: { level: 3, definition: null, explanation: { key: "no_match" } }, previous: null });
        setStatus({ tone: "info", text: m.ui.aiNoMatch });
        return;
      }
      if (outcome.level === 3 || !outcome.definition) {
        setAi({ outcome: { ...outcome, level: 3, definition: null }, previous: null });
        return;
      }
      if (!studio.validateDefinition(outcome.definition).ok) {
        setAi(null);
        setStatus({ tone: "error", text: m.ui.aiInvalid });
        backend.signal("report_rejected", { templateId: outcome.matched?.id });
        return;
      }
      setAi({ outcome, previous: definition, refinement });
      if (refinement) {
        // The same definition, tweaked: keep its saved/dirty identity, exactly like any other manual edit.
        change(outcome.definition);
      } else {
        const loaded: ReportDefinition = {
          ...structuredClone(outcome.definition),
          origin: { kind: outcome.level === 2 ? "ai" : outcome.definition.origin?.kind ?? "system", level: outcome.level as 0 | 1 | 2, command: outcome.definition.origin?.command },
        };
        load(loaded);
      }
      setMode("manual");
      if (outcome.matched?.kind === "system_template" || outcome.matched?.kind === "personal_template") backend.signal("template_selected", { templateId: outcome.matched.id });
    } finally {
      setBusy(false);
    }
  };
  // A deep-linked request (BillieCommand navigation.open) runs once on mount, like typing it into the AI panel.
  const ranInitialRequest = useRef(false);
  useEffect(() => {
    if (ranInitialRequest.current || !initialRequest) return;
    ranInitialRequest.current = true;
    setMode("ai");
    void buildWithAi(initialRequest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const discardAi = () => {
    if (!ai) return;
    backend.signal("report_rejected", { templateId: ai.outcome.matched?.id });
    // A refinement only ever changed the loaded definition in place: undo it exactly, without disturbing
    // `saved`/the dirty flag (load() would, since every other caller uses it to start over as a draft).
    if (ai.refinement && ai.previous) setDefinition(ai.previous);
    else if (ai.previous) load(ai.previous);
    else setDefinition(null);
    setAi(null);
  };

  // ---- Block operations (each announced for screen readers).
  const titleOf = (blockId: string) => {
    const block = definition?.blocks.find((b) => b.id === blockId);
    return block ? blockLabel(block, m) : "";
  };
  const add = (type: AddableBlock) => {
    if (!definition) return;
    const block = newBlock(definition, type, { heading: m.blocks.heading, text: m.blocks.text });
    change(addBlock(definition, block, selected));
    setSelected(block.id);
    announce(fill(m.ui.added, { title: blockLabel(block, m) }));
  };
  const move = (blockId: string, to: number) => {
    if (!definition) return;
    const next = moveBlock(definition, blockId, to);
    if (next === definition) return;
    change(next);
    const position = next.blocks.findIndex((b) => b.id === blockId) + 1;
    announce(fill(m.ui.moved, { title: titleOf(blockId), position, count: next.blocks.length }));
  };
  const remove = (blockId: string) => {
    if (!definition) return;
    const title = titleOf(blockId);
    const index = definition.blocks.findIndex((b) => b.id === blockId);
    const next = removeBlock(definition, blockId);
    change(next);
    setSelected(next.blocks[Math.min(index, next.blocks.length - 1)]?.id ?? null);
    announce(fill(m.ui.deleted, { title }));
  };
  const duplicate = (blockId: string) => {
    if (!definition) return;
    const { definition: next, id: copy } = duplicateBlock(definition, blockId);
    change(next);
    setSelected(copy);
    announce(fill(m.ui.duplicated, { title: titleOf(blockId) }));
  };
  const resize = (blockId: string, width: studio.BlockWidth) => {
    if (!definition) return;
    change(resizeBlock(definition, blockId, width));
    announce(fill(m.ui.resized, { title: titleOf(blockId), width: m.widths[width] }));
  };
  const setVisualization = (block: Extract<Block, { type: "chart" }>, type: studio.VisualizationId) => {
    if (!definition || block.visualization.type === type) return;
    change(updateBlock(definition, block.id, (b) => ({ ...b, visualization: { ...block.visualization, type } } as Block)));
    backend.signal("visualization_changed", { reportUuid: saved?.uuid, visualization: type });
  };

  // ---- Drag and drop (pointer); Move up/down buttons are the keyboard path.
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const onDragStart = (event: DragEvent, blockId: string) => {
    setDragging(blockId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", blockId);
  };
  const onDragOver = (event: DragEvent, index: number) => {
    if (!dragging) return;
    event.preventDefault();
    setDropIndex(index);
  };
  const onDrop = (event: DragEvent, index: number) => {
    event.preventDefault();
    const blockId = dragging ?? event.dataTransfer.getData("text/plain");
    setDragging(null);
    setDropIndex(null);
    if (blockId) move(blockId, index);
  };

  // ---- Save (optimistic revision; a stale save is refused and never overwrites).
  const save = async (kind: "report" | "template", asCopy = false) => {
    if (!definition) return;
    if (!validation.ok) { setStatus({ tone: "error", text: m.ui.invalid }); return; }
    const sameRow = saved && !asCopy && saved.kind === kind;
    setBusy(true);
    setStatus({ tone: "info", text: m.ui.saving });
    try {
      const result = await backend.saveReport({
        uuid: sameRow ? saved.uuid : undefined, revision: sameRow ? saved.revision : undefined,
        kind, status: "saved", title: definition.title.trim() || m.ui.untitled,
        origin: definition.origin?.kind ?? "manual", templateKey: definition.template?.id ?? null,
        definition: sameRow ? definition : { ...definition, id: undefined },
      });
      setSaved(result);
      setDefinition(result.definition);
      modified.current = false;
      setStatus({ tone: "success", text: m.ui.saved });
      backend.signal("report_saved", { reportUuid: result.uuid, templateId: definition.template?.id });
      onSaved?.(result);
    } catch (error) {
      if (error instanceof ReportsBackendError && error.code === "conflict") setStatus({ tone: "error", text: m.ui.conflict, conflict: true });
      else if (error instanceof ReportsBackendError && error.code === "invalid") setStatus({ tone: "error", text: m.ui.invalid });
      else setStatus({ tone: "error", text: m.ui.saveFailed });
    } finally {
      setBusy(false);
    }
  };

  // ---- Export (E): whole report or one block, from the computed result.
  const runExport = async (format: studio.ExportFormatId, blockId?: string) => {
    if (!definition) return;
    if (!report.result) { setStatus({ tone: "error", text: m.ui.exportNeedsResult }); return; }
    const outcome: ExportOutcome = await exportAndRecord(backend, integrations, {
      definition, result: report.result, format, title: definition.title, blockId, reportUuid: saved?.uuid ?? null, snapshotUuid: null,
    });
    const text = { saved: m.ui.exportSaved, cancelled: m.ui.exportCancelled, unavailable: m.ui.exportUnavailable, failed: m.ui.exportFailed }[outcome];
    setStatus({ tone: outcome === "saved" ? "success" : outcome === "failed" ? "error" : "info", text });
  };

  const selectedBlock = definition?.blocks.find((block) => block.id === selected) ?? null;
  const View = integrations.ReportView;
  const inspectorId = `${id}-inspector`;

  return (
    <div className="rb" data-view={view}>
      <div className="rb-toolbar">
        <div className="rb-segmented" role="group" aria-label={m.ui.modes}>
          {(["manual", "ai"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={mode === value} className="rb-segment" onClick={() => setMode(value)}>
              {value === "manual" ? m.ui.modeManual : m.ui.modeAi}
            </button>
          ))}
        </div>
        {definition && (
          <div className="rb-actions" role="group" aria-label={m.ui.actions}>
            <div className="rb-segmented" role="group" aria-label={m.ui.view}>
              <button type="button" className="rb-segment" aria-pressed={view === "edit"} onClick={() => setView("edit")}>{m.ui.editMode}</button>
              <button type="button" className="rb-segment" aria-pressed={view === "preview"} onClick={() => setView("preview")}>{m.ui.previewMode}</button>
            </div>
            <button type="button" className="rb-button rb-button-primary" disabled={busy} onClick={() => save("report")}>{m.ui.save}</button>
            <button type="button" className="rb-button" disabled={busy} onClick={() => save("template")}>{m.ui.saveTemplate}</button>
            <ExportControl formats={reportFormats} m={m} onExport={(format) => runExport(format)} />
          </div>
        )}
      </div>

      <div className="rb-sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      {status && (
        <div className={`rb-status rb-status-${status.tone}`} role={status.tone === "error" ? "alert" : "status"}>
          <span>{status.text}</span>
          {status.conflict && <button type="button" className="rb-button" onClick={() => save(saved?.kind ?? "report", true)}>{m.ui.saveCopy}</button>}
        </div>
      )}

      {mode === "ai" && <AiPanel m={m} busy={busy} onBuild={buildWithAi} />}
      {ai && <AiOutcome ai={ai} m={m} onDiscard={discardAi} />}

      {mode === "manual" && (!definition ? (
        <StartPanel m={m} onTemplate={startFromTemplate} onScratch={startFromScratch} />
      ) : view === "preview" ? (
        <section className="rb-preview" aria-label={m.ui.previewMode} aria-busy={report.loading || undefined}>
          {View ? <View definition={definition} result={report.result} mode="print" locale={backend.locale()} loading={report.loading} />
            : <OutlinePreview definition={definition} m={m} />}
          {!report.result && <p className="rb-muted">{report.loading ? m.ui.computing : report.error ? m.ui.previewError : m.ui.previewUnavailable}</p>}
        </section>
      ) : (
        <div className="rb-body" data-inspector={inspectorOpen ? "open" : "closed"}>
          <aside className="rb-config" aria-label={m.ui.settings}>
            <StartPanel m={m} onTemplate={startFromTemplate} onScratch={startFromScratch} compact />
            <Settings definition={definition} m={m} today={backend.today()} onChange={change} issues={byBlock.get("$") ?? []} />
          </aside>

          <section className="rb-canvas" aria-label={m.ui.canvas}>
            <div className="rb-canvas-bar">
              <AddBlock m={m} onAdd={add} />
              <button type="button" className="rb-button" aria-expanded={inspectorOpen} aria-controls={inspectorId} onClick={() => setInspectorOpen((open) => !open)}>
                {inspectorOpen ? m.ui.hideInspector : m.ui.showInspector}
              </button>
            </div>
            <details className="rb-advanced rb-explorer-panel" open={explorerOpen} onToggle={(event) => setExplorerOpen(event.currentTarget.open)}>
              <summary>{m.ui.explorer}</summary>
              {explorerOpen && <Explorer backend={backend} integrations={integrations} m={m} base={definition} onAdd={({ query, visualization }) => {
                const block: Block = { id: nextBlockId(definition, "chart"), type: "chart", query, visualization, width: "full" };
                change(addBlock(definition, block, selected));
                setSelected(block.id);
                announce(fill(m.ui.added, { title: blockLabel(block, m) }));
              }} />}
            </details>
            {definition.blocks.length === 0 ? <p className="rb-empty">{m.ui.emptyCanvas}</p> : (
              <ol className="rb-blocks" role="list" aria-label={m.ui.canvas} onDragLeave={() => setDropIndex(null)}>
                {definition.blocks.map((block, index) => (
                  <BlockCard key={block.id} block={block} index={index} count={definition.blocks.length} m={m}
                    selected={block.id === selected} invalid={byBlock.has(block.id)} dropTarget={dropIndex === index && dragging !== block.id}
                    onSelect={() => { setSelected(block.id); setInspectorOpen(true); }}
                    onMove={(to) => move(block.id, to)} onDuplicate={() => duplicate(block.id)} onDelete={() => remove(block.id)}
                    onResize={(width) => resize(block.id, width)}
                    onDragStart={(event) => onDragStart(event, block.id)} onDragOver={(event) => onDragOver(event, index)} onDrop={(event) => onDrop(event, index)}
                    onDragEnd={() => { setDragging(null); setDropIndex(null); }} />
                ))}
              </ol>
            )}
          </section>

          <aside id={inspectorId} className="rb-inspector" role="region" aria-label={m.ui.inspector} hidden={!inspectorOpen}>
            <Inspector block={selectedBlock} m={m} issues={selectedBlock ? byBlock.get(selectedBlock.id) ?? [] : []}
              vizOptions={integrations.compatibleVisualizations}
              onChange={(next) => change(updateBlock(definition, next.id, () => next))}
              onVisualization={setVisualization} exportFormats={blockFormats}
              onExportBlock={(block, format) => runExport(format, block.id)} />
          </aside>
        </div>
      ))}
    </div>
  );
}

function StartPanel({ m, onTemplate, onScratch, compact }: { m: BuilderMessages; onTemplate: (id: string) => void; onScratch: () => void; compact?: boolean }) {
  const id = useId();
  const [template, setTemplate] = useState(studio.TEMPLATES[0]?.id ?? "");
  return (
    <section className={compact ? "rb-start rb-start-compact" : "rb-start"} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="rb-section-title">{m.ui.start}</h2>
      <div className="rb-inline-actions">
        <div className="rb-field">
          <label htmlFor={`${id}-tpl`}>{m.ui.template}</label>
          <select id={`${id}-tpl`} value={template} onChange={(event) => setTemplate(event.target.value)}>
            {studio.TEMPLATES.map((entry) => <option key={entry.id} value={entry.id}>{entry.definition.title}</option>)}
          </select>
        </div>
        <button type="button" className="rb-button" onClick={() => onTemplate(template)}>{m.ui.useTemplate}</button>
        <button type="button" className="rb-button" onClick={onScratch}>{m.ui.fromScratch}</button>
      </div>
    </section>
  );
}

function Settings({ definition, m, today, onChange, issues }: {
  definition: ReportDefinition; m: BuilderMessages; today: string; onChange: (next: ReportDefinition) => void; issues: studio.Issue[];
}) {
  const id = useId();
  const period = definition.period;
  return (
    <section className="rb-settings" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="rb-section-title">{m.ui.settings}</h2>
      <div className="rb-field">
        <label htmlFor={`${id}-title`}>{m.ui.reportTitle}</label>
        <input id={`${id}-title`} type="text" maxLength={studio.LIMITS.titleLength} value={definition.title} onChange={(event) => onChange({ ...definition, title: event.target.value })} />
      </div>
      <div className="rb-field">
        <label htmlFor={`${id}-period`}>{m.ui.period}</label>
        <select id={`${id}-period`} value={period.preset} onChange={(event) => {
          const preset = event.target.value as studio.PeriodPresetId;
          onChange({ ...definition, period: preset === "custom" ? { preset, start: `${today.slice(0, 4)}-01-01`, end: today } : { preset } });
        }}>
          {PRESETS.map((preset) => <option key={preset} value={preset}>{m.presets[preset]}</option>)}
        </select>
      </div>
      {period.preset === "custom" && (
        <div className="rb-field-group">
          <div className="rb-field">
            <label htmlFor={`${id}-start`}>{m.ui.start_date}</label>
            <input id={`${id}-start`} type="date" value={period.start} max={period.end} onChange={(event) => onChange({ ...definition, period: { ...period, start: event.target.value } })} />
          </div>
          <div className="rb-field">
            <label htmlFor={`${id}-end`}>{m.ui.end_date}</label>
            <input id={`${id}-end`} type="date" value={period.end} min={period.start} onChange={(event) => onChange({ ...definition, period: { ...period, end: event.target.value } })} />
          </div>
        </div>
      )}
      <div className="rb-field">
        <label htmlFor={`${id}-cmp`}>{m.ui.comparison}</label>
        <select id={`${id}-cmp`} value={definition.comparison} onChange={(event) => onChange({ ...definition, comparison: event.target.value as studio.ComparisonKind })}>
          {COMPARISONS.map((kind) => <option key={kind} value={kind}>{m.comparisons[kind]}</option>)}
        </select>
      </div>
      {issues.length > 0 && (
        <ul className="rb-issues" role="alert">{issues.map((issue, i) => <li key={i}>{issueText(issue, m)}</li>)}</ul>
      )}
      <details className="rb-advanced">
        <summary>{m.ui.advanced}</summary>
        <div className="rb-field">
          <label htmlFor={`${id}-desc`}>{m.ui.reportDescription}</label>
          <textarea id={`${id}-desc`} rows={3} maxLength={1000} value={definition.description ?? ""} onChange={(event) => onChange({ ...definition, description: event.target.value || undefined })} />
        </div>
        <div className="rb-field">
          <label htmlFor={`${id}-cur`}>{m.ui.currency}</label>
          <input id={`${id}-cur`} type="text" maxLength={4} placeholder={m.ui.currencyBase} value={definition.currency === "base" ? "" : definition.currency}
            onChange={(event) => onChange({ ...definition, currency: event.target.value.trim().toUpperCase() || "base" })} />
        </div>
        <Filters filters={definition.filters} m={m} onChange={(filters) => onChange({ ...definition, filters })} />
      </details>
    </section>
  );
}

function Filters({ filters, m, onChange }: { filters: studio.Filter[]; m: BuilderMessages; onChange: (next: studio.Filter[]) => void }) {
  return (
    <fieldset className="rb-fieldset">
      <legend>{m.ui.filters}</legend>
      {filters.map((filter, index) => (
        <FilterRow key={index} filter={filter} m={m} onChange={(next) => onChange(filters.map((f, i) => (i === index ? next : f)))} onRemove={() => onChange(filters.filter((_, i) => i !== index))} />
      ))}
      <div className="rb-inline-actions">
        <button type="button" className="rb-button" disabled={filters.length >= studio.LIMITS.filtersPerQuery}
          onClick={() => onChange([...filters, { dimension: "category", op: "in", values: [] }])}>{m.ui.addFilter}</button>
      </div>
    </fieldset>
  );
}

function FilterRow({ filter, m, onChange, onRemove }: { filter: studio.Filter; m: BuilderMessages; onChange: (next: studio.Filter) => void; onRemove: () => void }) {
  const id = useId();
  const [text, setText] = useState(filter.values.join(", "));
  return (
    <div className="rb-filter">
      <div className="rb-field">
        <label htmlFor={`${id}-dim`}>{m.ui.filterDimension}</label>
        <select id={`${id}-dim`} value={filter.dimension} onChange={(event) => onChange({ ...filter, dimension: event.target.value as studio.DimensionId })}>
          {studio.DIMENSIONS.map((entry) => <option key={entry.id} value={entry.id}>{m.dimensions[entry.id]}</option>)}
        </select>
      </div>
      <div className="rb-field">
        <label htmlFor={`${id}-op`}>{m.ui.filterOp}</label>
        <select id={`${id}-op`} value={filter.op} onChange={(event) => onChange({ ...filter, op: event.target.value as "in" | "not_in" })}>
          <option value="in">{m.ui.include}</option>
          <option value="not_in">{m.ui.exclude}</option>
        </select>
      </div>
      <div className="rb-field">
        <label htmlFor={`${id}-values`}>{m.ui.filterValues}</label>
        <input id={`${id}-values`} type="text" value={text} onChange={(event) => setText(event.target.value)}
          onBlur={() => onChange({ ...filter, values: text.split(",").map((v) => v.trim()).filter(Boolean).slice(0, studio.LIMITS.filterValues) })} />
      </div>
      <button type="button" className="rb-button" onClick={onRemove}>{m.ui.removeFilter}</button>
    </div>
  );
}

function AddBlock({ m, onAdd }: { m: BuilderMessages; onAdd: (type: AddableBlock) => void }) {
  const id = useId();
  const [type, setType] = useState<AddableBlock>("chart");
  return (
    <div className="rb-inline-actions">
      <div className="rb-field">
        <label htmlFor={`${id}-type`}>{m.ui.blockType}</label>
        <select id={`${id}-type`} value={type} onChange={(event) => setType(event.target.value as AddableBlock)}>
          {ADDABLE_BLOCKS.map((value) => <option key={value} value={value}>{m.blocks[value]}</option>)}
        </select>
      </div>
      <button type="button" className="rb-button" onClick={() => onAdd(type)}>{m.ui.addBlock}</button>
    </div>
  );
}

function ExportControl({ formats, m, onExport }: { formats: studio.ExportFormatId[]; m: BuilderMessages; onExport: (format: studio.ExportFormatId) => void }) {
  const id = useId();
  const [format, setFormat] = useState<studio.ExportFormatId>(formats[0] ?? "pdf");
  return (
    <div className="rb-export">
      <label htmlFor={`${id}-fmt`} className="rb-sr-only">{m.ui.exportFormat}</label>
      <select id={`${id}-fmt`} value={format} onChange={(event) => setFormat(event.target.value as studio.ExportFormatId)}>
        {formats.map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
      </select>
      <button type="button" className="rb-button" onClick={() => onExport(format)}>{m.ui.export}</button>
    </div>
  );
}

function BlockCard({ block, index, count, m, selected, invalid, dropTarget, onSelect, onMove, onDuplicate, onDelete, onResize, onDragStart, onDragOver, onDrop, onDragEnd }: {
  block: Block; index: number; count: number; m: BuilderMessages; selected: boolean; invalid: boolean; dropTarget: boolean;
  onSelect: () => void; onMove: (to: number) => void; onDuplicate: () => void; onDelete: () => void; onResize: (width: studio.BlockWidth) => void;
  onDragStart: (event: DragEvent) => void; onDragOver: (event: DragEvent) => void; onDrop: (event: DragEvent) => void; onDragEnd: () => void;
}) {
  const title = blockLabel(block, m);
  const width = resizable(block) ? block.width ?? "full" : "full";
  return (
    <li className="rb-block" role="listitem" data-width={width} data-selected={selected || undefined} data-invalid={invalid || undefined}
      data-drop={dropTarget || undefined} draggable onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop} onDragEnd={onDragEnd}
      aria-label={`${title}, ${fill(m.ui.position, { position: index + 1, count })}`}>
      <div className="rb-block-head">
        <span className="rb-drag" aria-hidden="true" title={m.ui.dragHandle}>⋮⋮</span>
        <button type="button" className="rb-block-title" aria-pressed={selected} onClick={onSelect}>
          <span className="rb-block-type">{m.blocks[block.type]}</span>
          <span>{title}</span>
        </button>
      </div>
      {block.description && <p className="rb-block-desc">{block.description}</p>}
      {block.type === "text" && <p className="rb-block-desc">{block.text}</p>}
      <div className="rb-block-actions" role="group" aria-label={fill(m.ui.blockActions, { title })}>
        <button type="button" className="rb-icon-button" aria-label={`${m.ui.moveUp}: ${title}`} disabled={index === 0} onClick={() => onMove(index - 1)}>↑</button>
        <button type="button" className="rb-icon-button" aria-label={`${m.ui.moveDown}: ${title}`} disabled={index === count - 1} onClick={() => onMove(index + 1)}>↓</button>
        {resizable(block) && (
          <div className="rb-segmented" role="group" aria-label={`${m.ui.width}: ${title}`}>
            {WIDTHS.map((value) => (
              <button key={value} type="button" className="rb-segment" aria-pressed={width === value} onClick={() => onResize(value)}>{m.widths[value]}</button>
            ))}
          </div>
        )}
        <button type="button" className="rb-button" aria-label={`${m.ui.duplicate}: ${title}`} onClick={onDuplicate}>{m.ui.duplicate}</button>
        <button type="button" className="rb-button rb-button-danger" aria-label={`${m.ui.delete}: ${title}`} onClick={onDelete}>{m.ui.delete}</button>
      </div>
    </li>
  );
}

function AiPanel({ m, busy, onBuild }: { m: BuilderMessages; busy: boolean; onBuild: (text: string) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <form className="rb-ai" onSubmit={(event) => { event.preventDefault(); onBuild(text); }}>
      <div className="rb-field">
        <label htmlFor={`${id}-prompt`}>{m.ui.aiPrompt}</label>
        <textarea id={`${id}-prompt`} rows={3} maxLength={1000} placeholder={m.ui.aiPlaceholder} value={text} onChange={(event) => setText(event.target.value)} />
      </div>
      <div className="rb-inline-actions">
        <button type="submit" className="rb-button rb-button-primary" disabled={busy || !text.trim()}>{busy ? m.ui.aiWorking : m.ui.aiBuild}</button>
      </div>
    </form>
  );
}

function AiOutcome({ ai, m, onDiscard }: { ai: NonNullable<AiState>; m: BuilderMessages; onDiscard: () => void }) {
  const { outcome } = ai;
  return (
    <div className="rb-ai-outcome" role="status" data-level={outcome.level}>
      <strong>{m.levels[String(outcome.level) as "0" | "1" | "2" | "3"]}</strong>
      <span>{fill(m.ui.aiWhy, { reason: explanationText(outcome.explanation, m) })}</span>
      {outcome.level < 3 && <span>{m.ui.aiLoaded}</span>}
      {outcome.level < 3 && <button type="button" className="rb-button" onClick={onDiscard}>{m.ui.aiDiscard}</button>}
    </div>
  );
}

/** Used only when the shared ReportView is not wired in: the report's structure, no figures. */
function OutlinePreview({ definition, m }: { definition: ReportDefinition; m: BuilderMessages }) {
  return (
    <article className="rb-outline">
      <h2>{definition.title}</h2>
      {definition.description && <p>{definition.description}</p>}
      {definition.blocks.map((block) => block.type === "divider" ? <hr key={block.id} /> : (
        <section key={block.id} data-width={resizable(block) ? block.width ?? "full" : "full"}>
          <h3>{blockLabel(block, m)}</h3>
          {block.type === "text" && <p>{block.text}</p>}
          {block.description && <p className="rb-muted">{block.description}</p>}
        </section>
      ))}
    </article>
  );
}
