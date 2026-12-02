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
    TRANSACTION_MODULES = %w[transactions overview import receipts].freeze

    CONTROLLER_MODULES = {
      "dashboard" => "overview", "transactions" => "transactions", "statements" => "import",
      "statement_drafts" => "import", "receipts" => "receipts", "reconciliation" => "receipts",
      "manual" => "transactions", "entries" => "transactions", "audit_events" => "transactions",
      "reviews" => "transactions", "add_sync" => "transactions",
      "insights" => "ai_assistant", "tax_preparation" => "tax_preparation",
      "accounts" => "accounts", "account_captures" => "accounts",
      "fixed_assets" => "fixed_assets", "fixed_asset_records" => "fixed_assets",
      "categories" => "categories", "category_proposals" => "categories", "dimensions" => "categories",
      "budgets" => "budgets",
      "ledger_reports" => "reports", "reports" => "reports",
      "recurring_rules" => "recurring",
      "forecast" => "forecast", "forecast_scenarios" => "forecast", "receivables" => "forecast", "receivable_invoices" => "forecast"
    }.freeze
    # Website pages of modules with more than one page, shown as tabs above the page:
    # [label translation key, route helper, controllers that mark the tab active].
    WEB_TABS = {
      "reports" => [["billie.ledger.report.title", "finance_ledger_report", %w[ledger_reports]], ["billie.export.title", "finance_report", %w[reports]]],
      "categories" => [["billie.categories.nav", "finance_categories", %w[categories]], ["billie.ledger.nav.lists", "finance_dimension_index", %w[dimensions]]],
      # Receivables Risk (docs/architecture/receivables-risk.md): only while Finance::Receivables.enabled?
      # at boot, so with the flag off the Cash-flow Forecast page has no tabs, exactly as before.
      "forecast" => (if Receivables.enabled?
                       [["billie.receivables.tabs.forecast", "finance_forecast", %w[forecast]],
                         ["billie.receivables.tabs.receivables", "finance_receivables", %w[receivables receivable_invoices]],
                         ["billie.receivables.tabs.scenarios", "finance_forecast_scenarios", %w[forecast_scenarios]]]
                     end)
    }.compact.freeze
    SYSTEM_CONTROLLERS = %w[base fx settings ai_settings feature_library profiles financial_data local_devices modes commands bank_accounts capture_tokens next_steps].freeze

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

    # Every grouped module by category: [[group, [definitions]], ...]. Categories in the order their first
    # module takes in `order` (unnamed modules follow in catalog order). Unnamed categories follow the named
    # ones, except one some surface cannot show at all (Tax, website-only today): it follows its catalog
    # predecessor, since that surface never names it. Same as arrangeCategories in modules.ts.
    def arrange_categories(order)
      grouped = order_sidebar(MODULES.select(&:group), order).group_by(&:group)
      named = normalize_order(order).filter_map { |id| find(id).group }.uniq
      blind = ->(definitions) { SCHEMA.fetch("surfaces").any? { |surface| definitions.none? { |definition| definition.available?(surface) } } }
      ids = grouped.keys.select { |group| named.include?(group) || !blind.call(grouped.fetch(group)) }
      # A category some surface cannot show at all (so that surface never names it) follows its catalog predecessor.
      GROUPS.each do |group|
        next if !grouped.key?(group) || ids.include?(group)
        before = GROUPS.take(GROUPS.index(group)).rfind { |other| ids.include?(other) }
        ids.insert(before ? ids.index(before) + 1 : 0, group)
      end
      ids.map { |group| [group, grouped.fetch(group)] }
    end

    # The grouped modules in category order, as one list (what a full saved order looks like).
    def arranged_modules(order) = arrange_categories(order).flat_map(&:last)

    # The sidebar by category: shown, available modules only; empty categories left out.
    def sidebar_categories(choices, surface: SURFACE, order: [])
      arrange_categories(order).filter_map do |group, definitions|
        shown = definitions.select { |definition| sidebar_visible?(definition.id, choices, surface: surface) }
        [group, shown] if shown.any?
      end
    end

    # The sidebar entries in the person's order, category by category. Same rules as sidebarModules in
    # modules.ts; the Flat display mode shows exactly this list without headings.
    def sidebar_modules(choices, surface: SURFACE, order: [])
      sidebar_categories(choices, surface: surface, order: order).flat_map(&:last)
    end

    # The full order after moving category `group` to `index` among the categories (moveCategory).
    def move_category(order, group, index)
      categories = arrange_categories(order)
      from = categories.index { |id, _| id == group }
      return arranged_modules(order).map(&:id) unless from
      moving = categories.delete_at(from)
      categories.insert(index.clamp(0, categories.length), moving)
      categories.flat_map { |_, definitions| definitions.map(&:id) }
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
