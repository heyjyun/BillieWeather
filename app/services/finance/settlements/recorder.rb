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
          raise Error, :unsupported_currency unless Fx::Registry::UNITS.key?(currency)
          user_id = account.user_id
          if source_row
            source_row.lock!
            raise Error, :wrong_owner unless source_row.user_id == user_id
            raise Error, :source_row_used if source_row.settled_into_id || parts.any? { |p| p[:transaction].id == source_row.id }
          end
          parts.each do |p|
            t = p[:transaction]
            raise Error, :wrong_owner unless t.user_id == user_id && t.bank_account_id == account.id
            t.lock!
            new(t).send(:check_settleable!, currency, account)
          end
          ledger = AccountCurrencyLedger.ensure!(account, currency, origin: origin_for(account, currency))
          settlement = Settlement.create!(user_id: user_id, bank_account: account, account_currency_ledger: ledger,
            settled_amount: total, settled_currency: currency, settlement_date: on, rate_source: "none",
            bank_reference: bank_reference, source_transaction: source_row, source_statement_id: source_row&.statement_id,
            decided_by: decided_by, fingerprint: fingerprint(account, currency, total, on, bank_reference, source_row, parts.map { |p| p[:transaction].id }))
          parts.each do |p|
            t = p[:transaction]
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
      # `link_status`: what the evidence link becomes. "rejected" (a person said this row is not the settlement) keeps
      # the reconciler from attaching the same pair again; "suggested" (the entry went to the trash) offers the pair
      # again if the entry is restored.
      def self.reverse!(settlement, actor: "user", link_status: "rejected")
        raise ArgumentError, "link_status" unless %w[rejected suggested].include?(link_status)
        Transaction.transaction do
          settlement.lock!
          raise Error, :not_confirmed unless settlement.status == "confirmed"
          settlement.update!(status: "reversed")
          settlement.allocations.includes(:finance_transaction).each do |allocation|
            t = allocation.finance_transaction.lock!
            new(t).send(:refresh!, prior: allocation.prior_lifecycle, reversal: true)
            AuditEvent.record!(user: t.user, action: "unlink", subject: t, actor: actor,
              changes: {"settlement" => settlement.uuid, "status" => "reversed"}, summary: "Settlement reversed")
          end
          if (row = settlement.source_transaction) && row.settled_into_id
            Lifecycle.revive!(row.lock!)
            TransactionLink.where(user_id: row.user_id, link_type: "pending_to_posted", to_transaction_id: row.id, status: "confirmed")
              .update_all(status: link_status, updated_at: Time.current)
          end
          settlement
        end
      end

      # Before an entry or a statement row leaves the ledger (hard delete, statement deletion, trash): every
      # settlement it received or evidences is reversed, so the bank row it retired is live again and no money
      # disappears. `detach_evidence` clears the settlement's pointer to a row that is about to be destroyed (the
      # reversed settlement itself stays for the audit trail, with its statement reference).
      def self.release_for_removal!(transaction, actor: "user", detach_evidence: true)
        link_status = detach_evidence ? "rejected" : "suggested"
        Transaction.transaction do
          received = SettlementAllocation.where(user_id: transaction.user_id, transaction_id: transaction.id).select(:settlement_id)
          Settlement.confirmed.where(user_id: transaction.user_id, id: received).find_each { |s| reverse!(s, actor: actor, link_status: link_status) }
          Settlement.where(user_id: transaction.user_id, source_transaction_id: transaction.id).find_each do |s|
            reverse!(s, actor: actor, link_status: link_status) if s.status == "confirmed"
            s.update_columns(source_transaction_id: nil, updated_at: Time.current) if detach_evidence
          end
          if detach_evidence
            Transaction.where(user_id: transaction.user_id, settled_into_id: transaction.id).find_each { |row| Lifecycle.revive!(row) }
          end
        end
      end

      # A person confirms that the bank posted the entry exactly as entered, in its own currency (accounts without
      # statements, or a bank that kept the original currency). The entry posts as typed; no rate is involved.
      def self.confirm_as_entered!(transaction, actor: "user")
        Transaction.transaction do
          t = transaction.lock!
          raise Error, :not_live unless Lifecycle.live?(t)
          raise Error, :cancelled if t.bank_posting_status == "cancelled"
          raise Error, :already_settled unless t.pending_settlement? && t.settlement_allocations.none?
          account = t.bank_account or raise Error, :no_account
          currency = t.original_currency || t.denominated_currency or raise Error, :unsupported_currency
          AccountCurrencyLedger.ensure!(account, currency, origin: (account.currency == currency) ? "primary" : "user")
          lifecycle { Lifecycle.post_as_entered!(t) }
          t.touch # enqueue Business journal reconciliation after commit
          TransactionLink.where(user_id: t.user_id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: t.id)
            .update_all(status: "rejected", updated_at: Time.current)
          AuditEvent.record!(user: t.user, action: "update", subject: t, actor: actor,
            changes: {"bank_posting_status" => ["pending", "posted"], "settlement_status" => ["unsettled", "not_required"]}, summary: "Posted as entered")
          t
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
          raise Error, :unsupported_currency unless Fx::Registry::UNITS.key?(currency)
          existing = check_settleable!(currency, account)
          if source_row
            source_row.lock!
            raise Error, :wrong_owner unless source_row.user_id == t.user_id
            raise Error, :source_row_used if source_row.settled_into_id || source_row.id == t.id
          end
          settled = self.class.decimal(amount)
          raise Error, :zero_amount if settled.zero?
          fee = self.class.decimal(fee) unless fee.nil?
          raise Error, :invalid_fee if fee&.negative?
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
      # The choke point refuses with Lifecycle::Refused; callers of the Recorder (imports, the Reconciliation page,
      # the Client API) handle Recorder::Error, so a refusal surfaces as one with the same code.
      def self.lifecycle
        yield
      rescue Lifecycle::Refused => error
        raise Error, error.code
      end

      def self.decimal(value)
        raise Error, :invalid_decimal if value.is_a?(Float)
        return value.to_d if value.is_a?(BigDecimal) || value.is_a?(Integer)
        BigDecimal(Fx::Registry.fixed(Fx::Registry.decimal(value.to_s), 12))
      end

      # A subledger in a currency other than the primary one exists because the bank confirmed a posting in it.
      def self.origin_for(account, currency) = (account.currency == currency) ? "primary" : "posting"

      # Deterministic: the same statement line or bank reference can only ever settle once per owner. A settlement a
      # person records by hand with neither has no external identity, so it is never treated as a duplicate.
      # After a reversal the same evidence may settle again (a person re-confirms the pair): the generation counter
      # (reversed settlements of that evidence) keeps the identity unique while two concurrent attempts still collide.
      def self.fingerprint(account, currency, amount, on, bank_reference, source_row, transaction_ids)
        identity = if source_row
          "row:#{source_row.id}:#{Settlement.where(user_id: account.user_id, source_transaction_id: source_row.id, status: "reversed").count}"
        elsif bank_reference.present?
          reference = bank_reference.to_s.strip.downcase
          generation = Settlement.where(user_id: account.user_id, bank_account_id: account.id, status: "reversed")
            .where("lower(trim(bank_reference)) = ?", reference).count
          "ref:#{reference}:#{generation}"
        else
          "manual:#{transaction_ids.sort.join(",")}:#{SecureRandom.uuid}"
        end
        Digest::SHA256.hexdigest([account.id, currency, Fx::Registry.fixed(Fx::Registry.decimal(amount.to_s("F")), 4), on.to_s, identity].join("|"))
      end

      def self.retire!(row, into, actor)
        row.lock!
        lifecycle { Lifecycle.retire!(row, into: into) }
        link = TransactionLink.find_or_initialize_by(user_id: into.user_id, link_type: "pending_to_posted",
          from_transaction_id: into.id, to_transaction_id: row.id)
        link.update!(status: "confirmed", decided_by: (actor == "user") ? "user" : "auto")
      end

      private

      # The entry must be live, not cancelled, not fully settled, and any earlier settlement must be in the same
      # currency on the same account. Returns the confirmed allocations. Call with the entry locked.
      def check_settleable!(currency, account)
        t = @transaction
        raise Error, :not_live unless Lifecycle.live?(t)
        raise Error, :cancelled if t.bank_posting_status == "cancelled"
        raise Error, :already_settled if t.settlement_status == "settled"
        existing = confirmed_allocations
        raise Error, :mixed_settlement if existing.any? { |a| a.settlement.settled_currency != currency || a.settlement.bank_account_id != account.id }
        existing
      end

      def confirmed_allocations
        SettlementAllocation.joins(:settlement).merge(Settlement.confirmed).where(transaction_id: @transaction.id).includes(:settlement).to_a
      end

      def allocate!(settlement, settled, portion, final, actor)
        t = @transaction
        # What a reversal puts back (PWA-199): the lifecycle the entry had before its first settlement, carried from
        # allocation to allocation, and whether this allocation was recorded as the bank's final posting.
        earlier = confirmed_allocations
        prior = earlier.empty? ? Lifecycle.snapshot(t) : earlier.filter_map(&:prior_lifecycle).first
        SettlementAllocation.create!(user_id: t.user_id, settlement: settlement, finance_transaction: t,
          settled_amount: settled, original_amount: portion, final: final == true, prior_lifecycle: prior)
        refresh!(final: final)
        AuditEvent.record!(user: t.user, action: "link", subject: t, actor: actor,
          changes: {"settlement" => settlement.uuid, "settled_amount" => settled.to_s("F"), "settled_currency" => settlement.settled_currency,
                    "settlement_date" => settlement.settlement_date.iso8601, "rate" => settlement.effective_fx_rate&.to_s("F"), "rate_source" => settlement.rate_source},
          undo: {"reverse_settlement" => settlement.uuid}, summary: "Bank settlement recorded")
      end

      # Rebuilds the cache and statuses from confirmed allocations (also used by verification and reversal).
      # `prior`: the lifecycle to return to when no confirmed allocation is left (from the allocation being reversed).
      # `reversal`: called by reverse! (the row may already be in the trash), not for a new allocation.
      def refresh!(final: nil, prior: nil, reversal: false)
        t = @transaction
        allocations = confirmed_allocations
        return Lifecycle.unsettled!(t, prior: prior) if allocations.empty?
        # Probe as partially settled: complete when nothing of the original remains outstanding.
        probe = Amounts::Resolver.resolve(Amounts::Facts.for(t, allocations: allocations).merge(settlement_status: "partially_settled"))
        covered = probe[:estimated].nil? && !probe[:estimate_incomplete] && !probe[:original][:amount].nil?
        # An allocation the bank's posting completed stays final when an earlier partial one is reversed.
        complete = final == true || covered || allocations.any?(&:final)
        self.class.lifecycle { Lifecycle.settled!(t, amount: allocations.sum(&:settled_amount), currency: allocations.first.settlement.settled_currency,
          on: allocations.map { |a| a.settlement.settlement_date }.max, complete: complete, reversal: reversal) }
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
