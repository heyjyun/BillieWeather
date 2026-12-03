module Finance
  # Budget templates (Budget spec §5). Rows are personal templates (user-created or saved from a budget);
  # the system library is the shared data file packages/finance-core/schema/budget-templates.json, the same one
  # packages/finance-core/src/budget/templates.ts reads, so both platforms offer the same templates and build
  # the same drafts (parity fixture: packages/finance-core/fixtures/budget-template-drafts.json).
  #
  # recommended_scope holds the template's plan document:
  #   {"version" => 2, "draft" => <camelCase budget draft, see templates.ts BudgetTemplateDraft>,
  #    "scope" => legacy scope string, "amount" => legacy amount, "alert_percent" => legacy alert}
  # Version-1 rows (scope/amount/alert_percent only) keep working: #plan upgrades them on read.
  class BudgetTemplate < ActiveRecord::Base
    self.table_name = "finance_budget_templates"
    belongs_to :user

    LIBRARY_PATH = Rails.root.join("packages/finance-core/schema/budget-templates.json")
    LIBRARY = JSON.parse(File.read(LIBRARY_PATH)).fetch("templates").map(&:freeze).freeze
    CATEGORIES = %w[personal_household travel shopping life_events financial_goals education health_wellness transportation
      business_freelance projects custom].freeze
    FORECAST_KEYS = %w[expectedRevenueMinor costOfGoodsMinor fixedOperatingExpensesMinor variableOperatingExpensesMinor
      taxReserveMinor capitalExpendituresMinor financingObligationsMinor ownerDistributionsMinor].freeze
    STOP_WORDS = %w[a an the for to of in on my our i we and or with budget plan planning want need am im i'm going new].to_set.freeze
    CATEGORY_WORDS = {
      "personal_household" => %w[personal household home living], "travel" => %w[travel trip vacation holiday],
      "shopping" => %w[shopping purchase buy], "life_events" => %w[life event wedding baby moving],
      "financial_goals" => %w[goal savings save debt], "education" => %w[education school study course],
      "health_wellness" => %w[health wellness medical], "transportation" => %w[transportation car vehicle commute],
      "business_freelance" => %w[business freelance work], "projects" => %w[project projects], "custom" => %w[custom]
    }.freeze

    validates :name, presence: true, length: {maximum: 100}
    validates :description, length: {maximum: 500}, allow_nil: true
    validates :category, inclusion: {in: CATEGORIES}
    validates :recommended_method, inclusion: {in: Domain::BUDGET_METHODS}
    validates :recommended_period, inclusion: {in: Domain::BUDGET_PERIOD_KINDS}
    validate :keywords_shape
    validate :plan_shape

    before_validation { self.name = name.to_s.strip if name }

    # --- System library ------------------------------------------------------------------------------

    def self.system_templates = LIBRARY
    def self.system_template(id) = LIBRARY.find { |template| template["id"] == id.to_s }

    # The method-specific draft for a system template; the Ruby port of templateDraft in templates.ts.
    # ctx: today (Date), currency, month_start_day, week_start_day, fiscal_year_start_month.
    def self.system_draft(template, today:, currency: nil, month_start_day: 1, week_start_day: 1, fiscal_year_start_month: 1)
      bp = template["blueprint"] || {}
      method = template["recommendedMethod"]
      methods = (method == "hybrid") ? Array(bp["hybrid"]) : [method]
      required = []
      hints = []
      iso = today.iso8601
      period = case template["recommendedPeriod"]
      when "month" then {"kind" => "month", "monthStartDay" => month_start_day}
      when "weekly" then {"kind" => "weekly", "weekStartDay" => week_start_day}
      when "biweekly" then {"kind" => "biweekly", "weekStartDay" => week_start_day, "anchorDate" => iso, "startsOn" => iso}
      when "quarter", "year" then {"kind" => template["recommendedPeriod"], "fiscalYearStartMonth" => fiscal_year_start_month}
      when "daily" then {"kind" => "daily"}
      else {"kind" => template["recommendedPeriod"], "startsOn" => iso}
      end
      required << "period.endsOn" if period["kind"] == "custom_range"

      lines = Array(bp["lines"]).map { |line| {"key" => line["key"], "label" => line["label"], "kind" => line["kind"], "categories" => Array(line["categories"]).dup, "plannedMinor" => nil} }
      percentages = (method == "percentage") ? Array(bp["groups"]).map { |g| {"key" => g["key"], "label" => g["label"], "kind" => g["kind"], "percent" => g["percent"] || 0} } : []
      goal = (method == "goal" || methods.include?("goal")) ? {"kind" => bp["goalKind"] || "savings", "targetMinor" => nil, "targetDate" => nil, "frequency" => bp.dig("goal", "frequency") || "monthly"} : nil
      forecast = (method == "revenue_expense" || methods.include?("revenue_expense")) ? FORECAST_KEYS.index_with { nil } : nil

      line_categories = (lines.flat_map { |line| (line["kind"] == "spending") ? line["categories"] : [] } + Array(bp["scopeCategories"])).uniq
      include = {}
      if line_categories.any? && !(lines.any? && lines.any? { |line| line["kind"] == "spending" && line["categories"].empty? })
        include = {"categories" => line_categories, "includeDescendants" => true}
      elsif lines.any? { |line| line["categories"].empty? }
        hints << "map_line_categories"
      end
      include = include.merge("activity" => [bp["activity"]]) if bp["activity"]

      if method == "goal" then required << "goal.targetMinor"
      elsif method == "revenue_expense" then required << "forecast.expectedRevenueMinor"
      elsif method == "percentage" then required << "amountMinor"
      elsif lines.any? then required << "allocations.plannedMinor"
      else required << "amountMinor"
      end
      required << "goal.targetMinor" if method == "hybrid" && goal
      required << "dailyLimitMinor" if bp["dailyLimit"]
      hints << "choose_local_currency" if bp["currencyHint"] == "destination"
      hints << "funding_base_income" if method == "percentage"

      {"templateId" => template["id"], "name" => template["name"], "purpose" => template["purpose"] || template["category"],
       "method" => method, "methods" => methods, "period" => period, "scope" => {"match" => "all", "include" => include},
       "view" => template["recommendedView"] || "progress", "currency" => currency, "amountMinor" => nil,
       "allocations" => (method == "percentage") ? [] : lines, "percentages" => percentages,
       "fundingBase" => (method == "percentage") ? (bp["fundingBase"] || "income") : nil,
       "goal" => goal, "forecast" => forecast, "dailyLimitMinor" => nil,
       "rollover" => bp["rollover"] ? bp["rollover"].dup : {"mode" => "none"},
       "notifications" => notification_defaults, "automation" => {"autoRenew" => false, "copyAllocations" => true, "activateOnStart" => true},
       "required" => required.uniq, "hints" => hints}
    end

    def self.notification_defaults
      d = BudgetNotifications::DEFAULTS
      {"enabled" => d["enabled"], "kinds" => d["kinds"].dup, "approachingThresholds" => d["approaching_thresholds"].dup,
       "savingsMilestones" => d["savings_milestones"].dup, "deadlineLeadDays" => d["deadline_lead_days"], "recurringLeadDays" => d["recurring_lead_days"]}
    end

    # Deterministic search over system and personal entries (the Ruby port of searchTemplates).
    # entries: hashes shaped like the library ("id", "name", "description", "keywords", "category", "personal").
    def self.search(query, entries = LIBRARY)
      needle = normalize(query)
      return entries.map { |entry| {template: entry, score: 0} } if needle.empty?
      entries.filter_map { |entry| (score = score(entry, needle)).positive? ? {template: entry, score: score} : nil }
        .sort_by { |r| [-r[:score], r[:template]["personal"] ? 0 : 1, r[:template]["name"].to_s] }
    end

    def self.normalize(text) = text.to_s.unicode_normalize(:nfkc).downcase.strip

    def self.score(entry, needle)
      name = normalize(entry["name"])
      keywords = Array(entry["keywords"]).map { |k| normalize(k) }
      words_for_category = CATEGORY_WORDS.fetch(entry["category"].to_s, [])
      return 3 if name.include?(needle)
      return 2.5 if keywords.include?(needle)
      return 2 if keywords.any? { |k| k.include?(needle) }
      return 1.5 if words_for_category.include?(needle) || entry["category"].to_s.tr("_", " ") == needle
      return 1 if normalize(entry["description"]).include?(needle)
      return 1.8 if name.length > 2 && needle.include?(name)
      return 1.6 if keywords.any? { |k| k.length > 2 && needle.include?(k) }
      words = needle.split(/[\s,.;:!?\/()"'“”]+/).reject { |t| t.length <= 1 || STOP_WORDS.include?(t) }
      return 0 if words.size < 2
      haystack = [name, *keywords, normalize(entry["description"]), *words_for_category]
      hits = words.count { |w| haystack.any? { |field| field.split(/\s+/).include?(w) || (w.length > 3 && field.include?(w)) } }
      hits.zero? ? 0 : (hits.to_f / words.size * 90).round / 100.0
    end

    private_class_method :score

    # --- Personal templates ------------------------------------------------------------------------

    # Save an existing budget's structure (§5.4 "save an existing budget structure as a personal template").
    def self.from_budget(budget)
      scope = if budget.project_id
        "project:#{budget.project_id}"
      elsif budget.category.present?
        "category:#{budget.category}"
      else
        ""
      end
      period = budget.has_attribute?(:period_config) && budget[:period_config].present? ? BudgetPeriods.dump(budget[:period_config]) : {"kind" => budget.period}
      plan = {
        "templateId" => budget[:source_template], "name" => budget.name.presence || "", "purpose" => budget.purpose.presence || "custom",
        "method" => budget[:method], "methods" => [budget[:method]], "period" => camelize(period),
        "scope" => budget.has_attribute?(:scope_rules) && budget[:scope_rules].present? ? budget[:scope_rules] : BudgetScopes.from_legacy(category: budget.category, project_id: budget.project_id).except("exclude"),
        "view" => budget.view_preference.presence || "progress", "currency" => budget.currency,
        "amountMinor" => (budget.amount * 100).to_i,
        "allocations" => budget.allocations.map { |a| {"key" => a.label.parameterize(separator: "_"), "label" => a.label, "kind" => a.kind.presence || "spending", "categories" => [a.category].compact, "plannedMinor" => (a.planned_amount * 100).to_i} },
        "percentages" => budget.method_inputs.fetch("percentages", {}).map { |label, percent| {"key" => label.parameterize(separator: "_"), "label" => label, "kind" => "spending", "percent" => BigDecimal(percent.to_s).to_f} },
        "goal" => budget.goal && {"kind" => "savings", "targetMinor" => (budget.goal.target_amount * 100).to_i, "targetDate" => budget.goal.target_date&.iso8601, "frequency" => budget.goal.frequency || "monthly"},
        "rollover" => budget.has_attribute?(:rollover_policy) && budget[:rollover_policy].present? ? budget[:rollover_policy] : {"mode" => "none"},
        "notifications" => notification_defaults.merge("approachingThresholds" => [budget.alert_percent]),
        "required" => [], "hints" => []
      }
      new(user: budget.user, category: CATEGORIES.include?(budget.purpose) ? budget.purpose : "custom", recommended_method: budget[:method],
        recommended_period: period["kind"],
        recommended_scope: {"version" => 2, "draft" => plan, "scope" => scope, "amount" => budget.amount.to_s("F"), "alert_percent" => budget.alert_percent})
    end

    # A personal template from a client-built draft (§5.4 "create entirely custom templates").
    def self.from_draft(user, draft, attributes = {})
      draft = draft.to_h.deep_stringify_keys
      template = new(user: user, **attributes.to_h.symbolize_keys.slice(:name, :description, :category, :keywords))
      template.category ||= "custom"
      template.assign_plan(draft)
      template
    end

    def self.camelize(hash) = hash.to_h.transform_keys { |key| key.to_s.camelize(:lower) }

    def assign_plan(draft)
      draft = draft.to_h.deep_stringify_keys
      self.recommended_method = draft["method"] if draft["method"]
      self.recommended_period = draft.dig("period", "kind") if draft.dig("period", "kind")
      legacy = recommended_scope.to_h.slice("scope", "amount", "alert_percent")
      self.recommended_scope = legacy.merge("version" => 2, "draft" => draft)
    end

    # The full v2 draft (camelCase, see templates.ts BudgetTemplateDraft); v1 rows are upgraded on read.
    def plan
      stored = recommended_scope.to_h
      return stored["draft"].merge("templateId" => "personal:#{id}") if stored["version"].to_i >= 2 && stored["draft"].is_a?(Hash)
      amount = stored["amount"].presence && (BigDecimal(stored["amount"].to_s) * 100).to_i
      legacy_scope = stored["scope"].to_s
      scope = if legacy_scope.start_with?("category:") then BudgetScopes.from_legacy(category: legacy_scope.delete_prefix("category:"))
      elsif legacy_scope.start_with?("project:") then BudgetScopes.from_legacy(project_id: legacy_scope.delete_prefix("project:").to_i)
      else BudgetScopes.from_legacy
      end
      {"templateId" => "personal:#{id}", "name" => name, "purpose" => category, "method" => recommended_method, "methods" => [recommended_method],
       "period" => {"kind" => recommended_period}, "scope" => scope.except("exclude"), "view" => "progress", "currency" => nil, "amountMinor" => amount,
       "allocations" => [], "percentages" => [], "goal" => nil, "forecast" => nil, "rollover" => {"mode" => "none"},
       "notifications" => self.class.notification_defaults.merge("approachingThresholds" => [stored["alert_percent"] || 90].map(&:to_i)),
       "required" => [], "hints" => []}
    end

    # The legacy budget-form draft (Finance::BudgetsController, views): month/year only, simple scope string.
    def draft
      stored = recommended_scope.to_h
      period = %w[month year].include?(recommended_period) ? recommended_period : "month"
      stored.slice("scope", "amount", "alert_percent").merge("period" => period, "planning_method" => recommended_method)
    end

    # The library entry shape (same as a system template), for search and the grid.
    def library_entry
      p = plan
      {"id" => "personal:#{id}", "category" => category, "name" => name, "description" => description.to_s, "keywords" => Array(keywords),
       "recommendedMethod" => recommended_method, "recommendedPeriod" => recommended_period, "recommendedView" => p["view"] || "progress",
       "purpose" => p["purpose"] || category, "icon" => icon.presence || "settings", "popular" => false, "personal" => true}
    end

    def duplicate(name: nil)
      self.class.new(user: user, category: category, name: (name.presence || "#{self.name} (copy)").first(100), description: description,
        keywords: Array(keywords).dup, recommended_method: recommended_method, recommended_period: recommended_period,
        recommended_scope: recommended_scope.deep_dup, icon: icon)
    end

    private

    def keywords_shape
      valid = keywords.is_a?(Array) && keywords.size <= 30 && keywords.all? { |k| k.is_a?(String) && k.strip.present? && k.length <= 60 }
      errors.add(:keywords, :invalid) unless valid
    end

    def plan_shape
      stored = recommended_scope
      return errors.add(:recommended_scope, :invalid) unless stored.is_a?(Hash)
      return unless stored["version"].to_i >= 2
      draft = stored["draft"]
      return errors.add(:recommended_scope, :invalid) unless draft.is_a?(Hash)
      errors.add(:recommended_method, :inclusion) unless Domain::BUDGET_METHODS.include?(draft["method"])
      if draft["period"].is_a?(Hash)
        errors.add(:recommended_period, :invalid) if BudgetPeriods.problems(draft["period"]).reject { |p| p == "ends_on_required" }.any?
      else
        errors.add(:recommended_period, :invalid)
      end
      errors.add(:recommended_scope, :invalid) if draft.key?("scope") && BudgetScopes.problems(draft["scope"]).any?
      errors.add(:recommended_scope, :invalid) if draft.key?("view") && !Domain::BUDGET_VIEWS.include?(draft["view"])
      errors.add(:recommended_scope, :invalid) if draft.key?("rollover") && BudgetRollover.problems(draft["rollover"]).any?
      errors.add(:recommended_scope, :too_long) if stored.to_json.bytesize > 64.kilobytes
    end
  end
end
