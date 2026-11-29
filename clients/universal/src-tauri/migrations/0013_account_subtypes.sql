-- Refined account types (term deposit, retirement, mortgage, auto loan, personal loan, custom) are stored
-- beside the unchanged base type, so existing accounts keep their exact meaning and older readers still see
-- a valid account_type. Additive only: no table rebuild. Undo images gain the column like migration 12.
ALTER TABLE accounts ADD COLUMN account_subtype TEXT CHECK (account_subtype IS NULL OR (account_subtype = 'term_deposit' AND account_type = 'savings') OR (account_subtype = 'retirement' AND account_type = 'investment') OR (account_subtype = 'mortgage' AND account_type = 'loan') OR (account_subtype = 'auto_loan' AND account_type = 'loan') OR (account_subtype = 'personal_loan' AND account_type = 'loan') OR (account_subtype = 'custom' AND account_type = 'other'));
UPDATE history_changes SET
  before_image = CASE WHEN before_image IS NOT NULL THEN json_set(before_image,'$.account_subtype',NULL) END,
  after_image = CASE WHEN after_image IS NOT NULL THEN json_set(after_image,'$.account_subtype',NULL) END
WHERE table_name = 'accounts';
DROP TRIGGER history_accounts_update;
DROP TRIGGER history_accounts_delete;
CREATE TRIGGER history_accounts_update BEFORE UPDATE ON accounts
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'accounts', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'account_type', OLD.account_type, 'currency', OLD.currency, 'institution', OLD.institution, 'last4', OLD.last4, 'account_key', OLD.account_key, 'opening_balance_cents', OLD.opening_balance_cents, 'opening_balance_on', OLD.opening_balance_on, 'opening_balance_source', OLD.opening_balance_source, 'credit_limit_cents', OLD.credit_limit_cents, 'statement_day', OLD.statement_day, 'due_day', OLD.due_day, 'include_in_net_worth', OLD.include_in_net_worth, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'balance_snapshot', OLD.balance_snapshot, 'account_subtype', OLD.account_subtype)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'accounts' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_accounts_delete BEFORE DELETE ON accounts
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'accounts', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'account_type', OLD.account_type, 'currency', OLD.currency, 'institution', OLD.institution, 'last4', OLD.last4, 'account_key', OLD.account_key, 'opening_balance_cents', OLD.opening_balance_cents, 'opening_balance_on', OLD.opening_balance_on, 'opening_balance_source', OLD.opening_balance_source, 'credit_limit_cents', OLD.credit_limit_cents, 'statement_day', OLD.statement_day, 'due_day', OLD.due_day, 'include_in_net_worth', OLD.include_in_net_worth, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'balance_snapshot', OLD.balance_snapshot, 'account_subtype', OLD.account_subtype)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'accounts' AND row_key = json_array(OLD.id));
END;
