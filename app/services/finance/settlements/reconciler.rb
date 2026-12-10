module Finance
  module Settlements
    # Matches newly imported bank rows to entries awaiting the bank's settlement (multi-currency-ledger.md §5).
    # Deterministic rules only; AI never decides a settlement. Low-confidence matches become `suggested`
    # pending_to_posted links for the person to confirm or reject.
    class Reconciler
      BEFORE = 1   # a bank row may be dated one day before the entry (time zones)
      AFTER = 10   # foreign purchases often post several days later
      FX_TOLERANCE = Rational(5, 100)

      def initialize(user, actor: "import", store: Fx::Store.new)
        @user, @actor, @store = user, actor, store
        @sheets = {}
      end

      # Called by ImportPlan#insert! inside the importer's transaction. Returns {attached:, suggested:}.
      def after_import(transaction_ids)
        result = {attached: 0, suggested: 0}
        # Receipt entries follow the receipt workflow (ReceiptReconciler), which carries their original onto the bank row.
        pending = Transaction.live.where(user_id: @user.id).pending_settlement.where.not(bank_posting_status: "cancelled").where.not(entry_origin: "receipt")
          .where.not(bank_account_id: nil).includes(:statement, :bank_account).order(:booked_on, :id).to_a # deterministic suggestions and tie-breaks
        return result if pending.empty?
        rows = Transaction.live.where(user_id: @user.id, id: transaction_ids).where(settlement_status: "not_required", bank_posting_status: "posted")
          .includes(:statement, :bank_account).order(:booked_on, :id).to_a
        # A pair a person rejected (or whose settlement was reversed) is never attached or suggested again.
        rejected = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "rejected", to_transaction_id: rows.map(&:id))
          .pluck(:from_transaction_id, :to_transaction_id).to_set
        claimed = Set.new
        rows.each do |row|
          candidates = pending.reject { |t| claimed.include?(t.id) || rejected.include?([t.id, row.id]) }.filter_map { |t| (score = score(t, row)) && [t, score] }
          next if candidates.empty?
          best = candidates.max_by { |_, s| s[:rank] }
          automatic = candidates.one? && best.last[:automatic]
          if automatic && auto_attach(best.first, row)
            claimed << best.first.id
            result[:attached] += 1
          else
            candidates.each { |t, _| suggest!(t, row) }
            result[:suggested] += candidates.size
          end
        end
        result
      end

      def confirm!(link, actor: "user")
        raise Recorder::Error, :not_suggested unless link.link_type == "pending_to_posted" && link.status == "suggested" && link.user_id == @user.id
        entry, row = link.from_transaction, link.to_transaction
        Transaction.transaction do
          settlement = Recorder.attach!(transaction: entry, amount: row.amount, currency: row.denominated_currency, on: row.booked_on,
            source_row: row, decided_by: "user", actor: actor)
          close_other_suggestions(entry, row, keep: link)
          settlement
        end
      end

      def reject!(link)
        raise Recorder::Error, :not_suggested unless link.link_type == "pending_to_posted" && link.status == "suggested" && link.user_id == @user.id
        Transaction.transaction do
          link.update!(status: "rejected", decided_by: "user")
          entry = link.from_transaction
          others = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: entry.id).exists?
          entry.update_columns(reconciliation_status: "unreconciled", updated_at: Time.current) unless others || entry.reconciliation_status == "reconciled"
        end
      end

      # nil when the row cannot be this entry's settlement; else {rank:, automatic:}.
      def score(entry, row)
        return nil unless entry.bank_account_id == row.bank_account_id
        return nil unless entry.amount.negative? == row.amount.negative?
        return nil unless ((entry.booked_on - BEFORE)..(entry.booked_on + AFTER)).cover?(row.booked_on)
        r = entry.resolved_amounts
        outstanding = r[:estimated] or return nil
        merchant = same_merchant?(entry, row)
        days = (row.booked_on - entry.booked_on).to_i.abs
        if outstanding[:currency] == row.denominated_currency
          return nil unless Fx::Registry.decimal(outstanding[:amount]) == Fx::Registry.decimal(row.amount.to_s("F"))
          {rank: 300 - days + (merchant ? 50 : 0), automatic: true}
        else
          expected = market(outstanding, row.denominated_currency, entry.booked_on) or return (merchant ? {rank: 50 - days, automatic: false} : nil)
          actual = Fx::Registry.decimal(row.amount.to_s("F"))
          return nil if expected.zero?
          deviation = ((actual - expected) / expected).abs
          return nil if deviation > FX_TOLERANCE
          {rank: 200 - days - (deviation * 1000).to_i + (merchant ? 50 : 0), automatic: merchant}
        end
      end

      # Open suggestions for entries awaiting the bank, both sides still live: what the Reconciliation page lists.
      def open_suggestions
        TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested")
          .includes(from_transaction: [:statement, :bank_account], to_transaction: [:statement, :bank_account]).order(:id).to_a
          .select { |l| [l.from_transaction, l.to_transaction].all? { |t| t && t.deleted_at.nil? && t.superseded_by_id.nil? && t.settled_into_id.nil? } && l.from_transaction.pending_settlement? }
      end

      private

      # The automatic attach for one row. A Recorder refusal (the entry or row changed, a duplicate settlement...) must not
      # abort the whole statement import: the savepoint undoes that attempt's writes and the pair becomes a suggestion
      # for the person instead. Any other error still propagates.
      def auto_attach(entry, row)
        Transaction.transaction(requires_new: true) do
          Recorder.attach!(transaction: entry, amount: row.amount, currency: row.denominated_currency, on: row.booked_on,
            source_row: row, decided_by: "auto", actor: @actor)
          close_other_suggestions(entry, row, keep: nil)
        end
        true
      rescue Recorder::Error => e
        Rails.logger.warn("settlements.auto_attach_refused code=#{e.code} entry_id=#{entry.id} row_id=#{row.id}")
        entry.reload
        row.reload
        false
      end

      # Once an entry is settled by a row, every other suggestion involving either of them is closed.
      def close_other_suggestions(entry, row, keep:)
        scope = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested")
          .where("from_transaction_id = ? OR to_transaction_id = ?", entry.id, row.id)
        scope = scope.where.not(id: keep.id) if keep
        others = scope.pluck(:from_transaction_id)
        scope.update_all(status: "rejected", updated_at: Time.current)
        Transaction.where(user_id: @user.id, id: others - [entry.id], reconciliation_status: "suggested").find_each do |t|
          next if TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: t.id).exists?
          t.update_columns(reconciliation_status: "unreconciled", updated_at: Time.current)
        end
      end

      def suggest!(entry, row)
        link = TransactionLink.find_or_initialize_by(user_id: @user.id, link_type: "pending_to_posted", from_transaction_id: entry.id, to_transaction_id: row.id)
        return if link.persisted? && link.status != "suggested"
        link.update!(status: "suggested", decided_by: "auto")
        entry.update_columns(reconciliation_status: "suggested", updated_at: Time.current)
      end

      # Plausibility check only: a market reference never becomes the settlement amount or rate.
      def market(money, to, on)
        sheet = (@sheets[on] ||= [@store.latest(on: on)]).first
        result = Fx::Valuation.new(snapshot: sheet, on: on).convert(amount: money[:amount], from: money[:currency], to: to)
        result[:converted_amount] && Fx::Registry.decimal(result[:converted_amount])
      end

      def same_merchant?(entry, row)
        return entry.merchant_id == row.merchant_id if entry.merchant_id && row.merchant_id
        a, b = entry.merchant_key.to_s, row.merchant_key.to_s
        a.present? && b.present? && (a == b || a.start_with?(b) || b.start_with?(a))
      end
    end
  end
end
