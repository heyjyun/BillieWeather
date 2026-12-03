module Finance
  module Settlements
    # An explicit review of this user's server book. Local-only entries never enter this interface.
    class DeviceReview
      class Invalid < StandardError; end
      class Stale < StandardError; end

      def initialize(user)
        @user = user
      end

      def page(before: nil)
        recent = Settlement.confirmed.where(user_id: @user.id).order(id: :desc)
        recent = recent.where("id < ?", Integer(before)) if before.present?
        receipts = recent.limit(51).to_a
        entries = pending.order(:booked_on, :id).includes(:bank_account, :statement).limit(100).to_a
        links = TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: entries.map(&:id))
          .includes(:to_transaction).group_by(&:from_transaction_id)
        {entries: entries.map { |entry|
          estimate = entry.resolved_amounts[:estimated]
          {id: entry.id, account: entry.bank_account_id, description: entry.description, on: entry.booked_on.iso8601,
           original: estimate, currency: entry.bank_account.currency, revision: revision(entry),
           partial: entry.settlement_status == "partially_settled", matches: Array(links[entry.id]).filter_map { |link|
             row = link.to_transaction
             next unless row && row.deleted_at.nil? && row.settled_into_id.nil? && row.superseded_by_id.nil?
             {id: link.id, description: row.description, amount: row.amount.to_s("F"), currency: row.denominated_currency, on: row.booked_on.iso8601,
              revision: revision(row)}
           }}
        }, settlements: receipts.first(50).map { |st| {id: st.id, amount: st.settled_amount.to_s("F"), currency: st.settled_currency,
          on: st.settlement_date.iso8601, revision: revision(st)} }, next_before: (receipts[49].id if receipts.size > 50)}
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
              row = @user.finance_transactions.live.lock.find(link.to_transaction_id)
              raise Stale unless revision(row) == input[:source_revision]
              reconciler = Reconciler.new(@user, actor: "user")
              raise Stale unless reconciler.score(entry, row)
              input[:decision] == "confirm" ? reconciler.confirm!(link) : reconciler.reject!(link)
            else raise Invalid
            end
          end
        end
      end

      private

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
        final = input[:partial] != true && input[:partial] != "1"
        raise Invalid if group && !final
        parts = items.map do |item|
          entry = entries.fetch(item[:id].to_i) { raise ActiveRecord::RecordNotFound }
          check!(entry, item)
          outstanding = entry.resolved_amounts[:estimated]
          amount = decimal(item[:amount])
          raise Invalid if amount.zero? || amount.negative? != entry.amount.negative? || amount != amount.round([places,4].min)
          if !final
            raise Invalid unless outstanding && item[:original_portion].present?
            portion = decimal(item[:original_portion])
            unpaid = BigDecimal(outstanding[:amount])
            raise Invalid unless !portion.zero? && portion.negative? == unpaid.negative? && portion.abs < unpaid.abs
          else
            portion = outstanding && BigDecimal(outstanding[:amount])
          end
          {transaction: entry, amount: amount, original_portion: portion}
        end
        if group
          Recorder.attach_many!(parts: parts, account: parts.first[:transaction].bank_account, currency: currency, on: on)
        else
          part = parts.first
          Recorder.attach!(transaction: part[:transaction], amount: part[:amount], currency: currency, on: on, final: final,
            original_portion: part[:original_portion], rate: (decimal(input[:rate], 12) if input[:rate].present?), fee: (decimal(input[:fee]) if input[:fee].present?))
        end
      end
    end
  end
end
