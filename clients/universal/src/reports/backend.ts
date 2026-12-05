// The only seam between the Reports Studio UI and a platform (docs/architecture/reports-2.md).
// Desktop: localBackend.ts (local SQLite). Web: clients/universal/web/reportsBackend.ts (Rails JSON).
import type { studio } from "@billie/reporting";

type ReportDefinition = studio.ReportDefinition;
type ReportFacts = studio.ReportFacts;
type ReportResult = studio.ReportResult;

export interface SavedReport {
  uuid: string;
  kind: "report" | "template";
  status: "draft" | "saved";
  title: string;
  origin: "system" | "manual" | "ai" | "learned";
  templateKey: string | null;
  definition: ReportDefinition;
  /** Optimistic concurrency token (cloud lock_version / local revision). */
  revision: number;
  updatedAt: string;
  lastOpenedAt: string | null;
}

export interface SnapshotSummary {
  uuid: string;
  reportUuid: string | null;
  title: string;
  periodStart: string | null;
  periodEnd: string;
  currency: string;
  calculationVersion: string;
  generatedAt: string;
}
export interface Snapshot extends SnapshotSummary { definition: ReportDefinition; result: ReportResult }

export interface ExportRecord {
  uuid: string;
  title: string;
  format: studio.ExportFormatId;
  scope: "report" | "block";
  filename: string;
  byteSize: number | null;
  status: "completed" | "failed";
  reportUuid: string | null;
  snapshotUuid: string | null;
  createdAt: string;
}

export interface ReportPreferences {
  period: studio.ReportPeriod;
  comparison: studio.ComparisonKind;
  currency: "base" | string;
  /** General Report sections the person excluded. */
  hiddenSections: studio.SectionId[];
}

/** Outcome of natural-language resolution (Level 0–3). */
export interface ResolveOutcome {
  level: 0 | 1 | 2 | 3;
  definition: ReportDefinition | null;
  /** Why: matched template/command id, or the unsupported capability explained. */
  explanation: { key: string; params?: Record<string, string | number> };
  matched?: { kind: "command" | "system_template" | "personal_template" | "learned"; id: string };
}

export type ReportSignal =
  | "template_selected" | "report_generated" | "report_modified" | "visualization_changed"
  | "report_saved" | "report_exported" | "report_rejected" | "feedback_positive" | "feedback_negative";

export class ReportsBackendError extends Error {
  constructor(public code: "network" | "not_found" | "invalid" | "conflict" | "forbidden" | "unavailable" | "failed", public status?: number) {
    super(code);
  }
}

export interface ReportsBackend {
  platform: "web" | "macos" | "windows" | "ios" | "android";
  /** Today in the workspace's time zone (period presets resolve against it). */
  today(): string;
  locale(): string;
  /** Facts for [start, end] (null start = all available history). Cached by the caller per window. */
  facts(window: { start: string | null; end: string }, signal?: AbortSignal): Promise<ReportFacts>;

  preferences(): Promise<ReportPreferences | null>;
  savePreferences(preferences: ReportPreferences): Promise<void>;

  listReports(): Promise<SavedReport[]>;
  saveReport(input: Omit<SavedReport, "uuid" | "revision" | "updatedAt" | "lastOpenedAt"> & { uuid?: string; revision?: number }): Promise<SavedReport>;
  deleteReport(uuid: string): Promise<void>;

  listSnapshots(): Promise<SnapshotSummary[]>;
  snapshot(uuid: string): Promise<Snapshot>;
  createSnapshot(input: { reportUuid: string | null; title: string; definition: ReportDefinition; result: ReportResult }): Promise<SnapshotSummary>;
  deleteSnapshot(uuid: string): Promise<void>;

  listExports(): Promise<ExportRecord[]>;
  recordExport(input: Omit<ExportRecord, "uuid" | "createdAt"> & { sha256: string | null; blockKey?: string | null }): Promise<void>;
  /** Saves bytes to the person's disk (desktop dialog) or triggers a browser download. Returns false if cancelled. */
  saveFile(filename: string, bytes: Uint8Array, mime: string): Promise<boolean>;

  /** Level 2 (server-side BAIE) report definition generation; null when AI is unavailable. */
  generateDefinition?: (request: { text: string; locale: string; context: { templates: string[] } }, signal?: AbortSignal) => Promise<ResolveOutcome | null>;
  /** Optional narrative for a finished result (server-side, S2/S3); null when AI is unavailable. */
  commentary?: (request: { definition: ReportDefinition; result: ReportResult; locale: string }, signal?: AbortSignal) => Promise<{ text: string; layer: "S2" | "S3" } | null>;
  /** Learning signal (implicit vs explicit is carried by the signal name). Never throws. */
  signal(signal: ReportSignal, detail: { templateId?: string; reportUuid?: string; visualization?: string; format?: string }): void;
  /** Feature flags / data present in this workspace (budgets, projects, business_accounting, tax, fixed_assets…). */
  features(): Promise<string[]>;
  /** Desktop cloud sync only (sync.ts): best-effort, non-blocking retry after a reconnection or an auth
   * change the caller already knows about (saving/deleting/snapshotting already triggers it on their own). */
  resync?: () => void;
  /** Desktop cloud sync only: a sync pulled in, or resolved a conflict over, a saved report/template this
   * device did not just write itself. A page listing saved reports (My Reports) should refetch; returns
   * an unsubscribe function. Never fires for a sync that found nothing new. */
  onDataChanged?: (listener: () => void) => () => void;
  /** Desktop cloud sync only: stops this backend's background retry loop. The caller (Reports.tsx) calls
   * this when it is about to replace the backend instance (an auth change), so the old instance's pending
   * retry never keeps running, or races the new instance, against the same local database. */
  dispose?: () => void;
}
