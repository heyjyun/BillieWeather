module Finance
  module Financing
    # The authoritative source of loan payment schedules and allocations (docs/handoff/fixed-assets/REPAYMENTS.md).
    # Every module that posts, projects, reports or reviews a loan payment asks this object instead of reading a
    # recurring rule's amount as one transfer:
    #
    #   Recurring & Bills   RecurringPoster / "mark as paid" / Billie recurring.confirm post a loan rule occurrence with
    #                       #post_occurrence! (principal transfer + interest / fee / escrow expenses, RepaymentRecorder),
    #                       never as one full-principal transfer. Unknown interest refuses the occurrence.
    #   Cash-flow Forecast  #forecast_exclusion_ids: entries of recorded repayments whose loan is projected by its rule
    #                       stay out of the statistical baseline (the rule projects the whole payment once).
    #   Financing Engine    #unallocated_payments: earlier full-payment transfers into a loan (including ones posted by
    #                       a recurring rule before this existed) with an estimate, for preview -> confirm -> audit ->
    #                       undo correction through RepaymentRecorder#split_existing.
    #   Reports, Tax,       #totals: principal / interest / fees / escrow actually recorded per loan and period, from
    #   Accounts & Assets   the LoanRepayment audit records (undone ones excluded). Read-only.
    #
    # A loan repayment rule is a `transfer` recurring rule into an account of type "loan" (a credit-card payment rule is
    # not: a card has no amortizing principal). Its servicing parameters live in the rule template's "loan" hash
    # (no schema change): day_count (RepaymentSplit::DAY_COUNTS, default "periodic"), escrow and fees per payment
    # (strings, blank = none). The rule amount is the whole cash payment (principal + interest + escrow + fees).
    class LoanPayments
      SERVICING_KEYS = %w[day_count escrow fees].freeze

      Candidate = Data.define(:transfer, :loan_leg, :loan, :amount, :owed_before, :estimate, :origin, :recurring_rule_id)

      def initialize(user, today: nil)
        @user = user
        @today = today || user.finance_today
      end

      # Canonical identity of one scheduled payment event of a loan (the client key of RepaymentRecorder): posting the
      # same occurrence twice, from any surface, replays the first instead of writing a second payment.
      def self.event_key(rule, date) = "loan-occurrence:#{rule.id}:#{date.iso8601}"

      # The loan account a rule repays, or nil when the rule is not a loan repayment rule.
      def loan_for_rule(rule)
        template = rule.template.is_a?(Hash) ? rule.template : {}
        return nil unless template["kind"] == "transfer" && template["to_account_id"].present?
        account = @user.finance_bank_accounts.find_by(id: template["to_account_id"])
        (account&.account_type == "loan") ? account : nil
      end

      def loan_rule?(rule) = !loan_for_rule(rule).nil?

      # {"day_count" => ..., "escrow" => BigDecimal|nil, "fees" => BigDecimal|nil} from the rule template.
      def servicing(rule)
        raw = (rule.template.is_a?(Hash) && rule.template["loan"].is_a?(Hash)) ? rule.template["loan"] : {}
        day_count = raw["day_count"].presence_in(RepaymentSplit::DAY_COUNTS) || "periodic"
        {"day_count" => day_count, "escrow" => money(raw["escrow"]), "fees" => money(raw["fees"])}
      end

      def terms_for(loan) = LoanTerms.find_by(user_id: @user.id, bank_account_id: loan.id)

      # Positive amount owed on the loan just before a payment booked on `date` (its own entries excluded), or nil.
      # Owed = -(ledger balance), rolled back over every live entry of the loan account booked after `date` and the
      # excluded ones (the payment being reviewed).
      def owed_before(loan, date, excluding_ids: [])
        balance = BankAccount.balances_for(@user)[loan.id]
        return nil if balance.nil?
        later = Transaction.live.where(user_id: @user.id, bank_account_id: loan.id).where("booked_on > ?", date).sum(:amount).to_d
        own = excluding_ids.any? ? Transaction.live.where(user_id: @user.id, bank_account_id: loan.id, id: excluding_ids).sum(:amount).to_d : 0
        -(balance.to_d - later - own)
      end

      # The start of the interest period of a payment on `date`: the latest earlier payment into the loan (a positive
      # live entry of the loan account), else the terms' origination date, else nil (unknown: actual-day conventions
      # then cannot estimate interest).
      def period_start(loan, date, terms: terms_for(loan), excluding_ids: [])
        previous = Transaction.live.where(user_id: @user.id, bank_account_id: loan.id).where("amount > 0").where("booked_on < ?", date)
          .where.not(id: excluding_ids).maximum(:booked_on)
        previous || terms&.origination_on
      end

      # The allocation of one scheduled occurrence of a loan rule (RepaymentSplit Result), using the rule's amount and
      # servicing parameters, the loan terms (rate / frequency) and the balance owed on that date.
      def scheduled_split(rule, date)
        loan = loan_for_rule(rule)
        return Result.unsupported(:not_a_loan_rule) unless loan
        terms = terms_for(loan)
        settings = servicing(rule)
        amount = money(rule.template["amount"])
        return Result.incomplete([:payment]) unless amount
        RepaymentSplit.call(terms: terms, owed: owed_before(loan, date), payment: amount, on: date, fees: settings["fees"],
          escrow: settings["escrow"], day_count: settings["day_count"], period_start: period_start(loan, date, terms: terms))
      end

      # Posts one occurrence of a loan repayment rule through RepaymentRecorder with its allocation. Raises
      # RepaymentRecorder::Invalid ("loan_interest_unknown" when the interest cannot be determined from the terms --
      # the person records that payment with the lender's figure on the Financing page instead; never posted as
      # principal). Idempotent per (rule, date).
      def post_occurrence!(rule, date, actor: "recurring")
        loan = loan_for_rule(rule)
        raise RepaymentRecorder::Invalid, "not_a_loan_rule" unless loan
        split = scheduled_split(rule, date)
        unless split.ok?
          raise RepaymentRecorder::Invalid, (split.incomplete? ? "loan_interest_unknown" : split.reason.to_s)
        end
        parts = split.value
        settings = servicing(rule)
        RepaymentRecorder.new(@user).record(loan_account_id: loan.id, from_account_id: rule.template["account_id"], booked_on: date,
          payment: parts.payment, interest: parts.interest, estimated_interest: parts.interest.to_s("F"), fees: parts.fees,
          escrow: parts.escrow, client_key: self.class.event_key(rule, date), actor: actor, day_count: settings["day_count"],
          period_start: period_start(loan, date), occurrence: [rule, date])
      end

      # Earlier payments into the person's loans that were booked as one full-principal transfer (manual or posted by
      # a recurring rule) and were not recorded or split by RepaymentRecorder: they overstate principal repaid when part
      # of them was interest. Each comes with the interest the terms give for that date (an estimate the person
      # confirms or corrects; nil when unknown). Newest first.
      def unallocated_payments(loan: nil, limit: 20)
        recorder = RepaymentRecorder.new(@user)
        loans = loan ? [loan] : @user.finance_bank_accounts.where(account_type: "loan").to_a
        loans.flat_map do |account|
          terms = terms_for(account)
          settings = (rule = LoanRecurringSync.new(@user).rule_for(account)) ? servicing(rule) : {"day_count" => "periodic"}
          recorder.splittable_transfers(account, limit: limit).map do |from_leg, to_leg|
            amount = from_leg.amount.to_d.abs
            owed = owed_before(account, to_leg.booked_on, excluding_ids: [to_leg.id])
            estimate = RepaymentSplit.estimated_interest(terms: terms, owed: owed, day_count: settings["day_count"],
              period_start: period_start(account, to_leg.booked_on, terms: terms, excluding_ids: [to_leg.id]), on: to_leg.booked_on)
            Candidate.new(transfer: from_leg, loan_leg: to_leg, loan: account, amount: amount, owed_before: owed,
              estimate: (estimate.ok? ? estimate.value : nil), origin: from_leg.entry_origin, recurring_rule_id: from_leg.recurring_rule_id)
          end
        end.sort_by { |candidate| [-candidate.transfer.booked_on.jd, -candidate.transfer.id] }.first(limit)
      end

      # Ids of ledger entries written by recorded repayments of loans whose payments the Cash-flow Forecast projects
      # from an active repayment rule: the forecast keeps them out of its statistical baseline so the payment (and its
      # interest / fees / escrow) is counted once, by the rule's projection.
      def forecast_exclusion_ids
        projected = RecurringRule.where(user_id: @user.id, paused: false).select { |rule| rule.schedule_status(@today) == "active" }
          .filter_map { |rule| loan_for_rule(rule)&.id }.uniq
        return [] if projected.empty?
        events = AuditEvent.where(user_id: @user.id, subject_type: RepaymentRecorder::SUBJECT, subject_id: projected.map(&:to_s), action: %w[create update])
        undone = undone_event_ids
        events.reject { |event| undone.include?(event.id) }.flat_map { |event| Array(event.undo_data&.dig("entry_ids")) }.map(&:to_i).uniq
      end

      # What was actually paid per loan between two dates (booked_on), from recorded repayments and splits (undone
      # ones excluded): {loan_id => {"principal", "interest", "fees", "escrow", "payments", "estimated_interest"}}
      # (BigDecimal amounts; "estimated_interest" = interest that came from the schedule, not a lender statement).
      # Full-payment transfers that were never split are not in here: #unallocated_payments lists them.
      def totals(from:, to:, loan_ids: nil)
        scope = AuditEvent.where(user_id: @user.id, subject_type: RepaymentRecorder::SUBJECT, action: %w[create update])
        scope = scope.where(subject_id: loan_ids.map(&:to_s)) if loan_ids
        undone = undone_event_ids
        result = Hash.new { |hash, key| hash[key] = {"principal" => BigDecimal(0), "interest" => BigDecimal(0), "fees" => BigDecimal(0), "escrow" => BigDecimal(0), "payments" => 0, "estimated_interest" => BigDecimal(0)} }
        scope.find_each do |event|
          next if undone.include?(event.id)
          after = event.changes_data.is_a?(Hash) ? (event.changes_data["after"] || {}) : {}
          on = Date.iso8601(after["booked_on"].to_s) rescue nil
          next unless on && on >= from && on <= to
          row = result[event.subject_id.to_i]
          %w[principal interest fees escrow].each { |part| row[part] += (money(after[part]) || 0) }
          row["estimated_interest"] += (money(after["interest"]) || 0) if after["basis"] == "schedule"
          row["payments"] += 1
        end
        result.to_h { |key, value| [key, value] }
      end

      private

      def undone_event_ids
        AuditEvent.where(user_id: @user.id, subject_type: RepaymentRecorder::SUBJECT, action: "delete").pluck(:undo_data)
          .filter_map { |data| data.is_a?(Hash) ? data["undone_event_id"] : nil }.to_set
      end

      def money(value)
        return nil if value.nil? || value.to_s.strip.empty?
        amount = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s.strip.delete(","), exception: false)
        (amount&.finite? && !amount.negative?) ? amount : nil
      end
    end
  end
end
