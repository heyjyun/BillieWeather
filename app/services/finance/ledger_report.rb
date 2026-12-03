module Finance
  # Reports by kind (finance-domain-spec §2): income = Σ kind income; spending = −Σ kind expense/refund,
  # so refunds net within their category. Grouped by category, account, merchant, project or tag,
  # plus a monthly trend and net worth. Trashed and excluded rows never count.
  # By category, totals roll up the tree (docs/architecture/category-hierarchy.md): top-level
  # categories by default, or one category's children when drilling into it. A node's total is its
  # own entries plus its descendants'; its own entries show as "X (direct)" when it has children.
  class LedgerReport
    DIMENSIONS = %w[category account merchant project tag].freeze

    attr_reader :start_date, :end_date, :currency, :valuation

    def initialize(user:, start_date: nil, end_date: nil)
      @user = user
      @currency = Fx::Preferences.new(user).read[:base_currency]
      @valuation = Fx::LedgerValues.new(currency: currency)
      @start_date = start_date
      @end_date = end_date
    end

    def counted
      scope = Transaction.included.where(user_id: @user.id)
      scope = scope.where("booked_on >= ?", @start_date) if @start_date
      scope = scope.where("booked_on <= ?", @end_date) if @end_date
      scope
    end

    def income_total = valuation.sum(counted.income_kind)
    def expense_total = -valuation.sum(counted.expense_kind)

    def expense_by_category = sorted(valuation.grouped(counted.expense_kind, :category).transform_values(&:-@))
    def income_by_category = sorted(valuation.grouped(counted.income_kind, :category))

    # {label => {income:, expense:}} for one dimension. Rows without a value are grouped under nil.
    # Category rows also carry `direct:` (the node's own entries) and `drill:` (it has children).
    def by(dimension, node: nil)
      raise ArgumentError, "unknown dimension" unless DIMENSIONS.include?(dimension)
      return by_category(node) if dimension == "category"
      key, names = case dimension
      when "account" then [:bank_account_id, BankAccount.where(user_id: @user.id).to_h { |a| [a.id, a.display_name] }]
      when "merchant" then [:merchant_id, Merchant.where(user_id: @user.id).pluck(:id, :name).to_h]
      when "project" then [:project_id, Project.where(user_id: @user.id).pluck(:id, :name).to_h]
      when "tag" then ["finance_transaction_tags.tag_id", Tag.where(user_id: @user.id).pluck(:id, :name).to_h]
      end
      scope = (dimension == "tag") ? counted.joins(:transaction_tags) : counted
      rows = Hash.new { |hash, label| hash[label] = {income: BigDecimal(0), expense: BigDecimal(0)} }
      valuation.grouped(scope, key, :kind).each do |(id, kind), amount|
        label = id && names[id]
        (Domain.counts_as(kind) == "income") ? (rows[label][:income] += amount) : (rows[label][:expense] -= amount)
      end
      rows.sort_by { |label, row| [-row[:expense], -row[:income], label.to_s] }.to_h
    end

    def monthly
      valuation.grouped(counted, :booked_on, :kind).sort.map { |(date, kind), amount| [date, amount, kind] }.group_by { |date, _, _| date.beginning_of_month }.map do |month, values|
        income = values.sum(BigDecimal(0)) { |_, amount, kind| (Domain.counts_as(kind) == "income") ? amount : 0 }
        expense = -values.sum(BigDecimal(0)) { |_, amount, kind| (Domain.counts_as(kind) == "expense") ? amount : 0 }
        {month: month, income: income, expense: expense, net: income - expense}
      end
    end

    # Crypto holdings are added only when the point is today: the Market Data Engine caches live
    # prices, not a historical time series, so a past-dated report correctly excludes them rather than
    # applying today's price to an earlier date (which would misstate history, not just omit it).
    def net_worth
      @net_worth ||= with_crypto_addition(Fx::Portfolio.new(user: @user, on: net_worth_on).value(to: currency))
    end

    def tree
      @tree ||= CategoryTree.new(@user)
    end

    private

    def net_worth_on = [@end_date || @user.finance_today, @user.finance_today].min

    def with_crypto_addition(result)
      return result unless net_worth_on == @user.finance_today
      crypto = MarketData::Portfolio.for(@user, currency: currency)
      return result unless crypto.held?
      addition = crypto.net_worth_addition
      return result unless addition[:currency] == currency
      totals = result[:totals]
      # Only adds on top of an already-complete ledger total (never synthesizes a crypto-only figure
      # when the base ledger total itself is unknown — same rule net_worth_query.rb's BAIE handler
      # uses: an incomplete base total stays unknown, addition or not, rather than looking complete).
      return result unless totals && totals[:net_worth]
      merged_totals = totals.merge(net_worth: (BigDecimal(totals[:net_worth].to_s) + addition[:amount]).to_s("F"),
        assets: totals[:assets] && (BigDecimal(totals[:assets].to_s) + addition[:amount]).to_s("F"))
      result.merge(totals: merged_totals, missing: result[:missing].to_i + addition[:unknown])
    end

    def by_category(node = nil)
      focus = node && tree.node(node)
      rows = Hash.new { |hash, label| hash[label] = {income: BigDecimal(0), expense: BigDecimal(0), direct: false, drill: false} }
      valuation.grouped(counted, :category, :kind).each do |(category, kind), amount|
        label, direct = if focus
          path = tree.path_names(category)
          index = path.index(focus.name)
          next unless index
          (index == path.length - 1) ? [focus.name, focus.children.any?] : [path[index + 1], false]
        else
          [tree.root_of(category), false]
        end
        row = rows[label]
        row[:direct] = direct
        row[:drill] = !direct && tree.node(label)&.children&.any? || false
        (Domain.counts_as(kind) == "income") ? (row[:income] += amount) : (row[:expense] -= amount)
      end
      rows.sort_by { |label, row| [row[:direct] ? 1 : 0, -row[:expense], -row[:income], label.to_s] }.to_h
    end

    def sorted(hash)
      hash.select { |_name, amount| amount.nonzero? }.sort_by { |name, amount| [-amount, name.to_s] }.to_h
    end
  end
end
