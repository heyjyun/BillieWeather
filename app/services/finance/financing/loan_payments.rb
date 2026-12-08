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

      # {"day_count" => ..., "escrow" => BigDecimal|nil, "fees" => BigDecimal|nil} of the rule's loan (LoanServicing).
      def servicing(rule)
        loan = loan_for_rule(rule)
        profile = loan ? profile_for(loan) : nil
        {"day_count" => profile&.day_count || "periodic", "escrow" => profile&.escrow, "fees" => profile&.fees}
      end

      # The loan's LoanServicing::Profile (memoized per instance).
      def profile_for(loan) = ((@profiles ||= {})[loan.id] ||= LoanServicing.new(@user).for(loan))

      # THE split of one payment on a loan, from the authoritative data: the loan terms, the servicing profile (day count,
      # dated rates; fees / escrow per payment when the caller does not state them), the balance owed on `on` and the
      # interest period that ends on `on`. Every surface (form, Billie, recorder, recurring) calls this.
      def split(loan:, payment:, on:, interest: nil, fees: :servicing, escrow: :servicing, payment_type: "regular", day_count: nil, excluding_ids: [])
        terms = terms_for(loan)
        profile = profile_for(loan)
        fees = profile.fees if fees == :servicing
        escrow = profile.escrow if escrow == :servicing
        RepaymentSplit.call(terms: terms, owed: owed_before(loan, on, excluding_ids: excluding_ids), payment: payment, on: on, interest: interest,
          fees: fees, escrow: escrow, payment_type: payment_type, day_count: day_count.presence || profile.day_count,
          period_start: period_start(loan, on, terms: terms, excluding_ids: excluding_ids), servicing: profile)
      end

      # SEM-6 (ADR-009, semv3_loan_split_preview): a READ-ONLY split preview of one IMPORTED outflow against one of the
      # person's loan accounts. Never writes: confirming a split of an imported row (`split_imported`) is a separate,
      # owner-gated step (RepaymentRecorder still refuses imported rows). The answer is always labelled `estimated`, and
      # a missing rate or period is reported as `incomplete` with what is missing, never as 0.
      #   {"status" => "estimated" | "incomplete" | "refused", "reason" => , "missing" => [], "loan_id" =>, "entry_id" =>, "payment" =>,
      #    "principal" =>, "interest" =>, "fees" =>, "escrow" =>, "owed_before" =>, "owed_after" =>, "basis" => }  (BigDecimal amounts)
      def imported_split_preview(entry, loan:)
        base = {"entry_id" => entry.id, "loan_id" => loan.id, "missing" => []}
        refuse = ->(reason) { base.merge("status" => "refused", "reason" => reason.to_s) }
        return refuse.call(:not_found) unless entry.user_id == @user.id && loan.user_id == @user.id
        return refuse.call(:not_a_loan) unless loan.account_type == "loan"
        return refuse.call(:entry_not_live) unless Transaction.live.exists?(id: entry.id)
        return refuse.call(:not_an_outflow) unless entry.amount.to_d.negative? && %w[expense card_payment transfer].include?(entry.kind)
        return refuse.call(:not_imported) if entry.manual?
        return refuse.call(:currency_mismatch) if entry.bank_account&.currency != loan.currency
        result = split(loan: loan, payment: entry.amount.to_d.abs, on: entry.booked_on)
        if result.incomplete?
          return base.merge("status" => "incomplete", "reason" => "incomplete", "missing" => result.missing.map(&:to_s), "payment" => entry.amount.to_d.abs)
        end
        return refuse.call(result.reason) unless result.ok?
        parts = result.value
        base.merge("status" => "estimated", "reason" => nil, "payment" => parts.payment, "principal" => parts.principal, "interest" => parts.interest,
          "fees" => parts.fees, "escrow" => parts.escrow, "owed_before" => parts.owed_before, "owed_after" => parts.owed_after, "basis" => parts.basis.to_s)
      end

      # Keeps the loan's repayment rule amount = scheduled payment + fees + escrow per payment (the forecast's only source
      # of the payment). Audited when it changes; nothing else about the rule is touched.
      def sync_rule_amount!(loan)
        rule = LoanRecurringSync.new(@user).rule_for(loan)
        terms = terms_for(loan)
        return nil unless rule && terms&.scheduled_payment&.positive?
        profile = LoanServicing.new(@user).for(loan)
        amount = terms.scheduled_payment.to_d + (profile.fees || 0) + (profile.escrow || 0)
        before = rule.template["amount"]
        return rule if money(before) == amount
        rule.update!(template: rule.template.merge("amount" => amount.to_s("F")))
        AuditEvent.record!(user: @user, action: "update", subject: rule, actor: "user", summary: rule.name,
          changes: {"before" => {"amount" => before}, "after" => {"amount" => amount.to_s("F"), "reason" => "loan_servicing"}})
        rule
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
        amount = money(rule.template["amount"])
        return Result.incomplete([:payment]) unless amount
        split(loan: loan, payment: amount, on: date)
      end

      # Posts one occurrence of a loan repayment rule through RepaymentRecorder with its allocation (labelled estimated:
      # basis schedule). When the split cannot be determined it is recorded as a pending repayment instead (never as
      # principal, never with a guessed interest). Idempotent per (rule, date) across every surface.
      def post_occurrence!(rule, date, actor: "recurring")
        loan = loan_for_rule(rule)
        raise RepaymentRecorder::Invalid, "not_a_loan_rule" unless loan
        split = scheduled_split(rule, date)
        unless split.ok?
          raise RepaymentRecorder::Invalid, "nothing_owed" if split.reason == :nothing_owed
          # The split cannot be determined (no rate, a payment below what is due, ...): the payment is kept as a PENDING
          # repayment -- cash leaves the paying account, the loan is not reduced -- to be allocated by the person.
          amount = money(rule.template["amount"]) or raise(RepaymentRecorder::Invalid, "amount_required")
          return RepaymentRecorder.new(@user).defer(loan_account_id: loan.id, from_account_id: rule.template["account_id"], booked_on: date,
            payment: amount, client_key: self.class.event_key(rule, date), actor: actor, occurrence: [rule, date])
        end
        parts = split.value
        RepaymentRecorder.new(@user).record(loan_account_id: loan.id, from_account_id: rule.template["account_id"], booked_on: date,
          payment: parts.payment, interest: parts.interest, estimated_interest: parts.interest.to_s("F"), fees: parts.fees,
          escrow: parts.escrow, client_key: self.class.event_key(rule, date), actor: actor, occurrence: [rule, date])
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
          profile = profile_for(account)
          recorder.splittable_transfers(account, limit: limit).map do |from_leg, to_leg|
            amount = from_leg.amount.to_d.abs
            owed = owed_before(account, to_leg.booked_on, excluding_ids: [to_leg.id])
            # The rate(s) in force over THAT payment's own interest period (historical rate changes included).
            estimate = RepaymentSplit.estimated_interest(terms: terms, owed: owed, day_count: profile.day_count, servicing: profile,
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
        rules = RecurringRule.where(user_id: @user.id, paused: false).select { |rule| rule.schedule_status(@today) == "active" }
        # The same accounts loan_for_rule would find, loaded in one query instead of one per transfer rule.
        targets = rules.filter_map { |rule| rule.template["to_account_id"] if rule.template.is_a?(Hash) && rule.template["kind"] == "transfer" && rule.template["to_account_id"].present? }
        loans = targets.empty? ? {} : @user.finance_bank_accounts.where(id: targets.uniq).select { |account| account.account_type == "loan" }.index_by(&:id)
        projected = rules.filter_map do |rule|
          template = rule.template.is_a?(Hash) ? rule.template : {}
          loans[BankAccount.type_for_attribute(:id).cast(template["to_account_id"])]&.id if template["kind"] == "transfer" && template["to_account_id"].present?
        end.uniq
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
        recorder = RepaymentRecorder.new(@user)
        events = scope.to_a.reject { |event| undone.include?(event.id) }
        confirmations = recorder.confirmations_for(events.map(&:id))
        pending_ids = recorder.pending.map(&:id).to_set
        zero = BigDecimal(0)
        result = Hash.new do |hash, key|
          hash[key] = {"principal" => zero, "interest" => zero, "fees" => zero, "escrow" => zero, "payments" => 0, "pending_payments" => 0,
                       "pending_amount" => zero, "estimated_interest" => zero, "actual_interest" => zero, "verified_interest" => zero}
        end
        events.each do |event|
          after = event.changes_data.is_a?(Hash) ? (event.changes_data["after"] || {}) : {}
          on = begin
            Date.iso8601(after["booked_on"].to_s)
          rescue
            nil
          end
          next unless on && on >= from && on <= to
          row = result[event.subject_id.to_i]
          if after["allocation"] == "pending"
            # A pending repayment (cash paid, split unknown). Once allocated its allocation record counts instead.
            next unless pending_ids.include?(event.id)
            row["pending_payments"] += 1
            row["pending_amount"] += money(after["payment"]) || zero
            next
          end
          %w[principal interest fees escrow].each { |part| row[part] += money(after[part]) || zero }
          interest = money(after["interest"]) || zero
          levels = confirmations[event.id] || []
          certainty = if levels.include?("statement_verified") then "verified"
          elsif levels.include?("actual") || after["basis"] != "schedule" then "actual"
          else "estimated"
          end
          row["#{certainty}_interest"] += interest
          row["payments"] += 1
        end
        result.to_h { |key, value| [key, value] }
      end

      # Pending repayments (cash paid, allocation unknown) of the person's loans, oldest first.
      def pending_repayments(loan: nil) = RepaymentRecorder.new(@user).pending(loan: loan)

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
