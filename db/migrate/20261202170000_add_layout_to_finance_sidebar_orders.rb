# A person's sidebar category structure (2026-12-02): custom categories, renamed categories and features
# moved to another category, stored with the saved sidebar order so one revision covers both and they
# synchronize together (Finance::SidebarOrder, Finance::ModulePreferenceSync). Overrides only: the default
# {} means the catalog structure, so every existing row keeps exactly what it shows today. Additive; no
# existing row or column changes. Navigation only: it never decides whether a feature works.
class AddLayoutToFinanceSidebarOrders < ActiveRecord::Migration[8.1]
  def change
    add_column :finance_sidebar_orders, :layout, :jsonb, null: false, default: {}
    add_check_constraint :finance_sidebar_orders, "jsonb_typeof(layout) = 'object'", name: "finance_sidebar_orders_layout_object"
  end
end
