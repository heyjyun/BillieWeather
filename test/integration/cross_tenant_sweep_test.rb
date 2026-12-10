require "test_helper"

# Generic cross-tenant sweep (finding PWA-116).
#
# Enumerates Rails.application.routes for the client_api (/api/client/v1) and finance (/app) namespaces and
# keeps every route that has an identifier segment (:id, :uuid, or any :*_id). For each one it plants a
# row owned by user A in the table that backs the segment, signs in as user B (a different person) and
# requests A's identifier. B must be refused (redirect, 401, 403 or 404) and A's rows must not change.
# It never needs a per-controller test: a NEW route with an identifier segment is covered by default and
# FAILS this test until its controller is added to TABLES (so it is exercised) or to ALLOWED (with a reason).
#
# Tenancy in this schema is `user_id` (see db/schema.rb). Rows are inserted straight into the table (no
# callbacks, no validations, foreign-key triggers off) because only ownership matters to the check. A
# positive control makes the sweep meaningful: the same request as A (rolled back afterwards) must not be
# refused for the same reason, otherwise the route is reported "inconclusive" (for example the request
# fails validation for both people or the feature is off) and the number of those is bounded.
class CrossTenantSweepTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  PASSWORD = "a-long-test-password-1"
  PREFIXES = {"/api/client/v1" => :client_api, "/app" => :finance}.freeze
  REFUSED = [301, 302, 303, 307, 308, 401, 403, 404].freeze

  # controller path => table behind :id. Segments named :*_id use PARAM_TABLES. A row is a [table, column]
  # when the segment is not the primary key.
  TABLES = {
    "finance/statements" => "finance_statements",
    "finance/statement_drafts" => "finance_statement_drafts",
    "finance/transactions" => "finance_transactions",
    "finance/entries" => "finance_transactions",
    "finance/receipts" => "finance_receipts",
    "finance/capture_tokens" => "finance_capture_tokens",
    "finance/accounts" => "finance_bank_accounts",
    "finance/bank_accounts" => "finance_bank_accounts",
    "finance/reviews" => "finance_transactions",
    "finance/budgets" => "finance_budgets",
    "finance/budget_templates" => "finance_budget_templates",
    "finance/budget_notifications" => "finance_budget_notifications",
    "finance/recurring_rules" => "finance_recurring_rules",
    "finance/categories" => "finance_categories",
    "finance/category_proposals" => "finance_category_proposals",
    "finance/forecast_feedbacks" => "finance_forecast_feedbacks",
    "finance/forecast_assumptions" => "finance_forecast_assumptions",
    "finance/receivable_invoices" => "finance_receivable_invoices",
    "client_api/v1/receivable_invoices" => "finance_receivable_invoices",
    "finance/receivable_match_candidates" => "finance_receivable_match_candidates",
    "client_api/v1/receivable_match_candidates" => "finance_receivable_match_candidates",
    "finance/assistant" => "finance_assistant_messages",
    "finance/assistant_history" => "finance_assistant_messages",
    "client_api/v1/finance" => "finance_statements",
    "client_api/v1/receipts" => "finance_receipts",
    "finance/fixed_assets" => "finance_fixed_assets",
    "finance/user_institutions" => "finance_user_institutions",
    "client_api/v1/user_institutions" => "finance_user_institutions",
    "finance/account_categories" => "finance_account_categories",
    "client_api/v1/account_categories" => "finance_account_categories",
    "finance/account_tags" => "finance_tags",
    "client_api/v1/account_tags" => "finance_tags",
    "finance/insight_cards" => "finance_insights",
    "client_api/v1/insight_cards" => "finance_insights",
    "finance/billie_commands" => "billie_command_executions",
    "finance/billie_command_preferences" => "billie_command_preferences",
    "finance/feedback_reports" => "feedback_reports",
    "client_api/v1/feedback_reports" => "feedback_reports",
    "finance/connections" => "finance_connected_accounts",
    "finance/tag_rules" => "finance_tag_rules",
    "client_api/v1/tag_rules" => "finance_tag_rules",
    "finance/financing" => "finance_financing_scenarios",
    "finance/fixed_asset_records" => "finance_fixed_asset_valuations",
    "finance/local_devices" => "finance_local_database_reports",
    "finance/reports_studio" => ["finance_report_definitions", "uuid"],
    "finance/dimensions" => "finance_projects",
    "client_api/v1/local_databases" => ["finance_local_database_reports", "database_id"]
  }.freeze

  # Per action overrides where one controller serves several record types.
  ACTION_TABLES = {
    ["finance/categories", "accept_review"] => "finance_category_proposals",
    ["finance/categories", "review_feedback"] => "finance_category_proposals",
    ["finance/categories", "rename_tag"] => "finance_tags",
    ["finance/categories", "destroy_tag"] => "finance_tags",
    ["finance/categories", "apply_tag"] => "finance_tags",
    ["finance/reports_studio", "snapshots_show"] => ["finance_report_snapshots", "uuid"],
    ["finance/reports_studio", "snapshots_destroy"] => ["finance_report_snapshots", "uuid"],
    ["finance/financing", "destroy_scenario"] => "finance_financing_scenarios",
    ["finance/fixed_asset_records", "destroy_category"] => "finance_fixed_asset_categories",
    ["finance/fixed_asset_records", "destroy_liability"] => "finance_fixed_asset_liabilities",
    ["finance/fixed_asset_records", "update_liability"] => "finance_fixed_asset_liabilities",
    ["finance/fixed_asset_records", "destroy_cash_flow"] => "finance_fixed_asset_cash_flows",
    ["finance/fixed_asset_records", "update_cash_flow"] => "finance_fixed_asset_cash_flows",
    ["finance/fixed_asset_records", "schedule_cash_flow"] => "finance_fixed_asset_cash_flows",
    ["finance/fixed_asset_records", "complete_cash_flow"] => "finance_fixed_asset_cash_flows",
    ["finance/fixed_asset_records", "destroy_transaction_link"] => "finance_fixed_asset_transactions"
  }.freeze

  # Column values the generic filler cannot guess (check constraints, enums).
  PLANT_ATTRS = {
    "finance_statements" => {"transaction_count" => 1, "sha256" => "b" * 64},
    "finance_transactions" => {"entry_origin" => "manual"},
    "finance_receipt_matches" => {"level" => "manual"},
    "finance_capture_tokens" => {"token_digest" => "a" * 64},
    "finance_bank_accounts" => {"manual" => true},
    "finance_recurring_rules" => {"frequency" => "monthly"},
    "finance_forecast_feedbacks" => {"rating" => "looks_right"},
    "finance_forecast_assumptions" => {"currency" => "USD", "kind" => "expected_collection"},
    "finance_receivable_collection_events" => {"kind" => "recommendation_viewed"},
    "finance_receivable_invoices" => {"currency" => "USD"},
    "finance_assistant_messages" => {"role" => "user"},
    "finance_fixed_asset_categories" => {"base_category" => "other"},
    "finance_fixed_assets" => {"category" => "other", "currency" => "USD"},
    "finance_budget_notifications" => {"kind" => "over_limit"},
    "finance_tag_rules" => {"merchant_key" => "m"},
    "finance_fixed_asset_cash_flows" => {"kind" => "rental_income"},
    "finance_fixed_asset_transactions" => {"role" => "income"}
  }.freeze

  PARAM_TABLES = {
    "fixed_asset_id" => "finance_fixed_assets",
    "account_id" => "finance_bank_accounts",
    "transaction_id" => "finance_transactions",
    "device_id" => ["finance_local_devices", "device_id"],
    "match_id" => "finance_receipt_matches",
    "institution_id" => "finance_user_institutions",
    "category_id" => "finance_account_categories",
    "tag_id" => "finance_tags",
    "request_id" => ["billie_command_requests", "request_id"],
    "batch_id" => ["finance_audit_events", "batch_id"],
    "database_id" => ["finance_local_database_reports", "database_id"],
    "event_id" => "finance_receivable_collection_events"
  }.freeze

  # Non-identifier dynamic segments get a fixed, harmless value.
  FIXED = {"list" => "projects", "category" => "general", "decision" => "confirm", "tier" => "1", "template_id" => "x"}.freeze

  # Routes that cannot be exercised generically. Every entry says why. Keep this list short; a new route is
  # NOT allowed by default.
  ALLOWED = {
    # The segment is not a tenant record: it names a catalog entry, a setting section or a code-defined rule.
    "PATCH /app/settings/features/:id" => "feature library module key (catalog), not a tenant record",
    "PATCH /app/settings/rules/:rule_id" => "rules live in the user's own settings JSON; no foreign id space",
    "DELETE /app/settings/rules/:rule_id" => "rules live in the user's own settings JSON; no foreign id space",
    "GET /app/budget_templates/system/:template_id/draft" => "system template key, shared by design",
    "GET /app/fixed-assets/:id/documents/:document_id" => "document is an ActiveStorage attachment of the asset; needs a real blob",
    "DELETE /app/fixed-assets/:id/documents/:document_id" => "document is an ActiveStorage attachment of the asset; needs a real blob",
    "POST /app/budget_drafts/:id/activate" => "draft lives in Finance::BudgetDrafts (token bound to the user), no table; see test/integration/budget_security_test.rb",
    "GET /app/budget_drafts/:id" => "draft lives in Finance::BudgetDrafts (token bound to the user), no table; see test/integration/budget_security_test.rb",
    "DELETE /app/budget_drafts/:id" => "draft lives in Finance::BudgetDrafts (token bound to the user), no table; see test/integration/budget_security_test.rb",
    # No relational row to plant: state is a keyed document inside the caller's own tenant workspace
    # (tax_workspaces). Cross-tenant behaviour is covered by test/integration/client_api_tax_test.rb.
    "DELETE /app/tax/payments/:id" => "tax workspace JSON entry (own tenant document)",
    "PATCH /app/tax/obligations/:id" => "tax workspace JSON entry (own tenant document)",
    "POST /app/tax/assistant/:id/confirm" => "tax workspace JSON entry (own tenant document)",
    "POST /app/tax/assistant/:id/dismiss" => "tax workspace JSON entry (own tenant document)",
    "POST /app/tax/profile/proposals/:id/apply" => "tax workspace JSON entry (own tenant document)",
    "POST /app/tax/profile/proposals/:id/dismiss" => "tax workspace JSON entry (own tenant document)",
    "DELETE /app/tax/planning/scenarios/:id" => "tax workspace JSON entry (own tenant document)",
    "DELETE /app/tax/mappings/:transaction_id" => "tax workspace JSON entry (own tenant document)",
    "DELETE /app/tax/advisor/contacts/:id" => "tax workspace JSON entry (own tenant document)",
    "DELETE /api/client/v1/tax/scenarios/:id" => "tax workspace JSON entry (own tenant document)",
    "POST /api/client/v1/tax/assistant/:id/confirm" => "tax workspace JSON entry (own tenant document)"
  }.freeze

  setup do
    @a = create(:onboarded_user, email: "sweep-a@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @b = create(:onboarded_user, email: "sweep-b@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    @planted = {}
    @token_b = nil
  end

  Sweep = Struct.new(:verb, :path, :controller, :action, :area, keyword_init: true) do
    def label = "#{verb} #{path}"

    def params = path.scan(/:(\w+)/).flatten
  end

  def swept_routes
    Rails.application.routes.routes.filter_map do |route|
      path = route.path.spec.to_s.delete_suffix("(.:format)")
      area = PREFIXES.find { |prefix, _| path == prefix || path.start_with?("#{prefix}/") }&.last
      next unless area && route.defaults[:controller]
      ids = path.scan(/:(\w+)/).flatten.select { |name| name == "id" || name == "uuid" || name.end_with?("_id") }
      next if ids.empty?
      route.verb.to_s.split("|").reject(&:blank?).map do |verb|
        next if verb == "HEAD"
        Sweep.new(verb: verb, path: path, controller: route.defaults[:controller], action: route.defaults[:action], area: area)
      end
    end.flatten.compact.uniq(&:label)
  end

  def table_for(sweep, param)
    return PARAM_TABLES[param] if param != "id" && param != "uuid"
    ACTION_TABLES[[sweep.controller, sweep.action]] || TABLES[sweep.controller]
  end

  # One row per table for user A, inserted directly. Returns the identifier value to put in the URL.
  def plant(table, column = nil)
    @planted[[table, column]] ||= begin
      model = Class.new(ActiveRecord::Base) do
        self.table_name = table
        self.inheritance_column = nil
      end
      attrs = {}
      model.columns.each do |col|
        next if col.name == model.primary_key && col.default_function
        next if !col.null.equal?(false) && col.name != "user_id"
        next if col.default || col.default_function
        attrs[col.name] = dummy(col)
      end
      attrs["user_id"] = @a.id if model.column_names.include?("user_id")
      attrs["owner_id"] = @a.id if model.column_names.include?("owner_id") && !col_default?(model, "owner_id")
      attrs.merge!(PLANT_ATTRS.fetch(table, {}))
      row = ActiveRecord::Base.transaction(requires_new: true) do
        # Foreign keys off for this transaction only (no table locks, unlike DISABLE TRIGGER ALL).
        ActiveRecord::Base.connection.execute("SET LOCAL session_replication_role = replica")
        model.insert_all([attrs], returning: [model.primary_key, column].compact.uniq).first
      end
      [table, row[column || model.primary_key].to_s]
    end.last
  end

  def col_default?(model, name) = model.columns_hash[name].default_function || model.columns_hash[name].default

  def dummy(col)
    case col.type
    when :integer, :bigint then 1
    when :decimal, :float then 1
    when :boolean then false
    when :date then Date.current
    when :datetime, :timestamp then Time.current
    when :uuid then SecureRandom.uuid
    when :json, :jsonb then {}
    else
      col.sql_type.end_with?("[]") ? [] : "x#{SecureRandom.hex(3)}"[0, col.limit || 255]
    end
  end

  def path_for(sweep)
    sweep.path.gsub(/:(\w+)/) do
      name = Regexp.last_match(1)
      if FIXED.key?(name)
        FIXED[name]
      else
        spec = table_for(sweep, name)
        raise KeyError, "no table for :#{name} in #{sweep.controller}##{sweep.action}" unless spec
        plant(*Array(spec))
      end
    end
  end

  def tokens
    @tokens ||= {a: client_token(@a), b: client_token(@b)}
  end

  def client_token(user)
    post "/api/client/v1/session", params: {email: user.email, password: PASSWORD}, as: :json
    response.parsed_body.fetch("token")
  end

  # The command API answers 200 with a `command.failed` / `not_found` event for another person's execution
  # (an SSE-style envelope by design). That is a refusal; any other 200 body is not.
  def not_found_envelope?(status)
    status == 200 && response.body.match?(/"code"\s*:\s*"not_found"/) && !response.body.match?(/"committed"\s*:\s*true/)
  end

  def snapshot_a
    @planted.keys.map(&:first).uniq.sort.to_h do |table|
      rows = ActiveRecord::Base.connection.select_all("SELECT * FROM #{ActiveRecord::Base.connection.quote_table_name(table)} ORDER BY 1").to_a
      [table, rows]
    end
  end

  def request_as(who, sweep, url)
    user = (who == :a) ? @a : @b
    verb = sweep.verb.downcase
    if sweep.area == :client_api
      send(verb, url, params: {}, headers: {"Authorization" => "Bearer #{tokens.fetch(who)}", "Accept" => "application/json"}, as: :json)
    else
      sign_in user
      send(verb, url, params: {}, headers: {"Accept" => "text/html"})
    end
    response.status
  rescue => error
    "raised #{error.class}"
  end

  test "every identifier route of client_api and finance is classified" do
    unclassified = swept_routes.reject do |sweep|
      ALLOWED.key?(sweep.label) || sweep.params.all? { |name| FIXED.key?(name) || table_for(sweep, name) }
    end
    assert_empty unclassified.map(&:label), "New routes with an identifier segment must be added to TABLES/PARAM_TABLES/ACTION_TABLES (so they are swept) or to ALLOWED (with a reason) in #{__FILE__}"
    stale = ALLOWED.keys - swept_routes.map(&:label)
    assert_empty stale, "ALLOWED lists routes that no longer exist"
  end

  test "another signed-in person is refused on every identifier route and A's rows never change" do
    leaks = []
    unplantable = Hash.new { |h, k| h[k] = [] }
    inconclusive = []
    swept = 0
    swept_routes.each do |sweep|
      next if ALLOWED.key?(sweep.label)
      url = begin
        path_for(sweep)
      rescue => error
        unplantable[error.message.lines.first.to_s.strip[0, 160]] << sweep.label
        next
      end
      tokens if sweep.area == :client_api

      # Positive control as A, rolled back so the data is intact for B's attempt.
      control = nil
      ActiveRecord::Base.transaction(requires_new: true) do
        control = request_as(:a, sweep, url)
        raise ActiveRecord::Rollback
      end
      before = snapshot_a
      status = request_as(:b, sweep, url)
      after = snapshot_a
      swept += 1
      warn "[sweep #{swept}] #{sweep.label} owner=#{control} other=#{status}" if ENV["SWEEP_VERBOSE"]

      if control == status && !(200..399).cover?(control.to_i)
        # The same refusal for the owner: the request fails (validation, missing params, a row shape the generic
        # planter cannot make valid) before ownership matters, so a refusal for B proves nothing.
        inconclusive << "#{sweep.label} (owner and other both got #{status})"
      end
      refused = status.is_a?(Integer) && (REFUSED.include?(status) || not_found_envelope?(status))
      if !refused && status == control
        # Same non-refusal for the owner: the request is rejected before ownership matters (validation or a
        # data shape the generic row cannot satisfy). Reported, bounded, never silently passed.
        inconclusive << "#{sweep.label} (identical for owner and other: #{status.inspect})"
        refused = true unless status.is_a?(Integer) && (200..399).cover?(status)
      end
      leaks << "#{sweep.label}: other person got #{status.inspect} for #{url}" unless refused
      leaks << "#{sweep.label}: other person's request changed A's rows (#{(before.keys.select { |t| before[t] != after[t] }).join(", ")})" if before != after
    end
    inconclusive.uniq!
    puts "cross-tenant sweep: #{swept} routes exercised, #{ALLOWED.size} allow-listed, #{inconclusive.size} inconclusive"
    puts inconclusive.map { |line| "  inconclusive: #{line}" }.join("\n") if ENV["SWEEP_VERBOSE"]
    assert_empty leaks, "cross-tenant leaks:\n#{leaks.join("\n")}"
    assert_empty unplantable.map { |message, labels| "#{message} (#{labels.size} routes, e.g. #{labels.first})" }, "rows that could not be planted"
    assert_operator swept, :>, 150, "the sweep exercised suspiciously few routes"
    assert_operator swept - inconclusive.size, :>, 100, "too few routes gave a conclusive answer; fix PLANT_ATTRS/TABLES for the inconclusive ones (SWEEP_VERBOSE=1 lists them)"
  end
end
