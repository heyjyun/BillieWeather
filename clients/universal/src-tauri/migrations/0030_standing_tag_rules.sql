CREATE TABLE tag_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  remote_id INTEGER UNIQUE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  merchant_key TEXT,
  category TEXT,
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  CHECK (merchant_key IS NOT NULL OR category IS NOT NULL OR account_id IS NOT NULL OR project_id IS NOT NULL)
);
CREATE UNIQUE INDEX tag_rules_conditions ON tag_rules (
  tag_id, coalesce(merchant_key, ''), coalesce(category, ''), coalesce(account_id, -1), coalesce(project_id, -1)
);

CREATE TABLE tag_rule_suppressions (
  rule_id INTEGER NOT NULL REFERENCES tag_rules(id) ON DELETE CASCADE,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  PRIMARY KEY (rule_id, transaction_id)
);
CREATE TRIGGER history_tag_rules_insert AFTER INSERT ON tag_rules
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rules' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rules', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rules' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_tag_rules_update BEFORE UPDATE ON tag_rules
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rules', json_array(OLD.id), json_object('id', OLD.id, 'remote_id', OLD.remote_id, 'tag_id', OLD.tag_id, 'merchant_key', OLD.merchant_key, 'category', OLD.category, 'account_id', OLD.account_id, 'project_id', OLD.project_id, 'active', OLD.active)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rules' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_tag_rules_delete BEFORE DELETE ON tag_rules
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rules', json_array(OLD.id), json_object('id', OLD.id, 'remote_id', OLD.remote_id, 'tag_id', OLD.tag_id, 'merchant_key', OLD.merchant_key, 'category', OLD.category, 'account_id', OLD.account_id, 'project_id', OLD.project_id, 'active', OLD.active)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rules' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_tag_rule_suppressions_insert AFTER INSERT ON tag_rule_suppressions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rule_suppressions', json_array(NEW.rule_id, NEW.transaction_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rule_suppressions' AND row_key = json_array(NEW.rule_id, NEW.transaction_id));
END;
CREATE TRIGGER history_tag_rule_suppressions_update BEFORE UPDATE ON tag_rule_suppressions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rule_suppressions', json_array(OLD.rule_id, OLD.transaction_id), json_object('rule_id', OLD.rule_id, 'transaction_id', OLD.transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rule_suppressions' AND row_key = json_array(OLD.rule_id, OLD.transaction_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rule_suppressions', json_array(NEW.rule_id, NEW.transaction_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rule_suppressions' AND row_key = json_array(NEW.rule_id, NEW.transaction_id)) AND (NEW.rule_id IS NOT OLD.rule_id COLLATE BINARY OR NEW.transaction_id IS NOT OLD.transaction_id COLLATE BINARY);
END;
CREATE TRIGGER history_tag_rule_suppressions_delete BEFORE DELETE ON tag_rule_suppressions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'tag_rule_suppressions', json_array(OLD.rule_id, OLD.transaction_id), json_object('rule_id', OLD.rule_id, 'transaction_id', OLD.transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'tag_rule_suppressions' AND row_key = json_array(OLD.rule_id, OLD.transaction_id));
END;

-- Derived work queue. Undo/redo replays the tag changes captured with the original edit.
CREATE TABLE tag_rule_pending (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE
);
CREATE TRIGGER tag_rules_new_transaction AFTER INSERT ON transactions
WHEN (SELECT replaying FROM history_state WHERE id = 1) = 0 AND EXISTS (SELECT 1 FROM tag_rules WHERE active = 1)
BEGIN
  INSERT OR IGNORE INTO tag_rule_pending(transaction_id) VALUES (NEW.id);
END;
CREATE TRIGGER tag_rules_changed_transaction AFTER UPDATE OF category, account_id, project_id, description, original_description ON transactions
WHEN (SELECT replaying FROM history_state WHERE id = 1) = 0 AND EXISTS (SELECT 1 FROM tag_rules WHERE active = 1)
  AND (OLD.category IS NOT NEW.category OR OLD.account_id IS NOT NEW.account_id OR OLD.project_id IS NOT NEW.project_id
       OR OLD.description IS NOT NEW.description OR OLD.original_description IS NOT NEW.original_description)
BEGIN
  INSERT OR IGNORE INTO tag_rule_pending(transaction_id) VALUES (NEW.id);
END;
