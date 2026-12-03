module Finance
  module FixedAssets
    # Every figure for one asset, in the asset's own currency. Rules (docs/architecture/fixed-assets.md):
    #
    # - Unknown stays unknown: a figure whose inputs are missing is nil, with the reason in `missing`, never 0.
    # - The person's share: value, cost and depreciation are multiplied by the ownership percentage. Loan
    #   balances are the person's own loan accounts and transactions are the person's own money, so neither is.
    # - One home per amount: loan balances are read from the linked loan accounts' ledger balances, actual
    #   income and costs from the linked transactions. Estimates (FixedAssetCashFlow) are used only when there
    #   are no actual figures for the same period, never added to them.
    # - Valuation changes and depreciation are non-cash; they change value and equity, not cash flow.
    # - Income metrics (NOI, cap rate, cash-on-cash, IRR) exist only for income-producing assets.
    class Metrics
      TRAILING_DAYS = 365
      MIN_IRR_DAYS = 365

      attr_reader :asset, :today

      # converter: FixedAssets::Converter (central Fx rates); balances: {bank_account_id => ledger balance or nil}.
      # link_counts: {bank_account_id => number of assets the loan secures}; read from the database when nil.
      def initialize(asset:, today:, converter:, balances:, link_counts: nil)
        @asset, @today, @converter, @balances = asset, today, converter, balances
        @link_counts = link_counts
        @missing = []
      end

      def currency = asset.currency

      def to_h
        @to_h ||= begin
          value = current_value
          cost = cost_basis
          debt = liabilities
          v = values
          result = {
            id: asset.id, currency: currency, status: asset.status, usage: asset.usage, category: asset.category,
            asset_use: asset.asset_use, financing_status: asset.financing_status, financing_known: !asset.financing_unspecified?,
            current_value: value, value_basis: value_basis, value_on: value_on, value_source: v.market_source, value_stale: v.market_stale,
            estimated_market_value: v.estimated_market_value, verified_market_value: v.verified_market_value,
            cost_basis: cost, liabilities: debt, liabilities_complete: !@liabilities_unknown,
            equity: (value && debt) ? value - debt : nil,
            book_equity: v.book_equity, estimated_market_equity: v.estimated_market_equity, verified_market_equity: v.verified_market_equity,
            unrealized_change: (!asset.disposed? && value && cost) ? value - cost : nil,
            unrealized_change_percent: (!asset.disposed? && value && cost&.positive?) ? ((value - cost) / cost) : nil,
            realized_gain: realized_gain,
            book_value: share(book_value),
            accumulated_depreciation: share(BookValue.accumulated(asset, on: today, engine: book_engine)),
            annual_depreciation: share(BookValue.next_twelve_months(asset, today: today, engine: book_engine)),
            book_status: book_engine.status,
            loans: loan_progress,
            total_return: total_return, total_roi: total_roi
          }
          result.merge!(income_metrics) if asset.income_producing?
          result[:missing] = @missing.uniq
          result
        end
      end

      def [](key) = to_h[key]

      # The market value of the person's share (FixedAssets::Values: the newest verified or estimated market
      # valuation); unknown without one. Book value is never used as a market value (owner decision 2026-12-02).
      def current_value
        return if asset.disposed?
        value = values.market_value
        @missing << :valuation if value.nil?
        value
      end

      # "verified" (appraisal / completed sales) or "estimated" (anything else); nil when the market value is unknown.
      def value_basis
        return if asset.disposed?
        values.market_basis
      end

      # The shared value contract (acquisition cost, book value, estimated / verified market value, debt, equities).
      def values
        @values ||= Values.figures(asset, today: today, debt: liabilities, book: book_value, cost: cost_basis)
      end

      # Book value (Accounting Engine via BookValue) for 100% of the asset; nil without an accounting policy.
      def book_value
        return @book_value if defined?(@book_value)
        @book_value = BookValue.book_value(asset, on: today, engine: book_engine)
      end

      def book_engine = @book_engine ||= BookValue.engine(asset)

      def value_on
        return if asset.disposed?
        values.market_on
      end

      # Purchase price + acquisition costs + linked capital improvements, × share.
      def cost_basis
        return @cost_basis if defined?(@cost_basis)
        @cost_basis = if asset.cost_basis.nil?
          @missing << :purchase_price
          nil
        elsif (improvements = actual_sum(%w[capital_improvement], since: nil, sign: -1))
          share(asset.cost_basis) + improvements
        end
      end

      # Sum of this asset's part of what is owed on its linked loan accounts, in the asset's currency.
      # 0 only when the person confirmed "Fully owned" (or linked loans that are repaid). With no loan linked and
      # financing not specified, the debt is unknown: "Add later" is never read as zero debt.
      def liabilities
        return @liabilities if defined?(@liabilities)
        if asset.liability_links.empty?
          @liabilities_unknown = !asset.fully_owned?
          @missing << :financing if @liabilities_unknown
          return @liabilities = (@liabilities_unknown ? nil : 0.to_d)
        end
        owed = asset.liability_links.map { |link| owed_on(link) }
        @liabilities_unknown = owed.any?(&:nil?)
        @missing << :loan_balance if @liabilities_unknown
        @liabilities = @liabilities_unknown ? nil : owed.sum(0.to_d)
      end

      private

      def share(amount) = amount && (amount * asset.share).round(2)

      def owed_on(link)
        full = loan_owed(link)
        return if full.nil?
        portion = link.allocation_share(link_count(link.bank_account_id))
        if portion.nil?
          @missing << :loan_allocation
          return
        end
        (full * portion).round(2)
      end

      # The whole loan's balance in the asset's currency (before allocation).
      def loan_owed(link)
        account = link.bank_account
        balance = @balances[account.id]
        return if balance.nil?
        @converter.convert(-balance.to_d, account.currency, currency)
      end

      def link_count(account_id)
        @link_counts ||= FixedAssetLiability.where(user_id: asset.user_id).group(:bank_account_id).count
        @link_counts.fetch(account_id, 1)
      end

      def loan_progress
        asset.liability_links.map do |link|
          owed = loan_owed(link)
          principal = link.original_principal
          # Repayment progress is about the whole loan. A balance above the original principal (added borrowing,
          # capitalized interest) has no meaningful progress bar, so it is left unknown.
          repaid = (owed && principal&.positive? && owed <= principal) ? ((principal - owed) / principal).clamp(0.to_d, 1.to_d) : nil
          {account_id: link.bank_account_id, name: link.bank_account.display_name, owed: owed, allocated_owed: owed_on(link),
           allocation_percent: link.allocation_percent, shared: link_count(link.bank_account_id) > 1, original_principal: principal, repaid_percent: repaid}
        end
      end

      def realized_gain
        return unless asset.disposed?
        cost = cost_basis
        unless asset.disposal_price
          @missing << :disposal_price
          return
        end
        proceeds = share(asset.disposal_price - asset.disposal_costs.to_d)
        cost && proceeds - cost
      end

      # Linked transactions by role, converted into the asset's currency. nil when one cannot be converted.
      def linked(roles, since:, until_day: today)
        @linked ||= asset.transaction_links.select { |link| link.entry && link.entry.deleted_at.nil? && link.entry.superseded_by_id.nil? }
        @linked.select { |link| roles.include?(link.role) && (since.nil? || link.entry.booked_on >= since) && link.entry.booked_on <= until_day }
      end

      def actual_sum(roles, since:, sign: 1)
        total = 0.to_d
        linked(roles, since: since).each do |link|
          amount = @converter.convert(link.entry.amount.to_d * sign, link.entry.denominated_currency || currency, currency)
          if amount.nil?
            @missing << :exchange_rate
            return nil
          end
          total += amount
        end
        total
      end

      def actual_flows?(since)
        linked(%w[income operating_expense], since: since).any?
      end

      def income_metrics
        since = today - TRAILING_DAYS
        if actual_flows?(since)
          income = actual_sum(%w[income], since: since)
          costs = actual_sum(%w[operating_expense], since: since, sign: -1)
          noi = income && costs && income - costs
          noi_basis = "actual"
          debt_service = actual_sum(%w[debt_service], since: since, sign: -1)
          # Loan payments are often not linked; the person's estimate is used then (never both).
          debt_service = estimated_annual(%w[debt_service]) if debt_service&.zero?
        else
          income = estimated_annual(FixedAssetCashFlow::INCOME_KINDS)
          costs = estimated_annual(FixedAssetCashFlow::OPERATING_KINDS)
          if income.zero? && costs.zero?
            @missing << :income
            noi = noi_basis = nil
          else
            noi = income - costs
            noi_basis = "estimated"
          end
          debt_service = estimated_annual(%w[debt_service])
        end
        if asset.liability_links.any? && debt_service&.zero?
          @missing << :debt_service
          debt_service = nil
        end
        value = current_value
        invested = cash_invested
        {
          annual_income: income, annual_operating_costs: costs, noi: noi, noi_basis: noi_basis,
          annual_debt_service: debt_service,
          cap_rate: (noi && value&.positive?) ? noi / value : nil,
          cash_invested: invested,
          cash_on_cash: (noi && debt_service && invested&.positive?) ? (noi - debt_service) / invested : nil,
          # Loan-to-value: this asset's (allocated) loan balances / current value of the person's share.
          ltv: (liabilities && value&.positive?) ? (liabilities / value) : nil,
          # Debt service coverage: NOI / annual debt service (both annual, same basis); unknown without payments.
          dscr: (noi && debt_service&.positive?) ? (noi / debt_service) : nil,
          irr: irr
        }
      end

      # Repeating estimates in effect today, per year.
      def estimated_annual(kinds)
        asset.cash_flows.select { |flow| kinds.include?(flow.kind) && flow.frequency != "one_time" && flow.active_on?(today) }.sum(0.to_d, &:annual_amount)
      end

      # Own money put in: cost basis minus the original principal of every linked loan. Unknown when a loan's
      # original principal is unknown.
      def cash_invested
        cost = cost_basis
        return unless cost
        principals = asset.liability_links.map(&:original_principal)
        if principals.any?(&:nil?)
          @missing << :original_principal
          return
        end
        cost - principals.sum(0.to_d)
      end

      # Gain (unrealized, or realized once disposed) plus net operating income actually received since
      # acquisition. An income-producing asset needs linked transactions, otherwise its return would leave out
      # the income and be misleading.
      def total_return
        return @total_return if defined?(@total_return)
        gain = asset.disposed? ? realized_gain : (current_value && cost_basis && current_value - cost_basis)
        @total_return = if gain.nil?
          nil
        elsif asset.income_producing?
          if linked(%w[income operating_expense], since: nil).empty?
            @missing << :actual_cash_flows
            nil
          else
            income = actual_sum(%w[income], since: nil)
            costs = actual_sum(%w[operating_expense], since: nil, sign: -1)
            income && costs && gain + income - costs
          end
        else
          gain
        end
      end

      def total_roi
        cost = cost_basis
        (total_return && cost&.positive?) ? total_return / cost : nil
      end

      # Purchase (cost basis) at acquisition, linked operating income and costs and capital improvements when
      # they happened, and the value today (or the sale proceeds). Needs a year of history and actual flows.
      def irr
        return unless asset.acquired_on && asset.cost_basis
        finish = asset.disposed? ? asset.disposed_on : today
        terminal = asset.disposed? ? (asset.disposal_price && share(asset.disposal_price - asset.disposal_costs.to_d)) : current_value
        return if terminal.nil?
        if (finish - asset.acquired_on) < MIN_IRR_DAYS
          @missing << :holding_period
          return
        end
        return if linked(%w[income operating_expense], since: nil).empty?
        flows = [[asset.acquired_on, -share(asset.cost_basis)]]
        linked(%w[income operating_expense capital_improvement], since: nil, until_day: finish).each do |link|
          amount = @converter.convert(link.entry.amount.to_d, link.entry.denominated_currency || currency, currency)
          return nil if amount.nil?
          flows << [link.entry.booked_on, amount]
        end
        flows << [finish, terminal]
        rate = Irr.xirr(flows)
        rate&.to_d
      end
    end
  end
end
