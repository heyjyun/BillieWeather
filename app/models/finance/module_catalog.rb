require "json"

module Finance
  # The Feature Library catalog (Settings › Feature Library), read from
  # packages/shared-types/schema/module-catalog.json — the same file the apps import
  # (packages/shared-types/src/modules.ts). Both sides resolve preferences with the same rules and
  # replay packages/shared-types/fixtures/module-preference-cases.json. Three separate questions:
  #
  # - Availability per surface: "available" (built, works here), "coming_soon" (not built yet) or
  #   "unsupported" (built on another surface only).
  # - Enabled = can be used. Derived, never stored: every module available on the website is enabled
  #   for every account, new or existing. No personal choice disables a feature.
  # - Sidebar visibility: a personal choice. Without one, the catalog default applies (Financial Overview and AI Insight).
  # - Sidebar order: a personal choice too, one saved list per account (Finance::SidebarOrder). Entries
  #   the list does not name follow it in catalog order (order_sidebar), as in modules.ts.
  # - Categories (2026-12-02): the catalog groups, in the order their first module takes in the saved
  #   order; modules keep their relative order inside a category (arrange_categories). The sidebar is
  #   always arranged by category; Grouped/Flat (Settings › Appearance, a device setting) only shows or
  #   hides the headings. Tax is an independent group, never limited by region.
  #
  # Settings is a system entry, not a module: always shown, never stored. Hiding a module from the
  # sidebar never blocks its pages, changes data or stops processing (recurring posting, receipt
  # matching, balance sync); every authorization check still runs.
  module ModuleCatalog
    PATH = Rails.root.join("packages/shared-types/schema/module-catalog.json")
    SCHEMA = JSON.parse(File.read(PATH)).freeze
    SURFACE = "web"
    PREFERENCE_FORMAT = SCHEMA.fetch("preference_format")
    GROUPS = SCHEMA.fetch("groups").freeze
    # Ids reserved for planned modules: never shown, stored or routed until built.
    PLANNED_MODULE_IDS = SCHEMA.fetch("planned_modules").reject { |key, _| key.start_with?("$") }.transform_values(&:freeze).freeze
    ID_FORMAT = /\A[a-z_]{2,40}\z/

    Definition = Data.define(:id, :group, :default_sidebar_visible, :order, :icon, :availability, :destination, :depends_on) do
      def availability_on(surface = SURFACE) = availability.fetch(surface)

      def available?(surface = SURFACE) = availability_on(surface) == "available"

      # Can be used here. Same as available?: there is no personal "off" switch for a feature.
      def enabled?(surface = SURFACE) = available?(surface)

      def coming_soon?(surface = SURFACE) = availability_on(surface) == "coming_soon"

      # Built, but only on another surface (e.g. Forecast is website-only for now).
      def unsupported?(surface = SURFACE) = availability_on(surface) == "unsupported"

      # The website route helper name, or nil when the module has no page here.
      def route = destination[SURFACE]
    end

    MODULES = SCHEMA.fetch("modules").map do |raw|
      Definition.new(id: raw.fetch("id"), group: raw.fetch("group"), default_sidebar_visible: raw.fetch("default_sidebar_visible"), order: raw.fetch("order"),
        icon: raw.fetch("icon"), availability: raw.fetch("availability").freeze, destination: raw.fetch("destination").freeze, depends_on: raw.fetch("depends_on").freeze)
    end.sort_by(&:order).freeze
    IDS = MODULES.map(&:id).freeze

    # Which module each finance controller belongs to. Controllers not listed are system pages
    # (settings, profile, mode switch, command bar, device metadata, financial data deletion) and are
    # never hidden. A test checks every Finance controller is either here or in SYSTEM_CONTROLLERS.
    TRANSACTION_MODULES = %w[transactions overview financial_data_hub].freeze

    CONTROLLER_MODULES = {
      "dashboard" => "overview", "transactions" => "transactions", "statements" => "financial_data_hub",
      "statement_drafts" => "financial_data_hub", "receipts" => "financial_data_hub", "reconciliation" => "financial_data_hub", "data_hub" => "financial_data_hub",
      "connections" => "financial_data_hub",
      "manual" => "transactions", "entries" => "transactions", "audit_events" => "transactions",
      "reviews" => "transactions", "add_sync" => "transactions",
      "insights" => "ai_assistant", "insight_cards" => "ai_assistant", "insight_learning" => "ai_assistant", "tax_preparation" => "tax_preparation",
      "tax_overview" => "tax_overview", "tax_profile" => "tax_profile", "tax_planning" => "tax_planning",
      "tax_advisor" => "tax_advisor", "tax_filing" => "tax_filing", "tax_assistant" => "tax_overview",
      "accounts" => "accounts", "account_captures" => "accounts",
      "fixed_assets" => "fixed_assets", "fixed_asset_records" => "fixed_assets", "financing" => "fixed_assets",
      "categories" => "categories", "category_proposals" => "categories", "dimensions" => "categories", "tag_rules" => "categories",
      "budgets" => "budgets",
      "budget_templates" => "budgets", "budget_drafts" => "budgets", "budget_notifications" => "budgets",
      "ledger_reports" => "reports", "reports" => "reports", "reports_ai" => "reports", "reports_studio" => "reports",
      "recurring_rules" => "recurring",
      "forecast" => "forecast", "forecast_scenarios" => "forecast", "receivables" => "forecast", "receivable_invoices" => "forecast",
      "forecast_feedbacks" => "forecast", "forecast_performance" => "forecast", "forecast_assumptions" => "forecast",
      "receivable_match_candidates" => "forecast", "receivable_prediction_feedbacks" => "forecast"
    }.freeze
    # Website pages of modules with more than one page, shown as tabs above the page:
    # [label translation key, route helper, controllers that mark the tab active].
    WEB_TABS = {
      "reports" => [["billie.ledger.report.title", "finance_ledger_report", %w[ledger_reports]], ["billie.export.title", "finance_report", %w[reports]]],
      "categories" => [["billie.categories.nav", "finance_categories", %w[categories]], ["billie.ledger.nav.lists", "finance_dimension_index", %w[dimensions]]],
      # Receivables Risk and Scenario Analysis (docs/architecture/receivables-risk.md) only show while
      # Finance::Receivables.enabled? at boot. Cash-flow Forecast and Forecast Performance
      # (docs/architecture/cash-flow-forecast-2.md) always show, so the Forecast page always has at
      # least two tabs now, unlike before.
      "forecast" => [["billie.receivables.tabs.forecast", "finance_forecast", %w[forecast]]] +
        (Receivables.enabled? ?
           [["billie.receivables.tabs.receivables", "finance_receivables", %w[receivables receivable_invoices]],
             ["billie.receivables.tabs.scenarios", "finance_forecast_scenarios", %w[forecast_scenarios]]] :
           []) +
        [["billie.receivables.tabs.performance", "finance_forecast_performance", %w[forecast_performance]]]
    }.compact.freeze
    # institutions/user_institutions/account_categories/account_tags/market_data back the Accounts &
    # Assets page (institution picker, category/tag assignment, crypto pricing) and the Settings
    # management sections the same way bank_accounts already does -- JSON/API support, not a page of
    # their own, so no dedicated module entry.
    SYSTEM_CONTROLLERS = %w[base fx settings ai_settings feature_library profiles financial_data local_devices modes commands bank_accounts capture_tokens next_steps
      institutions user_institutions account_categories account_tags market_data billie_credits].freeze

    module_function

    def find(id) = MODULES.find { |definition| definition.id == id.to_s }

    def module_for_controller(controller_name) = CONTROLLER_MODULES[controller_name.to_s]

    # Stored sidebar choices for a person: {"budgets" => {"sidebar_visible" => true, "changedAt" => "...", "revision" => 2}}.
    def choices_for(user)
      ModulePreference.for_sidebar(user).to_h { |row| [row.module_key, {"sidebar_visible" => row.effective_sidebar_visible, "changedAt" => row.changed_at&.utc&.iso8601(3).to_s, "revision" => row.revision}] }
    end

    # Same contract as normalizePreferences in modules.ts: bad data means "no choice", never an error.
    # The legacy key "enabled" is read as the sidebar choice it always was.
    def normalize(preferences)
      return {} unless preferences.is_a?(Hash) && preferences["format"] == PREFERENCE_FORMAT && preferences["modules"].is_a?(Hash)
      preferences["modules"].each_with_object({}) do |(id, choice), result|
        next unless id.is_a?(String) && id.match?(ID_FORMAT) && choice.is_a?(Hash)
        visible = choice["sidebarVisible"]
        visible = choice["enabled"] unless [true, false].include?(visible)
        next unless [true, false].include?(visible)
        result[id] = {"sidebar_visible" => visible, "changedAt" => choice["changedAt"].is_a?(String) ? choice["changedAt"] : ""}
      end
    end

    # The saved order in a preferences document (format 1, optional "order"), as normalizeOrder does.
    def normalize_preferences_order(preferences)
      return [] unless preferences.is_a?(Hash) && preferences["format"] == PREFERENCE_FORMAT
      normalize_order(preferences["order"])
    end

    # Whether the module can be used on this surface. Independent of the sidebar.
    def enabled?(id, surface: SURFACE) = find(id)&.enabled?(surface) == true

    def enabled_modules(surface: SURFACE) = MODULES.select { |definition| definition.enabled?(surface) }

    # Whether the module has a sidebar entry for this person.
    def sidebar_visible?(id, choices, surface: SURFACE)
      definition = find(id)
      return false unless definition&.available?(surface)
      choice = choices[definition.id]
      choice ? choice["sidebar_visible"] == true : definition.default_sidebar_visible
    end

    # A person's category structure (2026-12-02), saved with the sidebar order (Finance::SidebarOrder#layout,
    # same revision, synchronized). Overrides only; {} or an empty layout means the catalog structure:
    # "custom" (created categories: stable "custom_" + 8 lowercase letters ids and names), "names" (renamed catalog
    # categories), "assign" (module id => category id, only where it differs from the catalog) and "order"
    # (category order, pinned while custom categories or moved features exist). Same as SidebarLayout in
    # modules.ts. Names are the person's own words, never translated.
    MAX_CUSTOM_CATEGORIES = 12
    MAX_CATEGORY_NAME_LENGTH = 40
    CUSTOM_CATEGORY_ID = /\Acustom_[a-z]{8}\z/

    def empty_layout = {"custom" => [], "names" => {}, "assign" => {}, "order" => []}

    def empty_layout?(layout) = layout.nil? || layout == empty_layout

    # Trimmed, inner whitespace collapsed, 1-40 characters, no control characters; else nil (normalizeCategoryName).
    def normalize_category_name(value)
      return nil unless value.is_a?(String)
      name = value.gsub(/[\t\n\r\f\v ]+/, " ").strip
      return nil if name.empty? || name.length > MAX_CATEGORY_NAME_LENGTH || name.match?(/[\u0000-\u001f\u007f]/)
      name
    end

    # A stored layout of any shape, read safely: invalid parts are dropped (normalizeLayout).
    def normalize_layout(value)
      layout = empty_layout
      return layout unless value.is_a?(Hash)
      value = value.stringify_keys
      Array(value["custom"].is_a?(Array) ? value["custom"] : []).each do |item|
        break if layout["custom"].length >= MAX_CUSTOM_CATEGORIES
        next unless item.is_a?(Hash)
        item = item.stringify_keys
        id, name = item["id"], normalize_category_name(item["name"])
        layout["custom"] << {"id" => id, "name" => name} if id.is_a?(String) && id.match?(CUSTOM_CATEGORY_ID) && name && layout["custom"].none? { |other| other["id"] == id }
      end
      names = value["names"].is_a?(Hash) ? value["names"].stringify_keys : {}
      GROUPS.each do |group|
        name = normalize_category_name(names[group])
        layout["names"][group] = name if name
      end
      valid = GROUPS + layout["custom"].map { |item| item["id"] }
      assign = value["assign"].is_a?(Hash) ? value["assign"].stringify_keys : {}
      MODULES.each do |definition|
        target = assign[definition.id]
        next unless definition.group && target.is_a?(String) && valid.include?(target) && target != definition.group
        layout["assign"][definition.id] = target
      end
      Array(value["order"].is_a?(Array) ? value["order"] : []).each do |id|
        layout["order"] << id if id.is_a?(String) && valid.include?(id) && !layout["order"].include?(id)
      end
      layout
    end

    # The category a module is in for this person: a reassignment, else its catalog group.
    def category_of(definition, layout = nil)
      return nil unless definition.group
      layout&.dig("assign", definition.id) || definition.group
    end

    # The person's own name for a category (custom, or a renamed catalog category); nil = the translated label.
    def category_name(id, layout)
      return nil unless layout
      layout["custom"].find { |item| item["id"] == id }&.fetch("name") || layout.dig("names", id)
    end

    def custom_category?(id, layout) = !!layout && layout["custom"].any? { |item| item["id"] == id }

    # Every grouped module by category: [[category, [definitions]], ...]. Categories in the order their first
    # module takes in `order` (unnamed modules follow in catalog order). Unnamed categories follow the named
    # ones, except one some surface cannot show at all (Tax, website-only today): it follows its catalog
    # predecessor, since that surface never names it. With a layout: modules sit in their assigned category,
    # categories left without modules are kept (emptied catalog ones, then custom ones) and a pinned
    # layout order comes first. Same as arrangeCategories in modules.ts.
    def arrange_categories(order, layout = nil)
      layout ||= empty_layout
      custom_ids = layout["custom"].map { |item| item["id"] }
      grouped = order_sidebar(MODULES.select(&:group), order).group_by { |definition| category_of(definition, layout) }
      named = normalize_order(order).filter_map { |id| category_of(find(id), layout) }.uniq
      blind = ->(definitions) { SCHEMA.fetch("surfaces").any? { |surface| definitions.none? { |definition| definition.available?(surface) } } }
      ids = grouped.keys.select { |group| named.include?(group) || !blind.call(grouped.fetch(group)) }
      # A category some surface cannot show at all (so that surface never names it) follows its catalog predecessor.
      GROUPS.each do |group|
        next if !grouped.key?(group) || ids.include?(group)
        before = GROUPS.take(GROUPS.index(group)).rfind { |other| ids.include?(other) }
        ids.insert(before ? ids.index(before) + 1 : 0, group)
      end
      grouped.each_key { |group| ids << group unless ids.include?(group) }
      GROUPS.each { |group| ids << group if !grouped.key?(group) && MODULES.any? { |definition| definition.group == group } }
      custom_ids.each { |id| ids << id unless ids.include?(id) }
      pinned = layout["order"].select { |id| ids.include?(id) }
      ids = pinned + (ids - pinned) if pinned.any?
      ids.map { |group| [group, grouped.fetch(group, [])] }
    end

    # The grouped modules in category order, as one list (what a full saved order looks like).
    def arranged_modules(order, layout = nil) = arrange_categories(order, layout).flat_map(&:last)

    # The sidebar by category: shown, available modules only; empty categories left out.
    def sidebar_categories(choices, surface: SURFACE, order: [], layout: nil)
      arrange_categories(order, layout).filter_map do |group, definitions|
        shown = definitions.select { |definition| sidebar_visible?(definition.id, choices, surface: surface) }
        [group, shown] if shown.any?
      end
    end

    # The sidebar entries in the person's order, category by category. Same rules as sidebarModules in
    # modules.ts; the Flat display mode shows exactly this list without headings.
    def sidebar_modules(choices, surface: SURFACE, order: [], layout: nil)
      sidebar_categories(choices, surface: surface, order: order, layout: layout).flat_map(&:last)
    end

    # The full order after moving category `group` to `index` among the categories (moveCategory).
    def move_category(order, group, index, layout = nil)
      categories = arrange_categories(order, layout)
      from = categories.index { |id, _| id == group }
      return arranged_modules(order, layout).map(&:id) unless from
      moving = categories.delete_at(from)
      categories.insert(index.clamp(0, categories.length), moving)
      categories.flat_map { |_, definitions| definitions.map(&:id) }
    end

    # One structure change; returns {"order" => [...], "layout" => {...}} to save. A change that is not
    # allowed returns the structure unchanged. Same rules and cases as changeLayout in modules.ts.
    def change_layout(order, layout, change)
      plan = normalize_layout(layout)
      before = arrange_categories(order, plan)
      flat = before.flat_map { |_, definitions| definitions.map(&:id) }
      unchanged = {"order" => flat, "layout" => plan}
      change = change.stringify_keys
      nxt = {"custom" => plan["custom"].map(&:dup), "names" => plan["names"].dup, "assign" => plan["assign"].dup, "order" => plan["order"].dup}
      ids = before.map(&:first)
      id = change["id"]
      exists = ids.include?(id)
      case change["type"]
      when "create"
        name = normalize_category_name(change["name"])
        return unchanged unless id.is_a?(String) && id.match?(CUSTOM_CATEGORY_ID) && !exists && name && nxt["custom"].length < MAX_CUSTOM_CATEGORIES
        nxt["custom"] << {"id" => id, "name" => name}
        ids += [id]
      when "rename"
        return unchanged unless exists
        custom = nxt["custom"].find { |item| item["id"] == id }
        name = normalize_category_name(change["name"])
        if custom
          return unchanged unless name
          custom["name"] = name
        elsif name
          nxt["names"][id] = name
        elsif change["name"].nil? || (change["name"].is_a?(String) && change["name"].strip.empty?)
          nxt["names"].delete(id)
        else
          return unchanged
        end
      when "delete"
        return unchanged unless nxt["custom"].any? { |item| item["id"] == id }
        nxt["custom"].reject! { |item| item["id"] == id }
        nxt["assign"].reject! { |_, target| target == id }
        ids -= [id]
      when "move_category"
        index = change["index"]
        return unchanged unless exists && index.is_a?(Integer)
        ids -= [id]
        ids.insert(index.clamp(0, ids.length), id)
      when "move_module"
        definition = find(id)
        target = change["category"]
        return unchanged unless definition&.group && ids.include?(target)
        if target == definition.group
          nxt["assign"].delete(definition.id)
        else
          nxt["assign"][definition.id] = target
        end
      else
        return unchanged
      end
      structural = nxt["custom"].any? || nxt["assign"].any?
      nxt["order"] = structural ? ids : []
      moved = (change["type"] == "move_module") ? id : nil
      sequence = flat - [moved] + (moved ? [moved] : [])
      arranged = arrange_categories(sequence, nxt.merge("order" => ids))
      {"order" => arranged.flat_map { |_, definitions| definitions.map(&:id) }, "layout" => nxt}
    end

    def order_sidebar(definitions, order)
      remaining = definitions.index_by(&:id)
      placed = normalize_order(order).filter_map { |id| remaining.delete(id) }
      placed + definitions.select { |definition| remaining.key?(definition.id) }
    end

    # Known module ids only, each once; anything else (not an array, unknown ids) is dropped.
    def normalize_order(value)
      return [] unless value.is_a?(Array)
      value.select { |id| id.is_a?(String) && find(id) }.uniq
    end

    # Usable modules that are not in the sidebar (opened from the Feature Library).
    def hidden_modules(choices, surface: SURFACE) = MODULES.select { |definition| definition.available?(surface) && !sidebar_visible?(definition.id, choices, surface: surface) }
  end
end
