-- Older local transfer links keep an unknown fee until the user supplies it.
ALTER TABLE transaction_links ADD COLUMN transfer_fee_cents INTEGER
  CHECK (transfer_fee_cents IS NULL OR (typeof(transfer_fee_cents)='integer' AND transfer_fee_cents>=0));

UPDATE history_changes SET
  before_image=CASE WHEN before_image IS NOT NULL THEN json_set(before_image,'$.transfer_fee_cents',NULL) END,
  after_image=CASE WHEN after_image IS NOT NULL THEN json_set(after_image,'$.transfer_fee_cents',NULL) END
WHERE table_name='transaction_links';

-- An older local writer assigned the sending currency to both legs. Restrict the
-- correction to its own confirmed manual-container pairs with no separate FX evidence.
CREATE TEMP TABLE billie_transfer_repair AS
SELECT credit.id,credit.account_id,credit.currency AS old_currency,destination.currency AS new_currency
FROM transaction_links l JOIN transactions debit ON debit.id=l.from_transaction_id
JOIN transactions credit ON credit.id=l.to_transaction_id JOIN accounts sender ON sender.id=debit.account_id
JOIN accounts destination ON destination.id=credit.account_id JOIN statements s ON s.id=credit.statement_id
WHERE l.link_type IN ('transfer','card_payment') AND l.status='confirmed' AND debit.amount_cents<0 AND credit.amount_cents>0
  AND debit.statement_id=credit.statement_id AND s.source_format='manual' AND debit.remote_id IS NULL AND credit.remote_id IS NULL
  AND debit.entry_origin IN ('manual','recurring') AND credit.entry_origin=debit.entry_origin
  AND debit.currency=sender.currency AND credit.currency=sender.currency AND sender.currency<>destination.currency
  AND credit.original_currency IS NULL AND credit.settlement_status='not_required' AND credit.settled_into_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM fx_transaction_evidence WHERE transaction_id=credit.id);
UPDATE transactions SET currency=(SELECT new_currency FROM billie_transfer_repair r WHERE r.id=transactions.id)
WHERE id IN (SELECT id FROM billie_transfer_repair);
UPDATE history_changes SET
  before_image=CASE WHEN json_extract(before_image,'$.account_id')=r.account_id AND json_extract(before_image,'$.currency')=r.old_currency
    THEN json_set(before_image,'$.currency',r.new_currency) ELSE before_image END,
  after_image=CASE WHEN json_extract(after_image,'$.account_id')=r.account_id AND json_extract(after_image,'$.currency')=r.old_currency
    THEN json_set(after_image,'$.currency',r.new_currency) ELSE after_image END
FROM billie_transfer_repair r WHERE table_name='transactions' AND json_extract(row_key,'$[0]')=r.id;
DROP TABLE billie_transfer_repair;

DROP TRIGGER history_transaction_links_insert;
DROP TRIGGER history_transaction_links_update;
DROP TRIGGER history_transaction_links_delete;
CREATE TRIGGER history_transaction_links_insert AFTER INSERT ON transaction_links
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transaction_links' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'transaction_links', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transaction_links' AND row_key = json_array(NEW.id));
END;

CREATE TRIGGER history_transaction_links_update BEFORE UPDATE ON transaction_links
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'transaction_links', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'link_type', OLD.link_type, 'from_transaction_id', OLD.from_transaction_id, 'to_transaction_id', OLD.to_transaction_id, 'amount_cents', OLD.amount_cents, 'status', OLD.status, 'decided_by', OLD.decided_by, 'created_at', OLD.created_at, 'transfer_fee_cents', OLD.transfer_fee_cents)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transaction_links' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_transaction_links_delete BEFORE DELETE ON transaction_links
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'transaction_links', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'link_type', OLD.link_type, 'from_transaction_id', OLD.from_transaction_id, 'to_transaction_id', OLD.to_transaction_id, 'amount_cents', OLD.amount_cents, 'status', OLD.status, 'decided_by', OLD.decided_by, 'created_at', OLD.created_at, 'transfer_fee_cents', OLD.transfer_fee_cents)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transaction_links' AND row_key = json_array(OLD.id));
END;
