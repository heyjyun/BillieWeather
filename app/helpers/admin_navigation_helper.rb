# Support Admin navigation (docs/operations/ADMIN_FEATURE_INVENTORY.md): one list drives the Support Admin sidebar
# and the home page cards, so every completed admin page is reachable from the interface instead of a typed URL.
# Navigation only: every page still checks User#developer? on the server (Admin::BaseController, DemoStudio::Access)
# and answers 404 to everyone else; this list is rendered only inside the admin area.
module AdminNavigationHelper
  AdminNavEntry = Data.define(:id, :label, :description, :path, :icon, :active)

  def admin_navigation_entries
    path = controller_path
    entries = [
      entry(:overview, admin_root_path, "dashboard", path == "admin/home", label: t("billie.community.nav.overview")),
      entry(:community, admin_community_path, "users", path.start_with?("admin/community"), label: t("billie.community.nav.admin")),
      entry(:account_sync, admin_account_sync_path, "repeat", path == "admin/account_sync"),
      entry(:ai_catalog, admin_ai_catalog_path, "insights", path == "admin/ai_catalog", label: t("billie.ai.admin.title")),
      entry(:payment_methods, admin_payment_methods_path, "qr", path == "admin/payment_methods", label: t("billie.community.nav.payment_methods")),
      entry(:login_history, admin_login_history_path, "lock", path == "admin/login_history"),
      entry(:insight_metrics, admin_insight_metrics_path, "chart", path == "admin/insight_metrics"),
      (entry(:billie_credits, admin_billie_credits_path, "wallet", path == "admin/billie_credits") if billie_credits_admin_ready?),
      entry(:command_intelligence, admin_command_intelligence_path, "target", path == "admin/command_intelligence", label: t("billie_command.admin.nav")),
      (entry(:feedback_triage, admin_feedback_triage_path, "file_check", path == "admin/feedback_triage") if feedback_triage_ready?),
      (entry(:demo_studio, demo_studio_root_path, "flask", path.start_with?("demo_studio/")) if DemoStudio::Access.authorized?(current_user))
    ]
    entries.compact
  end

  private

  def entry(id, path, icon, active, label: nil)
    AdminNavEntry.new(id: id, label: label || t("billie.admin_nav.#{id}.label"), description: t("billie.admin_nav.#{id}.description"),
      path: path, icon: icon, active: active)
  end

  # Billie Credits routes exist only while BillieCredits::Feature is on (config/routes/billie_credits.rb).
  def billie_credits_admin_ready? = BillieCredits::Feature.enabled? && respond_to?(:admin_billie_credits_path)

  # Feedback triage appears once its implementation has landed: the route, the flag and the reports table.
  def feedback_triage_ready?
    respond_to?(:admin_feedback_triage_path) && defined?(Feedback::Flag) && Feedback::Flag.enabled? &&
      defined?(Feedback::Report) && Feedback::Report.table_exists?
  end
end
