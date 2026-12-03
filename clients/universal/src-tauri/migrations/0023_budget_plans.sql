-- Existing local budgets retain their default simple plan until the first planning edit.
CREATE TABLE budget_plans (
    budget_id INTEGER PRIMARY KEY REFERENCES budgets(id) ON DELETE CASCADE,
    document TEXT NOT NULL CHECK (json_valid(document))
);

CREATE TRIGGER budget_plan_limit BEFORE UPDATE OF amount_cents ON budgets
WHEN EXISTS (
    SELECT 1 FROM budget_plans p WHERE p.budget_id = OLD.id
      AND json_extract(p.document, '$.method') = 'zero_based'
      AND NEW.amount_cents < (SELECT COALESCE(SUM(json_extract(line.value, '$.amountCents')), 0)
                              FROM json_each(p.document, '$.allocations') AS line)
)
BEGIN
    SELECT RAISE(ABORT, 'budget_allocation_limit');
END;

CREATE TRIGGER history_budget_plans_insert AFTER INSERT ON budget_plans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budget_plans', json_array(NEW.budget_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budget_plans' AND row_key = json_array(NEW.budget_id));
END;
CREATE TRIGGER history_budget_plans_update BEFORE UPDATE ON budget_plans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budget_plans', json_array(OLD.budget_id), json_object('budget_id', OLD.budget_id, 'document', OLD.document)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budget_plans' AND row_key = json_array(OLD.budget_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budget_plans', json_array(NEW.budget_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budget_plans' AND row_key = json_array(NEW.budget_id)) AND (NEW.budget_id IS NOT OLD.budget_id COLLATE BINARY);
END;
CREATE TRIGGER history_budget_plans_delete BEFORE DELETE ON budget_plans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'budget_plans', json_array(OLD.budget_id), json_object('budget_id', OLD.budget_id, 'document', OLD.document)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'budget_plans' AND row_key = json_array(OLD.budget_id));
END;
