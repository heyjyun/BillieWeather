-- Immutable server revisions. A report can pin its evidence before compaction.
CREATE TABLE fx_snapshots (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 64),
  effective_on TEXT NOT NULL,
  synchronized_at TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1))
);
CREATE INDEX fx_snapshots_as_of ON fx_snapshots(effective_on DESC, synchronized_at DESC, id);
