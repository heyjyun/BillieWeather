-- Version 38: a tag name may be 60 characters, as on the website (Finance::Tag validates length <= 60;
-- merchants and projects already allow 60 here). Version 7 limited `tags.name` to 40, so a website tag of
-- 41-60 characters could not be stored and the download had to leave it out (N-TAGLEN).
--
-- SQLite cannot change a CHECK in place, so `tags` is rebuilt (as version 3 did for transactions). Every
-- row keeps its id, uuid and all other values; the AUTOINCREMENT high-water mark is kept, so an id of a
-- tag deleted earlier is never handed out again (history can still restore that tag).
--
-- The native app runs this inside one transaction with foreign keys ON. There, DROP TABLE first deletes
-- the table's rows, which cascades into transaction_tags, account_tags and tag_rules (and from tag_rules
-- into tag_rule_suppressions). Their rows are therefore copied aside first and put back afterwards.
-- With foreign keys OFF (the browser preview) nothing cascades and putting back changes nothing
-- (INSERT OR IGNORE). No history is recorded: the history triggers only write while an edit has opened
-- a group, and a group is opened and closed inside one transaction, never across this migration.
--
-- Rollback: restore the automatic pre-migration copy or a backup; a name longer than 40 characters
-- cannot go back into the old table.
CREATE TABLE billie_v38_transaction_tags AS SELECT transaction_id, tag_id FROM transaction_tags;
CREATE TABLE billie_v38_account_tags AS SELECT account_id, tag_id FROM account_tags;
CREATE TABLE billie_v38_tag_rules AS SELECT id, remote_id, tag_id, merchant_key, category, account_id, project_id, active FROM tag_rules;
CREATE TABLE billie_v38_tag_rule_suppressions AS SELECT rule_id, transaction_id FROM tag_rule_suppressions;

CREATE TABLE tags_v38 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 60),
  note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  remote_id INTEGER
);
INSERT INTO tags_v38 (id, uuid, name, note, sort_order, archived_at, created_at, updated_at, remote_id)
  SELECT id, uuid, name, note, sort_order, archived_at, created_at, updated_at, remote_id FROM tags ORDER BY id;
-- Keep the highest id ever used, also when that tag has since been deleted.
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'tags_v38', seq FROM sqlite_sequence WHERE name = 'tags'
    AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'tags_v38');
UPDATE sqlite_sequence SET seq = max(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'tags'), 0)) WHERE name = 'tags_v38';

DROP TABLE tags;
ALTER TABLE tags_v38 RENAME TO tags;

-- Put back what the cascade removed (ids and values unchanged).
INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) SELECT transaction_id, tag_id FROM billie_v38_transaction_tags;
INSERT OR IGNORE INTO account_tags (account_id, tag_id) SELECT account_id, tag_id FROM billie_v38_account_tags;
INSERT OR IGNORE INTO tag_rules (id, remote_id, tag_id, merchant_key, category, account_id, project_id, active)
  SELECT id, remote_id, tag_id, merchant_key, category, account_id, project_id, active FROM billie_v38_tag_rules ORDER BY id;
INSERT OR IGNORE INTO tag_rule_suppressions (rule_id, transaction_id) SELECT rule_id, transaction_id FROM billie_v38_tag_rule_suppressions;
DROP TABLE billie_v38_transaction_tags;
DROP TABLE billie_v38_account_tags;
DROP TABLE billie_v38_tag_rules;
DROP TABLE billie_v38_tag_rule_suppressions;

-- The index and the history triggers went with the old table: the same definitions as before
-- (index from version 21; insert trigger from version 10; update and delete triggers from version 21).
CREATE UNIQUE INDEX IF NOT EXISTS index_tags_on_remote_id ON tags (remote_id) WHERE remote_id IS NOT NULL;
CREATE TRIGGER history_tags_insert AFTER INSERT ON tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tags' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tags', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tags' AND row_key = json_array(NEW.id));
END;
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
