// Report Library: the registry's system templates the workspace can use (studio.availableTemplates), in
// Personal and Business groups. Business templates appear only when the workspace supports them, with
// their accounting basis disclosed. Search filters by keyword and, for a described request, uses the
// shared deterministic resolver (Level 0/1; workstream F) — never a model unless the backend offers
// Level 2 and the person asks.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { studio } from "@billie/reporting";
import type { ReportsBackend, ResolveOutcome } from "./backend";
import { resolveRequest, type LoadFont } from "./deps";
import { downloadReport, reportFormats } from "./download";
import { useReportsText, type ReportsText } from "./i18n";
import { FormatMenu } from "./ui/controls";
import { loadFacts, useReport } from "./useReport";
import { ReportView } from "./view/ReportView";

type TemplateEntry = studio.TemplateEntry;
type ReportDefinition = studio.ReportDefinition;

export interface LibraryProps {
  backend: ReportsBackend;
  features: string[];
  loadFont?: LoadFont;
  onOpenInBuilder?: (definition: ReportDefinition) => void;
  /** Extra content for the Business group (e.g. the business-accounting entry point). */
  businessExtra?: ReactNode;
}

/** What a template contains, from its definition (for the card's facts). */
export function templateFacts(entry: TemplateEntry) {
  const metrics = new Set<string>();
  const dimensions = new Set<string>();
  const visuals = new Set<string>();
  const sections: studio.SectionId[] = [];
  for (const block of entry.definition.blocks) {
    if (block.type === "chart" || block.type === "table" || block.type === "pivot") {
      block.query.metrics.forEach((id) => metrics.add(id));
      block.query.dimensions.forEach((ref) => dimensions.add(ref.id));
      visuals.add(block.type === "chart" ? block.visualization.type : block.type);
    } else if (block.type === "metric") {
      block.metrics.forEach((id) => metrics.add(id));
      visuals.add("kpi");
    } else if (block.type === "section") {
      sections.push(block.section);
    } else if (block.type === "transactions") {
      visuals.add("table");
    }
  }
  if (sections.length) visuals.add("section");
  return { metrics: [...metrics], dimensions: [...dimensions], visuals: [...visuals], sections };
}

function searchText(entry: TemplateEntry, t: ReportsText): string {
  const groups = t.c.library.groups as Record<string, string>;
  return [t.templateName(entry.id, entry.definition.title), t.templateDescription(entry.id), entry.definition.title, groups[entry.group] ?? entry.group, ...entry.keywords]
    .join(" ").normalize("NFKC").toLowerCase();
}

