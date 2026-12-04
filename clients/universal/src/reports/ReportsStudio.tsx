// The Reports Studio shell: four horizontal tabs under the existing Reports sidebar entry —
// General Report (default) · Report Library · Report Builder · My Reports — sharing one content width.
// A WAI-ARIA tablist with a roving tabindex (arrow keys, Home/End); the open tab is kept in the URL hash
// (#library, #builder, #my) so reload and back keep it. "Open in builder" from the General Report, the
// Library or My Reports switches to the Builder with that definition (and saved uuid). A BillieCommand
// navigation.open deep link to the Reports page can also set the hash to "#builder?request=<encoded text>"
// (app/services/billie_command/handlers/navigation_open.rb): the Builder opens running that Build-with-AI
// request immediately. The same component runs on desktop (local backend, request passed as a prop instead
// of a real URL hash) and on the website (Rails backend); see docs/architecture/reports-2.md.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { studio } from "@billie/reporting";
import type { ReportsBackend } from "./backend";
import { ReportBuilder } from "./builder/ReportBuilder";
import { ReportsIntegrationsProvider, type ReportsIntegrations } from "./builder/integrations";
import { resolveRequest, type LoadFont } from "./deps";
import { buildExport } from "./download";
import { GeneralReport } from "./GeneralReport";
import { useReportsText } from "./i18n";
import { Library } from "./Library";
import { MyReports } from "./my/MyReports";
import { useReportForIntegrations } from "./useReport";
import { ReportView } from "./view/ReportView";
import "./reports.css";

type ReportDefinition = studio.ReportDefinition;

export const TABS = ["general", "library", "builder", "my"] as const;
export type StudioTab = (typeof TABS)[number];

export interface ReportsStudioProps {
  backend: ReportsBackend;
  /** Platform font loader for PDF text outside Latin-1 (lazy, same-origin). */
  loadFont?: LoadFont;
  /** Business-accounting entry point (desktop: local journal + website link; web: the server-rendered panel). */
  business?: ReactNode;
  /** Keep the open tab in location.hash (default true). */
  syncHash?: boolean;
  initialTab?: StudioTab;
  /** A Build-with-AI request to run immediately in the Builder (desktop: passed directly, bypassing the hash). */
  initialRequest?: string;
  /** Rendered above the tabs (desktop page heading actions). */
  headingExtra?: ReactNode;
}

const isTab = (value: string): value is StudioTab => (TABS as readonly string[]).includes(value);

