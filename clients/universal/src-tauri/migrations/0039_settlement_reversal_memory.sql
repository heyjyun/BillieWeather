-- Version 39: what a reversal of a device-local settlement puts back (PWA-199; the same contract as the website's
-- finance_settlement_allocations.final / prior_lifecycle, docs/architecture/transaction-lifecycle.md). Additive
-- only: two nullable columns, nothing is backfilled. NULL means "recorded before this version": the reversal then
-- behaves as it did before (the entry waits for the bank again; a remaining allocation settles the entry only
-- when nothing of the original is left).
--   final            1 when the allocation was recorded as the bank's final posting of the entry (not a partial
--                    settlement), so reversing an earlier partial allocation keeps the entry settled.
--   prior_lifecycle  the entry's bank_posting_status, settlement_status and reconciliation_status before its first
--                    settlement, carried from allocation to allocation, as a JSON object.
ALTER TABLE settlement_allocations ADD COLUMN final INTEGER CHECK (final IS NULL OR final IN (0, 1));
ALTER TABLE settlement_allocations ADD COLUMN prior_lifecycle TEXT
  CHECK (prior_lifecycle IS NULL OR (json_valid(prior_lifecycle) AND json_type(prior_lifecycle) = 'object'));

-- Undo/Redo (migration 0010, src/services/history/tables.ts) records every column: the two columns join the
-- update/delete triggers' image, like migration 0021 did. Images recorded before this migration are backfilled
-- with NULL rather than cleared, so history already on a device stays undoable.
UPDATE history_changes SET
  before_image = CASE WHEN before_image IS NOT NULL THEN json_set(before_image, '$.final', NULL, '$.prior_lifecycle', NULL) END,
  after_image = CASE WHEN after_image IS NOT NULL THEN json_set(after_image, '$.final', NULL, '$.prior_lifecycle', NULL) END
WHERE table_name = 'settlement_allocations';

DROP TRIGGER history_settlement_allocations_update;
DROP TRIGGER history_settlement_allocations_delete;
CREATE TRIGGER history_settlement_allocations_update BEFORE UPDATE ON settlement_allocations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(OLD.id), json_object('id', OLD.id, 'settlement_id', OLD.settlement_id, 'transaction_id', OLD.transaction_id, 'settled_amount', OLD.settled_amount, 'original_amount', OLD.original_amount, 'created_at', OLD.created_at, 'final', OLD.final, 'prior_lifecycle', OLD.prior_lifecycle)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_settlement_allocations_delete BEFORE DELETE ON settlement_allocations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'settlement_allocations', json_array(OLD.id), json_object('id', OLD.id, 'settlement_id', OLD.settlement_id, 'transaction_id', OLD.transaction_id, 'settled_amount', OLD.settled_amount, 'original_amount', OLD.original_amount, 'created_at', OLD.created_at, 'final', OLD.final, 'prior_lifecycle', OLD.prior_lifecycle)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'settlement_allocations' AND row_key = json_array(OLD.id));
END;