export function Library({ backend, features, loadFont, onOpenInBuilder, businessExtra }: LibraryProps) {
  const t = useReportsText();
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState<ResolveOutcome | null>(null);
  const [preview, setPreview] = useState<{ title: string; definition: ReportDefinition } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const searchId = useId();
  // Monotonic id of the latest describe request: a slower, older generateDefinition() must never overwrite
  // a newer submit's result (or one the person has since typed past), so only the matching id may apply.
  const requestSeq = useRef(0);
  const available = useMemo(() => studio.availableTemplates(features), [features]);
  const index = useMemo(() => new Map(available.map((entry) => [entry.id, searchText(entry, t)])), [available, t]);
  const terms = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = available.filter((entry) => terms.every((term) => index.get(entry.id)!.includes(term)));
  const best = outcome?.matched?.kind === "system_template" ? outcome.matched.id : null;
  const ordered = best ? [...matches.filter((entry) => entry.id === best), ...available.filter((entry) => entry.id === best && !matches.includes(entry)), ...matches.filter((entry) => entry.id !== best)] : matches;
  const personal = ordered.filter((entry) => entry.audience === "personal");
  const business = ordered.filter((entry) => entry.audience === "business");
  const businessAvailable = available.some((entry) => entry.audience === "business");

  useEffect(() => { requestSeq.current += 1; setOutcome(null); }, [query]);
  useEffect(() => () => { requestSeq.current += 1; }, []);

  function describe(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    const requestId = ++requestSeq.current;
    setStatus("");
    const result = resolveRequest(text, { locale: t.locale, today: backend.today(), features }) as ResolveOutcome;
    setOutcome(result);
    if (result.matched?.kind === "system_template") backend.signal("template_selected", { templateId: result.matched.id });
    if (result.level === 2 && backend.generateDefinition) {
      backend.generateDefinition({ text, locale: t.locale, context: { templates: available.map((entry) => entry.id) } })
        .then((generated) => { if (requestId === requestSeq.current && generated) setOutcome(generated); })
        .catch(() => { if (requestId === requestSeq.current) setStatus(t.c.library.generateFailed); });
    }
  }

  function open(entry: TemplateEntry) {
    backend.signal("template_selected", { templateId: entry.id });
    setPreview({ title: t.templateName(entry.id, entry.definition.title), definition: studio.definitionFromTemplate(entry.id) });
  }

  async function download(entry: TemplateEntry, format: studio.ExportFormatId) {
    const definition = studio.definitionFromTemplate(entry.id);
    const names = t.c.formats as Record<string, string>;
    setBusy(entry.id);
    setStatus(t.f(t.c.toolbar.exporting, { format: names[format] ?? format }));
    try {
      const facts = await loadFacts(backend, studio.factsWindow(definition, backend.today()));
      const result = await studio.runReport(definition, facts, { today: backend.today() });
      const outcome = await downloadReport(backend, { definition, result, format, locale: t.locale, title: t.templateName(entry.id, definition.title), labels: t.chart }, loadFont);
      setStatus(outcome.status === "saved" ? t.f(t.c.toolbar.exported, { filename: outcome.filename }) : outcome.status === "cancelled" ? t.c.toolbar.cancelled : t.f(t.c.toolbar.exportFailed, { format: names[format] ?? format }));
    } catch {
      setStatus(t.f(t.c.toolbar.exportFailed, { format: names[format] ?? format }));
    } finally {
      setBusy(null);
    }
  }

  const card = (entry: TemplateEntry) => (
    <TemplateCard key={entry.id} entry={entry} t={t} best={entry.id === best} busy={busy === entry.id}
      onPreview={() => open(entry)} onDownload={(format) => download(entry, format)}
      onCustomize={onOpenInBuilder ? () => onOpenInBuilder(studio.definitionFromTemplate(entry.id)) : undefined} />
  );
  const composed = outcome && outcome.level === 1 && outcome.definition ? outcome.definition : null;

  return (
    <div className="rs-library">
      <form className="rs-toolbar rs-search" role="search" onSubmit={describe}>
        <div className="rs-field rs-field--grow">
          <label className="rs-field-label" htmlFor={searchId}>{t.c.library.search}</label>
          <input id={searchId} type="search" className="rs-control rs-input" value={query} placeholder={t.c.library.searchPlaceholder} maxLength={300} onChange={(event) => { requestSeq.current += 1; setStatus(""); setQuery(event.target.value); }} />
        </div>
        <div className="rs-field rs-field--action">
          <button type="submit" className="bw-button bw-button-outline rs-control" disabled={!query.trim()}>{t.c.library.search}</button>
        </div>
      </form>
      <p className="bw-sr-only" role="status" aria-live="polite">{query ? t.f(t.c.library.count, { count: ordered.length }) : ""}{status ? ` ${status}` : ""}</p>
      {status ? <p className="rs-caption rs-status" aria-hidden="true">{status}</p> : null}
      {outcome && best ? <p className="rs-callout" role="note">{t.f(t.c.library.resolved, { name: t.templateName(best) })}</p> : null}
      {composed ? (
        <div className="rs-callout rs-callout--action" role="note">
          <p>{t.f(t.c.library.resolved, { name: composed.title })}</p>
          <div className="rs-actions">
            <button type="button" className="bw-button bw-button-outline rs-control" onClick={() => setPreview({ title: composed.title, definition: composed })}>{t.c.library.preview}</button>
            {onOpenInBuilder ? <button type="button" className="bw-button bw-button-dark rs-control" onClick={() => onOpenInBuilder(composed)}>{t.c.library.customize}</button> : null}
          </div>
        </div>
      ) : null}
      {outcome && !best && !composed && (outcome.level === 3 || ordered.length === 0) ? <p className="rs-callout" role="note">{t.c.library.unsupported}</p> : null}
      {query && ordered.length === 0 ? <p className="rs-caption">{t.f(t.c.library.noResults, { query })}</p> : null}

      {preview ? <LibraryPreview backend={backend} title={preview.title} definition={preview.definition} onClose={() => setPreview(null)} t={t} /> : null}

      {personal.length ? (
        <section className="rs-group" aria-labelledby={`${searchId}-personal`}>
          <h2 id={`${searchId}-personal`} className="rs-group-title">{t.c.library.personal}</h2>
          <div className="rs-cards">{personal.map(card)}</div>
        </section>
      ) : null}
      <section className="rs-group" aria-labelledby={`${searchId}-business`}>
        <h2 id={`${searchId}-business`} className="rs-group-title">{t.c.library.business}</h2>
        {business.length ? <div className="rs-cards">{business.map(card)}</div> : !businessAvailable ? <p className="rs-caption">{t.c.library.businessHidden}</p> : null}
        {businessExtra ? <div className="rs-business-extra">{businessExtra}</div> : null}
      </section>
    </div>
  );
}

