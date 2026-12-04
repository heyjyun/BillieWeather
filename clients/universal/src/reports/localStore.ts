// Reports 2.0 — local persistence on SQLite migration 0035 (report_definitions, report_snapshots,
// report_exports). The desktop localBackend delegates its saved-report, snapshot and export-history methods
// here (docs/architecture/reports-2.md §Persistence and sync).
//
// - Definitions: every definition is validated (validateDefinition) before it is stored. A save of an existing
//   report must carry the revision it was loaded at; a stale revision throws ReportsBackendError("conflict")
//   and never overwrites. Deletes are soft (deleted_at) so a later sync can carry them.
// - Snapshots are immutable (the 0035 trigger refuses UPDATE): regenerate creates a new snapshot.
// - Export history stores metadata only (format, size, sha256), never the file.
//
// Definitions are presentation settings, not financial records, so these writes are deliberately not part
// of the Undo history (store.record); they go straight to the connection.
import { studio } from "@billie/reporting";
import type { SqlDriver } from "../services/store";
import { randomId } from "../services/ids";
import { ReportsBackendError, type ExportRecord, type ReportsBackend, type SavedReport, type Snapshot, type SnapshotSummary } from "./backend";

type ReportDefinition = studio.ReportDefinition;
type ReportResult = studio.ReportResult;

export type LocalReportStore = Pick<ReportsBackend,
  "listReports" | "saveReport" | "deleteReport" | "listSnapshots" | "snapshot" | "createSnapshot" | "deleteSnapshot" | "listExports" | "recordExport"> & {
  /** One live (not deleted) saved report or template; null when unknown or deleted. */
  report(uuid: string): Promise<SavedReport | null>;
  /** Records that the person opened a report (does not change its revision). */
  markOpened(uuid: string): Promise<void>;
};

export interface LocalReportStoreOptions {
  /** ISO timestamp source (tests pin it). */
  now?: () => string;
  /** uuid source (tests pin it). */
  uuid?: () => string;
}

interface DefinitionRow {
  uuid: string; kind: string; status: string; title: string; template_key: string | null; origin: string;
  definition: string; revision: number; updated_at: string; last_opened_at: string | null;
}
interface SnapshotRow {
  uuid: string; report_uuid: string | null; title: string; period_start: string | null; period_end: string; currency: string;
  calculation_version: string; generated_at: string; definition?: string; result?: string;
}
interface ExportRow {
  uuid: string; title: string; format: string; scope: string; filename: string; byte_size: number | null; status: string;
  report_uuid: string | null; snapshot_uuid: string | null; created_at: string;
}

const KINDS = ["report", "template"] as const;
const STATUSES = ["draft", "saved"] as const;
const ORIGINS = ["system", "manual", "ai", "learned"] as const;
const SHA256 = /^[0-9a-f]{64}$/;
const CURRENCY = /^[A-Z]{3}$/;

const DEFINITION_COLUMNS = "uuid, kind, status, title, template_key, origin, definition, revision, updated_at, last_opened_at";

function toSaved(row: DefinitionRow): SavedReport {
  return {
    uuid: row.uuid,
    kind: row.kind as SavedReport["kind"],
    status: row.status as SavedReport["status"],
    title: row.title,
    origin: row.origin as SavedReport["origin"],
    templateKey: row.template_key,
    definition: JSON.parse(row.definition) as ReportDefinition,
    revision: Number(row.revision),
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at,
  };
}

function toSummary(row: SnapshotRow): SnapshotSummary {
  return {
    uuid: row.uuid, reportUuid: row.report_uuid, title: row.title, periodStart: row.period_start, periodEnd: row.period_end,
    currency: row.currency, calculationVersion: row.calculation_version, generatedAt: row.generated_at,
  };
}

function cleanTitle(title: unknown): string {
  const text = typeof title === "string" ? title.trim() : "";
  if (!text || text.length > studio.LIMITS.titleLength) throw new ReportsBackendError("invalid");
  return text;
}

function validated(definition: ReportDefinition): ReportDefinition {
  if (!studio.validateDefinition(definition).ok) throw new ReportsBackendError("invalid");
  return definition;
}

