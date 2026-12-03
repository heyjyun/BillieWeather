-- Reports 2.0 (docs/architecture/reports-2.md): saved report definitions and personal templates,
-- immutable snapshots and export history for a local database. Mirrors the cloud tables
-- finance_report_definitions / finance_report_snapshots / finance_report_exports (db migration
-- 20261203232000). Additive only.
--
-- Report definitions are presentation settings, not financial records, so they are deliberately not
-- part of the undo history (history_changes); deletes are soft (deleted_at) so a sync can carry them.
-- `revision` is the optimistic-concurrency counter: a sync never overwrites a row whose revision moved
-- since the device last saw it (conflicts are kept as a copy, never silently dropped).

CREATE TABLE report_definitions (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'report' CHECK (kind IN ('report','template')),
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('draft','saved')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  schema_version TEXT NOT NULL,
  template_key TEXT,
  template_version INTEGER,
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('system','manual','ai','learned')),
  definition TEXT NOT NULL CHECK (json_valid(definition) AND length(definition) <= 262144),
  revision INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER,
  synced_at TEXT,
  last_opened_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX report_definitions_live ON report_definitions (deleted_at, updated_at);

CREATE TABLE report_snapshots (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  report_definition_id INTEGER REFERENCES report_definitions(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  period_start TEXT,
  period_end TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  calculation_version TEXT NOT NULL,
  facts_digest TEXT NOT NULL CHECK (length(facts_digest) = 64),
  definition TEXT NOT NULL CHECK (json_valid(definition)),
  result TEXT NOT NULL CHECK (json_valid(result) AND length(result) <= 4194304),
  exchange_rates TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(exchange_rates)),
  generated_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (period_start IS NULL OR period_start <= period_end)
);
CREATE INDEX report_snapshots_generated ON report_snapshots (generated_at);
CREATE INDEX report_snapshots_definition ON report_snapshots (report_definition_id);

-- Snapshots are immutable: regenerating creates a new snapshot.
CREATE TRIGGER report_snapshots_immutable BEFORE UPDATE ON report_snapshots
BEGIN
  SELECT RAISE(ABORT, 'report snapshots are immutable');
END;

CREATE TABLE report_exports (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  report_definition_id INTEGER REFERENCES report_definitions(id),
  report_snapshot_id INTEGER REFERENCES report_snapshots(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  format TEXT NOT NULL CHECK (format IN ('pdf','xlsx','csv','png','svg','html','json','docx','pptx','zip')),
  scope TEXT NOT NULL DEFAULT 'report' CHECK (scope IN ('report','block')),
  block_key TEXT,
  filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  byte_size INTEGER CHECK (byte_size IS NULL OR byte_size >= 0),
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX report_exports_created ON report_exports (created_at);
