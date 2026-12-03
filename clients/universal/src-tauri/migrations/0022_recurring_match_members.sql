CREATE TABLE recurring_match_members (
    recurring_rule_id INTEGER NOT NULL REFERENCES recurring_rules(id) ON DELETE CASCADE,
    transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
    primary_transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE
);
CREATE INDEX index_recurring_match_members_on_primary ON recurring_match_members(primary_transaction_id);
CREATE INDEX index_recurring_match_members_on_rule ON recurring_match_members(recurring_rule_id);

CREATE TRIGGER history_recurring_match_members_insert AFTER INSERT ON recurring_match_members
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'recurring_match_members', json_array(NEW.transaction_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'recurring_match_members' AND row_key = json_array(NEW.transaction_id));
END;
CREATE TRIGGER history_recurring_match_members_update BEFORE UPDATE ON recurring_match_members
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'recurring_match_members', json_array(OLD.transaction_id), json_object('transaction_id', OLD.transaction_id, 'recurring_rule_id', OLD.recurring_rule_id, 'primary_transaction_id', OLD.primary_transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'recurring_match_members' AND row_key = json_array(OLD.transaction_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'recurring_match_members', json_array(NEW.transaction_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'recurring_match_members' AND row_key = json_array(NEW.transaction_id)) AND (NEW.transaction_id IS NOT OLD.transaction_id COLLATE BINARY);
END;
CREATE TRIGGER history_recurring_match_members_delete BEFORE DELETE ON recurring_match_members
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'recurring_match_members', json_array(OLD.transaction_id), json_object('transaction_id', OLD.transaction_id, 'recurring_rule_id', OLD.recurring_rule_id, 'primary_transaction_id', OLD.primary_transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'recurring_match_members' AND row_key = json_array(OLD.transaction_id));
END;