/** Parses "#builder" or "#builder?request=<encoded>" into a tab and an optional Build-with-AI request. */
function parseHash(): { tab: StudioTab; request?: string } | null {
  if (typeof window === "undefined") return null;
  const value = window.location.hash.replace(/^#/, "");
  if (!value) return null;
  const qIndex = value.indexOf("?");
  const tabPart = qIndex === -1 ? value : value.slice(0, qIndex);
  if (!isTab(tabPart)) return null;
  if (qIndex === -1) return { tab: tabPart };
  const request = new URLSearchParams(value.slice(qIndex + 1)).get("request");
  return request ? { tab: tabPart, request } : { tab: tabPart };
}

export function ReportsStudio({ backend, loadFont, business, syncHash = true, initialTab, initialRequest, headingExtra }: ReportsStudioProps) {
  const t = useReportsText();
  const initialHash = useMemo(() => (syncHash ? parseHash() : null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState<StudioTab>(() => (initialRequest ? "builder" : initialHash?.tab) ?? initialTab ?? "general");
  const [builderInput, setBuilderInput] = useState<{ definition?: ReportDefinition; uuid?: string; request?: string; key: number }>(
    () => ({ key: 0, request: initialRequest ?? initialHash?.request }),
  );

  // A request consumed from the hash runs once; strip it so a reload or back/forward does not re-run it.
  useEffect(() => {
    if (!syncHash || !initialHash?.request || typeof window === "undefined") return;
    try { window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + `#${initialHash.tab}`); } catch { /* keep as-is */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [features, setFeatures] = useState<string[]>([]);
  const tabRefs = useRef<Record<StudioTab, HTMLButtonElement | null>>({ general: null, library: null, builder: null, my: null });
  const id = useId();

  useEffect(() => {
    let live = true;
    backend.features().then((list) => { if (live) setFeatures(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [backend]);

  useEffect(() => {
    if (!syncHash) return;
    const onHash = () => {
      const next = parseHash();
      if (!next) { if (!window.location.hash) setTab("general"); return; }
      setTab(next.tab);
      if (next.request) {
        setBuilderInput((previous) => ({ ...previous, request: next.request, key: previous.key + 1 }));
        try { window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + `#${next.tab}`); } catch { /* keep as-is */ }
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [syncHash]);

  const select = useCallback((next: StudioTab, focus = false) => {
    setTab(next);
    if (syncHash && typeof window !== "undefined") {
      const hash = next === "general" ? "" : `#${next}`;
      try { window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + hash); } catch { /* keep in memory */ }
    }
    if (focus) tabRefs.current[next]?.focus();
  }, [syncHash]);

  const openInBuilder = useCallback((definition: ReportDefinition, uuid?: string) => {
    setBuilderInput((previous) => ({ definition: structuredClone(definition), uuid, key: previous.key + 1 }));
    select("builder");
  }, [select]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.indexOf(tab);
    const go = (next: number) => { event.preventDefault(); select(TABS[(next + TABS.length) % TABS.length], true); };
    if (event.key === "ArrowRight") go(index + 1);
    else if (event.key === "ArrowLeft") go(index - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(TABS.length - 1);
  };

  const integrations: Partial<ReportsIntegrations> = useMemo(() => ({
    useReport: useReportForIntegrations,
    ReportView,
    resolve: (text, context) => resolveRequest(text, {
      locale: context.locale, today: context.today, features: context.features,
      personalTemplates: context.personalTemplates.filter((saved) => saved.kind === "template").map((saved) => ({ uuid: saved.uuid, title: saved.title, definition: saved.definition })),
    }),
    exportReport: (request) => buildExport({ definition: request.definition, result: request.result, format: request.format, locale: request.locale, title: request.definition.title, labels: t.chart }, loadFont),
    exportBlock: (request) => buildExport({ definition: request.definition, result: request.result, format: request.format, locale: request.locale, title: request.definition.title, blockId: request.blockId, labels: t.chart }, loadFont),
  }), [loadFont, t.chart]);

  const labels: Record<StudioTab, string> = { general: t.c.tabs.general, library: t.c.tabs.library, builder: t.c.tabs.builder, my: t.c.tabs.my };

  return (
    <ReportsIntegrationsProvider value={integrations}>
      <div className="rs-studio">
        <div className="rs-heading">
          <div className="rs-heading-text">
            <h1 className="rs-title">{t.c.title}</h1>
            <p className="rs-subtitle">{t.c.subtitle}</p>
          </div>
          {headingExtra ? <div className="rs-heading-extra">{headingExtra}</div> : null}
        </div>
        <div className="rs-tabs" role="tablist" aria-label={t.c.tabs.label}>
          {TABS.map((key) => (
            <button key={key} ref={(node) => { tabRefs.current[key] = node; }} type="button" role="tab" id={`${id}-tab-${key}`}
              aria-selected={tab === key} aria-controls={`${id}-panel-${key}`} tabIndex={tab === key ? 0 : -1}
              className={tab === key ? "rs-tab is-active" : "rs-tab"} onClick={() => select(key)} onKeyDown={onKeyDown}>
              {labels[key]}
            </button>
          ))}
        </div>
        {TABS.map((key) => (
          <div key={key} role="tabpanel" id={`${id}-panel-${key}`} aria-labelledby={`${id}-tab-${key}`} hidden={tab !== key} className="rs-panel" tabIndex={0}>
            {tab !== key ? null
              : key === "general" ? <GeneralReport backend={backend} loadFont={loadFont} footer={business} onCustomize={(definition) => openInBuilder(definition)} />
              : key === "library" ? <Library backend={backend} features={features} loadFont={loadFont} onOpenInBuilder={(definition) => openInBuilder(definition)} businessExtra={business} />
              : key === "builder" ? <ReportBuilder key={builderInput.key} backend={backend} initialDefinition={builderInput.definition} initialUuid={builderInput.uuid} initialRequest={builderInput.request} />
              : <MyReports backend={backend} onOpenInBuilder={(definition, uuid) => openInBuilder(definition, uuid ?? undefined)} />}
          </div>
        ))}
      </div>
    </ReportsIntegrationsProvider>
  );
}
