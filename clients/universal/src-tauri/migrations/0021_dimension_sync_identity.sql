-- Version 21: sync identity for merchants, projects and tags (docs/architecture/category-hierarchy.md,
-- "Dimensions (merchants, projects, tags): sync"). Additive only: one nullable column per table plus a
-- partial unique index, matching the
-- same `remote_id` convention statements and transactions already use (migration 0002, 0007) — the
-- website's Finance::Merchant/Project/Tag id travels unchanged, rather than a client-minted id, so a
-- device's rows and the website's rows are provably the same record across a sync round-trip. NULL
-- (the default for every existing row) means "created on this device, not yet matched to a website row",
-- exactly like a local-only statement or transaction today.
ALTER TABLE merchants ADD COLUMN remote_id INTEGER;
ALTER TABLE projects ADD COLUMN remote_id INTEGER;
ALTER TABLE tags ADD COLUMN remote_id INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS index_merchants_on_remote_id ON merchants (remote_id) WHERE remote_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS index_projects_on_remote_id ON projects (remote_id) WHERE remote_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS index_tags_on_remote_id ON tags (remote_id) WHERE remote_id IS NOT NULL;

-- Undo/Redo (migration 0010, src/services/history/tables.ts) records every column of these three
-- tables: `remote_id` must join the update/delete triggers' captured image, same as migration 0018 did
-- for accounts' own new columns. Existing recorded images (from before this migration) are backfilled
-- with remote_id: NULL rather than cleared, so history already on a device stays undoable.
UPDATE history_changes SET
  before_image = CASE WHEN before_image IS NOT NULL THEN json_set(before_image, '$.remote_id', NULL) END,
  after_image = CASE WHEN after_image IS NOT NULL THEN json_set(after_image, '$.remote_id', NULL) END
WHERE table_name IN ('merchants', 'projects', 'tags');

DROP TRIGGER history_merchants_update;
DROP TRIGGER history_merchants_delete;
CREATE TRIGGER history_merchants_update BEFORE UPDATE ON merchants
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'merchants', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'merchants' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_merchants_delete BEFORE DELETE ON merchants
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'merchants', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'merchants' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER history_projects_update;
DROP TRIGGER history_projects_delete;
CREATE TRIGGER history_projects_update BEFORE UPDATE ON projects
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'projects', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'projects' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_projects_delete BEFORE DELETE ON projects
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'projects', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'projects' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER history_tags_update;
DROP TRIGGER history_tags_delete;
CREATE TRIGGER history_tags_update BEFORE UPDATE ON tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tags', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tags' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_tags_delete BEFORE DELETE ON tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tags', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'remote_id', OLD.remote_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tags' AND row_key = json_array(OLD.id));
END;
