-- Relaxes transactions_link_pair (migration 0007) so a transfer's two legs no longer have to be
-- exactly equal-and-opposite in amount_cents. A cross-currency or fee-bearing transfer legitimately
-- records a different amount on each leg (docs/architecture/recurring-bills-redesign.md's Final
-- Closure phase, Section 2 — services/ledger.ts's createEntry() now computes the "to" leg from
-- destinationAmountCents/feeCents instead of always negating the "from" leg's amount). createEntry()
-- always inserts exactly two rows sharing one freshly-generated link_group per transfer (the outflow
-- leg first, then the inflow leg), so matching the sibling row by link_group alone is exact; the old
-- amount equality was never needed to disambiguate it, only to accept symmetric legs specifically.
DROP TRIGGER IF EXISTS transactions_link_pair;

CREATE TRIGGER transactions_link_pair AFTER INSERT ON transactions
WHEN NEW.link_group IS NOT NULL AND NEW.amount_cents > 0
BEGIN
  SELECT RAISE(ABORT, 'transfer_leg_missing')
    WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE link_group = NEW.link_group AND id <> NEW.id);
  INSERT INTO transaction_links (uuid, link_type, from_transaction_id, to_transaction_id, amount_cents, status, decided_by, created_at)
  SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
      substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    COALESCE(NEW.link_hint, 'transfer'),
    (SELECT id FROM transactions WHERE link_group = NEW.link_group AND id <> NEW.id ORDER BY id LIMIT 1),
    NEW.id, NEW.amount_cents, 'confirmed', 'user', strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
END;
