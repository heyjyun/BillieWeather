-- Budget spec §12: local budgets get the persistent lifecycle status of the cloud model (finance_budgets.status).
-- Additive: every existing row stays 'active', exactly as today; index_budgets_on_scope is unchanged (narrowing
-- it to live budgets is the reviewed follow-up in docs/handoff/budget-engine/migrations). The budgets history
-- triggers are rebuilt to record the new column and the budgets undo history is emptied, as
-- src/services/history/tables.ts requires when a recorded table changes shape.
ALTER TABLE budgets ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('draft', 'scheduled', 'active', 'paused', 'completed', 'archived'));

DROP TRIGGER IF EXISTS history_budgets_update;
CREATE TRIGGER history_budgets_update BEFORE UPDATE ON budgets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budgets', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'period', OLD.period, 'category', OLD.category, 'project_id', OLD.project_id, 'amount_cents', OLD.amount_cents, 'alert_percent', OLD.alert_percent, 'created_at', OLD.created_at, 'status', OLD.status)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budgets' AND row_key = json_array(OLD.id));
END;
DROP TRIGGER IF EXISTS history_budgets_delete;
CREATE TRIGGER history_budgets_delete BEFORE DELETE ON budgets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budgets', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'period', OLD.period, 'category', OLD.category, 'project_id', OLD.project_id, 'amount_cents', OLD.amount_cents, 'alert_percent', OLD.alert_percent, 'created_at', OLD.created_at, 'status', OLD.status)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budgets' AND row_key = json_array(OLD.id));
END;

DELETE FROM history_changes WHERE group_id IN (SELECT group_id FROM history_changes WHERE table_name = 'budgets');
DELETE FROM history_groups WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = history_groups.id);