export function createLocalReportStore(sql: SqlDriver, options: LocalReportStoreOptions = {}): LocalReportStore {
  const now = options.now ?? (() => new Date().toISOString());
  const uuid = options.uuid ?? randomId;

  const definitionId = async (reportUuid: string | null): Promise<number | null> => {
    if (!reportUuid) return null;
    const [row] = await sql.select<{ id: number }>("SELECT id FROM report_definitions WHERE uuid = ?", [reportUuid]);
    if (!row) throw new ReportsBackendError("not_found");
    return Number(row.id);
  };
  const snapshotId = async (snapshotUuid: string | null): Promise<number | null> => {
    if (!snapshotUuid) return null;
    const [row] = await sql.select<{ id: number }>("SELECT id FROM report_snapshots WHERE uuid = ?", [snapshotUuid]);
    if (!row) throw new ReportsBackendError("not_found");
    return Number(row.id);
  };
  const live = async (reportUuid: string): Promise<SavedReport | null> => {
    const [row] = await sql.select<DefinitionRow>(`SELECT ${DEFINITION_COLUMNS} FROM report_definitions WHERE uuid = ? AND deleted_at IS NULL`, [reportUuid]);
    return row ? toSaved(row) : null;
  };

  return {
    async listReports() {
      const rows = await sql.select<DefinitionRow>(
        `SELECT ${DEFINITION_COLUMNS} FROM report_definitions WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC`);
      return rows.map(toSaved);
    },

    report: live,

    async saveReport(input) {
      const title = cleanTitle(input.title);
      if (!KINDS.includes(input.kind) || !STATUSES.includes(input.status) || !ORIGINS.includes(input.origin)) throw new ReportsBackendError("invalid");
      if (input.templateKey !== null && (typeof input.templateKey !== "string" || input.templateKey.length > 120)) throw new ReportsBackendError("invalid");
      const id = input.uuid ?? uuid();
      // The stored definition carries its stable id; the row title is authoritative for lists.
      const definition = validated({ ...structuredClone(input.definition), id });
      const document = JSON.stringify(definition);
      const at = now();
      const [existing] = await sql.select<{ revision: number; deleted_at: string | null }>(
        "SELECT revision, deleted_at FROM report_definitions WHERE uuid = ?", [id]);
      if (existing) {
        if (existing.deleted_at !== null) throw new ReportsBackendError("not_found");
        // A save without the revision it was based on is a blind overwrite: refuse it like a stale one.
        if (input.revision === undefined || Number(existing.revision) !== input.revision) throw new ReportsBackendError("conflict");
        const result = await sql.execute(
          `UPDATE report_definitions SET kind = ?, status = ?, title = ?, schema_version = ?, template_key = ?, template_version = ?,
             origin = ?, definition = ?, revision = revision + 1, updated_at = ?
           WHERE uuid = ? AND revision = ? AND deleted_at IS NULL`,
          [input.kind, input.status, title, definition.schema, input.templateKey, definition.template?.version ?? null,
            input.origin, document, at, id, input.revision]);
        if (result.rowsAffected !== 1) throw new ReportsBackendError("conflict");
      } else {
        await sql.execute(
          `INSERT INTO report_definitions (uuid, kind, status, title, schema_version, template_key, template_version, origin, definition, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [id, input.kind, input.status, title, definition.schema, input.templateKey, definition.template?.version ?? null,
            input.origin, document, at, at]);
      }
      const saved = await live(id);
      if (!saved) throw new ReportsBackendError("failed");
      return saved;
    },

    async deleteReport(reportUuid) {
      // One timestamp for both columns (like saveReport's `at`): deleted_at and updated_at must agree
      // exactly, since sync's dirty check is `updated_at > synced_at` and a delete must always sync.
      const at = now();
      const result = await sql.execute(
        "UPDATE report_definitions SET deleted_at = ?, updated_at = ? WHERE uuid = ? AND deleted_at IS NULL", [at, at, reportUuid]);
      if (result.rowsAffected !== 1) throw new ReportsBackendError("not_found");
    },

    async markOpened(reportUuid) {
      await sql.execute("UPDATE report_definitions SET last_opened_at = ? WHERE uuid = ? AND deleted_at IS NULL", [now(), reportUuid]);
    },

    async listSnapshots() {
      const rows = await sql.select<SnapshotRow>(
        `SELECT s.uuid, d.uuid AS report_uuid, s.title, s.period_start, s.period_end, s.currency, s.calculation_version, s.generated_at
         FROM report_snapshots s LEFT JOIN report_definitions d ON d.id = s.report_definition_id
         ORDER BY s.generated_at DESC, s.id DESC`);
      return rows.map(toSummary);
    },

    async snapshot(snapshotUuid): Promise<Snapshot> {
      const [row] = await sql.select<SnapshotRow>(
        `SELECT s.uuid, d.uuid AS report_uuid, s.title, s.period_start, s.period_end, s.currency, s.calculation_version, s.generated_at,
                s.definition, s.result
         FROM report_snapshots s LEFT JOIN report_definitions d ON d.id = s.report_definition_id WHERE s.uuid = ?`, [snapshotUuid]);
      if (!row) throw new ReportsBackendError("not_found");
      return { ...toSummary(row), definition: JSON.parse(row.definition as string), result: JSON.parse(row.result as string) as ReportResult };
    },

    async createSnapshot(input) {
      const title = cleanTitle(input.title);
      const definition = validated(structuredClone(input.definition));
      const result = input.result;
      if (!result || result.schema !== studio.RESULT_SCHEMA || !CURRENCY.test(result.currency) || !SHA256.test(result.factsDigest ?? "") ||
        typeof result.period?.end !== "string" || typeof result.calculationVersion !== "string") throw new ReportsBackendError("invalid");
      const reportId = await definitionId(input.reportUuid);
      const id = uuid();
      try {
        await sql.execute(
          `INSERT INTO report_snapshots (uuid, report_definition_id, title, period_start, period_end, currency, calculation_version,
             facts_digest, definition, result, exchange_rates, generated_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, reportId, title, result.period.start, result.period.end, result.currency, result.calculationVersion, result.factsDigest,
            JSON.stringify(definition), JSON.stringify(result), JSON.stringify(result.exchangeRates ?? []), result.generatedAt, now()]);
      } catch {
        // CHECK constraints (size, period order) refused it.
        throw new ReportsBackendError("invalid");
      }
      return {
        uuid: id, reportUuid: input.reportUuid, title, periodStart: result.period.start, periodEnd: result.period.end,
        currency: result.currency, calculationVersion: result.calculationVersion, generatedAt: result.generatedAt,
      };
    },

    async deleteSnapshot(snapshotUuid) {
      const id = await snapshotId(snapshotUuid);
      // Export history outlives the snapshot (metadata only); it just stops pointing at it.
      const [, removed] = await sql.transaction([
        { sql: "UPDATE report_exports SET report_snapshot_id = NULL WHERE report_snapshot_id = ?", params: [id] },
        { sql: "DELETE FROM report_snapshots WHERE id = ?", params: [id] },
      ]);
      if (removed.rowsAffected !== 1) throw new ReportsBackendError("not_found");
    },

    async listExports() {
      const rows = await sql.select<ExportRow>(
        `SELECT e.uuid, e.title, e.format, e.scope, e.filename, e.byte_size, e.status, d.uuid AS report_uuid, s.uuid AS snapshot_uuid, e.created_at
         FROM report_exports e
         LEFT JOIN report_definitions d ON d.id = e.report_definition_id
         LEFT JOIN report_snapshots s ON s.id = e.report_snapshot_id
         ORDER BY e.created_at DESC, e.id DESC`);
      return rows.map((row): ExportRecord => ({
        uuid: row.uuid, title: row.title, format: row.format as ExportRecord["format"], scope: row.scope as ExportRecord["scope"],
        filename: row.filename, byteSize: row.byte_size === null ? null : Number(row.byte_size), status: row.status as ExportRecord["status"],
        reportUuid: row.report_uuid, snapshotUuid: row.snapshot_uuid, createdAt: row.created_at,
      }));
    },

    async recordExport(input) {
      const title = cleanTitle(input.title);
      if (!studio.exportFormat(input.format) || !["report", "block"].includes(input.scope) || !["completed", "failed"].includes(input.status)) throw new ReportsBackendError("invalid");
      if (input.sha256 !== null && !SHA256.test(input.sha256)) throw new ReportsBackendError("invalid");
      const filename = input.filename.trim();
      if (!filename || filename.length > 200 || /[\\/]/.test(filename)) throw new ReportsBackendError("invalid");
      const reportId = await definitionId(input.reportUuid);
      const snapId = await snapshotId(input.snapshotUuid);
      await sql.execute(
        `INSERT INTO report_exports (uuid, report_definition_id, report_snapshot_id, title, format, scope, block_key, filename, byte_size, sha256, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), reportId, snapId, title, input.format, input.scope, input.blockKey ?? null, filename, input.byteSize, input.sha256, input.status, now()]);
    },
  };
}
