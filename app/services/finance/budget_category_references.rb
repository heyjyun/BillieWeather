module Finance
  # Keeps budgets pointing at the same spending when a category is renamed, merged or removed
  # (NIGHTLY_REVIEW F4, docs/architecture/budget-engine.md §9). Ruby twin of
  # packages/finance-core/src/budget/categoryRewrite.ts; both replay
  # packages/finance-core/fixtures/budget-category-rewrite.json.
  #
  # Budgets refer to categories by name, the identity transactions, rules and receipts use. One rule covers
  # every case: a reference follows the entries it counted.
  #   rename A → B            every reference to A becomes B
  #   merge A into B          every reference to A becomes B
  #   remove A (entries → T)  every reference to A becomes T (T may be "Uncategorized")
  # A scope's EXCLUDE list follows a different rule: after a merge or a remove the entries of A cannot be told from
  # the destination's, so A is dropped from the exclude list (excluding the whole destination would empty a
  # budget that includes it). A rename replaces the name there too.
  # A budget with an included category that moves into Uncategorized or a category it excludes is archived
  # under its original scope. Its allocation links are removed when the destination is Uncategorized.
  # The budget, its lines and its history remain available.
  # - a plan line whose new category another line of the same budget already counts is unlinked (category nil,
  #   label and amount kept), so one budget never counts a category twice;
  # - a single-category budget whose destination already has a budget for the same period cannot share its slot
  #   (unique index index_finance_budgets_on_scope): it is archived under its old name with all its history, and
  #   a revision says why.
  #
  # Callers (Finance::Category.rewrite_name! and #remove!) run inside their own transaction, so the category
  # row, the entries and every budget reference change together or not at all.
  class BudgetCategoryReferences
    # Columns of finance_budget* tables whose category names are rewritten here.
    REWRITTEN = %w[
      finance_budgets.category finance_budgets.scope_rules finance_budgets.method_inputs
      finance_budget_allocations.category finance_budget_templates.recommended_scope finance_budget_periods.basis
    ].freeze
    # Records of what was true when they were written: never rewritten (a closed period's lines keep the names
    # of the day it closed; a revision keeps the plan as it was).
    HISTORICAL = %w[
      finance_budget_periods.lines finance_budget_periods.overrides finance_budget_revisions.snapshot
      finance_budget_notifications.payload finance_budget_period_restatements.trigger
    ].freeze
    # JSON or "category" columns that hold no ledger category name.
    UNRELATED = %w[
      finance_budgets.period_config finance_budgets.rollover_policy finance_budgets.notification_preferences
      finance_budgets.automation finance_budget_templates.category finance_budget_templates.keywords
    ].freeze

    OPERATIONS = %w[category_renamed category_merged category_removed].freeze

    # --- Pure rewrites (fixture parity) ------------------------------------------------------------------

    # Lowercase comparison, the rule of scope matching, of the SQL here and of the TypeScript twin (not Unicode
    # case folding: "ß" and "SS" are different names everywhere).
    def self.same?(a, b) = a.is_a?(String) && b.is_a?(String) && a.downcase == b.downcase

    def self.rewrite_list(categories, from, to)
      return categories unless categories.is_a?(Array) && categories.any? { |name| same?(name, from) }
      categories.each_with_object([]) do |name, out|
        value = same?(name, from) ? to : name
        out << value unless value.is_a?(String) && out.any? { |kept| same?(kept, value) }
      end
    end

    # Whether a scope document names `name` in its include or exclude category list.
    def self.names?(scope, name)
      return false unless scope.is_a?(Hash)
      %w[include exclude].any? do |key|
        part = scope[key]
        part.is_a?(Hash) && part.any? { |dimension, values| dimension.to_s == "categories" && values.is_a?(Array) && values.any? { |value| same?(value, name) } }
      end
    end

    # The source spending can't be recovered when those entries move into an explicitly excluded
    # category or the shared Uncategorized bucket. Keep the affected budget's original scope with its history.
    def self.archive_scope?(scope, from, to, rename:)
      return false if rename || !scope.is_a?(Hash)
      included = scope["include"]
      return false unless included.is_a?(Hash) && Array(included["categories"]).any? { |name| same?(name, from) }
      excluded = scope["exclude"]
      same?(to, Category::UNCATEGORIZED) || (excluded.is_a?(Hash) && Array(excluded["categories"]).any? { |name| same?(name, to) })
    end

    def self.drop_from_list(categories, from)
      categories.is_a?(Array) ? categories.reject { |name| same?(name, from) } : categories
    end

    # The scope document with its category lists following the change; every other key, and the stored key
    # style (snake_case or camelCase), is kept. The include list never becomes empty. `rename: false` (a merge or
    # a remove) drops the name from the exclude list instead of replacing it (see the class comment).
    def self.rewrite_scope(scope, from, to, rename: true)
      return scope unless scope.is_a?(Hash)
      scope.to_h do |key, value|
        if %w[include exclude].include?(key.to_s) && value.is_a?(Hash)
          drop = key.to_s == "exclude" && !rename
          [key, value.to_h { |dimension, values|
            next [dimension, values] unless dimension.to_s == "categories"
            [dimension, drop ? drop_from_list(values, from) : rewrite_list(values, from, to)]
          }]
        else
          [key, value]
        end
      end
    end

    # lines: [{"category" => name or nil, ...}] of ONE budget. See the class comment for the duplicate rule.
    def self.rewrite_lines(lines, from, to)
      taken = lines.any? { |line| same?(line["category"], to) && !same?(line["category"], from) }
      lines.map do |line|
        next line unless same?(line["category"], from)
        if taken
          line.merge("category" => nil)
        else
          taken = true
          line.merge("category" => to)
        end
      end
    end

    # A personal template's stored plan: scope documents, "categories"/"scopeCategories" lists and the legacy
    # "category:<name>" scope string, wherever they sit in the JSON.
    def self.rewrite_template(value, from, to, rename: true, excluding: false)
      case value
      when Array then value.map { |item| rewrite_template(item, from, to, rename: rename, excluding: excluding) }
      when Hash
        value.to_h do |key, item|
          rewritten = if %w[categories scopeCategories scope_categories].include?(key.to_s) && item.is_a?(Array)
            (excluding && !rename) ? drop_from_list(item, from) : rewrite_list(item, from, to)
          elsif key.to_s == "scope" && item.is_a?(String) && item.start_with?("category:") && same?(item.delete_prefix("category:"), from)
            "category:#{to}"
          else
            rewrite_template(item, from, to, rename: rename, excluding: key.to_s == "exclude")
          end
          [key, rewritten]
        end
      else value
      end
    end

    # --- The person's stored budgets ---------------------------------------------------------------------

    # Moves every budget reference of `from` to `to` for one person. `operation` is one of OPERATIONS; a merge
    # or a remove also leaves one revision on each budget it changed (a rename only on a budget it archived). Returns {moved: [budget ids], archived: [budget ids]}.
    def self.move!(user_id, from:, to:, operation: "category_renamed", now: Time.current)
      raise ArgumentError, "unknown operation #{operation}" unless OPERATIONS.include?(operation)
      from, to = from.to_s, to.to_s
      return {moved: [], archived: []} if from.empty? || to.empty? || from == to
      new(user_id, from, to, operation, now).move!
    end

    def initialize(user_id, from, to, operation, now)
      @user_id, @from, @to, @operation, @now = user_id, from, to, operation, now
      @changes = Hash.new { |hash, id| hash[id] = {"before" => {}, "after" => {}} }
      @archived = []
    end

    def move!
      budgets = Budget.where(user_id: @user_id).order(:id).lock.to_a
      budgets.each do |budget|
        move_legacy_scope(budget)
        move_scope_rules(budget)
        move_percentage_links(budget)
      end
      move_allocations(budgets.map(&:id))
      move_templates
      move_period_bases
      record_revisions(budgets)
      {moved: @changes.keys - @archived, archived: @archived}
    end

    private

    def same?(a, b) = self.class.same?(a, b)

    def rename? = @operation == "category_renamed"

    def note(budget, field, before, after)
      @changes[budget.id]["before"][field] = before
      @changes[budget.id]["after"][field] = after
    end

    def move_legacy_scope(budget)
      return unless same?(budget.category, @from)
      taken = Budget.where(user_id: @user_id, period: budget.period, project_id: budget.project_id)
        .where("LOWER(category) = ?", @to.downcase).where.not(id: budget.id).exists?
      scope = {"include" => {"categories" => [budget.category]}}
      if taken || self.class.archive_scope?(scope, @from, @to, rename: rename?)
        archive(budget)
      else
        note(budget, "category", budget.category, @to)
        budget.update_columns(category: @to, updated_at: @now)
      end
    end

    def move_scope_rules(budget)
      stored = budget.has_attribute?(:scope_rules) ? budget[:scope_rules] : nil
      return if stored.blank?
      if self.class.archive_scope?(stored, @from, @to, rename: rename?)
        archive(budget)
        return
      end
      rewritten = self.class.rewrite_scope(stored, @from, @to, rename: rename?)
      return if rewritten == stored
      note(budget, "scope_rules", stored, rewritten)
      budget.update_columns(scope_rules: rewritten, updated_at: @now)
    end

    def archive(budget)
      @archived |= [budget.id]
      return if budget.status == "archived"
      note(budget, "status", budget.status, "archived")
      budget.update_columns(status: "archived", updated_at: @now)
    end

    def line_destination
      !rename? && same?(@to, Category::UNCATEGORIZED) ? nil : @to
    end

    # Percentage shares (§6.3) link to a category through method_inputs["percentage_meta"][label]["category"].
    def move_percentage_links(budget)
      meta = budget.method_inputs["percentage_meta"]
      return unless meta.is_a?(Hash) && meta.values.any? { |entry| entry.is_a?(Hash) && same?(entry["category"], @from) }
      labels = meta.keys.sort_by { |label| [meta[label].is_a?(Hash) ? (meta[label]["position"] || Float::INFINITY) : Float::INFINITY, label] }
      lines = self.class.rewrite_lines(labels.map { |label| {"label" => label, "category" => meta[label].is_a?(Hash) ? meta[label]["category"] : nil} }, @from, line_destination)
      rewritten = meta.merge(lines.to_h { |line|
        entry = meta[line["label"]]
        [line["label"], entry.is_a?(Hash) ? entry.merge("category" => line["category"]).compact : entry]
      })
      note(budget, "percentage_meta", meta, rewritten)
      budget.update_columns(method_inputs: budget.method_inputs.merge("percentage_meta" => rewritten), updated_at: @now)
    end

    def move_allocations(budget_ids)
      affected = BudgetAllocation.where(budget_id: budget_ids).where("LOWER(category) = ?", @from.downcase).distinct.pluck(:budget_id)
      affected.each do |budget_id|
        rows = BudgetAllocation.where(budget_id: budget_id).order(:position, :id).to_a
        lines = self.class.rewrite_lines(rows.map { |row| {"category" => row.category} }, @from, line_destination)
        before, after = {}, {}
        rows.zip(lines).each do |row, line|
          next if row.category == line["category"]
          before[row.label] = row.category
          after[row.label] = line["category"]
          row.update_columns(category: line["category"], updated_at: @now)
        end
        next if before.empty?
        @changes[budget_id]["before"]["allocation_categories"] = before
        @changes[budget_id]["after"]["allocation_categories"] = after
        Budget.where(id: budget_id).update_all(updated_at: @now)
      end
    end

    def move_templates
      BudgetTemplate.where(user_id: @user_id).find_each do |template|
        rewritten = self.class.rewrite_template(template.recommended_scope, @from, @to, rename: rename?)
        template.update_columns(recommended_scope: rewritten, updated_at: @now) unless rewritten == template.recommended_scope
      end
    end

    # A closed period's basis is the definition a later re-measurement uses (Finance::BudgetRestatements), not a
    # recorded figure. The recorded figures and lines never change.
    # - A rename is lossless: the same entries carry the new name, so the basis follows it.
    # - A merge or a remove is not: A's entries now sit in the destination with the destination's own, and no scope
    #   can tell them apart any more. Following them would make every old window count the destination's spending
    #   too (a merge of Dining into Food would "restate" 24 months of Dining with Food's figures); keeping A would
    #   measure 0. So a period whose basis names A is FROZEN: its scope is removed and the reason recorded, and
    #   BudgetRestatements never re-measures it again (a basis without a scope is never restated).
    def move_period_bases
      return unless BudgetPeriod.available? && BudgetPeriod.column_names.include?("basis")
      BudgetPeriod.where(user_id: @user_id).where.not(basis: nil).find_each do |period|
        scope = period.basis["scope"]
        next unless scope.is_a?(Hash)
        if rename?
          rewritten = self.class.rewrite_scope(scope, @from, @to, rename: true)
          period.update_columns(basis: period.basis.merge("scope" => rewritten)) unless rewritten == scope
        elsif self.class.names?(scope, @from)
          period.update_columns(basis: period.basis.merge("scope" => nil, "frozen" => {"operation" => @operation, "category" => @from, "into" => @to, "at" => @now.utc.iso8601}))
        end
      end
    end

    # A merge or a remove leaves a revision on every budget it changed; a rename only on a budget it had to
    # archive (the category's own audit trail covers the rest, and a rename changes no budget's meaning).
    def record_revisions(budgets)
      budgets.each do |budget|
        change = @changes[budget.id] if @changes.key?(budget.id)
        next if change.nil? || change["before"].empty?
        next if rename? && !change["after"].key?("status")
        BudgetRevision.create!(budget: budget, changed_by_id: @user_id, reason: "#{BudgetLifecycle::AUTOMATION_PREFIX}#{@operation}",
          snapshot: {"operation" => @operation, "before" => change["before"], "after" => change["after"],
                     "category" => {"from" => @from, "to" => @to}})
      end
    end
  end
end
