// Runs a Report Definition: fetches the Facts for its window (definition period ∪ comparison period, see
// studio.factsWindow), cached per window and per backend, then runs the shared deterministic engine
// (studio.runReport). Period changes are debounced and a superseded fetch is aborted. Changing only a
// visualization (or a title) keeps the same data key, so it neither refetches nor recomputes: the same
// Result object is returned.
import { useEffect, useMemo, useRef, useState } from "react";
import { studio } from "@billie/reporting";
import { ReportsBackendError, type ReportsBackend } from "./backend";

type ReportDefinition = studio.ReportDefinition;
type ReportFacts = studio.ReportFacts;
type ReportResult = studio.ReportResult;

export type ReportErrorKind = "offline" | "unavailable" | "failed";

export interface ReportState {
  result: ReportResult | null;
  facts: ReportFacts | null;
  loading: boolean;
  /** Null, or why the report could not be prepared. */
  error: ReportErrorKind | null;
  /** Clears the cached facts for the current window and runs again. */
  refresh: () => void;
}

export interface UseReportOptions {
  /** Debounce for window (period) changes, ms. The first load is immediate. */
  debounceMs?: number;
  /** Override "today" (tests); default backend.today(). */
  today?: string;
}

const MAX_WINDOWS = 8;
const caches = new WeakMap<ReportsBackend, Map<string, Promise<ReportFacts>>>();

function cacheFor(backend: ReportsBackend): Map<string, Promise<ReportFacts>> {
  let cache = caches.get(backend);
  if (!cache) { cache = new Map(); caches.set(backend, cache); }
  return cache;
}

export const windowKey = (window: { start: string | null; end: string }) => `${window.start ?? "*"}..${window.end}`;

/** Facts for a window, shared by every report on the same backend; a failed or aborted fetch is not kept. */
export function loadFacts(backend: ReportsBackend, window: { start: string | null; end: string }, signal?: AbortSignal): Promise<ReportFacts> {
  const cache = cacheFor(backend);
  const key = windowKey(window);
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  const pending = backend.facts(window, signal);
  cache.set(key, pending);
  pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
  while (cache.size > MAX_WINDOWS) cache.delete(cache.keys().next().value as string);
  return pending;
}

export function clearFactsCache(backend: ReportsBackend): void {
  caches.delete(backend);
}

/** What a definition's figures depend on: everything except visualization choices and presentation text. */
export function dataKey(definition: ReportDefinition): string {
  const blocks = definition.blocks.map((block) => {
    switch (block.type) {
      case "chart": return { id: block.id, type: "chart", query: block.query };
      case "heading": case "text": case "divider": case "ai_commentary": return { id: block.id, type: block.type };
      default: { const { title: _t, description: _d, ...rest } = block as typeof block & { title?: string; description?: string }; return rest; }
    }
  });
  return JSON.stringify({ period: definition.period, comparison: definition.comparison, currency: definition.currency, filters: definition.filters, dataQuality: definition.dataQuality ?? null, blocks });
}

function errorKind(error: unknown): ReportErrorKind {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  if (error instanceof ReportsBackendError) {
    if (error.code === "network") return "offline";
    if (error.code === "unavailable" || error.code === "forbidden" || error.code === "not_found") return "unavailable";
  }
  return "failed";
}

const isAbort = (error: unknown) => error instanceof DOMException ? error.name === "AbortError" : (error as { name?: string } | null)?.name === "AbortError";

export function useReport(backend: ReportsBackend, definition: ReportDefinition | null, options: UseReportOptions = {}): ReportState {
  const today = options.today ?? backend.today();
  const debounceMs = options.debounceMs ?? 250;
  const key = definition ? dataKey(definition) : null;
  const window = useMemo(() => (definition ? studio.factsWindow(definition, today) : null), [key, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const wKey = window ? windowKey(window) : null;
  const [state, setState] = useState<Omit<ReportState, "refresh">>({ result: null, facts: null, loading: Boolean(definition), error: null });
  const [nonce, setNonce] = useState(0);
  const latest = useRef(definition);
  latest.current = definition;
  const firstLoad = useRef(true);

  useEffect(() => {
    if (!definition || !window) { setState({ result: null, facts: null, loading: false, error: null }); return; }
    const controller = new AbortController();
    let live = true;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    const cached = cacheFor(backend).has(windowKey(window));
    const delay = firstLoad.current || cached ? 0 : debounceMs;
    firstLoad.current = false;
    const timer = setTimeout(() => {
      loadFacts(backend, window, controller.signal)
        .then(async (facts) => {
          if (!live) return;
          const run = latest.current ?? definition;
          const result = await studio.runReport(run, facts, { today });
          if (live) setState({ result, facts, loading: false, error: null });
        })
        .catch((error: unknown) => {
          if (!live) return;
          // Another report aborted the shared fetch for this window: fetch it again for this one.
          if (isAbort(error)) { if (!controller.signal.aborted) setNonce((n) => n + 1); return; }
          setState((previous) => ({ ...previous, loading: false, error: errorKind(error) }));
        });
    }, delay);
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [backend, key, wKey, today, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useMemo(() => () => {
    if (window) cacheFor(backend).delete(windowKey(window));
    setNonce((n) => n + 1);
  }, [backend, window]);

  return { ...state, refresh };
}

/** The Builder/My Reports integration shape (src/reports/builder/integrations.tsx). */
export function useReportForIntegrations(backend: ReportsBackend, definition: ReportDefinition | null): { result: ReportResult | null; loading: boolean; error: unknown } {
  const { result, loading, error } = useReport(backend, definition);
  return { result, loading, error };
}
