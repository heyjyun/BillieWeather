module Finance
  module Financing
    # The link between a loan's terms and Recurring & Bills / the Cash Flow Forecast
    # (docs/handoff/fixed-assets/REPAYMENTS.md).
    #
    # - One loan has at most one repayment rule: a `transfer` Finance::RecurringRule from a paying account to the
    #   loan account. `rule_for` finds it (active or paused; an ended rule no longer counts), `create!` refuses a
    #   second one.
    # - The rule is created the same way BillieCommand::Handlers::RecurringCreate creates one (the same
    #   Finance::Domain.entry_problems check, `finance_recurring_rules.create!`, an AuditEvent "create"), after an
    #   explicit confirmation by the caller.
    # - recording_method is "forecast_only": the rule feeds the forecast (CashFlowForecast projects a liquid ->
    #   loan transfer rule as one outflow) and RecurringPoster never posts it on its own initiative. When an
    #   occurrence is posted ("mark as paid", Billie recurring.confirm, or a rule the person switched to automatic
    #   recording), RecurringPoster hands it to LoanPayments#post_occurrence!, which allocates it (principal transfer +
    #   interest / fees / escrow expenses) through RepaymentRecorder; a loan rule occurrence is never posted as one
    #   full-principal transfer, and one whose interest cannot be determined is refused instead.
    # - Servicing parameters (day count, escrow, fees per payment) belong to the loan (LoanServicing); the
    #   rule amount is the whole cash payment = scheduled payment (principal + interest) + escrow + fees.
    # - Loan terms are never projected anywhere themselves: the rule is the forecast's only source of the payment.
    class LoanRecurringSync
      class Refused < StandardError
        attr_reader :code

        def initialize(code)
          @code = code.to_s
          super(@code)
        end
      end

      # LoanTerms payment_frequency -> RecurringRule frequency + interval. Semimonthly (1st & 16th) has no
      # equivalent schedule in Recurring & Bills; it is refused instead of approximated.
      FREQUENCY_MAP = {
        "weekly" => ["weekly", 1], "biweekly" => ["weekly", 2], "monthly" => ["monthly", 1],
        "quarterly" => ["monthly", 3], "annually" => ["yearly", 1]
      }.freeze
      RECORDING_METHOD = "forecast_only".freeze

      Plan = Data.define(:name, :amount, :frequency, :interval, :start_on, :end_on, :template)

      def initialize(user)
        @user = user
      end

      # The loan's repayment rule that is not ended (active or paused), or nil.
      def rule_for(loan)
        today = @user.finance_today
        candidates(loan).detect { |rule| rule.schedule_status(today) != "ended" }
      end

      # What would be created, or raises Refused (missing terms, unsupported frequency, an existing rule).
      # servicing: {"day_count", "escrow", "fees"} given with the rule (strings; blank = keep the loan's). The plan's amount
      # uses them over the loan's LoanServicing profile; create! saves them to the profile first.
      def plan(loan, terms, from_account, servicing: {})
        raise Refused, "loan_invalid" unless loan&.user_id == @user.id && loan.liability?
        raise Refused, "rule_exists" if rule_for(loan)
        raise Refused, "terms_missing" unless terms
        raise Refused, "scheduled_payment_missing" unless terms.scheduled_payment&.positive?
        raise Refused, "frequency_missing" if terms.payment_frequency.blank?
        frequency, interval = FREQUENCY_MAP[terms.payment_frequency]
        raise Refused, "frequency_unsupported" unless frequency
        raise Refused, "next_payment_missing" unless terms.next_payment_on
        raise Refused, "from_account_invalid" unless from_account && from_account.user_id == @user.id && from_account.id != loan.id && !from_account.archived?
        raise Refused, "currency_mismatch" if from_account.currency != loan.currency
        settings = normalized_servicing(servicing)
        if loan.account_type == "loan"
          profile = LoanServicing.new(@user).for(loan)
          settings = {"day_count" => profile.day_count, "escrow" => profile.escrow, "fees" => profile.fees}
            .merge(settings.reject { |key, value| value.nil? || (key == "day_count" && !(servicing || {}).to_h.transform_keys(&:to_s)["day_count"].present?) })
        end
        amount = terms.scheduled_payment.to_d + (settings["escrow"] || 0) + (settings["fees"] || 0)
        codes = Domain.entry_problems(kind: "transfer", amount: amount.to_s("F"), occurred_on: terms.next_payment_on,
          account_id: from_account.id, to_account_id: loan.id, category_kind: nil)
        raise Refused, codes.first if codes.any?
        name = I18n.t("billie.financing_engine.recurring.rule_name", loan: loan.display_name).first(60)
        template = {"kind" => "transfer", "amount" => amount.to_s("F"), "account_id" => from_account.id, "to_account_id" => loan.id,
                    "amount_kind" => "fixed", "recording_method" => RECORDING_METHOD, "description" => name}
        end_on = (terms.maturity_on if terms.maturity_on && terms.maturity_on >= terms.next_payment_on)
        Plan.new(name: name, amount: amount, frequency: frequency, interval: interval, start_on: terms.next_payment_on, end_on: end_on, template: template)
      end

      # Creates the one rule after the caller's explicit confirmation. Serialized under the person's row lock so
      # two concurrent confirmations cannot create two rules.
      def create!(loan, terms, from_account, confirmed:, servicing: {})
        raise Refused, "confirm_required" unless confirmed
        User.find(@user.id).with_lock do
          plan = plan(loan, terms, from_account, servicing: servicing)
          given = normalized_servicing(servicing).select { |key, value| value && (key != "day_count" || (servicing || {}).to_h.transform_keys(&:to_s)["day_count"].present?) }
          LoanServicing.new(@user).update!(loan, **given.transform_keys(&:to_sym)) if given.any? && loan.account_type == "loan"
          rule = @user.finance_recurring_rules.create!(name: plan.name, frequency: plan.frequency, interval: plan.interval,
            start_on: plan.start_on, end_on: plan.end_on, auto_post: false, template: plan.template)
          rule.reload
          AuditEvent.record!(user: @user, action: "create", subject: rule, summary: rule.name,
            changes: {"before" => {}, "after" => rule.template.merge("frequency" => plan.frequency, "interval" => plan.interval,
              "start_on" => plan.start_on.iso8601, "end_on" => plan.end_on&.iso8601, "loan_account_id" => loan.id).compact})
          rule
        end
      rescue ActiveRecord::RecordInvalid
        raise Refused, "recurring_rule_invalid"
      end

      # The rule occurrence a payment on `on` pays: the closest not-yet-posted occurrence within half a period
      # of `on`, or nil. RepaymentRecorder tags one entry of the repayment with it, so RecurringPoster and the
      # forecast see that occurrence as paid (the payment is then counted once, by the ledger).
      def occurrence_for(rule, on)
        return nil unless rule && on
        window = half_period(rule)
        from = [on - window, rule.start_on].max
        last = [on + window, rule.end_on].compact.min
        return nil if last < from
        dates = Domain.occurrences(rule.start_on, last, rule.frequency, rule.interval, 5000).select { |date| date >= from }
        posted = Transaction.live.where(user_id: @user.id, recurring_rule_id: rule.id, recurring_on: dates).distinct.pluck(:recurring_on)
        (dates - posted).min_by { |date| [(date - on).abs, date] }
      end

      private

      def normalized_servicing(raw)
        raw = (raw || {}).to_h.transform_keys(&:to_s)
        day_count = raw["day_count"].presence || "periodic"
        raise Refused, "day_count_invalid" unless RepaymentSplit::DAY_COUNTS.include?(day_count)
        result = {"day_count" => day_count}
        %w[escrow fees].each do |key|
          text = raw[key]
          next if text.nil? || text.to_s.strip.empty?
          value = text.is_a?(BigDecimal) ? text : BigDecimal(text.to_s.strip.delete(","), exception: false)
          raise Refused, "#{key}_invalid" unless value&.finite? && !value.negative? && value == value.round(2)
          result[key] = value if value.positive?
        end
        result
      end

      def candidates(loan)
        RecurringRule.where(user_id: @user.id)
          .where("template ->> 'kind' = 'transfer' AND template ->> 'to_account_id' = ?", loan.id.to_s)
          .order(:id).to_a
      end

      def half_period(rule)
        step = [rule.interval.to_i, 1].max
        case rule.frequency
        when "daily" then 0
        when "weekly" then 3 * step
        when "monthly" then 15 * step
        else 182 * step
        end
      end
    end
  end
end
