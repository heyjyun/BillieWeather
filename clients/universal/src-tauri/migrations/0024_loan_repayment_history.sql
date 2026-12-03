CREATE TRIGGER history_loan_repayment_settings_insert AFTER INSERT ON settings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL AND NEW.key GLOB 'loan_repayment:*' AND NEW.key <> 'loan_repayment:sentinel'
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settings', json_array(NEW.key), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settings' AND row_key = json_array(NEW.key));
END;
CREATE TRIGGER history_loan_repayment_settings_update BEFORE UPDATE ON settings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL AND OLD.key GLOB 'loan_repayment:*' AND OLD.key <> 'loan_repayment:sentinel'
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settings', json_array(OLD.key), json_object('key', OLD.key, 'value', OLD.value)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settings' AND row_key = json_array(OLD.key));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settings', json_array(NEW.key), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settings' AND row_key = json_array(NEW.key)) AND (NEW.key IS NOT OLD.key COLLATE BINARY);
END;
CREATE TRIGGER history_loan_repayment_settings_delete BEFORE DELETE ON settings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL AND OLD.key GLOB 'loan_repayment:*' AND OLD.key <> 'loan_repayment:sentinel'
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settings', json_array(OLD.key), json_object('key', OLD.key, 'value', OLD.value)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settings' AND row_key = json_array(OLD.key));
END;
