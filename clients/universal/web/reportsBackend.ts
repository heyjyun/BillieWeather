// The website's ReportsBackend: CSRF-protected same-origin fetches to the Reports Studio JSON endpoints
// (config/routes/reports_studio.rb; Finance::ReportsStudioController for facts, preferences, saved
// reports, snapshots and export metadata; Finance::ReportsAiController for Level 2 resolution, commentary
// and learning signals). Files are generated in the browser and downloaded directly; only metadata is
// recorded on the server.
import type { studio } from "@billie/reporting";
import {
  ReportsBackendError, type ExportRecord, type ReportPreferences, type ReportsBackend, type ResolveOutcome, type SavedReport, type Snapshot, type SnapshotSummary,
} from "../src/reports/backend";

export interface ReportsEndpoints {
  facts: string; preferences: string; saved: string; savedItem: string; snapshots: string; snapshot: string; exports: string;
  resolve?: string; commentary?: string; signals?: string; fontBase?: string;
}

export interface WebBackendOptions {
  endpoints: ReportsEndpoints;
  today: string;
  locale: string;
  features: string[];
  /** Whether the server-side AI endpoints exist (Level 2 + commentary). */
  ai: boolean;
  fetch?: typeof fetch;
  csrf?: () => string;
  download?: (filename: string, bytes: Uint8Array, mime: string) => boolean;
}

const UUID_TOKEN = "__UUID__";
export const withUuid = (template: string, uuid: string) => template.replace(UUID_TOKEN, encodeURIComponent(uuid));
const metaCsrf = () => (typeof document === "undefined" ? "" : document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "");

function browserDownload(filename: string, bytes: Uint8Array, mime: string): boolean {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const link = Object.assign(document.createElement("a"), { href: url, download: filename, rel: "noopener" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export function createWebReportsBackend(options: WebBackendOptions): ReportsBackend {
  const e = options.endpoints;
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const csrf = options.csrf ?? metaCsrf;

  async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const write = init.method && init.method !== "GET";
    let response: Response;
    try {
      response = await doFetch(url, {
        credentials: "same-origin",
        ...init,
        headers: { Accept: "application/json", ...(write ? { "Content-Type": "application/json", "X-CSRF-Token": csrf() } : {}), ...(init.headers ?? {}) },
      });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") throw error;
      throw new ReportsBackendError("network");
    }
    if (response.status === 404) throw new ReportsBackendError("not_found", 404);
    if (response.status === 409) throw new ReportsBackendError("conflict", 409);
    if (response.status === 401 || response.status === 403) throw new ReportsBackendError("forbidden", response.status);
    if (response.status === 413 || response.status === 422 || response.status === 400) throw new ReportsBackendError("invalid", response.status);
    if (response.status === 503) throw new ReportsBackendError("unavailable", 503);
    if (!response.ok) throw new ReportsBackendError("failed", response.status);
    if (response.status === 204) return undefined as T;
    try { return (await response.json()) as T; } catch { throw new ReportsBackendError("invalid", response.status); }
  }
  const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

  const backend: ReportsBackend = {
    platform: "web",
    today: () => options.today,
    locale: () => options.locale,
    async facts(window, signal) {
      const params = new URLSearchParams({ end: window.end });
      if (window.start) params.set("start", window.start);
      return call<studio.ReportFacts>(`${e.facts}?${params}`, { signal });
    },
    async preferences() {
      const body = await call<{ preferences: ReportPreferences | null }>(e.preferences);
      return body?.preferences ?? null;
    },
    async savePreferences(preferences) {
      await call(e.preferences, json("PUT", { preferences }));
    },
    async listReports() {
      return (await call<{ reports: SavedReport[] }>(e.saved)).reports;
    },
    async saveReport(input) {
      const { uuid, revision, ...rest } = input;
      if (uuid && revision !== undefined) return (await call<{ report: SavedReport }>(withUuid(e.savedItem, uuid), json("PATCH", { ...rest, revision }))).report;
      return (await call<{ report: SavedReport }>(e.saved, json("POST", { ...rest, uuid }))).report;
    },
    async deleteReport(uuid) {
      await call(withUuid(e.savedItem, uuid), { method: "DELETE" });
    },
    async listSnapshots() {
      return (await call<{ snapshots: SnapshotSummary[] }>(e.snapshots)).snapshots;
    },
    async snapshot(uuid) {
      return (await call<{ snapshot: Snapshot }>(withUuid(e.snapshot, uuid))).snapshot;
    },
    async createSnapshot(input) {
      return (await call<{ snapshot: SnapshotSummary }>(e.snapshots, json("POST", input))).snapshot;
    },
    async deleteSnapshot(uuid) {
      await call(withUuid(e.snapshot, uuid), { method: "DELETE" });
    },
    async listExports() {
      return (await call<{ exports: ExportRecord[] }>(e.exports)).exports;
    },
    async recordExport(input) {
      await call(e.exports, json("POST", input));
    },
    async saveFile(filename, bytes, mime) {
      return (options.download ?? browserDownload)(filename, bytes, mime);
    },
    signal(signal, detail) {
      if (!e.signals) return;
      call(e.signals, json("POST", { signal, ...detail })).catch(() => undefined);
    },
    async features() {
      return options.features;
    },
  };
  if (options.ai && e.resolve) {
    backend.generateDefinition = async (request, signal) => {
      try { return await call<ResolveOutcome | null>(e.resolve!, { ...json("POST", request), signal }); }
      catch (error) { if (error instanceof ReportsBackendError && (error.code === "unavailable" || error.code === "not_found")) return null; throw error; }
    };
  }
  if (options.ai && e.commentary) {
    backend.commentary = async (request, signal) => {
      try { return (await call<{ text: string; layer: "S2" | "S3" } | null>(e.commentary!, { ...json("POST", request), signal })) ?? null; }
      catch (error) { if (error instanceof ReportsBackendError && (error.code === "unavailable" || error.code === "not_found")) return null; throw error; }
    };
  }
  return backend;
}
