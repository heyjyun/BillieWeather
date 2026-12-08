require "bigdecimal"

module Finance
  # Where the money goes: the numbers behind the spending charts on the dashboard and the
  # Categories page. Only counted spending is used: kind expense or refund (refunds net
  # within their category), not excluded, not in the trash.
  # The apps compute the same thing in packages/finance-core/src/spending.ts.
  #
  # Colors follow the category, never its rank in the current view: the SLOTS biggest
  # all-time spending categories (Uncategorized aside) each own one chart color, the same on
  # every page and in every date range. Everything else is drawn as "Other".
  #
  # Categories roll up to their root (docs/architecture/category-hierarchy.md): a subcategory's
  # spending counts in its top-level category, and `trend` / `top_merchants` on any category cover
  # its whole subtree.
  class SpendingBreakdown
    SLOTS = 7
    OTHER = "__other"
    UNCATEGORIZED = Category::UNCATEGORIZED
    MERCHANT_LIMIT = 5

    def initialize(user:)
      @user = user
      @values = Fx::LedgerValues.new(currency: Fx::Preferences.new(user).read[:base_currency])
      @flows = Flows.new(values: @values, evidence: false)
    end

    # Category names that own a color, in slot order.
    def palette
      @palette ||= totals_by_category(spending_scope)
        .reject { |name, _amount| name == UNCATEGORIZED }
        .sort_by { |name, amount| [-amount, name] }
        .first(SLOTS).map(&:first)
    end

    # 0..SLOTS-1 for a category with its own color, otherwise "other" or "uncategorized".
    def tone(name)
      return "uncategorized" if name == UNCATEGORIZED
      palette.index(name) || "other"
    end

    # The split of spending in a date range: colored categories biggest first, then Other
    # (with the categories it holds), then Uncategorized.
    def mix(start_date: nil, end_date: nil, account_id: nil)
      totals = totals_by_category(spending_scope(from: start_date, to: end_date, account_id: account_id))
      total = totals.values.sum(BigDecimal(0))
      named = totals.slice(*palette)
        .sort_by { |name, amount| [-amount, name] }
        .map { |name, amount| part(name, tone(name), amount, total) }
      rest = totals.reject { |name, _amount| palette.include?(name) || name == UNCATEGORIZED }
      if rest.any?
        members = rest.sort_by { |name, amount| [-amount, name] }.map(&:first)
        named << part(OTHER, "other", rest.values.sum(BigDecimal(0)), total).merge(members: members)
      end
      named << part(UNCATEGORIZED, "uncategorized", totals[UNCATEGORIZED], total) if totals[UNCATEGORIZED]
      {total: total, parts: named}.tap { |result| result[:missing_valuations] = @values.missing_ids.size if @values.missing_ids.any? }
    end

    # Spending per calendar month for the latest `months` months that have counted
    # transactions, split by category. Segments keep one stacking order in every month
    # (slot order, then Other, then Uncategorized) so a color sits in the same place.
    def monthly(months: 6)
      window = month_window(months)
      return [] if window.empty?
      sums = Hash.new { |hash, key| hash[key] = Hash.new(BigDecimal(0)) }
      @flows.grouped(spending_scope(from: window.first, to: window.last.end_of_month), :month, :category).each do |(month, stored), amount|
        category = tree.root_of(stored)
        key = if palette.include?(category)
          category
        else
          ((category == UNCATEGORIZED) ? UNCATEGORIZED : OTHER)
        end
        sums[month][key] -= amount
      end
      order = palette + [OTHER, UNCATEGORIZED]
      window.map do |month|
        segments = order.filter_map do |key|
          amount = sums[month][key]
          {key: key, tone: (key == OTHER) ? "other" : tone(key), amount: amount} if amount.positive?
        end
        {month: month, total: segments.sum(BigDecimal(0)) { |segment| segment[:amount] }, segments: segments}
      end
    end

    # One category over time: spending in each of the latest `months` months, the average
    # month (counted from the first month in the window this category was used), and the
    # latest month.
    def trend(name, months: 12)
      window = month_window(months)
      return {months: [], average: nil, latest: nil} if window.empty?
      sums = Hash.new(BigDecimal(0))
      scope = spending_scope(from: window.first, to: window.last.end_of_month, categories: tree.subtree(name))
      @flows.grouped(scope, :month).each do |month, amount|
        sums[month] -= amount
      end
      rows = window.map { |month| {month: month, amount: sums[month]} }
      active = rows.drop_while { |row| row[:amount].zero? }
      average = active.any? ? (active.sum(BigDecimal(0)) { |row| row[:amount] } / active.size).round(2) : nil
      {months: rows, average: average, latest: rows.last}
    end

    # Where a category's money went, biggest merchants first.
    def top_merchants(name, limit: MERCHANT_LIMIT)
      totals = Hash.new { |hash, key| hash[key] = {amount: BigDecimal(0), count: 0} }
      @values.grouped(spending.where(category: tree.subtree(name)), :description, :id).each do |(description, _id), amount|
        key = Categorizer.merchant_key(description) || description.to_s.strip.downcase
        totals[key][:amount] -= amount
        totals[key][:count] += 1
      end
      totals.sort_by { |key, row| [-row[:amount], key] }.first(limit)
        .map { |key, row| {name: self.class.merchant_name(key), amount: row[:amount], count: row[:count]} }
    end

    # "starbucks store" -> "Starbucks Store"; the same in finance-core's merchantName.
    def self.merchant_name(key)
      key.split(" ").map { |word| word[0].upcase + word[1..] }.join(" ")
    end

    private

    def spending
      Transaction.where(user_id: @user.id).included.expense_kind
    end

    # Counted spending as a Finance::Flows scope: the same entries as #spending within the given bounds.
    def spending_scope(from: nil, to: nil, account_id: nil, categories: nil)
      Flows::Scope.new(user_id: @user.id, from: from, to: to, account_id: account_id, kinds: Domain::EXPENSE_KINDS, categories: categories)
    end

    def tree
      @tree ||= CategoryTree.new(@user)
    end

    # Spending per top-level category (subcategories counted in their root).
    def totals_by_category(scope)
      @flows.grouped(scope, :category).each_with_object(Hash.new(BigDecimal(0))) { |(name, amount), totals| totals[tree.root_of(name)] -= amount }
        .select { |_name, amount| amount.positive? }
    end

    def part(key, tone, amount, total)
      {key: key, name: (key == OTHER) ? nil : key, tone: tone, amount: amount, share: total.positive? ? (amount / total).to_f : nil}
    end

    # Consecutive months ending with the latest month that has counted transactions.
    def month_window(months)
      latest = Transaction.where(user_id: @user.id).included.maximum(:booked_on)
      return [] unless latest
      last = latest.beginning_of_month
      (0...months).map { |offset| last << (months - 1 - offset) }
    end
  end
end
