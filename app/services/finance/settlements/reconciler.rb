module Finance
  module Settlements
    # Matches newly imported bank rows to entries awaiting the bank's settlement (multi-currency-ledger.md §5).
    # Deterministic rules only; AI never decides a settlement. Low-confidence matches become `suggested`
    # pending_to_posted links for the person to confirm or reject.
    class Reconciler
      BEFORE = 1   # a bank row may be dated one day before the entry (time zones)
      AFTER = 10   # foreign purchases often post several days later
      RECORDED_AFTER = 5 # a same-currency purchase a person typed usually posts within a few days
      RECORDED_ORIGINS = %w[manual recurring].freeze
      PER_ROW = 3

      # Whether an import into `account_id` can have anything to reconcile (one or two cheap EXISTS).
      def self.candidates?(user, account_id:)
        scope = Transaction.live.where(user_id: user.id)
        scope.pending_settlement.exists? ||
          (account_id.present? && scope.where(bank_account_id: account_id, entry_origin: RECORDED_ORIGINS).exists?)
      end
      FX_TOLERANCE = Rational(5, 100)

      def initialize(user, actor: "import", store: Fx::Store.new)
        @user, @actor, @store = user, actor, store
        @sheets = {}
      end

      # Called by ImportPlan#insert! inside the importer's transaction. Returns {attached:, suggested:}.
      def after_import(transaction_ids)
        result = {attached: 0, suggested: 0}
        # Receipt entries follow the receipt workflow (ReceiptReconciler), which carries their original onto the bank row.
        rows = Transaction.live.where(user_id: @user.id, id: transaction_ids).where(settlement_status: "not_required", bank_posting_status: "posted")
          .includes(:statement, :bank_account).order(:booked_on, :id).to_a
        return result if rows.empty?
        pending = Transaction.live.where(user_id: @user.id).pending_settlement.where.not(bank_posting_status: "cancelled").where.not(entry_origin: "receipt")
          .where.not(bank_account_id: nil).includes(:statement, :bank_account).order(:booked_on, :id).to_a # deterministic suggestions and tie-breaks
        # A pair a person rejected (or whose settlement was reversed) is never attached or suggested again.
        rejected = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "rejected", to_transaction_id: rows.map(&:id))
          .pluck(:from_transaction_id, :to_transaction_id).to_set
        claimed = Set.new
        used = Set.new
        rows.each do |row|
          candidates = pending.reject { |t| claimed.include?(t.id) || rejected.include?([t.id, row.id]) }.filter_map { |t| (score = score(t, row)) && [t, score] }
          next if candidates.empty?
          used << row.id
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
        result[:suggested] += suggest_recorded(rows.reject { |row| used.include?(row.id) }, rejected)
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
          Lifecycle.suggestion!(entry, open: false) unless others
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
          .select { |l| [l.from_transaction, l.to_transaction].all? { |t| t && Lifecycle.live?(t) } && (l.from_transaction.pending_settlement? || recorded?(l.from_transaction)) }
      end

      private

      # An entry a person typed (or a rule posted) that counts as recorded: posted, nothing to settle.
      def recorded?(entry)
        RECORDED_ORIGINS.include?(entry.entry_origin) && entry.bank_posting_status == "posted" && entry.settlement_status == "not_required"
      end

      # PWA-028. A person typed a same-currency purchase and the bank's row for it arrives later with another
      # description or date: the duplicate detector calls it new and the purchase would count twice without a word.
      # Such a pair (same account, same currency, exactly the same amount, the bank row dated up to one day before
      # and RECORDED_AFTER days after the entry) becomes a suggestion on the Reconciliation page. Never attached
      # automatically: two equal purchases in one week are common. Confirming retires the bank row into the entry
      # (Recorder.attach!), rejecting is remembered; until then both rows count exactly as before.
      def suggest_recorded(rows, rejected)
        accounts = rows.filter_map(&:bank_account_id).uniq
        return 0 if accounts.empty?
        first, last = rows.map(&:booked_on).minmax
        entries = Transaction.live.where(user_id: @user.id, bank_account_id: accounts, entry_origin: RECORDED_ORIGINS,
          bank_posting_status: "posted", settlement_status: "not_required", booked_on: (first - RECORDED_AFTER)..(last + BEFORE))
          .where.not(kind: "adjustment").includes(:statement, :bank_account).order(:booked_on, :id).to_a
          .group_by { |entry| [entry.bank_account_id, entry.amount] }
        return 0 if entries.empty?
        known = TransactionLink.where(user_id: @user.id, link_type: %w[pending_to_posted duplicate_of]).where("from_transaction_id IN (:ids) OR to_transaction_id IN (:ids)", ids: rows.map(&:id))
          .pluck(:from_transaction_id, :to_transaction_id).flat_map { |a, b| [[a, b], [b, a]] }.to_set
        count = 0
        rows.each do |row|
          matches = entries.fetch([row.bank_account_id, row.amount], []).select do |entry|
            ((entry.booked_on - BEFORE)..(entry.booked_on + RECORDED_AFTER)).cover?(row.booked_on) &&
              entry.denominated_currency == row.denominated_currency && !rejected.include?([entry.id, row.id]) && !known.include?([entry.id, row.id])
          end
          matches.min_by(PER_ROW) { |entry| [(row.booked_on - entry.booked_on).to_i.abs, entry.id] }.each do |entry|
            suggest!(entry, row)
            count += 1
          end
        end
        count
      end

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
          Lifecycle.suggestion!(t, open: false)
        end
      end

      def suggest!(entry, row)
        link = TransactionLink.find_or_initialize_by(user_id: @user.id, link_type: "pending_to_posted", from_transaction_id: entry.id, to_transaction_id: row.id)
        return if link.persisted? && link.status != "suggested"
        link.update!(status: "suggested", decided_by: "auto")
        Lifecycle.suggestion!(entry, open: true)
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
