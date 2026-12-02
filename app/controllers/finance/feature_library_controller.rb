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
    # Finance::SidebarOrder) and the category structure (custom categories, names, moved features;
    # SidebarOrder#layout, same revision). Every step has a button that works without JavaScript:
    #   module_keys[] (+ category_order[])  the whole order, from a drag;
    #   move + direction                    a feature one step inside its category;
    #   move + to_category                  a feature to another category (last there);
    #   move_category + direction           a category one step among the categories shown here;
    #   category_action=create + name       a new custom category;
    #   category_action=rename + category + name   rename (an empty name restores a catalog category's label);
    #   category_action=delete + category   delete a custom category (its features return to their categories).
    # Ids must be modules available here, each once; entries left out keep their place after the named ones.
    def reorder
      expected = Integer(params[:expected_revision].to_s, exception: false) if params.key?(:expected_revision)
      structure = requested_structure
      return refuse(params[:category_action].present? ? :category_invalid : :invalid, :unprocessable_entity) unless structure

      keys = structure.fetch("order").select { |id| ModuleCatalog.find(id)&.available? }
      return refuse(:invalid, :unprocessable_entity) unless keys.all? { |id| ModuleCatalog.find(id)&.available? } && keys.uniq.length == keys.length

      SidebarOrder.set!(user: current_user, module_keys: keys, expected_revision: expected, layout: structure["layout"])
      render_order(t(structure.fetch(:message, "billie.modules.sidebar.saved"), name: structure[:name]))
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

    # {"order" => [...], "layout" => layout or nil (unchanged), :message, :name} for the request; nil when invalid.
    def requested_structure
      if params[:category_action].present?
        change = case params[:category_action].to_s
        when "create" then {"type" => "create", "id" => new_category_id, "name" => params[:name].to_s}
        when "rename" then {"type" => "rename", "id" => params[:category].to_s, "name" => params[:name].to_s}
        when "delete" then {"type" => "delete", "id" => params[:category].to_s}
        end
        return nil unless change
        changed = layout_change(change)
        return nil unless changed
        name = (change["type"] == "delete") ? category_name(change["id"]) : ModuleCatalog.category_name(change["id"], changed["layout"]) || t("billie.modules.groups.#{change["id"]}", default: change["id"])
        changed.merge(message: "billie.modules.categories.#{change["type"]}_saved", name: name)
      elsif params[:move].present? && params[:to_category].present?
        layout_change({"type" => "move_module", "id" => params[:move].to_s, "category" => params[:to_category].to_s})&.merge(message: "billie.modules.categories.move_module_saved",
          name: category_name(params[:to_category].to_s))
      elsif params[:move_category].present?
        moved_category(params[:move_category].to_s, params[:direction].to_s)
      elsif params[:move].present?
        keys = moved(params[:move].to_s, params[:direction].to_s)
        keys && {"order" => keys, "layout" => nil}
      else
        keys = Array(params[:module_keys]).map(&:to_s)
        return nil unless keys.all? { |id| ModuleCatalog.find(id)&.available? } && keys.uniq.length == keys.length
        {"order" => keys, "layout" => dragged_category_order}
      end
    end

    # A structure change applied to the saved structure; nil when it is not allowed (nothing would change).
    def layout_change(change)
      result = ModuleCatalog.change_layout(sidebar_order, sidebar_layout, change)
      return nil if result.fetch("layout") == sidebar_layout && result.fetch("order") == ModuleCatalog.arranged_modules(sidebar_order, sidebar_layout).map(&:id) && change["type"] != "move_category"
      result
    end

    # A drag sends the categories in their new order too. While the category order is pinned (custom
    # categories or moved features exist), it is saved in the layout; categories not shown here keep their slots.
    def dragged_category_order
      shown = Array(params[:category_order]).map(&:to_s)
      return nil if shown.empty? || sidebar_layout["order"].empty?
      all = ModuleCatalog.arrange_categories(sidebar_order, sidebar_layout).map(&:first)
      return nil unless shown.all? { |id| all.include?(id) } && shown.uniq.length == shown.length
      queue = shown.dup
      sidebar_layout.merge("order" => all.map { |id| shown.include?(id) ? queue.shift : id })
    end

    def new_category_id = "custom_#{Array.new(8) { ("a".."z").to_a.sample(random: SecureRandom) }.join}"

    # The full order on this surface: every available grouped module, category by category.
    def arranged_here = ModuleCatalog.arranged_modules(sidebar_order, sidebar_layout).select(&:available?).map(&:id)

    # One step up or down inside the feature's category; nil for an unknown id or a bad direction.
    def moved(id, direction)
      current = arranged_here
      definition = ModuleCatalog.find(id)
      return nil unless definition && current.include?(id) && %w[up down].include?(direction)
      category = ModuleCatalog.category_of(definition, sidebar_layout)
      peers = current.select { |key| ModuleCatalog.category_of(ModuleCatalog.find(key), sidebar_layout) == category }
      index = peers.index(id)
      target = (direction == "up") ? index - 1 : index + 1
      return current unless target.between?(0, peers.length - 1)
      a, b = current.index(peers[index]), current.index(peers[target])
      current.tap { |list| list[a], list[b] = list[b], list[a] }
    end

    # One step up or down for a whole category among the categories shown here (the customization list).
    def moved_category(group, direction)
      arranged = ModuleCatalog.arrange_categories(sidebar_order, sidebar_layout)
      shown = customizable_categories(arranged).map(&:first)
      index = shown.index(group)
      return nil unless index && %w[up down].include?(direction)
      target = (direction == "up") ? index - 1 : index + 1
      return {"order" => arranged_here, "layout" => nil} unless target.between?(0, shown.length - 1)
      position = arranged.index { |id, _| id == shown[target] }
      ModuleCatalog.change_layout(sidebar_order, sidebar_layout, {"type" => "move_category", "id" => group, "index" => position})
    end

    # Shows or hides every available feature of one category (the category checkbox; partly shown
    # categories display as mixed). Only the sidebar changes, as for a single feature.
    def update_category
      group = params[:id].to_s
      category = library_categories.find { |id, _| id == group }
      return refuse(:unknown, :not_found) unless category
      visible = requested_visibility
      return refuse(:invalid, :unprocessable_entity) if visible.nil?
      ids = category.last.select(&:available?).map(&:id)
      ModulePreference.set_many!(user: current_user, module_keys: ids, sidebar_visible: visible)
      name = category_name(group)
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
        @sidebar_order_row = order
        @sidebar_order = order&.module_keys || []
        @sidebar_order_revision = order&.revision || 0
        @sidebar_layout = order&.normalized_layout || ModuleCatalog.empty_layout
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
