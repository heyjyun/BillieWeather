module Finance
  module Financing
    # Commands identify an existing cloud pending payment. A device never submits its private ledger entries.
    class DeviceAllocations
      class Changed < StandardError; end

      class Invalid < StandardError; end

      def initialize(user)
        @user = user
        @recorder = RepaymentRecorder.new(user)
      end

      def page
        {owner_id: @user.finance_owner_uid, pending: @recorder.pending.filter_map { |event| card(event) }}
      end

      def apply!(params)
        id = params[:event_id]
        client_key = params[:client_key]
        revision = params[:revision]
        raise Invalid unless id.is_a?(Integer) && id.positive? && params[:confirmed] == true &&
          client_key.is_a?(String) && client_key.match?(/\A[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z/) &&
          revision.is_a?(String) && revision.match?(/\A[0-9a-f]{64}\z/)

        parts = %i[interest fees escrow].to_h do |part|
          value = params[part]
          next [part, nil] if value.nil? && part != :interest
          raise Invalid unless value.is_a?(String) && value.match?(/\A\d{1,13}(?:\.\d{1,4})?\z/)
          [part, value]
        end

        # Bind the receipt to the complete intent. Reusing a key for a different split cannot replay another result.
        intent = Digest::SHA256.hexdigest(JSON.generate([id, revision, client_key, *parts.values.map { |v| BigDecimal(v || "0").to_s("F") }]))
        key = "device-loan-allocation-#{client_key}"
        @user.with_lock do
          batch_id = RepaymentRecorder.batch_id_for(@user, key)
          if (receipt = AuditEvent.find_by(user_id: @user.id, subject_type: RepaymentRecorder::SUBJECT, action: "create", batch_id: batch_id))
            raise Changed unless receipt.undo_data.dig("allocates", "device_intent") == intent
            return {event_id: id, replayed: true}
          end
          event = AuditEvent.lock.where(user_id: @user.id, subject_type: RepaymentRecorder::SUBJECT, action: "create").find(id)
          raise Changed unless @recorder.pending.any? { |item| item.id == id }
          details = card(event, lock: true)
          raise Changed unless details && ActiveSupport::SecurityUtils.secure_compare(details[:revision], revision)
          scale = Fx::Registry::UNITS.fetch(details[:currency])
          raise Invalid unless parts.values.compact.all? { |v| (BigDecimal(v) * (10**scale)).frac.zero? }
          @recorder.allocate_deferred(event_id: id, client_key: key, confirmed: true, device_intent: intent, **parts)
          {event_id: id, replayed: false}
        end
      rescue RepaymentRecorder::Invalid => error
        raise Changed if %w[not_pending changed_since already_allocated].include?(error.message)
        raise
      end

      private

      def card(event, lock: false)
        after = event.changes_data.fetch("after")
        transactions = Transaction.live.where(user_id: @user.id)
        transactions = transactions.lock if lock
        entry = transactions.find_by(id: event.undo_data.fetch("entry_ids").first)
        return unless entry
        account_ids = [after["from_account_id"], after["loan_account_id"]].map(&:to_i)
        accounts = BankAccount.where(user_id: @user.id, id: account_ids).order(:id)
        accounts = accounts.lock if lock
        by_id = accounts.index_by(&:id)
        payer, loan = by_id.values_at(*account_ids)
        return unless payer && loan && loan.account_type == "loan" && loan.currency == payer.currency &&
          entry.bank_account_id == payer.id && entry.booked_on.iso8601 == after["booked_on"] &&
          entry.amount.to_d == -BigDecimal(after.fetch("payment")) && entry.kind == "adjustment"
        facts = [@user.id, event.id, payer.id, loan.id, payer.currency, payer.archived_at, loan.archived_at,
          entry.id, entry.booked_on, entry.amount.to_s("F"), entry.updated_at.utc.iso8601(6), entry.recurring_rule_id, entry.recurring_on]
        return if payer.archived_at || loan.archived_at
        {event_id: event.id, loan: loan.display_name, payer: payer.display_name, day: entry.booked_on.iso8601,
         payment: after.fetch("payment"), currency: loan.currency, revision: Digest::SHA256.hexdigest(JSON.generate(facts))}
      end
    end
  end
end
