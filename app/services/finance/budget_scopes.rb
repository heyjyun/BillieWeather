module Finance
  # Compound budget scopes (Budget spec §8). Ruby twin of packages/finance-core/src/budget/scopes.ts (see it for
  # the matching semantics), with two entry points:
  # - .match(rows, scope, subtree:, window:) over plain hashes, replayed against the shared fixture
  #   packages/finance-core/fixtures/budget-scopes.json so Ruby and TypeScript agree line for line;
  # - #relation / #spending over the user's finance_transactions (SQL), converted to the planning currency
  #   with the shared Fx::LedgerValues (never a 1:1 substitute; unconvertible rows are reported as missing).
  #
  # Scope document (jsonb, snake_case or camelCase):
  #   {match: "all"|"any", include: {categories: [...], include_descendants: true, accounts: [...], tags: [...],
  #    projects: [...], merchants: [...], activity: ["personal"|"business"]}, exclude: {...},
  #    include_transactions: [...], exclude_transactions: [...]}
  class BudgetScopes
    DIMENSIONS = %w[categories accounts tags projects merchants activity].freeze
    SPENDING_KINDS = %w[expense refund].freeze
    KEY_ALIASES = {"includeDescendants" => "include_descendants", "includeTransactions" => "include_transactions",
                   "excludeTransactions" => "exclude_transactions"}.freeze

    def self.normalize(scope)
      scope = (scope || {}).to_h.deep_stringify_keys.transform_keys { |key| KEY_ALIASES.fetch(key, key) }
      %w[include exclude].each do |side|
        scope[side] = (scope[side] || {}).to_h.transform_keys { |key| KEY_ALIASES.fetch(key, key) }
      end
      scope["match"] ||= "all"
      scope
    end

    # The legacy single scope of finance_budgets (category with children, one project, or everything).
    def self.from_legacy(category: nil, project_id: nil)
      return {"match" => "all", "include" => {"projects" => [project_id]}, "exclude" => {}} if project_id
      return {"match" => "all", "include" => {"categories" => [category], "include_descendants" => true}, "exclude" => {}} if category.present?
      {"match" => "all", "include" => {}, "exclude" => {}}
    end

    # Same codes as scopeProblems in scopes.ts.
    def self.problems(scope)
      scope = normalize(scope)
      found = []
      found << "match_invalid" unless %w[all any].include?(scope["match"])
      %w[include exclude].each do |side|
        DIMENSIONS.each do |dimension|
          values = scope[side][dimension]
          next if values.nil?
          valid = values.is_a?(Array) && values.all? { |v| (v.is_a?(String) || v.is_a?(Integer)) && v.to_s.strip.present? }
          valid &&= values.all? { |v| %w[personal business].include?(v) } if dimension == "activity"
          found << "filter_value_invalid" unless valid
        end
      end
      included = Array(scope["include_transactions"]).map(&:to_s)
      found << "transaction_both_included_and_excluded" if Array(scope["exclude_transactions"]).any? { |id| included.include?(id.to_s) }
      found.uniq
    end

    def self.whole?(scope)
      scope = normalize(scope)
      active(scope["include"]).empty? && active(scope["exclude"]).empty? &&
        Array(scope["include_transactions"]).empty? && Array(scope["exclude_transactions"]).empty?
    end

    def self.active(filter) = DIMENSIONS.select { |dimension| Array(filter[dimension]).any? }

    # --- Plain rows (fixture parity) ---------------------------------------------------------------------

    # rows: hashes with id, kind, amountMinor, category, date, accountId, projectId, merchantId, tagIds,
    # activity, excluded, deleted, splits. subtree: ->(category) { names } (nil = exact, case-insensitive).
    # Returns [{transaction_id:, line:, category:, spending_minor:, date:}], each (transaction, line) once.
    def self.match(rows, scope, subtree: nil, window: nil)
      scope = normalize(scope)
      forced = Array(scope["include_transactions"]).map(&:to_s).to_set
      blocked = Array(scope["exclude_transactions"]).map(&:to_s).to_set
      seen = Set.new
      rows.each_with_object([]) do |row, out|
        row = row.to_h.stringify_keys
        id = row["id"].to_s
        next unless SPENDING_KINDS.include?(row["kind"]) && !row["excluded"] && !row["deleted"] && !blocked.include?(id)
        date = row["date"].to_s
        next if window && (date < window[:from].to_s || (window[:to] && date > window[:to].to_s))
        lines = Array(row["splits"]).presence || [{"category" => row["category"], "amountMinor" => row["amountMinor"]}]
        lines.each_with_index do |line, index|
          next unless seen.add?("#{id}##{index}")
          next unless forced.include?(id) || row_line_matches?(scope, row, line["category"].to_s, subtree)
          out << {transaction_id: id, line: index, category: line["category"], spending_minor: -line["amountMinor"].to_i, date: date}
        end
      end
    end

    def self.summarize(lines)
      gross = lines.sum { |line| [line[:spending_minor], 0].max }
      refunds = lines.sum { |line| [-line[:spending_minor], 0].max }
      {spent_minor: gross - refunds, gross_spending_minor: gross, refunds_minor: refunds, line_count: lines.size,
       transaction_ids: lines.map { |line| line[:transaction_id] }.uniq}
    end

    # The union over several budgets: each (transaction, line) once.
    def self.consolidated(rows, scopes, subtree: nil, window: nil)
      union = {}
      scopes.each { |scope| match(rows, scope, subtree: subtree, window: window).each { |line| union["#{line[:transaction_id]}##{line[:line]}"] = line } }
      summarize(union.values)
    end

    def self.row_line_matches?(scope, row, category, subtree)
      dims = active(scope["include"])
      tests = dims.map { |dimension| row_dimension?(dimension, scope["include"], row, category, subtree) }
      included = dims.empty? || ((scope["match"] == "any") ? tests.any? : tests.all?)
      included && active(scope["exclude"]).none? { |dimension| row_dimension?(dimension, scope["exclude"], row, category, subtree) }
    end

    def self.row_dimension?(dimension, filter, row, category, subtree)
      ids = Array(filter[dimension]).map(&:to_s)
      case dimension
      when "categories"
        names = category_names(filter, subtree).map(&:downcase)
        names.include?(category.downcase)
      when "accounts" then ids.include?(row["accountId"].to_s)
      when "projects" then ids.include?(row["projectId"].to_s)
      when "merchants" then ids.include?(row["merchantId"].to_s)
      when "tags" then Array(row["tagIds"]).any? { |tag| ids.include?(tag.to_s) }
      when "activity" then ids.include?(row["activity"] || "personal")
      end
    end

    def self.category_names(filter, subtree)
      selected = Array(filter["categories"]).map(&:to_s)
      return selected if filter["include_descendants"] == false || subtree.nil?
      selected.flat_map { |category| subtree.call(category) }.uniq
    end

    private_class_method :row_line_matches?, :row_dimension?

    # --- The user's ledger (SQL) -------------------------------------------------------------------------

    def initialize(user, tree: Finance::CategoryTree.new(user))
      @user, @tree = user, tree
    end

    # Eligible spending rows in scope (and in `window` when given). Each transaction appears once.
    def relation(scope, window: nil)
      scope = self.class.normalize(scope)
      base = eligible(window)
      matched = base
      dims = self.class.active(scope["include"])
      if dims.any?
        parts = dims.map { |dimension| dimension_relation(base, dimension, scope["include"]) }
        matched = if scope["match"] == "any"
          parts.drop(1).reduce(base.where(id: parts.first.select(:id))) { |rel, part| rel.or(base.where(id: part.select(:id))) }
        else
          parts.reduce(base) { |rel, part| rel.where(id: part.select(:id)) }
        end
      end
      self.class.active(scope["exclude"]).each do |dimension|
        matched = matched.where.not(id: dimension_relation(base, dimension, scope["exclude"]).select(:id))
      end
      forced = Array(scope["include_transactions"]).map(&:to_i)
      matched = matched.or(base.where(id: forced)) if forced.any?
      blocked = Array(scope["exclude_transactions"]).map(&:to_i)
      matched = matched.where.not(id: blocked) if blocked.any?
      matched
    end

    # Net spending (refunds netted) in `currency`, plus the rows that could not be converted.
    def spending(scope, currency:, window: nil)
      values = Fx::LedgerValues.new(currency: currency)
      rows = relation(scope, window: window)
      spent = -values.sum(rows)
      {spent: spent, missing_ids: values.missing_ids.to_a, count: rows.count}
    end

    # Consolidated net spending over several budgets (each transaction once).
    def consolidated_spending(scopes, currency:, window: nil)
      union = scopes.map { |scope| relation(scope, window: window) }.reduce { |rel, part| rel.or(part) }
      return {spent: 0.to_d, missing_ids: [], count: 0} unless union
      values = Fx::LedgerValues.new(currency: currency)
      {spent: -values.sum(eligible(window).where(id: union.select(:id))), missing_ids: values.missing_ids.to_a, count: union.count}
    end

    # Transactions matching the scope, for the pre-activation preview (§8 "preview of the transactions").
    def preview(scope, window: nil, limit: 50)
      relation(scope, window: window).order(booked_on: :desc, id: :desc).limit(limit)
    end

    private

    def eligible(window)
      rows = Transaction.included.expense_kind.where(user_id: @user.id)
      rows = rows.where(booked_on: window[:from]..window[:to]) if window
      rows
    end

    def dimension_relation(base, dimension, filter)
      values = Array(filter[dimension])
      case dimension
      when "categories"
        names = self.class.category_names(filter, ->(category) { @tree.with_children(category) })
        base.where("LOWER(finance_transactions.category) IN (?)", names.map(&:downcase))
      when "accounts" then base.where(bank_account_id: values.map(&:to_i))
      when "projects" then base.where(project_id: values.map(&:to_i))
      when "merchants" then base.where(merchant_id: values.map(&:to_i))
      when "tags"
        base.where(id: Finance::TransactionTag.where(user_id: @user.id, tag_id: values.map(&:to_i)).select(:transaction_id))
      when "activity"
        # Activity comes from the book: a user whose default book is a business book records business activity.
        values.include?(activity) ? base : base.none
      end
    end

    def activity
      @activity ||= (Finance::Book.find_by(user_id: @user.id, default_book: true)&.book_type == "business") ? "business" : "personal"
    end
  end
end
