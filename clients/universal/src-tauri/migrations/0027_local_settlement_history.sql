CREATE TRIGGER history_account_currency_ledgers_insert AFTER INSERT ON account_currency_ledgers
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_currency_ledgers', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_currency_ledgers' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_account_currency_ledgers_update BEFORE UPDATE ON account_currency_ledgers
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_currency_ledgers', json_array(OLD.id), json_object('id', OLD.id, 'account_id', OLD.account_id, 'currency_code', OLD.currency_code, 'status', OLD.status, 'origin', OLD.origin, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_currency_ledgers' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_currency_ledgers', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_currency_ledgers' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_account_currency_ledgers_delete BEFORE DELETE ON account_currency_ledgers
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_currency_ledgers', json_array(OLD.id), json_object('id', OLD.id, 'account_id', OLD.account_id, 'currency_code', OLD.currency_code, 'status', OLD.status, 'origin', OLD.origin, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_currency_ledgers' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_settlements_insert AFTER INSERT ON settlements
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlements', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlements' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_settlements_update BEFORE UPDATE ON settlements
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlements', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'account_currency_ledger_id', OLD.account_currency_ledger_id, 'settled_amount', OLD.settled_amount, 'settled_currency', OLD.settled_currency, 'settlement_date', OLD.settlement_date, 'effective_fx_rate', OLD.effective_fx_rate, 'rate_from_currency', OLD.rate_from_currency, 'rate_source', OLD.rate_source, 'fee_amount', OLD.fee_amount, 'status', OLD.status, 'reverses_settlement_id', OLD.reverses_settlement_id, 'bank_reference', OLD.bank_reference, 'source_transaction_id', OLD.source_transaction_id, 'decided_by', OLD.decided_by, 'fingerprint', OLD.fingerprint, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlements' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlements', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlements' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_settlements_delete BEFORE DELETE ON settlements
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlements', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'account_currency_ledger_id', OLD.account_currency_ledger_id, 'settled_amount', OLD.settled_amount, 'settled_currency', OLD.settled_currency, 'settlement_date', OLD.settlement_date, 'effective_fx_rate', OLD.effective_fx_rate, 'rate_from_currency', OLD.rate_from_currency, 'rate_source', OLD.rate_source, 'fee_amount', OLD.fee_amount, 'status', OLD.status, 'reverses_settlement_id', OLD.reverses_settlement_id, 'bank_reference', OLD.bank_reference, 'source_transaction_id', OLD.source_transaction_id, 'decided_by', OLD.decided_by, 'fingerprint', OLD.fingerprint, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlements' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_settlement_allocations_insert AFTER INSERT ON settlement_allocations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_settlement_allocations_update BEFORE UPDATE ON settlement_allocations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(OLD.id), json_object('id', OLD.id, 'settlement_id', OLD.settlement_id, 'transaction_id', OLD.transaction_id, 'settled_amount', OLD.settled_amount, 'original_amount', OLD.original_amount, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_settlement_allocations_delete BEFORE DELETE ON settlement_allocations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(OLD.id), json_object('id', OLD.id, 'settlement_id', OLD.settlement_id, 'transaction_id', OLD.transaction_id, 'settled_amount', OLD.settled_amount, 'original_amount', OLD.original_amount, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(OLD.id));
END;
