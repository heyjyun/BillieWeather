module Finance
  # Settings › Features & Sidebar › Feature Library (the page is SettingsController#show): every BillieWeather module, its availability here, a way to open it,
  # and whether it shows in the sidebar (Finance::ModuleCatalog). Only the sidebar changes; every
  # available module keeps working while hidden, and no financial record is read for writing,
  # changed or deleted. JSON requests (the switches, without a page reload) get the new sidebar back.
  class FeatureLibraryController < BaseController
    skip_before_action :load_finance_profile

    FILTERS = %w[all sidebar hidden unavailable].freeze

    # `scope`: "selection" (default features only), "structure" (default category and feature order), or
    # absent for both (the single Restore defaults button of earlier versions).
    def reset
      scope = params[:scope].to_s
      ModulePreference.restore_sidebar_defaults!(user: current_user, selection: scope != "structure", structure: scope != "selection")
      notice = case scope
      when "structure" then t("billie.modules.categories.reset_structure_saved")
      when "selection" then t("billie.modules.categories.reset_selection_saved")
      else t("billie.modules.library.reset_saved")
      end
      redirect_to library_path, status: :see_other, notice: notice
    end

    # Settings › Sidebar customization: saves the order of categories and features (one list,
    # Finance::SidebarOrder; categories follow their first module, ModuleCatalog.arrange_categories).
    # Either the whole list (`module_keys[]`, from a drag) or one step, with buttons that work without
    # JavaScript: `move` + `direction` moves a feature inside its category, `move_category` + `direction`
    # moves a category. Ids must be modules available here, each once; entries left out keep their place
    # after the named ones (ModuleCatalog.order_sidebar).
    def reorder
      keys = if params[:move_category].present?
        moved_category(params[:move_category].to_s, params[:direction].to_s)
      elsif params[:move].present?
        moved(params[:move].to_s, params[:direction].to_s)
      else
        Array(params[:module_keys]).map(&:to_s)
      end
      return refuse(:invalid, :unprocessable_entity) unless keys&.all? { |id| ModuleCatalog.find(id)&.available? } && keys.uniq.length == keys.length

      expected = Integer(params[:expected_revision].to_s, exception: false) if params.key?(:expected_revision)
      SidebarOrder.set!(user: current_user, module_keys: keys, expected_revision: expected)
      render_order(t("billie.modules.sidebar.saved"))
    rescue ModulePreferenceSync::StaleChoice
      render_order(t("billie.modules.sidebar.stale"), conflict: true)
    end

    def update
      return update_category if params[:scope] == "category"

      definition = ModuleCatalog.find(params[:id])
      return refuse(:unknown, :not_found) unless definition
      return refuse(:not_available, :unprocessable_entity, definition) unless definition.available?
      visible = requested_visibility
      return refuse(:invalid, :unprocessable_entity, definition) if visible.nil?
      expected = nil
      if ModulePreferenceSync.enabled?
        expected = Integer(params[:expected_revision].to_s, exception: false)
        raise ModulePreferenceSync::StaleChoice unless expected && (0..ModulePreferenceSync::MAX_REVISION).cover?(expected)
      end
      ModulePreference.set!(user: current_user, module_key: definition.id, sidebar_visible: visible, expected_revision: expected)
      render_choice(definition, t(visible ? "billie.modules.library.saved_shown" : "billie.modules.library.saved_hidden", name: module_name(definition)))
    rescue ModulePreferenceSync::StaleChoice
      render_choice(definition, t("billie.modules.library.stale"), conflict: true)
    end

    private

    def library_path
      return settings_anchor_path("settings-sidebar") if params[:settings] == "sidebar"
      return settings_anchor_path("settings-feature-library") if params[:settings] == "1"

      finance_feature_library_path(filter: params[:filter].presence_in(FILTERS))
    end

    # `sidebar_visible`; `enabled` is the name forms and scripts used before 2026-11-26.
    def requested_visibility
      raw = params.key?(:sidebar_visible) ? params[:sidebar_visible] : params[:enabled]
      case raw
      when true, "true", "1" then true
      when false, "false", "0" then false
      end
    end

    def render_choice(definition, message, conflict: false)
      respond_to do |format|
        format.json do
          read_sidebar_snapshot
          render json: {module: definition.id, sidebar_visible: module_in_sidebar?(definition.id), revision: module_revision(definition.id),
                        message: message, **sidebar_fragments},
            status: conflict ? :conflict : :ok
        end
        format.html do
          path = library_path
          if conflict
            redirect_to path, status: :see_other, alert: message
          else
            redirect_to return_path || path, status: :see_other, notice: message
          end
        end
      end
    end

    # The full order on this surface: every available grouped module, category by category.
    def arranged_here = ModuleCatalog.arranged_modules(sidebar_order).select(&:available?).map(&:id)

    # One step up or down inside the feature's category; nil for an unknown id or a bad direction.
    def moved(id, direction)
      current = arranged_here
      definition = ModuleCatalog.find(id)
      return nil unless definition && current.include?(id) && %w[up down].include?(direction)
      peers = current.select { |key| ModuleCatalog.find(key).group == definition.group }
      index = peers.index(id)
      target = (direction == "up") ? index - 1 : index + 1
      return current unless target.between?(0, peers.length - 1)
      a, b = current.index(peers[index]), current.index(peers[target])
      current.tap { |list| list[a], list[b] = list[b], list[a] }
    end

    # One step up or down for a whole category among the categories shown here.
    def moved_category(group, direction)
      categories = ModuleCatalog.arrange_categories(sidebar_order).select { |_, definitions| definitions.any?(&:available?) }.map(&:first)
      index = categories.index(group)
      return nil unless index && %w[up down].include?(direction)
      target = (direction == "up") ? index - 1 : index + 1
      return arranged_here unless target.between?(0, categories.length - 1)
      position = ModuleCatalog.arrange_categories(sidebar_order).index { |id, _| id == categories[target] }
      ModuleCatalog.move_category(sidebar_order, group, position).select { |key| ModuleCatalog.find(key).available? }
    end

    # Shows or hides every available feature of one category (the category checkbox; partly shown
    # categories display as mixed). Only the sidebar changes, as for a single feature.
    def update_category
      group = params[:id].to_s
      return refuse(:unknown, :not_found) unless ModuleCatalog::GROUPS.include?(group)
      visible = requested_visibility
      return refuse(:invalid, :unprocessable_entity) if visible.nil?
      ids = ModuleCatalog::MODULES.select { |definition| definition.group == group && definition.available? }.map(&:id)
      ModulePreference.set_many!(user: current_user, module_keys: ids, sidebar_visible: visible)
      name = t("billie.modules.groups.#{group}")
      message = t(visible ? "billie.modules.categories.saved_shown" : "billie.modules.categories.saved_hidden", name: name)
      respond_to do |format|
        format.json do
          read_sidebar_snapshot
          render json: {category: group, sidebar_visible: visible, message: message, **sidebar_fragments,
                        library: render_to_string(partial: "finance/feature_library/manager", formats: [:html], locals: {filter: params[:filter].presence_in(FILTERS) || "all"})}
        end
        format.html { redirect_to return_path || library_path, status: :see_other, notice: message }
      end
    end

    def render_order(message, conflict: false)
      respond_to do |format|
        format.json do
          read_sidebar_snapshot
          render json: {order: sidebar_modules.map(&:id), revision: sidebar_order_revision, message: message, **sidebar_fragments},
            status: conflict ? :conflict : :ok
        end
        format.html { redirect_to settings_anchor_path("settings-sidebar"), status: :see_other, flash: {(conflict ? :alert : :notice) => message} }
      end
    end

    # Read under the same account lock used by web and device writes. All fragments then
    # describe exactly the revision used to discard out-of-order responses in the browser.
    def read_sidebar_snapshot
      current_user.with_lock do
        @module_choices = ModuleCatalog.choices_for(current_user)
        order = SidebarOrder.find_by(user_id: current_user.id)
        @sidebar_order = order&.module_keys || []
        @sidebar_order_revision = order&.revision || 0
      end
    end

    def sidebar_fragments
      {sidebar_revision: module_choices.values.sum { |choice| choice.fetch("revision") } + sidebar_order_revision,
       nav: render_to_string(partial: "finance/shared/module_nav", formats: [:html]),
       customization: render_to_string(partial: "finance/feature_library/sidebar_customization", formats: [:html]),
       preview: render_to_string(partial: "finance/feature_library/sidebar_preview", formats: [:html])}
    end

    # "Show in sidebar" from another page returns there. Only this app's own pages (no host, no scheme).
    def return_path
      path = params[:return_to].to_s
      path if path.match?(%r{\A/app(/[\w\-/]*)?(\?[\w\-=&%.]*)?\z}) && !path.include?("//")
    end

    def module_name(definition) = t("billie.modules.names.#{definition.id}")

    def refuse(code, status, definition = nil)
      message = t("billie.modules.library.errors.#{code}", name: definition && module_name(definition))
      respond_to do |format|
        format.json { render json: {error: code, message: message}, status: status }
        format.html { redirect_to library_path, status: :see_other, alert: message }
      end
    end
  end
end
