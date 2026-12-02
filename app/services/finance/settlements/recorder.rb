require "digest"

module Finance
  module Settlements
    # The only writer of settlements (docs/architecture/multi-currency-ledger.md §5). Every call is one database
    # transaction: subledger, settlement, allocation, transaction cache and statuses, statement-row retirement,
    # pending_to_posted link, and an audit event. Never derives anything from market rates.
    class Recorder
      class Error < StandardError
        attr_reader :code
        def initialize(code) = super(@code = code.to_s)
      end

      # transaction:      the economic entry being settled (pending, unsettled or partially settled)
      # amount, currency: ledger-signed settled amount in the settlement currency (portion for this transaction)
      # on:               settlement (posting) date
      # rate, rate_source:a rate the institution disclosed ("disclosed"); otherwise derived when possible
      # fee:              separately identified fee in the settlement currency (blocks derivation)
      # original_portion: portion of the original this settles; defaults to the whole outstanding original
      #                   when this settlement completes it (`final: true`, the default), else unknown
      # source_row:       the imported statement row that evidences the settlement (retired: settled_into)
      def self.attach!(transaction:, amount:, currency:, on:, rate: nil, rate_source: nil, fee: nil, bank_reference: nil,
        source_row: nil, original_portion: :auto, final: true, decided_by: "user", actor: "user", document_reference: nil)
        new(transaction).attach!(amount: amount, currency: currency, on: on, rate: rate, rate_source: rate_source, fee: fee,
          bank_reference: bank_reference, source_row: source_row, original_portion: original_portion, final: final,
          decided_by: decided_by, actor: actor, document_reference: document_reference)
      end

      # One settlement that covers several transactions (e.g. a processor payout): parts = [{transaction:, amount:, original_portion:}]
      def self.attach_many!(parts:, currency:, on:, account:, bank_reference: nil, source_row: nil, decided_by: "user", actor: "user")
        Transaction.transaction do
          total = parts.sum { |p| decimal(p.fetch(:amount)) }
          raise Error, :zero_amount if total.zero?
          user_id = account.user_id
          parts.each { |p| raise Error, :wrong_owner unless p[:transaction].user_id == user_id && p[:transaction].bank_account_id == account.id }
          ledger = AccountCurrencyLedger.ensure!(account, currency, origin: origin_for(account, currency))
          settlement = Settlement.create!(user_id: user_id, bank_account: account, account_currency_ledger: ledger,
            settled_amount: total, settled_currency: currency, settlement_date: on, rate_source: "none",
            bank_reference: bank_reference, source_transaction: source_row, source_statement_id: source_row&.statement_id,
            decided_by: decided_by, fingerprint: fingerprint(account, currency, total, on, bank_reference, source_row, parts.map { |p| p[:transaction].id }))
          parts.each do |p|
            t = p[:transaction].lock!
            new(t).send(:allocate!, settlement, decimal(p[:amount]), p[:original_portion], true, actor)
          end
          retire!(source_row, parts.first[:transaction], actor) if source_row
          settlement
        end
      rescue ActiveRecord::RecordNotUnique
        raise Error, :duplicate_settlement
      end

      # Reverses a confirmed settlement: status → reversed, allocations stop counting, the transaction returns to
      # pending/partially settled, the statement row becomes live again. Fully audited; nothing is deleted.
      def self.reverse!(settlement, actor: "user")
        Transaction.transaction do
          settlement.lock!
          raise Error, :not_confirmed unless settlement.status == "confirmed"
          settlement.update!(status: "reversed")
          settlement.allocations.includes(:finance_transaction).each do |allocation|
            t = allocation.finance_transaction.lock!
            new(t).send(:refresh!)
            AuditEvent.record!(user: t.user, action: "unlink", subject: t, actor: actor,
              changes: {"settlement" => settlement.uuid, "status" => "reversed"}, summary: "Settlement reversed")
          end
          if (row = settlement.source_transaction) && row.settled_into_id
            row.update_columns(settled_into_id: nil, updated_at: Time.current)
            TransactionLink.where(user_id: row.user_id, link_type: "pending_to_posted", to_transaction_id: row.id, status: "confirmed")
              .update_all(status: "rejected", updated_at: Time.current)
          end
          settlement
        end
      end

      def initialize(transaction)
        @transaction = transaction
      end

      def attach!(amount:, currency:, on:, rate:, rate_source:, fee:, bank_reference:, source_row:, original_portion:, final:, decided_by:, actor:, document_reference:)
        t = @transaction
        account = t.bank_account or raise Error, :no_account
        Transaction.transaction do
          t.lock!
          raise Error, :not_live unless t.deleted_at.nil? && t.superseded_by_id.nil? && t.settled_into_id.nil?
          raise Error, :cancelled if t.bank_posting_status == "cancelled"
          raise Error, :already_settled if t.settlement_status == "settled"
          raise Error, :unsupported_currency unless Fx::Registry::UNITS.key?(currency)
          if source_row
            raise Error, :wrong_owner unless source_row.user_id == t.user_id
            raise Error, :source_row_used if source_row.settled_into_id || source_row.id == t.id
          end
          settled = self.class.decimal(amount)
          raise Error, :zero_amount if settled.zero?
          fee = self.class.decimal(fee) unless fee.nil?
          raise Error, :invalid_fee if fee&.negative?
          existing = confirmed_allocations
          raise Error, :mixed_settlement if existing.any? { |a| a.settlement.settled_currency != currency || a.settlement.bank_account_id != account.id }
          facts = Amounts::Facts.for(t, allocations: existing)
          resolution = Amounts::Resolver.resolve(facts)
          original = resolution[:original]
          portion = if original_portion == :auto
            if final && original[:amount]
              outstanding = if resolution[:estimated] && resolution[:estimated][:currency] == original[:currency]
                resolution[:estimated][:amount]
              else
                (existing.empty? ? original[:amount] : nil)
              end
              outstanding
            end
          else
            original_portion
          end
          portion = self.class.decimal(portion) unless portion.nil?
          rate_value, source = settlement_rate(rate, rate_source, settled, portion, currency, original[:currency], fee)
          ledger = AccountCurrencyLedger.ensure!(account, currency, origin: self.class.origin_for(account, currency))
          settlement = Settlement.create!(user_id: t.user_id, bank_account: account, account_currency_ledger: ledger,
            settled_amount: settled, settled_currency: currency, settlement_date: on, effective_fx_rate: rate_value,
            rate_from_currency: (original[:currency] if rate_value), rate_source: source,
            fee_amount: fee, bank_reference: bank_reference, source_transaction: source_row,
            source_statement_id: source_row&.statement_id, source_document_reference: document_reference, decided_by: decided_by,
            fingerprint: self.class.fingerprint(account, currency, settled, on, bank_reference, source_row, [t.id]))
          allocate!(settlement, settled, portion, final, actor)
          self.class.retire!(source_row, t, actor) if source_row
          settlement
        end
      rescue ActiveRecord::RecordNotUnique
        raise Error, :duplicate_settlement
      end

      # Exact decimals only: binary floats are refused for any financial amount or rate.
      def self.decimal(value)
        raise Error, :invalid_decimal if value.is_a?(Float)
        return value.to_d if value.is_a?(BigDecimal) || value.is_a?(Integer)
        BigDecimal(Fx::Registry.fixed(Fx::Registry.decimal(value.to_s), 12))
      end

      # A subledger in a currency other than the primary one exists because the bank confirmed a posting in it.
      def self.origin_for(account, currency) = (account.currency == currency) ? "primary" : "posting"

      # Deterministic: the same statement line or bank reference can only ever settle once per owner.
      def self.fingerprint(account, currency, amount, on, bank_reference, source_row, transaction_ids)
        identity = if source_row then "row:#{source_row.id}"
        elsif bank_reference.present? then "ref:#{bank_reference.to_s.strip.downcase}"
        else "manual:#{transaction_ids.sort.join(",")}:#{SecureRandom.uuid}"
        end
        Digest::SHA256.hexdigest([account.id, currency, Fx::Registry.fixed(Fx::Registry.decimal(amount.to_s("F")), 4), on.to_s, identity].join("|"))
      end

      def self.retire!(row, into, actor)
        row.lock!
        row.update_columns(settled_into_id: into.id, reconciliation_status: "reconciled", updated_at: Time.current)
        link = TransactionLink.find_or_initialize_by(user_id: into.user_id, link_type: "pending_to_posted",
          from_transaction_id: into.id, to_transaction_id: row.id)
        link.update!(status: "confirmed", decided_by: (actor == "user") ? "user" : "auto")
      end

      private

      def confirmed_allocations
        SettlementAllocation.joins(:settlement).merge(Settlement.confirmed).where(transaction_id: @transaction.id).includes(:settlement).to_a
      end

      def allocate!(settlement, settled, portion, final, actor)
        t = @transaction
        SettlementAllocation.create!(user_id: t.user_id, settlement: settlement, finance_transaction: t,
          settled_amount: settled, original_amount: portion)
        refresh!(final: final)
        AuditEvent.record!(user: t.user, action: "link", subject: t, actor: actor,
          changes: {"settlement" => settlement.uuid, "settled_amount" => settled.to_s("F"), "settled_currency" => settlement.settled_currency,
                    "settlement_date" => settlement.settlement_date.iso8601, "rate" => settlement.effective_fx_rate&.to_s("F"), "rate_source" => settlement.rate_source},
          undo: {"reverse_settlement" => settlement.uuid}, summary: "Bank settlement recorded")
      end

      # Rebuilds the cache and statuses from confirmed allocations (also used by verification and reversal).
      def refresh!(final: nil)
        t = @transaction
        allocations = confirmed_allocations
        if allocations.empty?
          t.update_columns(settled_amount: nil, settled_currency: nil, settled_on: nil,
            settlement_status: "unsettled", bank_posting_status: "pending", reconciliation_status: "unreconciled", updated_at: Time.current)
          return
        end
        # Probe as partially settled: complete when nothing of the original remains outstanding.
        probe = Amounts::Resolver.resolve(Amounts::Facts.for(t, allocations: allocations).merge(settlement_status: "partially_settled"))
        covered = probe[:estimated].nil? && !probe[:estimate_incomplete] && !probe[:original][:amount].nil?
        complete = final == true || covered
        t.update_columns(settled_amount: allocations.sum(&:settled_amount), settled_currency: allocations.first.settlement.settled_currency,
          settled_on: allocations.map { |a| a.settlement.settlement_date }.max,
          settlement_status: complete ? "settled" : "partially_settled",
          bank_posting_status: complete ? "posted" : "pending",
          reconciliation_status: "reconciled", updated_at: Time.current)
      end

      def settlement_rate(rate, rate_source, settled, portion, currency, original_currency, fee)
        if rate
          value = self.class.decimal(rate)
          raise Error, :invalid_rate unless value.positive?
          raise Error, :rate_needs_original_currency if original_currency.nil? || original_currency == currency
          return [value, (rate_source || "disclosed").to_s]
        end
        derived = Amounts::Resolver.derive_rate(settled_amount: settled, original_amount: portion, settled_currency: currency,
          original_currency: original_currency, fee_amount: fee)
        derived ? [BigDecimal(Fx::Registry.fixed(derived, 12)), "derived"] : [nil, "none"]
      end
    end
  end
end
