module DemoStudio
  # "Today" for a Demo workspace's synthetic data owner (docs/architecture/demo-data-studio.md › Workspace switcher).
  #
  # A workspace holds history up to its fixed as_of (the library's is 2026-11-30). If the product used the real
  # calendar date, every "this month" view (Overview, Reports, Budgets, exports) would open on an empty month and
  # forecasts would start after the data ends. So for a synthetic workspace user the finance product's today is the
  # workspace's as_of: the dataset is shown as of the day it describes. Every other account is unaffected.
  module Clock
    module_function

    # The workspace's as_of for a synthetic workspace user, else nil (use the real date).
    def today_for(user)
      return nil unless user.is_a?(User) && user.persisted? && Workspaces.synthetic?(user)
      Workspace.where(workspace_user_id: user.id).pick(:as_of)
    end

    # Prepended to User (config/initializers/demo_studio.rb). Ordinary accounts never query anything extra:
    # today_for returns before touching the database unless the address is a synthetic workspace address.
    module UserToday
      def finance_today(now = Time.current)
        @demo_studio_today = Clock.today_for(self) unless defined?(@demo_studio_today)
        @demo_studio_today || super
      end

      def reload(*)
        remove_instance_variable(:@demo_studio_today) if defined?(@demo_studio_today)
        super
      end
    end
  end
end
