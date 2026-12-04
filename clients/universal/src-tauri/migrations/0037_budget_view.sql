-- Budget spec §2.6/§15 (W8): local budgets get the display-view preference of the cloud model
-- (finance_budgets.view_preference). Additive: every existing row stays NULL (card, the default), exactly
-- as today. The other columns added to finance_budgets this workstream (period_config, starts_on, ends_on,
-- scope_rules, rollover_policy, notification_preferences, automation, source_template) are Rails/Web-only
-- concepts (compound scopes, rollover, notification delivery, automation) with no local SQLite equivalent
-- yet, and are left out of this migration; device budgets simply don't offer those features today. The
-- budgets history triggers are rebuilt to record the new column and the budgets undo history is emptied,
-- as src/services/history/tables.ts requires when a recorded table changes shape (same pattern as 0036).
ALTER TABLE budgets ADD COLUMN view TEXT
  CHECK (view IS NULL OR view IN ('table', 'card', 'progress', 'pie', 'bar', 'timeline', 'trend', 'variance'));

DROP TRIGGER IF EXISTS history_budgets_update;
CREATE TRIGGER history_budgets_update BEFORE UPDATE ON budgets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budgets', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'period', OLD.period, 'category', OLD.category, 'project_id', OLD.project_id, 'amount_cents', OLD.amount_cents, 'alert_percent', OLD.alert_percent, 'created_at', OLD.created_at, 'status', OLD.status, 'view', OLD.view)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budgets' AND row_key = json_array(OLD.id));
END;
DROP TRIGGER IF EXISTS history_budgets_delete;
CREATE TRIGGER history_budgets_delete BEFORE DELETE ON budgets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budgets', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'period', OLD.period, 'category', OLD.category, 'project_id', OLD.project_id, 'amount_cents', OLD.amount_cents, 'alert_percent', OLD.alert_percent, 'created_at', OLD.created_at, 'status', OLD.status, 'view', OLD.view)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budgets' AND row_key = json_array(OLD.id));
END;

DELETE FROM history_changes WHERE group_id IN (SELECT group_id FROM history_changes WHERE table_name = 'budgets');
DELETE FROM history_groups WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = history_groups.id);
