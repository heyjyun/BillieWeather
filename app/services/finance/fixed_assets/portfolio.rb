module Finance
  module FixedAssets
    # All of a person's assets, with each asset's Metrics and totals in the reporting currency
    # (Fx::Preferences base currency, the one the Financial Overview uses).
    #
    # Totals add only what is known and say how many assets were left out (`unknown`), so a total is never
    # silently low. Archived and disposed assets are not in the current totals.
    #
    # Net worth (`net_worth_addition`): only the gross value of held assets marked "include in net worth" is
    # added to the accounts' net worth. Their loans are already loan accounts in that net worth, so adding
    # equity instead would count the loans twice.
    class Portfolio
      TOTAL_KEYS = %i[current_value cost_basis liabilities equity unrealized_change noi total_return].freeze

      attr_reader :user, :today, :currency, :converter

      def self.for(user, today: user.finance_today)
        new(user: user, today: today)
      end

      def initialize(user:, today:, currency: nil, converter: nil)
        @user, @today = user, today
        @currency = currency || Fx::Preferences.new(user).read[:base_currency]
        @converter = converter || Converter.new(on: today)
      end

      def assets
        @assets ||= FixedAsset.where(user_id: user.id).ordered
          .includes(:valuations, :cash_flows, :custom_category, liability_links: :bank_account, transaction_links: {entry: [:statement, :bank_account]}).to_a
      end

      def any? = assets.any?

      def held = assets.reject { |asset| asset.archived? || asset.disposed? }

      def metrics_for(asset)
        @metrics ||= {}
        @metrics[asset.id] ||= Metrics.new(asset: asset, today: today, converter: converter, balances: balances, link_counts: link_counts)
      end

      def link_counts
        @link_counts ||= assets.flat_map(&:liability_links).group_by(&:bank_account_id).transform_values(&:size)
      end

      # Outstanding debt of held assets with each loan account counted once (a loan shared by two assets is not
      # added twice), in the reporting currency. {amount:, unknown:, loans:, unspecified:} — `unspecified` is
      # how many held assets have no financing information ("Add later"), whose debt is unknown, not zero.
      def outstanding_debt
        @outstanding_debt ||= begin
          accounts = held.flat_map { |asset| asset.liability_links.map(&:bank_account) }.uniq(&:id)
          amount = 0.to_d
          unknown = 0
          accounts.each do |account|
            balance = balances[account.id]
            converted = balance && converter.convert(-balance.to_d, account.currency, currency)
            converted ? amount += converted : unknown += 1
          end
          {amount: amount.round(2), unknown: unknown, loans: accounts.size, unspecified: held.count(&:financing_unspecified?)}
        end
      end

      # The three default summary figures. Net equity is given only when value and debt are both complete, so a
      # missing valuation or loan never makes equity look larger; otherwise it is nil with the coverage stated.
      def summary
        value = totals[:current_value]
        debt = outstanding_debt
        complete = value[:unknown].zero? && debt[:unknown].zero? && debt[:unspecified].zero?
        {total_value: value[:amount], value_unknown: value[:unknown], outstanding_debt: debt[:amount], debt_unknown: debt[:unknown] + debt[:unspecified],
         net_equity: complete ? (value[:amount] - debt[:amount]).round(2) : nil, complete: complete, held: held.size, currency: currency}
      end

      def balances
        @balances ||= BankAccount.balances_for(user)
      end

      # Sums in the reporting currency over held assets: {key => {amount:, unknown:}}.
      def totals
        @totals ||= TOTAL_KEYS.index_with do |key|
          amount = 0.to_d
          unknown = 0
          held.each do |asset|
            value = metrics_for(asset)[key]
            next if value.nil? && key == :noi && !asset.income_producing?
            converted = value && converter.convert(value, asset.currency, currency)
            if converted.nil?
              unknown += 1
            else
              amount += converted
            end
          end
          {amount: amount.round(2), unknown: unknown}
        end
      end

      # Total return as a share of the cost basis, over held assets where both are known.
      def total_roi
        pairs = held.filter_map do |asset|
          m = metrics_for(asset)
          ret, cost = m[:total_return], m[:cost_basis]
          next unless ret && cost&.positive?
          converted = [converter.convert(ret, asset.currency, currency), converter.convert(cost, asset.currency, currency)]
          converted if converted.none?(&:nil?)
        end
        cost = pairs.sum(0.to_d) { |_, c| c }
        cost.positive? ? pairs.sum(0.to_d) { |r, _| r } / cost : nil
      end

      # Current value by category, known values only: [{category:, label:, amount:, share:}].
      def allocation
        rows = held.group_by(&:category).filter_map do |category, list|
          amount = list.sum(0.to_d) { |asset| (v = metrics_for(asset)[:current_value]) && converter.convert(v, asset.currency, currency) || 0 }
          {category: category, amount: amount.round(2)} if amount.positive?
        end
        total = rows.sum(0.to_d) { |row| row[:amount] }
        rows.map { |row| row.merge(share: total.positive? ? row[:amount] / total : 0) }.sort_by { |row| -row[:amount] }
      end

      # Added to the accounts' net worth: {amount:, unknown:} in the reporting currency.
      def net_worth_addition
        unknown = 0
        amount = held.select(&:include_in_net_worth).sum(0.to_d) do |asset|
          value = metrics_for(asset)[:current_value]
          converted = value && converter.convert(value, asset.currency, currency)
          unknown += 1 if converted.nil?
          converted || 0
        end
        {amount: amount.round(2), unknown: unknown, currency: currency}
      end

      # Ids of loan accounts linked to an asset (shown as "secured by" in Accounts & Assets).
      def linked_loan_accounts
        assets.flat_map { |asset| asset.liability_links.map { |link| [link.bank_account_id, asset] } }.to_h
      end

      # Non-cash changes in a period, for Reports: depreciation charged and valuation change of held assets,
      # in the reporting currency. Kept apart from income and expenses.
      def non_cash_changes(from:, to:)
        depreciation = 0.to_d
        revaluation = 0.to_d
        unknown = 0
        assets.reject(&:archived?).each do |asset|
          next if asset.acquired_on && asset.acquired_on > to
          next if asset.disposed? && asset.disposed_on < from
          charge = Depreciation.charge(asset, from: [from, asset.acquired_on || from].max, to: to)
          depreciation += converter.convert(charge * asset.share, asset.currency, currency) || 0 if charge
          start, finish = asset.latest_valuation(on: from - 1), asset.latest_valuation(on: to)
          if start && finish && finish.id != start.id
            change = converter.convert((finish.amount - start.amount) * asset.share, asset.currency, currency)
            change ? revaluation += change : unknown += 1
          end
        end
        {depreciation: depreciation.round(2), revaluation: revaluation.round(2), unknown: unknown, currency: currency}
      end

      # Expected asset income and costs that are not yet Recurring & Bills rules (so the forecast does not
      # contain them): [{asset:, flow:, annual_amount:}].
      def unscheduled_cash_flows
        held.flat_map do |asset|
          asset.cash_flows.select { |flow| flow.recurring_rule_id.nil? && flow.frequency != "one_time" && flow.active_on?(today) }
            .map { |flow| {asset: asset, flow: flow} }
        end
      end

      # Maintenance and recurring-cost reminders due within `days` (overdue ones included).
      def reminders(days: 30)
        held.flat_map do |asset|
          asset.cash_flows.select { |flow| flow.next_due_on && flow.next_due_on <= today + days }.map { |flow| {asset: asset, flow: flow, overdue: flow.next_due_on < today} }
        end.sort_by { |row| row[:flow].next_due_on }
      end
    end
  end
end
