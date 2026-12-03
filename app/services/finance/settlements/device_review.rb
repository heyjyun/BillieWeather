module Finance
  module Settlements
    # An explicit review of this user's server book. Local-only entries never enter this interface.
    class DeviceReview
      class Invalid < StandardError; end
      class Stale < StandardError; end

      def initialize(user)
        @user = user
      end

      def page(before: nil, after: nil)
        recent = Settlement.confirmed.where(user_id: @user.id).order(id: :desc)
        recent = recent.where("id < ?", Integer(before)) if before.present?
        receipts = recent.limit(51).to_a
        pending_entries = pending
        pending_entries = pending_entries.where("id > ?", Integer(after)) if after.present?
        window = pending_entries.order(:id).includes(:bank_account, :statement).limit(101).to_a
        entries = window.first(100)
        allocations = Amounts::Facts.allocations_for(entries.map(&:id))
        rows = if entries.any?
          bank_rows.where("EXISTS (SELECT 1 FROM finance_transactions target WHERE target.id IN (?) AND target.bank_account_id = finance_transactions.bank_account_id AND finance_transactions.booked_on BETWEEN target.booked_on - 1 AND target.booked_on + 10)", entries.map(&:id))
            .includes(:bank_account, :statement).order(:booked_on, :id).group_by(&:bank_account_id)
        else
          {}
        end
        links = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: entries.map(&:id))
          .includes(:to_transaction).group_by(&:from_transaction_id)
        entry_rows = entries.map do |entry|
          estimate = Amounts::Facts.resolve(entry, allocations: allocations.fetch(entry.id, []))[:estimated]
          {id: entry.id, account: entry.bank_account_id, description: entry.description, on: entry.booked_on.iso8601,
           original: estimate, currency: entry.bank_account.currency, revision: revision(entry),
           partial: entry.settlement_status == "partially_settled", bank_rows: Array(rows[entry.bank_account_id]).filter_map { |row|
             next unless row.booked_on.between?(entry.booked_on - 1, entry.booked_on + 10)
             {id: row.id, description: row.description, day: row.booked_on.iso8601, currency: row.denominated_currency, amount: row.amount.to_s("F"), revision: revision(row)}
           }, matches: Array(links[entry.id]).filter_map { |link|
             row = link.to_transaction
             next unless row && row.deleted_at.nil? && row.settled_into_id.nil? && row.superseded_by_id.nil?
             {id: link.id, description: row.description, amount: row.amount.to_s("F"), currency: row.denominated_currency, on: row.booked_on.iso8601,
              revision: revision(row)}
           }}
        end
        settlement_rows = receipts.first(50).map do |st|
          {id: st.id, amount: st.settled_amount.to_s("F"), currency: st.settled_currency,
           on: st.settlement_date.iso8601, revision: revision(st)}
        end
        {entries: entry_rows, settlements: settlement_rows, next_before: (receipts[49].id if receipts.size > 50), next_after: (entries.last.id if window.size > 100)}
      end

      def apply!(input)
        @user.with_lock do
          if input[:decision] == "reverse"
            settlement = Settlement.confirmed.where(user_id: @user.id).lock.find(input[:id])
            check!(settlement, input)
            Recorder.reverse!(settlement, actor: "user")
          elsif %w[record group].include?(input[:decision])
            record!(input)
          else
            entry = pending.lock.find(input[:id])
            check!(entry, input)
            case input[:decision]
            when "as_entered" then Recorder.confirm_as_entered!(entry)
            when "confirm", "reject"
              link = TransactionLink.where(user_id: @user.id, from_transaction_id: entry.id, status: "suggested", link_type: "pending_to_posted").lock.find(input[:link])
              row = bank_rows.lock.find(link.to_transaction_id)
              raise Stale unless revision(row) == input[:source_revision]
              reconciler = Reconciler.new(@user, actor: "user")
              raise Stale unless reconciler.score(entry, row)
              (input[:decision] == "confirm") ? reconciler.confirm!(link) : reconciler.reject!(link)
            else raise Invalid
            end
          end
        end
      end

      private

      def bank_rows
        reserved = TransactionLink.where(user_id: @user.id, status: "confirmed")
        @user.finance_transactions.live.where(bank_posting_status: "posted", settlement_status: "not_required", recurring_rule_id: nil)
          .where.not(statement_id: nil).where.not(id: RecurringMatchMember.where(user_id: @user.id).select(:transaction_id))
          .where.not(id: reserved.select(:from_transaction_id)).where.not(id: reserved.where.not(to_transaction_id: nil).select(:to_transaction_id))
      end

      def pending
        @user.finance_transactions.live.pending_settlement.where(bank_posting_status: %w[pending posted]).where.not(bank_account_id: nil)
      end

      def revision(record)
        Digest::SHA256.hexdigest([record.class.name, record.id, record.updated_at.utc.iso8601(6)].join("|"))
      end

      def check!(record, input)
        raise Stale unless revision(record) == input[:revision]
      end

      def decimal(value, places = 4)
        raise Invalid unless value.is_a?(String) && value.match?(/\A-?\d{1,13}(?:\.\d{1,#{places}})?\z/)
        BigDecimal(value)
      end

      def record!(input)
        group = input[:decision] == "group"
        items = group ? input[:parts] : [input]
        raise Invalid unless items.is_a?(Array) && items.size.between?(group ? 2 : 1, 50)
        raise Invalid unless items.all? { |item| item.respond_to?(:key?) && item[:id].to_s.match?(/\A[1-9]\d*\z/) }
        ids = items.map { |item| item[:id].to_i }
        raise Invalid unless ids.uniq.size == ids.size
        entries = pending.where(id: ids).order(:id).lock.index_by(&:id)
        currency = input[:currency].to_s.upcase
        places = Fx::Registry::UNITS.fetch(currency) { raise Invalid }
        on = Date.iso8601(input[:on].to_s)
        final = case input[:partial]
        when nil, false, "0" then true
        when true, "1" then false
        else raise Invalid
        end
        raise Invalid if (group && (!final || input[:fee].present? || input[:rate].present?)) || (final && input[:original_portion].present?)
        parts = items.map do |item|
          entry = entries.fetch(item[:id].to_i) { raise ActiveRecord::RecordNotFound }
          check!(entry, item)
          outstanding = entry.resolved_amounts[:estimated]
          amount = decimal(item[:amount])
          raise Invalid if amount.zero? || amount.negative? != entry.amount.negative? || amount != amount.round([places, 4].min)
          if !final
            raise Invalid unless outstanding && item[:original_portion].present?
            portion = decimal(item[:original_portion])
            unpaid = BigDecimal(outstanding[:amount])
            original_places = Fx::Registry::UNITS.fetch(outstanding[:currency]) { raise Invalid }
            raise Invalid unless portion == portion.round([original_places, 4].min)
            raise Invalid unless !portion.zero? && portion.negative? == unpaid.negative? && portion.abs < unpaid.abs
          else
            portion = outstanding && BigDecimal(outstanding[:amount])
          end
          {transaction: entry, amount: amount, original_portion: portion}
        end
        source = nil
        if input[:source].present?
          source = bank_rows.lock.find(input[:source])
          raise Stale unless revision(source) == input[:source_revision]
          raise Invalid unless source.bank_account_id == parts.first[:transaction].bank_account_id && source.booked_on == on &&
            source.denominated_currency == currency && source.amount == parts.sum { |part| part[:amount] }
          raise Invalid if ids.include?(source.id) || TransactionLink.exists?(user_id: @user.id, link_type: "pending_to_posted", status: "rejected", from_transaction_id: ids, to_transaction_id: source.id)
        end
        if group
          Recorder.attach_many!(parts: parts, account: parts.first[:transaction].bank_account, currency: currency, on: on, source_row: source)
        else
          part = parts.first
          Recorder.attach!(transaction: part[:transaction], amount: part[:amount], currency: currency, on: on, final: final, source_row: source,
            original_portion: part[:original_portion], rate: (decimal(input[:rate], 12) if input[:rate].present?), fee: (decimal(input[:fee]) if input[:fee].present?))
        end
        suggestions = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested")
        involved = suggestions.where(from_transaction_id: ids)
        involved = involved.or(suggestions.where(to_transaction_id: source.id)) if source
        involved.update_all(status: "rejected", updated_at: Time.current) if final || source
      end
    end
  end
end
