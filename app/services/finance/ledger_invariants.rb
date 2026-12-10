module Finance
  # Read-only checker of the ledger's structural invariants for one person
  # (docs/architecture/transaction-lifecycle.md §5). It never repairs anything.
  #
  #   Finance::LedgerInvariants.new(user).violations   # => [Violation(code:, ids:)], empty when the book is consistent
  #   Finance::LedgerInvariants.new(user).check!       # raises Violated with the list
  #
  # Each invariant is one owner-scoped query that returns the offending ids (at most LIMIT per invariant), so it is
  # cheap enough for a scheduled reconciliation as well as for tests, which run it after every step of generated
  # transition sequences. Amounts and text never appear in a violation.
  class LedgerInvariants
    Violation = Data.define(:code, :ids) do
      def to_s = "#{code}: #{ids.join(",")}"
    end

    class Violated < StandardError
      attr_reader :violations

      def initialize(violations)
        @violations = violations
        super(violations.map(&:to_s).join("; "))
      end
    end

    LIMIT = 20
    LIVE = "%<t>s.deleted_at IS NULL AND %<t>s.superseded_by_id IS NULL AND %<t>s.settled_into_id IS NULL".freeze
    CONFIRMED_ALLOCATIONS = <<~SQL.squish.freeze
      SELECT a.transaction_id, sum(a.settled_amount) AS amount, max(s.settlement_date) AS settled_on,
             min(s.settled_currency) AS currency, count(DISTINCT s.settled_currency) AS currencies
      FROM finance_settlement_allocations a JOIN finance_settlements s ON s.id = a.settlement_id AND s.status = 'confirmed'
      WHERE a.user_id = :user GROUP BY a.transaction_id
    SQL

    # code => SQL returning one id column. `:user` is the owner's id.
    CHECKS = {
      # Presence: a row is live, in the trash, superseded or retired; never two at once.
      presence_ambiguous: <<~SQL,
        SELECT t.id FROM finance_transactions t WHERE t.user_id = :user
          AND (t.deleted_at IS NOT NULL)::int + (t.superseded_by_id IS NOT NULL)::int + (t.settled_into_id IS NOT NULL)::int > 1
      SQL
      # Only an entry recorded from a receipt is superseded, by another row of the same person that is not in the trash.
      superseded_invalid: <<~SQL,
        SELECT t.id FROM finance_transactions t LEFT JOIN finance_transactions b ON b.id = t.superseded_by_id
        WHERE t.user_id = :user AND t.superseded_by_id IS NOT NULL
          AND (t.entry_origin <> 'receipt' OR b.id IS NULL OR b.user_id <> t.user_id OR b.id = t.id OR b.deleted_at IS NOT NULL
               OR b.entry_origin = 'receipt' OR b.superseded_by_id IS NOT NULL)
      SQL
      # A superseded entry is superseded by a row its receipt is confirmed to match.
      superseded_without_match: <<~SQL,
        SELECT t.id FROM finance_transactions t WHERE t.user_id = :user AND t.superseded_by_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM finance_receipts r JOIN finance_receipt_matches m ON m.receipt_id = r.id AND m.status = 'confirmed'
                          WHERE r.user_id = t.user_id AND r.transaction_id = t.id AND m.transaction_id = t.superseded_by_id)
      SQL
      # A row that left the live ledger holds no confirmed settlement and no bank row is retired into it (PWA-195).
      not_live_but_settled: <<~SQL,
        SELECT t.id FROM finance_transactions t WHERE t.user_id = :user AND NOT (#{format(LIVE, t: "t")})
          AND (EXISTS (SELECT 1 FROM finance_settlement_allocations a JOIN finance_settlements s ON s.id = a.settlement_id
                       WHERE a.transaction_id = t.id AND s.status = 'confirmed')
               OR EXISTS (SELECT 1 FROM finance_transactions r WHERE r.settled_into_id = t.id))
      SQL
      # Nothing stays superseded by a row in the trash.
      trashed_supersedes: <<~SQL,
        SELECT t.id FROM finance_transactions t WHERE t.user_id = :user AND t.deleted_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM finance_transactions e WHERE e.superseded_by_id = t.id)
      SQL
      # A retired bank row is the evidence of a confirmed settlement allocated to the live entry it was retired into.
      retired_invalid: <<~SQL,
        SELECT r.id FROM finance_transactions r LEFT JOIN finance_transactions e ON e.id = r.settled_into_id
        WHERE r.user_id = :user AND r.settled_into_id IS NOT NULL
          AND (e.id IS NULL OR e.user_id <> r.user_id OR e.id = r.id OR NOT (#{format(LIVE, t: "e")})
               OR NOT EXISTS (SELECT 1 FROM finance_settlements s JOIN finance_settlement_allocations a ON a.settlement_id = s.id
                              WHERE s.source_transaction_id = r.id AND s.status = 'confirmed' AND s.user_id = r.user_id AND a.transaction_id = e.id))
      SQL
      # A confirmed settlement's evidence row is retired (into one of the entries it settles).
      settlement_evidence_live: <<~SQL,
        SELECT s.id FROM finance_settlements s JOIN finance_transactions r ON r.id = s.source_transaction_id
        WHERE s.user_id = :user AND s.status = 'confirmed'
          AND (r.settled_into_id IS NULL OR NOT EXISTS (SELECT 1 FROM finance_settlement_allocations a WHERE a.settlement_id = s.id AND a.transaction_id = r.settled_into_id))
      SQL
      # A confirmed settlement equals the sum of its allocations; allocations stay with the owner and the account.
      settlement_unbalanced: <<~SQL,
        SELECT s.id FROM finance_settlements s WHERE s.user_id = :user AND s.status = 'confirmed'
          AND s.settled_amount <> COALESCE((SELECT sum(a.settled_amount) FROM finance_settlement_allocations a WHERE a.settlement_id = s.id), 0)
      SQL
      allocation_foreign: <<~SQL,
        SELECT a.id FROM finance_settlement_allocations a JOIN finance_settlements s ON s.id = a.settlement_id
          JOIN finance_transactions t ON t.id = a.transaction_id
        WHERE (a.user_id = :user OR s.user_id = :user OR t.user_id = :user)
          AND (a.user_id <> s.user_id OR a.user_id <> t.user_id OR (s.status = 'confirmed' AND t.bank_account_id IS DISTINCT FROM s.bank_account_id))
      SQL
      # The settlement cache on a row is exactly its confirmed allocations; settled statuses exist only with them.
      settlement_cache: <<~SQL,
        SELECT t.id FROM finance_transactions t LEFT JOIN (#{CONFIRMED_ALLOCATIONS}) c ON c.transaction_id = t.id
        WHERE t.user_id = :user
          AND ((c.transaction_id IS NULL AND (t.settlement_status IN ('settled', 'partially_settled') OR t.settled_amount IS NOT NULL
                                              OR t.settled_currency IS NOT NULL OR t.settled_on IS NOT NULL))
            OR (c.transaction_id IS NOT NULL AND (t.settlement_status NOT IN ('settled', 'partially_settled') OR c.currencies <> 1
                                                  OR t.settled_amount IS DISTINCT FROM c.amount OR t.settled_currency IS DISTINCT FROM c.currency
                                                  OR t.settled_on IS DISTINCT FROM c.settled_on)))
      SQL
      # Settled means the bank posted it; a partial settlement is still pending.
      settlement_status_pair: <<~SQL,
        SELECT t.id FROM finance_transactions t WHERE t.user_id = :user
          AND ((t.settlement_status = 'settled' AND t.bank_posting_status <> 'posted')
            OR (t.settlement_status = 'partially_settled' AND t.bank_posting_status <> 'pending'))
      SQL
      # A confirmed pending_to_posted link is a retirement, and the other way round.
      settlement_link: <<~SQL,
        SELECT l.id FROM finance_transaction_links l JOIN finance_transactions r ON r.id = l.to_transaction_id
        WHERE l.user_id = :user AND l.link_type = 'pending_to_posted' AND l.status = 'confirmed' AND r.settled_into_id IS DISTINCT FROM l.from_transaction_id
      SQL
      # Refunds linked to an expense never exceed it, and their target is an expense (I-15).
      refund_cap: <<~SQL,
        SELECT e.id FROM finance_transactions e
          JOIN finance_transaction_links l ON l.to_transaction_id = e.id AND l.link_type = 'refund_of' AND l.status = 'confirmed'
          JOIN finance_transactions f ON f.id = l.from_transaction_id AND f.deleted_at IS NULL AND f.superseded_by_id IS NULL
        WHERE e.user_id = :user AND e.deleted_at IS NULL
        GROUP BY e.id, e.kind, e.amount HAVING e.kind <> 'expense' OR e.amount >= 0 OR sum(f.amount) > -e.amount
      SQL
      # The two legs of a typed transfer are in the ledger or in the trash together.
      transfer_split: <<~SQL,
        SELECT l.id FROM finance_transaction_links l JOIN finance_transactions a ON a.id = l.from_transaction_id
          JOIN finance_transactions b ON b.id = l.to_transaction_id
        WHERE l.user_id = :user AND l.link_type IN ('transfer', 'card_payment') AND l.status = 'confirmed'
          AND a.entry_origin IN ('manual', 'recurring') AND b.entry_origin IN ('manual', 'recurring')
          AND (a.deleted_at IS NULL) <> (b.deleted_at IS NULL)
      SQL
      # One purchase counts once: a receipt's own live entry and a live bank row it is confirmed to match never both count.
      receipt_counted_twice: <<~SQL,
        SELECT r.id FROM finance_receipts r JOIN finance_transactions e ON e.id = r.transaction_id
          JOIN finance_receipt_matches m ON m.receipt_id = r.id AND m.status = 'confirmed' AND m.transaction_id <> e.id
          JOIN finance_transactions b ON b.id = m.transaction_id
        WHERE r.user_id = :user AND #{format(LIVE, t: "e")} AND b.deleted_at IS NULL AND b.superseded_by_id IS NULL
      SQL
      # One stored entry per recurring occurrence and account, whether live or in the trash.
      recurring_occurrence_twice: <<~SQL,
        SELECT min(t.id) FROM finance_transactions t WHERE t.user_id = :user AND t.recurring_rule_id IS NOT NULL AND t.recurring_on IS NOT NULL
        GROUP BY t.recurring_rule_id, t.recurring_on, COALESCE(t.bank_account_id, 0) HAVING count(*) > 1
      SQL
      # Every reference stays with its owner.
      foreign_reference: <<~SQL
        SELECT t.id FROM finance_transactions t
          LEFT JOIN finance_statements st ON st.id = t.statement_id
          LEFT JOIN finance_bank_accounts ba ON ba.id = t.bank_account_id
          LEFT JOIN finance_recurring_rules rr ON rr.id = t.recurring_rule_id
          LEFT JOIN finance_transactions su ON su.id = t.superseded_by_id
          LEFT JOIN finance_transactions si ON si.id = t.settled_into_id
        WHERE t.user_id = :user
          AND (st.user_id <> t.user_id OR ba.user_id <> t.user_id OR rr.user_id <> t.user_id OR su.user_id <> t.user_id OR si.user_id <> t.user_id
               OR EXISTS (SELECT 1 FROM finance_transaction_links l JOIN finance_transactions o ON o.id IN (l.from_transaction_id, l.to_transaction_id)
                          WHERE t.id IN (l.from_transaction_id, l.to_transaction_id) AND (l.user_id <> t.user_id OR o.user_id <> t.user_id)))
      SQL
    }.transform_values { |sql| sql.squish.freeze }.freeze

    def initialize(user)
      @user_id = user.is_a?(Integer) ? user : user.id
    end

    def violations(only: nil)
      CHECKS.slice(*(only || CHECKS.keys)).filter_map do |code, sql|
        query = ActiveRecord::Base.sanitize_sql_array(["SELECT x.* FROM (#{sql}) x LIMIT #{LIMIT}", {user: @user_id}])
        ids = ActiveRecord::Base.connection.select_values(query)
        Violation.new(code: code, ids: ids) if ids.any?
      end
    end

    def check!
      found = violations
      raise Violated, found if found.any?
      true
    end
  end
end
