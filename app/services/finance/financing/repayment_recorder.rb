require "digest"

module Finance
  module Financing
    # Records an actual loan repayment with its principal / interest / fee split (docs/handoff/fixed-assets/
    # REPAYMENTS.md). Every write goes through Finance::Ledger, in one database transaction under the person's row
    # lock, with one shared batch_id:
    #
    #   principal -> transfer paying account -> loan account (card_payment link; reduces what is owed, never an expense)
    #   interest  -> expense on the paying account, default category "Interest charges" (financial.interest)
    #   fees      -> expense on the paying account, default category "Bank fees" (financial.bank_fees)
    #   escrow    -> expense on the paying account, default category "Property tax & HOA" (housing.property_tax)
    #
    # Categories are looked up by their default key in the person's own tree (renamed defaults still resolve;
    # a deleted one falls back to its parent and then to Uncategorized, CategoryTree#name_for_key).
    #
    # Idempotent on a client key: the batch_id is a UUIDv5 of (user, client key), and a LoanRepayment audit event
    # with that batch_id means "already recorded" -> the earlier result is returned, nothing is written twice.
    # Only the person's own accounts are used; the loan must be a liability; both accounts share one currency.
    # Interest must always be stated by the caller (the form pre-fills RepaymentSplit's estimate): a blank
    # interest is refused, never taken as 0.
    #
    # `split_existing` turns an existing full-payment transfer to a loan (manual entries only) into principal
    # transfer + interest (+ fee) expenses, keeping its date and paying account, after an explicit confirmation.
    # `undo` reverses either operation when nothing it wrote has changed since. What undo needs is kept in the
    # LoanRepayment audit event's undo_data. Simulations (FinancingScenario) never come through here.
    class RepaymentRecorder
      class Invalid < Ledger::Invalid; end

      SUBJECT = "LoanRepayment".freeze
      NAMESPACE = "6f1c5b8e-3d2a-4c7e-9b0f-5a4e2d1c7b30".freeze
      CATEGORY_KEYS = {interest: "financial.interest", fees: "financial.bank_fees", escrow: "housing.property_tax"}.freeze
      PARTS = %i[interest fees escrow].freeze

      Recorded = Data.define(:event, :batch_id, :entry_ids, :split, :replayed)

      attr_reader :user

      def initialize(user, ledger: nil)
        @user = user
        @ledger = ledger || Ledger.new(user)
      end

      def self.batch_id_for(user, client_key)
        Digest::UUID.uuid_v5(NAMESPACE, "#{user.id}:#{client_key}")
      end

      # The person's own liability account, or Invalid "loan_invalid" (another person's id is the same refusal).
      def loan!(id)
        account = @user.finance_bank_accounts.find_by(id: id)
        raise Invalid, "loan_invalid" unless account&.liability?
        account
      end

      def paying_account!(id, loan)
        account = @user.finance_bank_accounts.find_by(id: id)
        raise Invalid, "from_account_invalid" unless account && account.id != loan.id && !account.archived?
        raise Invalid, "currency_mismatch" if account.currency != loan.currency
        account
      end

      def terms_for(loan) = LoanTerms.find_by(user_id: @user.id, bank_account_id: loan.id)

      def owed(loan)
        balance = BankAccount.balances_for(@user)[loan.id]
        balance && -balance.to_d
      end

      # RepaymentSplit for the form (interest nil -> estimated from the terms, or incomplete).
      def preview(loan:, payment:, on:, interest: nil, fees: nil, escrow: nil)
        LoanPayments.new(@user).split(loan: loan, payment: payment, on: on, interest: interest, fees: fees, escrow: escrow)
      end

      # Writes one repayment. `interest` is required (may be "0" when the person says so). `estimated_interest`
      # is what the form pre-filled (to record whether the person kept the estimate: basis schedule vs stated).
      #
      # payment_type: "regular" / "principal_only" (an additional or early repayment: interest may be blank = none) /
      # "partial" (below what was due; RepaymentSplit applies it interest first and reports what stays unpaid).
      # day_count: overrides the loan's convention (LoanServicing) for this payment only; blank = the loan's.
      # occurrence: [rule, date] when the caller already knows which recurring occurrence this payment is (a
      # recurring loan occurrence posted through LoanPayments); otherwise the closest unpaid one is matched.
      def record(loan_account_id:, from_account_id:, booked_on:, payment:, interest:, client_key:, fees: nil, escrow: nil,
        estimated_interest: nil, note: nil, actor: "user", payment_type: "regular", day_count: nil, occurrence: nil)
        raise Invalid, "client_key_missing" if client_key.blank?
        batch_id = self.class.batch_id_for(@user, client_key)
        date = parse_date!(booked_on)
        payment_type = (payment_type.presence || "regular").to_s
        raise Invalid, "payment_type_invalid" unless RepaymentSplit::PAYMENT_TYPES.include?(payment_type)
        interest_value = money!(interest, :interest)
        # A principal-only (extra / early) payment may leave interest blank: RepaymentSplit then books none (basis
        # principal_only). Every other payment needs the interest stated (the form pre-fills the estimate).
        raise Invalid, "interest_required" if interest_value.nil? && payment_type != "principal_only"
        fees_value = money!(fees, :fees)
        escrow_value = money!(escrow, :escrow)
        payment_value = money!(payment, :payment)
        raise Invalid, "amount_required" if payment_value.nil?

        result = nil
        User.find(@user.id).with_lock do
          if (existing = recorded_event(batch_id))
            result = replay(existing)
            next
          end
          loan = loan!(loan_account_id)
          from = paying_account!(from_account_id, loan)
          # The authoritative split (LoanPayments#split): owed on that date, the loan's day count and dated rates.
          split = LoanPayments.new(@user).split(loan: loan, payment: payment_value, on: date, interest: interest_value,
            fees: fees_value, escrow: escrow_value, payment_type: payment_type, day_count: day_count)
          raise Invalid, (split.incomplete? ? "interest_required" : split.reason.to_s) unless split.ok?
          parts = split.value
          estimate = BigDecimal(estimated_interest.to_s.strip.delete(","), exception: false) if estimated_interest.present?
          basis = if parts.basis == :principal_only then "principal_only"
          elsif estimate&.finite? && estimate == parts.interest then "schedule"
          else "stated"
          end
          if occurrence
            rule, occurrence = occurrence
          else
            sync = LoanRecurringSync.new(@user)
            rule = sync.rule_for(loan)
            occurrence = sync.occurrence_for(rule, date)
          end
          # Exactly one entry carries the rule occurrence (the unique (rule, date, account) index allows one per
          # account), so RecurringPoster and the forecast see it as paid: the interest expense when there is interest,
          # else the principal transfer, else the first fee / escrow part (a partial payment that covered only those).
          amounts = {principal: parts.principal}.merge(PARTS.to_h { |part| [part, parts.public_send(part)] })
          tagged_part = ([:interest, :principal] + PARTS).uniq.detect { |part| amounts[part].positive? }
          tag = occurrence ? [rule, occurrence] : nil
          entries = []
          if parts.principal.positive?
            entries << @ledger.create({kind: "transfer", account_id: from.id, to_account_id: loan.id, amount: parts.principal.to_s("F"),
              booked_on: date.iso8601, description: label(:principal, loan), note: note.presence},
              actor: actor, batch_id: batch_id, recurring: ((tagged_part == :principal) ? tag : nil))
          end
          PARTS.each do |part|
            amount = parts.public_send(part)
            next unless amount.positive?
            entries << @ledger.create({kind: "expense", account_id: from.id, amount: amount.to_s("F"), booked_on: date.iso8601,
              category: category_for(part), description: label(part, loan), note: note.presence},
              actor: actor, batch_id: batch_id, recurring: ((tagged_part == part) ? tag : nil))
          end
          entry_ids = entries.map(&:id)
          event = AuditEvent.record!(user: @user, action: "create", subject: [SUBJECT, loan.id], actor: actor, batch_id: batch_id,
            summary: label(:summary, loan),
            changes: {"before" => {}, "after" => figures(parts).merge("basis" => basis, "booked_on" => date.iso8601,
              "payment_type" => parts.payment_type, "day_count" => parts.day_count,
              "unpaid" => (parts.partial? ? parts.unpaid.transform_keys(&:to_s).transform_values { |v| v.to_s("F") } : nil),
              "from_account_id" => from.id, "loan_account_id" => loan.id, "recurring_rule_id" => (occurrence ? rule.id : nil),
              "recurring_on" => occurrence&.iso8601).compact},
            undo: {"mode" => "record", "entry_ids" => entry_ids, "amounts" => entries.to_h { |entry| [entry.id.to_s, entry.amount.to_d.to_s("F")] }})
          result = Recorded.new(event: event, batch_id: batch_id, entry_ids: entry_ids, split: split, replayed: false)
        end
        result
      end

      # Candidate entries for "split an existing payment": live manual transfer legs out of another account into
      # this loan, same currency, not already produced or split by this recorder. Newest first.
      def splittable_transfers(loan, limit: 10)
        handled = handled_entry_ids
        Transaction.live.where(user_id: @user.id, bank_account_id: loan.id, kind: %w[card_payment transfer]).where("amount > 0")
          .order(booked_on: :desc, id: :desc).limit(limit * 3).to_a
          .filter_map { |leg| (pair = transfer_pair(leg)) && pair }
          .reject { |from, to| handled.include?(from.id) || handled.include?(to.id) || !from.manual? || !to.manual? }
          .first(limit)
      end

      # Converts an existing full-payment transfer (either leg id) into principal transfer + interest/fee expenses.
      def split_existing(transaction_id:, interest:, client_key:, confirmed:, fees: nil, actor: "user")
        raise Invalid, "confirm_required" unless confirmed
        raise Invalid, "client_key_missing" if client_key.blank?
        batch_id = self.class.batch_id_for(@user, client_key)
        interest_value = money!(interest, :interest)
        raise Invalid, "interest_required" if interest_value.nil?
        fees_value = money!(fees, :fees) || BigDecimal(0)

        result = nil
        User.find(@user.id).with_lock do
          if (existing = recorded_event(batch_id))
            result = replay(existing)
            next
          end
          leg = Transaction.live.where(user_id: @user.id).find_by(id: transaction_id)
          from, to = leg && transfer_pair(leg)
          raise Invalid, "transfer_invalid" unless from && to
          loan = loan!(to.bank_account_id)
          raise Invalid, "imported_entry" unless from.manual? && to.manual?
          raise Invalid, "already_split" if handled_entry_ids.include?(from.id) || handled_entry_ids.include?(to.id)
          link = TransactionLink.find_by(user_id: @user.id, from_transaction_id: from.id, to_transaction_id: to.id)
          raise Invalid, "currency_mismatch" if link&.fx_details.present? || from.bank_account.currency != loan.currency
          original = from.amount.to_d.abs
          principal = original - interest_value - fees_value
          raise Invalid, "parts_exceed_payment" unless principal.positive?
          @ledger.update(from, {amount: principal.to_s("F")}, actor: actor)
          created = []
          {interest: interest_value, fees: fees_value}.each do |part, amount|
            next unless amount.positive?
            created << @ledger.create({kind: "expense", account_id: from.bank_account_id, amount: amount.to_s("F"), booked_on: from.booked_on.iso8601,
              category: category_for(part), description: label(part, loan)}, actor: actor, batch_id: batch_id)
          end
          event = AuditEvent.record!(user: @user, action: "update", subject: [SUBJECT, loan.id], actor: actor, batch_id: batch_id,
            summary: label(:summary, loan),
            changes: {"before" => {"payment" => original.to_s("F")},
                      "after" => {"principal" => principal.to_s("F"), "interest" => interest_value.to_s("F"), "fees" => fees_value.to_s("F"),
                                  "basis" => "stated", "booked_on" => from.booked_on.iso8601, "from_account_id" => from.bank_account_id,
                                  "loan_account_id" => loan.id}},
            undo: {"mode" => "split", "transfer_id" => from.id, "partner_id" => to.id, "original_amount" => original.to_s("F"),
                   "principal" => principal.to_s("F"), "entry_ids" => created.map(&:id),
                   "amounts" => created.to_h { |entry| [entry.id.to_s, entry.amount.to_d.to_s("F")] }})
          result = Recorded.new(event: event, batch_id: batch_id, entry_ids: [from.id] + created.map(&:id), split: nil, replayed: false)
        end
        result
      end

      # Reverses a recorded repayment (its entries go to the trash) or a split (the expenses go to the trash and the
      # transfer gets its original amount back). Refused when anything it wrote was changed or removed since.
      def undo(event_id, actor: "user")
        User.find(@user.id).with_lock do
          event = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: %w[create update]).find_by(id: event_id)
          raise Invalid, "not_found" unless event && event.undo_data.is_a?(Hash)
          raise Invalid, "already_undone" if undone?(event)
          # A repayment reconciled with its bank statement row is unreconciled first (explicitly), never silently.
          raise Invalid, "reconciled" if event.action == "create" && RepaymentReconciliation.new(@user).reconciled?(RepaymentReconciliation.new(@user).paying_entries(event))
          data = event.undo_data
          amounts = data["amounts"] || {}
          created = Transaction.live.where(user_id: @user.id, id: data["entry_ids"]).index_by(&:id)
          intact = Array(data["entry_ids"]).all? { |id| (entry = created[id]) && entry.amount.to_d.to_s("F") == amounts[id.to_s] }
          if data["mode"] == "split"
            transfer = Transaction.live.where(user_id: @user.id).find_by(id: data["transfer_id"])
            intact &&= transfer && transfer.amount.to_d.abs == BigDecimal(data["principal"])
          end
          raise Invalid, "changed_since" unless intact
          undo_batch = SecureRandom.uuid
          Array(data["entry_ids"]).each { |id| created[id] && Transaction.live.exists?(id: id) && @ledger.delete(created[id], actor: actor, batch_id: undo_batch) }
          @ledger.update(transfer, {amount: data["original_amount"]}, actor: actor) if data["mode"] == "split"
          AuditEvent.record!(user: @user, action: "delete", subject: [SUBJECT, event.subject_id], actor: actor, batch_id: undo_batch,
            summary: event.summary, changes: {"before" => event.changes_data["after"] || {}, "after" => {}},
            undo: {"mode" => "undo", "undone_event_id" => event.id})
        end
        true
      end

      # The person's repayment events for one loan (newest first), each with whether it was undone.
      def history(loan, limit: 10)
        events = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, subject_id: loan.id.to_s, action: %w[create update])
          .newest_first.limit(limit).to_a
        undone = undone_ids
        events.map { |event| {event: event, undone: undone.include?(event.id)} }
      end

      private

      def recorded_event(batch_id)
        AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, batch_id: batch_id, action: %w[create update]).first
      end

      def replay(event)
        Recorded.new(event: event, batch_id: event.batch_id, entry_ids: Array(event.undo_data&.dig("entry_ids")), split: nil, replayed: true)
      end

      def undone_ids
        AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "delete").pluck(:undo_data).filter_map { |data| data.is_a?(Hash) ? data["undone_event_id"] : nil }
      end

      def undone?(event) = undone_ids.include?(event.id)

      # Entry ids this recorder wrote or split (and that were not undone): never offered for another split.
      def handled_entry_ids
        undone = undone_ids
        AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: %w[create update]).where.not(id: undone)
          .pluck(:undo_data).flat_map do |data|
            next [] unless data.is_a?(Hash)
            Array(data["entry_ids"]) + [data["transfer_id"], data["partner_id"]].compact
          end.map(&:to_i).to_set
      end

      # [outflow leg, loan leg] of a manual transfer into a liability, or nil.
      def transfer_pair(leg)
        return nil unless %w[card_payment transfer].include?(leg.kind)
        link = TransactionLink.where(user_id: @user.id, link_type: %w[transfer card_payment])
          .where("from_transaction_id = :id OR to_transaction_id = :id", id: leg.id).first
        return nil unless link
        from = Transaction.live.where(user_id: @user.id).find_by(id: link.from_transaction_id)
        to = Transaction.live.where(user_id: @user.id).find_by(id: link.to_transaction_id)
        return nil unless from && to && from.amount.negative? && to.bank_account&.liability? && from.bank_account_id != to.bank_account_id
        [from, to]
      end

      def category_for(part)
        @ledger.tree.name_for_key(CATEGORY_KEYS.fetch(part))
      end

      def label(part, loan)
        I18n.t("billie.financing_engine.repayments.entries.#{part}", loan: loan.display_name)
      end

      def figures(parts)
        {"payment" => parts.payment, "principal" => parts.principal, "interest" => parts.interest, "fees" => parts.fees,
         "escrow" => parts.escrow, "owed_before" => parts.owed_before, "owed_after" => parts.owed_after}.transform_values { |v| v.to_d.to_s("F") }
      end

      # nil for blank; a non-negative cents amount, or Invalid "<field>_invalid".
      def money!(value, field)
        return nil if value.nil? || value.to_s.strip.empty?
        amount = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s.strip.delete(","), exception: false)
        raise Invalid, "#{field}_invalid" unless amount&.finite? && !amount.negative? && amount == amount.round(2) && amount.abs < 10**13
        amount
      end

      def parse_date!(value)
        value.is_a?(Date) ? value : Date.iso8601(value.to_s)
      rescue Date::Error
        raise Invalid, "date_invalid"
      end
    end
  end
end
