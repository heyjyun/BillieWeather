require "bigdecimal"

module Finance
  module FixedAssets
    # The one way the app reads an asset's BOOK figures (Portfolio, Metrics, Insights, Valuation Engine references,
    # the Reports section, the register and the asset page). Everything is computed by Accounting::Engine from
    # Accounting::Policy.from_asset (the `accounting` jsonb, falling back to the legacy depreciation columns), so the
    # same asset on the same day has the same book value everywhere.
    #
    # Rules:
    # - Figures are for 100% of the asset, in the asset's currency. Callers apply the ownership share.
    # - nil means "not specified / not calculable" (no accounting policy, missing or invalid input). It is never 0.
    #   Land and method "non_depreciable" are calculable: 0 depreciation, book value = capitalized cost.
    # - Engine conventions full_month / mid_month: figures for a day are those at the END of that day's month (a month's
    #   charge counts once the month has started). A depreciation charge for a period covers every calendar month the
    #   period touches.
    # - Convention elapsed_months (assets on the legacy depreciation fields, the original arithmetic): figures for a day
    #   count the whole months elapsed since acquisition, and a period's charge is the book value the day before the
    #   period minus the book value at its end (every anniversary inside the period, its first day included).
    # - A disposed asset stops depreciating in its disposal month: figures for later days are those of the disposal
    #   day, so the carrying amount at disposal is the last book value.
    # - Book value never reads valuations, and valuations never change book value.
    module BookValue
      SCHEDULED = Accounting::Engine::SCHEDULED

      module_function

      def engine(asset) = Accounting::Engine.new(Accounting::Policy.from_asset(asset))

      # The day whose figures apply: never after the disposal date.
      def effective_day(asset, on)
        disposed_on = asset.respond_to?(:disposed_on) ? asset.disposed_on : nil
        (disposed_on && disposed_on < on) ? disposed_on : on
      end

      def calculable?(engine) = SCHEDULED.include?(engine.status)

      # Engine summary at the effective day (status, method, net_book_value, accumulated_depreciation, …).
      def summary(asset, on:, engine: nil)
        (engine || self.engine(asset)).summary(on: effective_day(asset, on))
      end

      def book_value(asset, on:, engine: nil) = summary(asset, on: on, engine: engine)[:net_book_value]

      def accumulated(asset, on:, engine: nil) = summary(asset, on: on, engine: engine)[:accumulated_depreciation]

      # Depreciation charged in the calendar months from the month of `from` through the month of `to` (disposal
      # caps `to`). 0 for non-depreciable assets and for periods before the in-service month. nil when the policy is
      # not specified or incomplete, or when the period reaches into months covered only by opening balances (their
      # monthly charges are not reconstructed).
      def charge(asset, from:, to:, engine: nil)
        engine ||= self.engine(asset)
        return unless calculable?(engine)
        to = effective_day(asset, to)
        return BigDecimal(0) if to < from
        if elapsed?(engine)
          opening = book_value(asset, on: from - 1, engine: engine)
          closing = book_value(asset, on: to, engine: engine)
          return opening && closing && opening - closing
        end
        first = month_start(from)
        last = month_start(to)
        policy = engine.policy
        return BigDecimal(0) if last < month_start(policy.in_service_date)
        return if policy.opening? && first <= month_start(policy.opening_as_of) && last >= month_start(policy.in_service_date)
        first_key = period_key(first)
        last_key = period_key(last)
        engine.schedule(through: to).sum(BigDecimal(0)) do |row|
          row[:period].between?(first_key, last_key) ? row[:depreciation] : 0
        end
      end

      # Depreciation over the next 12 calendar months after the month of `today`.
      def next_twelve_months(asset, today:, engine: nil)
        start = month_start(today) >> 1
        charge(asset, from: start, to: (start >> 12) - 1, engine: engine)
      end

      # Book gain or loss on disposal (Accounting::Disposal) at the person's share. Carrying amount is the book value
      # at the disposal date. Loans are never assumed settled: cash after debt needs the remaining debt explicitly.
      # nil figures when an input is unknown (no policy → carrying amount unknown → gain/loss unknown).
      def disposal(asset, share: 1, remaining_debt: nil, engine: nil)
        return unless asset.respond_to?(:disposed_on) && asset.disposed_on
        factor = share.to_d
        carrying = book_value(asset, on: asset.disposed_on, engine: engine)
        scale = ->(value) { value && (value.to_d * factor).round(2) }
        proceeds = scale.call(asset.disposal_price)
        costs = scale.call(asset.disposal_costs || (asset.disposal_price ? 0 : nil))
        figures = Accounting::Disposal.calculate(carrying_amount: scale.call(carrying), proceeds: proceeds, costs: costs,
          remaining_debt: remaining_debt)
        {disposed_on: asset.disposed_on, method: asset.respond_to?(:disposal_method) ? asset.disposal_method : nil,
         proceeds: proceeds, costs: costs, carrying_amount: scale.call(carrying)}.merge(figures)
      end

      def elapsed?(engine) = engine.policy.elapsed_months? && engine.depreciation_method != "non_depreciable"

      # The day whose book value opens a period starting on `from` (consistent with #charge).
      def opening_day(engine, from) = elapsed?(engine) ? from - 1 : month_start(from) - 1

      # The convention used for an asset's book figures (shown on the asset page and in Reports).
      def convention(engine) = engine.policy.convention

      def month_start(date) = Date.new(date.year, date.month, 1)

      def period_key(date) = format("%04d-%02d", date.year, date.month)
    end
  end
end