function TemplateCard({ entry, t, best, busy, onPreview, onDownload, onCustomize }: {
  entry: TemplateEntry; t: ReportsText; best: boolean; busy: boolean;
  onPreview: () => void; onDownload: (format: studio.ExportFormatId) => void; onCustomize?: () => void;
}) {
  const facts = templateFacts(entry);
  const id = useId();
  const name = t.templateName(entry.id, entry.definition.title);
  const groups = t.c.library.groups as Record<string, string>;
  const requirements = t.c.library.requirements as Record<string, string>;
  const visuals = t.c.library.visualTypes as Record<string, string>;
  const formats = t.c.formats as Record<string, string>;
  const bases = t.c.library.bases as Record<string, string>;
  const metricNames = facts.metrics.map((metric) => (t.x.metrics as Record<string, string>)[metric] ?? metric);
  const sectionNames = facts.sections.map((section) => t.x.sections[section]);
  return (
    <article className="rs-card" aria-labelledby={id} data-template={entry.id} data-best={best ? "true" : undefined}>
      <div className="rs-card-preview" aria-hidden="true"><Thumbnail entry={entry} /></div>
      <div className="rs-card-body">
        <p className="rs-card-eyebrow">{groups[entry.group] ?? entry.group}</p>
        <h3 id={id} className="rs-card-title">{name}</h3>
        <p className="rs-card-description">{t.templateDescription(entry.id)}</p>
        {entry.basis ? <p className="rs-card-basis"><strong>{t.c.library.basis}:</strong> {bases[entry.basis] ?? entry.basis}</p> : null}
        <dl className="rs-card-facts">
          <div><dt>{t.c.library.needs}</dt><dd>{[t.c.library.needsTransactions, ...entry.requires.map((need) => requirements[need] ?? need)].join(", ")}</dd></div>
          {sectionNames.length ? <div><dt>{t.c.library.sections}</dt><dd>{sectionNames.join(", ")}</dd></div> : null}
          {metricNames.length ? <div><dt>{t.c.library.measures}</dt><dd>{metricNames.join(", ")}</dd></div> : null}
          {facts.dimensions.length ? <div><dt>{t.c.library.breakdowns}</dt><dd>{facts.dimensions.map((dim) => (t.x.dimensions as Record<string, string>)[dim] ?? dim).join(", ")}</dd></div> : null}
          <div><dt>{t.c.library.visuals}</dt><dd>{facts.visuals.map((viz) => visuals[viz] ?? viz).join(", ")}</dd></div>
          <div><dt>{t.c.library.formats}</dt><dd>{entry.formats.map((format) => formats[format]?.split(" (")[0] ?? format).join(", ")}</dd></div>
        </dl>
      </div>
      <div className="rs-card-actions">
        <button type="button" className="bw-button bw-button-outline rs-control" onClick={onPreview} aria-describedby={id}>{t.c.library.preview}</button>
        <FormatMenu formats={reportFormats(studio.definitionFromTemplate(entry.id))} onSelect={onDownload} t={t} busy={busy} label={t.c.library.download} />
        {onCustomize ? <button type="button" className="bw-button bw-button-outline rs-control" onClick={onCustomize} aria-describedby={id}>{t.c.library.customize}</button> : null}
      </div>
    </article>
  );
}

/** A schematic (not data) picture of the template's main presentation, in a fixed aspect-ratio box. */
function Thumbnail({ entry }: { entry: TemplateEntry }) {
  const facts = templateFacts(entry);
  const kind = facts.visuals.find((viz) => viz !== "section") ?? (facts.sections.includes("net_worth_history") ? "line" : facts.sections.includes("assets_liabilities") || facts.sections.includes("budget_vs_actual") ? "table" : "bar_grouped");
  const family = studio.visualization(kind)?.family ?? kind;
  return (
    <svg viewBox="0 0 160 90" className="rs-thumb" focusable="false">
      <rect x="0" y="0" width="160" height="90" className="rs-thumb-bg" />
      {family === "line" ? <polyline points="12,70 40,56 68,60 96,38 124,42 148,22" className="rs-thumb-line" />
        : family === "composition" ? <><circle cx="80" cy="45" r="28" className="rs-thumb-ring" /><path d="M80 17 A28 28 0 0 1 106 55" className="rs-thumb-arc" /></>
        : family === "table" || kind === "table" ? [0, 1, 2, 3, 4].map((i) => <rect key={i} x="14" y={14 + i * 13} width="132" height="7" rx="2" className={i === 0 ? "rs-thumb-head" : "rs-thumb-row"} />)
        : family === "flow" ? <path d="M14 25 C70 25 90 60 146 60 M14 60 C70 60 90 30 146 30" className="rs-thumb-line" />
        : [0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x={16 + i * 22} y={70 - [30, 44, 26, 52, 38, 46][i]} width="12" height={[30, 44, 26, 52, 38, 46][i]} rx="2" className={i % 2 ? "rs-thumb-bar2" : "rs-thumb-bar"} />)}
    </svg>
  );
}

function LibraryPreview({ backend, title, definition, onClose, t }: { backend: ReportsBackend; title: string; definition: ReportDefinition; onClose: () => void; t: ReportsText }) {
  const report = useReport(backend, definition);
  const headingId = useId();
  return (
    <section className="rs-preview" aria-labelledby={headingId}>
      <div className="rs-preview-head">
        <h2 id={headingId} className="rs-group-title">{t.f(t.c.library.previewTitle, { name: title })}</h2>
        <button type="button" className="bw-button bw-button-outline rs-control" onClick={onClose}>{t.c.library.closePreview}</button>
      </div>
      <ReportView definition={definition} result={report.result} mode="screen" loading={report.loading} error={report.error} onRetry={report.refresh} tableRows={10} />
    </section>
  );
}
