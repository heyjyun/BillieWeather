require "bigdecimal"

module Finance
  module FixedAssets
    module Accounting
      # Deterministic book depreciation for one asset, from a Policy. Pure Ruby: no database, no AI, no posting.
      #
      # Conventions (all documented choices):
      # - Periods are calendar months ("YYYY-MM"). Figures for a day are the figures at the END of that day's
      #   month (the whole month's charge counts once the month has started).
      # - full_month (default): depreciation starts in the month of the in-service date, one full charge per
      #   month for `useful_life_months` months.
      # - mid_month: half a month's charge in the in-service month and half in the month after the life ends, so
      #   the schedule has life + 1 periods with weights 0.5, 1, …, 1, 0.5. Any other convention → :unsupported.
      # - Each period's charge is rounded to cents (half-up). The final period of the life absorbs the rounding
      #   (and, for declining methods, any remaining depreciable amount), so closing NBV equals residual exactly.
      # - Never below residual: every charge is capped at (opening NBV − residual).
      # - Opening balances: when `opening_accumulated_depreciation` and `opening_as_of` are given, the figures are
      #   taken as at the end of the `opening_as_of` month. The schedule starts the following month from the
      #   carrying amount (capitalized cost − opening accumulated), over the life that remains after the months
      #   from in-service through `opening_as_of`. Straight-line re-spreads (carrying − residual) over that
      #   remaining life.
      # - straight_line: (cost − residual) / life per month.
      # - double_declining: monthly rate 2 / life_months (= annual 2 / life_years ÷ 12) on the opening NBV.
      #   Switches to straight-line (remaining NBV − residual over the remaining life) in the first period where
      #   that straight-line charge is ≥ the double-declining charge, and stays switched.
      # - declining_balance: monthly rate declining_rate_percent / 100 / 12 on the opening NBV, no switch. The
      #   final period of the life writes the remaining NBV down to residual.
      # - units_of_production: (cost − residual) × units in the period / total units. A month with no entry in
      #   units_by_period charges 0 and is flagged `missing_usage: true`. Not bounded by useful life: the schedule
      #   ends once the asset reaches residual (cumulative units ≥ total units writes it down to residual).
      # - elapsed_months (the original Fixed Assets convention, kept for assets whose method comes from the legacy
      #   depreciation fields): the figures for a day count the WHOLE months elapsed since the in-service date
      #   (anniversary based: a month counts once its monthly anniversary has passed). straight_line: cost −
      #   (cost − residual) × months / life; double_declining: cost × (1 − 2 / life)^months, never below residual;
      #   exactly residual once the life has passed; the book value is rounded to cents (not each charge). A schedule
      #   row is dated by the calendar month of its anniversary. Only these two methods, without opening balances.
      # - Non-depreciable: land (asset_type "land") and method "non_depreciable" only. Rows carry 0 charge.
      # - Business-use % never changes book depreciation; see `business_portion_of_depreciation` (informational).
      class Engine
        STATUSES = %i[ok non_depreciable not_configured incomplete invalid unsupported].freeze
        SCHEDULED = %i[ok non_depreciable].freeze
        LIFE_METHODS = %w[straight_line double_declining declining_balance].freeze
        CENT = BigDecimal("0.01")

        attr_reader :policy

        def initialize(policy)
          @policy = policy.is_a?(Policy) ? policy : Policy.from_hash(policy)
        end

        def status = evaluation[:status]

        # Symbols naming the missing inputs (status :incomplete).
        def missing_fields = evaluation[:missing]

        # Strings explaining why the inputs are invalid (status :invalid / :unsupported).
        def errors = evaluation[:errors]

        # Land is non-depreciable whatever method is entered, but only once an accounting policy exists: "not_specified"
        # stays not configured (a personal asset without a policy shows no book figures, land included).
        def depreciation_method
          return policy.method if policy.method == "not_specified"
          policy.land? ? "non_depreciable" : policy.method
        end

        # Monthly rows from the start period through the month of `through` (inclusive), ending at the end of the
        # useful life. [] when the status does not allow a schedule.
        def schedule(through:)
          return [] unless SCHEDULED.include?(status)
          rows_through(month_start(through.to_date))
        end

        # Periods ("YYYY-MM") through `through` that charged 0 because usage was not recorded.
        def missing_usage_periods(through:)
          schedule(through: through).select { |row| row[:missing_usage] }.map { |row| row[:period] }
        end

        def summary(on:)
          on = on.to_date
          base = {
            status: status, missing_fields: missing_fields, errors: errors, method: depreciation_method,
            capitalized_cost: policy.capitalized_cost, useful_life_months: policy.useful_life_months,
            residual_value: policy.residual_value, business_use_percent: policy.business_use_percent,
            currency: policy.currency, accumulated_depreciation: nil, net_book_value: nil,
            current_period_depreciation: nil, year_to_date_depreciation: nil, remaining_life_months: nil,
            business_portion_of_depreciation: nil
          }
          return base unless SCHEDULED.include?(status)
          figures = figures_on(on)
          return base unless figures
          base.merge(figures).merge(
            business_portion_of_depreciation: business_portion(figures)
          )
        end

        # Net book value at the end of the month of `on`; nil when it cannot be calculated.
        def carrying_amount(on:) = summary(on: on)[:net_book_value]

        private

        def evaluation = @evaluation ||= evaluate

        def evaluate
          p = policy
          missing = []
          errors = []
          errors << "unparseable: #{p.unparseable.join(", ")}" if p.unparseable.any?
          unless Policy::CONVENTIONS.include?(p.convention)
            return {status: :unsupported, missing: [], errors: ["convention #{p.convention} is not supported"]}
          end
          if p.classification && !Policy::CLASSIFICATIONS.include?(p.classification)
            errors << "classification #{p.classification} is not recognised"
          end

          method = depreciation_method
          if method == "not_specified"
            return {status: :not_configured, missing: [], errors: errors}
          end
          if method && !Policy::METHODS.include?(method)
            return {status: :unsupported, missing: [], errors: ["method #{method} is not supported"]}
          end

          missing << :capitalized_cost if p.capitalized_cost.nil? && !p.unparseable.include?(:capitalized_cost)
          missing << :in_service_date if p.in_service_date.nil? && !p.unparseable.include?(:in_service_date)
          if method.nil?
            missing << :method
          elsif method != "non_depreciable"
            missing << :residual_value if p.residual_value.nil? && !p.unparseable.include?(:residual_value)
            if LIFE_METHODS.include?(method) && p.useful_life_months.nil? && !p.unparseable.include?(:useful_life_months)
              missing << :useful_life_months
            end
            if method == "declining_balance" && p.declining_rate_percent.nil? &&
                !p.unparseable.include?(:declining_rate_percent)
              missing << :declining_rate_percent
            end
            if method == "units_of_production" && p.total_units.nil? && !p.unparseable.include?(:total_units)
              missing << :total_units
            end
          end
          if p.opening?
            missing << :opening_accumulated_depreciation if p.opening_accumulated_depreciation.nil? &&
              !p.unparseable.include?(:opening_accumulated_depreciation)
            missing << :opening_as_of if p.opening_as_of.nil? && !p.unparseable.include?(:opening_as_of)
          end

          if p.elapsed_months? && method != "non_depreciable" && (!Policy::ELAPSED_METHODS.include?(method) || p.opening?)
            return {status: :unsupported, missing: [], errors: ["convention elapsed_months supports straight_line and double_declining without opening balances"]}
          end

          errors.concat(invalid_reasons(method))
          return {status: :invalid, missing: missing, errors: errors} if errors.any?
          return {status: :incomplete, missing: missing, errors: []} if missing.any?
          {status: (method == "non_depreciable") ? :non_depreciable : :ok, missing: [], errors: []}
        end

        def invalid_reasons(method)
          p = policy
          reasons = []
          cost = p.capitalized_cost
          residual = p.residual_value
          reasons << "capitalized cost is negative" if cost&.negative?
          reasons << "residual value is negative" if residual&.negative?
          if cost && residual && method != "non_depreciable" && residual > cost
            reasons << "residual value exceeds capitalized cost"
          end
          if p.useful_life_months && p.useful_life_months <= 0 && LIFE_METHODS.include?(method)
            reasons << "useful life must be at least 1 month"
          end
          rate = p.declining_rate_percent
          if method == "declining_balance" && rate && (rate <= 0 || rate > 1200)
            reasons << "declining rate must be above 0% and at most 1200% a year"
          end
          reasons << "total units must be above 0" if method == "units_of_production" && p.total_units && p.total_units <= 0
          bup = p.business_use_percent
          reasons << "business use % must be between 0 and 100" if bup && (bup.negative? || bup > 100)
          opening = p.opening_accumulated_depreciation
          if opening
            reasons << "opening accumulated depreciation is negative" if opening.negative?
            limit = (method == "non_depreciable") ? BigDecimal(0) : (cost && residual && cost - residual)
            if limit && opening > limit
              reasons << "opening accumulated depreciation exceeds the depreciable amount"
            end
          end
          if p.opening_as_of && p.in_service_date && month_start(p.opening_as_of) < month_start(p.in_service_date)
            reasons << "opening_as_of is before the in-service month"
          end
          reasons
        end

        # ---- schedule ---------------------------------------------------------------------------------------

        def weights
          @weights ||= begin
            life = policy.useful_life_months.to_i
            if policy.full_month? || policy.elapsed_months?
              Array.new(life, BigDecimal(1))
            else
              half = BigDecimal("0.5")
              [half] + Array.new(life - 1, BigDecimal(1)) + [half]
            end
          end
        end

        def life_bound? = LIFE_METHODS.include?(depreciation_method)

        # Index of the first scheduled period inside the life (0 without opening balances).
        def start_index
          return 0 unless policy.opening?
          months_between(month_start(policy.in_service_date), month_start(policy.opening_as_of)) + 1
        end

        def start_period
          if policy.opening?
            next_month(month_start(policy.opening_as_of))
          else
            month_start(policy.in_service_date)
          end
        end

        def start_accumulated = policy.opening_accumulated_depreciation || BigDecimal(0)

        def start_carrying = policy.capitalized_cost - start_accumulated

        def residual = (depreciation_method == "non_depreciable") ? start_carrying : policy.residual_value

        # Schedule rows from the start period through `limit` (a month start).
        def rows_through(limit)
          return elapsed_rows_through(limit) if elapsed?
          rows = []
          nbv = start_carrying
          accumulated = start_accumulated
          period = start_period
          index = start_index
          switched = false
          sl_monthly = nil
          cumulative_units = prior_units
          method = depreciation_method

          while period <= limit
            break if life_bound? && index >= weights.size
            remaining = nbv - residual
            missing_usage = false
            charge =
              case method
              when "non_depreciable"
                BigDecimal(0)
              when "straight_line"
                sl_monthly ||= remaining_weight(index).zero? ? BigDecimal(0) : remaining / remaining_weight(index)
                last?(index) ? remaining : (sl_monthly * weights[index]).round(2)
              when "double_declining"
                ddb = (nbv * 2 / policy.useful_life_months * weights[index]).round(2)
                sl = (remaining / remaining_weight(index) * weights[index]).round(2)
                switched ||= sl >= ddb
                if last?(index)
                  remaining
                else
                  (switched ? sl : ddb)
                end
              when "declining_balance"
                rate = policy.declining_rate_percent / 100 / 12
                last?(index) ? remaining : (nbv * rate * weights[index]).round(2)
              when "units_of_production"
                units = policy.units_by_period[period_key(period)]
                missing_usage = units.nil?
                units ||= BigDecimal(0)
                cumulative_units += units
                if cumulative_units >= policy.total_units
                  remaining
                else
                  ((policy.capitalized_cost - policy.residual_value) * units / policy.total_units).round(2)
                end
              end
            charge = charge.clamp(BigDecimal(0), [remaining, BigDecimal(0)].max)
            accumulated += charge
            row = {
              period: period_key(period), opening_nbv: nbv, depreciation: charge, accumulated: accumulated,
              closing_nbv: nbv - charge
            }
            row[:missing_usage] = missing_usage if method == "units_of_production"
            rows << row
            nbv -= charge
            index += 1
            period = next_month(period)
            break if method == "units_of_production" && nbv <= residual
          end
          rows
        end

        def remaining_weight(index) = weights[index..].sum(BigDecimal(0))

        def last?(index) = index == weights.size - 1

        # Units recorded between the in-service month and the opening month (inclusive), for the
        # units-of-production write-down trigger after opening balances.
        def prior_units
          return BigDecimal(0) unless depreciation_method == "units_of_production" && policy.opening?
          first = period_key(month_start(policy.in_service_date))
          last = period_key(month_start(policy.opening_as_of))
          policy.units_by_period.sum(BigDecimal(0)) { |key, units| key.between?(first, last) ? units : 0 }
        end

        # ---- summary ------------------------------------------------------------------------------------------

        def figures_on(on)
          return elapsed_figures_on(on) if elapsed?
          month = month_start(on)
          if policy.opening? && month <= month_start(policy.opening_as_of)
            # Only the opening figures themselves are known; earlier months are not reconstructed.
            return unless month == month_start(policy.opening_as_of)
            return snapshot(start_accumulated, BigDecimal(0), BigDecimal(0), month)
          end
          if month < month_start(policy.in_service_date)
            return snapshot(BigDecimal(0), BigDecimal(0), BigDecimal(0), month)
          end
          rows = rows_through(month)
          accumulated = rows.last ? rows.last[:accumulated] : start_accumulated
          current = (rows.last && rows.last[:period] == period_key(month)) ? rows.last[:depreciation] : BigDecimal(0)
          ytd = rows.select { |row| row[:period].start_with?("#{month.year}-") }.sum(BigDecimal(0)) { |r| r[:depreciation] }
          snapshot(accumulated, current, ytd, month)
        end

        def snapshot(accumulated, current, ytd, month)
          {
            accumulated_depreciation: accumulated,
            net_book_value: policy.capitalized_cost - accumulated,
            current_period_depreciation: current,
            year_to_date_depreciation: ytd,
            remaining_life_months: remaining_life(month)
          }
        end

        # Whole months of the useful life left after the month of `on`; nil for methods not bounded by life.
        def remaining_life(month)
          return unless life_bound?
          elapsed = (month < month_start(policy.in_service_date)) ? 0 :
            months_between(month_start(policy.in_service_date), month) + 1
          [policy.useful_life_months - elapsed, 0].max
        end

        def business_portion(figures)
          share = policy.business_use_percent
          return if share.nil?
          {
            informational: true,
            note: "Business share of book depreciation, for information only. It does not change book " \
                  "depreciation and is not a tax calculation.",
            business_use_percent: share,
            current_period: (figures[:current_period_depreciation] * share / 100).round(2),
            year_to_date: (figures[:year_to_date_depreciation] * share / 100).round(2)
          }
        end

        # ---- elapsed_months convention (original Fixed Assets arithmetic) -------------------------------------

        def elapsed? = policy.elapsed_months? && depreciation_method != "non_depreciable"

        # Book value after `months` whole elapsed months (exactly the pre-Engine FixedAssets::Depreciation formula).
        def elapsed_book(months)
          cost = policy.capitalized_cost
          life = policy.useful_life_months
          floor = [policy.residual_value, cost].min
          return cost if months <= 0
          return floor if months >= life
          value = if depreciation_method == "straight_line"
            cost - (cost - floor) * months / life
          else
            rate = [BigDecimal(2) / life, BigDecimal(1)].min
            [cost * (1 - rate)**months, floor].max
          end
          value.round(2)
        end

        # Whole months from the in-service date to `on` (a month counts once its anniversary day has passed; a
        # month-end `on` counts when the in-service day does not exist in that month).
        def elapsed_months(on)
          from = policy.in_service_date
          return 0 if on < from
          months = (on.year - from.year) * 12 + (on.month - from.month)
          months -= 1 if on.day < from.day && !(on == on.end_of_month && from.day > on.day)
          [months, 0].max
        end

        def elapsed_rows_through(limit)
          life = policy.useful_life_months
          rows = []
          (1..life).each do |k|
            date = policy.in_service_date >> k
            break if month_start(date) > limit
            opening = elapsed_book(k - 1)
            closing = elapsed_book(k)
            rows << {period: period_key(date), opening_nbv: opening, depreciation: opening - closing,
                     accumulated: policy.capitalized_cost - closing, closing_nbv: closing, anniversary: date}
          end
          rows
        end

        def elapsed_figures_on(on)
          months = elapsed_months(on)
          nbv = elapsed_book(months)
          month_before = month_start(on) - 1
          year_before = Date.new(on.year, 1, 1) - 1
          {
            accumulated_depreciation: policy.capitalized_cost - nbv,
            net_book_value: nbv,
            current_period_depreciation: elapsed_book(elapsed_months(month_before)) - nbv,
            year_to_date_depreciation: elapsed_book(elapsed_months(year_before)) - nbv,
            remaining_life_months: [policy.useful_life_months - months, 0].max
          }
        end

        # ---- dates --------------------------------------------------------------------------------------------

        def month_start(date) = Date.new(date.year, date.month, 1)

        def next_month(date) = date >> 1

        def months_between(from, to) = (to.year - from.year) * 12 + (to.month - from.month)

        def period_key(date) = format("%04d-%02d", date.year, date.month)
      end
    end
  end
end
