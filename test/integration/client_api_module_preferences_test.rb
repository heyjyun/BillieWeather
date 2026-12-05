require "test_helper"

class ClientApiModulePreferencesTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  PATH = "/api/client/v1/module_preferences"
  DEVICE_A = "1d7f90b9-bd34-4a5c-aa09-6ff7fe4ccc63"
  DEVICE_B = "2b58246f-e134-4b39-8a7a-fa2677174365"

  setup do
    @prior_flag = ENV["BILLIE_MODULE_SYNC"]
    ENV["BILLIE_MODULE_SYNC"] = "1"
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    @auth = headers_for(@user)
  end

  teardown { ENV["BILLIE_MODULE_SYNC"] = @prior_flag }

  def headers_for(user)
    token, = ClientApi::SessionToken.issue(user)
    {"Authorization" => "Bearer #{token}"}
  end

  def change(key, visible, revision = 0)
    {module_key: key, sidebar_visible: visible, expected_revision: revision}
  end

  # What apps released before 2026-11-26 send: the same choice under the legacy name.
  def legacy_change(key, visible, revision = 0)
    {module_key: key, enabled: visible, expected_revision: revision}
  end

  def request_body(*changes, device: DEVICE_A, id: SecureRandom.uuid, version: 0)
    {format: 2, device_id: device, mutation_id: id, base_server_revision: version, changes: changes}
  end

  def send_update(body, headers: @auth)
    put PATH, params: body, as: :json, headers: headers
    response.parsed_body
  end

  test "authorization and rollout flag" do
    get PATH
    assert_response :unauthorized
    send_update(request_body(change("budgets", true)), headers: {})
    assert_response :unauthorized
    ENV["BILLIE_MODULE_SYNC"] = "0"
    get PATH, headers: @auth
    assert_response :not_found
    put PATH, headers: @auth, as: :json, params: request_body(change("budgets", true))
    assert_response :not_found
  end

  test "preflight allows the native WebView origin and excludes arbitrary origins" do
    headers = {"Access-Control-Request-Method" => "PUT", "Access-Control-Request-Headers" => "authorization,content-type"}
    options PATH, headers: headers.merge("Origin" => "tauri://localhost")
    assert_equal "tauri://localhost", response.headers["Access-Control-Allow-Origin"]
    options PATH, headers: headers.merge("Origin" => "https://other.example.invalid")
    assert_nil response.headers["Access-Control-Allow-Origin"]
  end

  test "an explicit legacy value belongs to its account and another account keeps its defaults" do
    Finance::ModulePreference.set!(user: @user, module_key: "budgets", sidebar_visible: true)
    get PATH, headers: @auth
    assert_response :ok
    assert_equal @user.finance_owner_uid, response.parsed_body["account_id"]
    assert_equal 1, response.parsed_body["server_revision"]
    assert_equal [["budgets", true, true]], response.parsed_body.fetch("modules").map { |key, choice| [key, choice.fetch("sidebar_visible"), choice.fetch("enabled")] },
      "both names carry the sidebar choice, for current and older apps"
    assert_equal "no-store", response.headers["Cache-Control"]
    get PATH, params: {account_id: @user.finance_owner_uid}, headers: headers_for(@other)
    assert_equal @other.finance_owner_uid, response.parsed_body["account_id"]
    assert_empty response.parsed_body["modules"]
  end

  test "a second device sees the restored website defaults, including data management" do
    sign_in @user
    send_update(request_body(change("data_management", true), change("ai_assistant", false), change("financial_data_hub", true)))
    assert_response :ok
    assert_equal %w[ai_assistant data_management financial_data_hub], response.parsed_body.fetch("applied")
    post finance_reset_feature_library_path
    assert_redirected_to finance_feature_library_path
    get PATH, headers: headers_for(@user)
    assert_response :ok
    assert_equal [false, 2], response.parsed_body.dig("modules", "data_management").values_at("sidebar_visible", "revision")
    assert_equal [true, 2], response.parsed_body.dig("modules", "ai_assistant").values_at("sidebar_visible", "revision")
    assert_equal [false, 2], response.parsed_body.dig("modules", "financial_data_hub").values_at("sidebar_visible", "revision")
  end

  test "idempotent replay is scoped to the account and does not overwrite later changes" do
    first = request_body(change("budgets", true))
    original = send_update(first)
    assert_response :ok
    assert_equal 1, original["server_revision"]
    send_update(request_body(change("budgets", false, 1), version: 1, device: DEVICE_B))
    assert_response :ok
    assert_no_difference -> { Finance::ModulePreferenceMutation.count } do
      assert_equal original, send_update(first)
    end
    assert_equal 2, @user.finance_module_preferences.sole.revision
    assert_equal false, @user.finance_module_preferences.sole.sidebar_visible
    send_update(first.merge(changes: [change("budgets", false)]))
    assert_response :conflict
    assert_equal "mutation_reused", response.parsed_body["error"]
    send_update(first.merge(account_id: @user.finance_owner_uid), headers: headers_for(@other))
    assert_response :ok
    assert_equal true, @other.finance_module_preferences.sole.sidebar_visible
    assert_equal false, @user.finance_module_preferences.sole.sidebar_visible
  end

  test "partial conflicts preserve both different module edits and latest revision ordering" do
    send_update(request_body(change("reports", true)))
    reply = send_update(request_body(change("reports", false), change("budgets", true), device: DEVICE_B))
    assert_response :ok
    assert_equal ["budgets"], reply["applied"]
    assert_equal 2, reply["server_revision"]
    assert_equal false, reply.dig("conflicts", 0, "proposed_sidebar_visible")
    assert_equal false, reply.dig("conflicts", 0, "proposed_enabled")
    assert_equal true, reply.dig("conflicts", 0, "current", "sidebar_visible")
    assert_equal DEVICE_A, reply.dig("modules", "reports", "updated_by_device_id")
    assert_equal DEVICE_B, reply.dig("modules", "budgets", "updated_by_device_id")
    resolved = send_update(request_body(change("reports", false, 1), device: DEVICE_B, version: 2))
    assert_equal 3, resolved["server_revision"]
    assert_equal false, resolved.dig("modules", "reports", "sidebar_visible")
  end

  test "older apps that send `enabled` still sync; the same mutation replays under either name" do
    id = SecureRandom.uuid
    legacy = send_update(request_body(legacy_change("budgets", true), id: id))
    assert_response :ok
    assert_equal ["budgets"], legacy["applied"]
    assert_equal true, @user.finance_module_preferences.sole.sidebar_visible
    assert_equal legacy, send_update(request_body(change("budgets", true), id: id)), "same choice, same digest"
    send_update(request_body({module_key: "budgets", sidebar_visible: false, enabled: true, expected_revision: 1}, version: 1))
    assert_response :unprocessable_entity, "the two names disagreeing is refused"
    send_update(request_body({module_key: "budgets", expected_revision: 1}, version: 1))
    assert_response :unprocessable_entity
  end

  test "bad payload and modules unavailable on the app write nothing" do
    ["unknown", "settings", "goals", "forecast"].each do |key|
      assert_no_difference -> { Finance::ModulePreference.count + Finance::ModulePreferenceMutation.count } do
        send_update(request_body(change("reports", true), change(key, true)))
      end
      assert_response :unprocessable_entity
    end
    [
      request_body(change("budgets", "true")),
      request_body(change("budgets", true, -1)),
      request_body(change("budgets", true), change("budgets", false)),
      request_body(change("budgets", true), id: "not-a-uuid"),
      request_body(*Array.new(21) { change("budgets", true) }),
      request_body
    ].each do |body|
      send_update(body)
      assert_response :unprocessable_entity
    end
    assert_empty @user.finance_module_preferences
  end

  test "web reads native preferences and rejects an older rendered revision" do
    sign_in @user
    get finance_feature_library_path
    assert_select "#module-budgets input[name=expected_revision][value='0']"
    send_update(request_body(change("budgets", true)))
    patch finance_feature_library_module_path("budgets"), params: {sidebar_visible: "0", expected_revision: 0}, as: :json
    assert_response :conflict
    assert_equal true, response.parsed_body["sidebar_visible"]
    assert_equal 1, response.parsed_body["revision"]
    patch finance_feature_library_module_path("budgets"), params: {sidebar_visible: "0", expected_revision: 1}, as: :json
    assert_response :ok
    get PATH, headers: @auth
    assert_equal false, response.parsed_body.dig("modules", "budgets", "sidebar_visible")
    assert_nil response.parsed_body.dig("modules", "budgets", "updated_by_device_id")
  end

  test "a visibility change leaves representative financial records in place" do
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic wallet", account_type: "cash", currency: "USD")
    tx = Finance::Ledger.new(@user).create(account_id: account.id, booked_on: Date.current, description: "Synthetic", amount: "-12.34", kind: "expense")
    records = [Finance::Transaction.find(tx.id).attributes, Finance::Statement.where(user: @user).count]
    reply = send_update(request_body(change("transactions", false)))
    assert_equal ["transactions"], reply["applied"]
    assert_equal records, [Finance::Transaction.find(tx.id).attributes, Finance::Statement.where(user: @user).count]
  end

  def order_body(keys, expected, device: DEVICE_A, id: SecureRandom.uuid, changes: [])
    {format: 2, device_id: device, mutation_id: id, base_server_revision: 0, changes: changes, sidebar_order: {module_keys: keys, expected_revision: expected}}
  end

  test "sidebar order: reported as null until saved, then synced with its own revision" do
    get PATH, headers: @auth
    assert_nil response.parsed_body.fetch("sidebar_order")

    reply = send_update(order_body(%w[accounts ai_assistant], 0))
    assert_response :success
    assert_equal true, reply["order_applied"]
    assert_equal %w[accounts ai_assistant], reply.dig("sidebar_order", "module_keys")
    assert_equal 1, reply.dig("sidebar_order", "revision")
    assert_equal DEVICE_A, reply.dig("sidebar_order", "updated_by_device_id")
    assert_equal 1, reply["server_revision"]

    # Another device sees it; the website applies it too.
    get PATH, headers: @auth
    assert_equal %w[accounts ai_assistant], response.parsed_body.dig("sidebar_order", "module_keys")
    assert_equal %w[ai_assistant overview], Finance::ModuleCatalog.sidebar_modules(Finance::ModuleCatalog.choices_for(@user), order: Finance::SidebarOrder.keys_for(@user)).map(&:id)
    # Other accounts are untouched.
    get PATH, headers: headers_for(@other)
    assert_nil response.parsed_body.fetch("sidebar_order")
  end

  test "sidebar order: a stale revision is a conflict that keeps the newer order" do
    send_update(order_body(%w[accounts], 0, device: DEVICE_B))
    reply = send_update(order_body(%w[overview], 0))
    assert_response :success
    assert_equal false, reply["order_applied"]
    assert_equal %w[overview], reply.dig("order_conflict", "proposed_module_keys")
    assert_equal %w[accounts], reply.dig("order_conflict", "current", "module_keys")
    assert_equal %w[accounts], Finance::SidebarOrder.keys_for(@user)
  end

  test "reordering and restoring in the app preserve the website-only module's choices" do
    sign_in @user
    show_in_sidebar!(@user, %w[transactions accounts overview categories])
    patch finance_feature_library_module_path("forecast"), params: {sidebar_visible: "1", expected_revision: 0}, as: :json
    assert_response :ok
    patch finance_sidebar_order_path, params: {module_keys: %w[accounts forecast transactions ai_assistant overview categories], expected_revision: 0}, as: :json
    assert_response :ok

    app_order = %w[categories transactions accounts ai_assistant overview]
    reply = send_update(order_body(app_order, 1))
    assert_equal true, reply["order_applied"]
    assert_equal %w[categories forecast transactions accounts ai_assistant overview], reply.dig("sidebar_order", "module_keys")
    get finance_settings_category_path("features")
    # The website shows the same saved order category by category: Forecast's category sits where Forecast is.
    assert_equal %w[categories transactions accounts forecast ai_assistant overview], css_select("#module-nav .bw-business-nav a[data-module]").map { |item| item["data-module"] }
    # Tax (in the app since 2026-12-02) is not named by this order, so it follows the categories the order names.
    assert_equal %w[financial analytics intelligence tax add_sync system], css_select("#settings-sidebar [data-category-order] > li").map { |item| item["data-category-key"] }
    assert_equal %w[categories transactions accounts fixed_assets budgets recurring forecast reports ai_assistant overview tax_overview tax_profile tax_planning tax_preparation tax_advisor tax_filing],
      css_select("#settings-sidebar li[data-module-key]").map { |item| item["data-module-key"] }.first(16)

    reply = send_update(order_body([], 2, device: DEVICE_B))
    assert_equal true, reply["order_applied"]
    assert_equal ["forecast"], reply.dig("sidebar_order", "module_keys")
    assert_equal true, reply.dig("modules", "forecast", "sidebar_visible")
    assert_equal %w[overview ai_assistant transactions accounts categories],
      Finance::ModuleCatalog.sidebar_modules(Finance::ModuleCatalog.choices_for(@user), surface: "app", order: Finance::SidebarOrder.keys_for(@user)).map(&:id)

    post finance_reset_feature_library_path
    get PATH, headers: @auth
    assert_equal [], response.parsed_body.dig("sidebar_order", "module_keys")
    assert_equal false, response.parsed_body.dig("modules", "forecast", "sidebar_visible")
  end

  test "sidebar order: a retry with the same mutation id is answered once; order and choices can go together" do
    id = SecureRandom.uuid
    first = send_update(order_body(%w[categories], 0, id: id, changes: [change("budgets", true)]))
    again = send_update(order_body(%w[categories], 0, id: id, changes: [change("budgets", true)]))
    assert_equal first, again
    assert_equal ["budgets"], first["applied"]
    assert_equal 1, Finance::SidebarOrder.revision_for(@user)
    assert_equal 2, first["server_revision"]
  end

  test "sidebar order: invalid lists are refused and nothing is stored" do
    [%w[accounts accounts], %w[forecast], %w[crypto_wallets], %w[goals], "accounts", [1]].each do |keys|
      put PATH, params: order_body(keys, 0), as: :json, headers: @auth
      assert_response :unprocessable_entity, keys.inspect
    end
    put PATH, params: request_body.merge(changes: []), as: :json, headers: @auth
    assert_response :unprocessable_entity, "no change and no order"
    assert_equal 0, Finance::SidebarOrder.count
  end

  test "older apps that never send an order keep working and see the new field as extra data" do
    reply = send_update(request_body(legacy_change("budgets", true)))
    assert_equal ["budgets"], reply["applied"]
    assert_nil reply["order_applied"]
    assert reply.key?("sidebar_order")
  end

  # Category structure (2026-12-02): custom categories, names and moved features travel with the order.
  TRAVEL = "custom_travelaa"

  def layout_body(keys, expected, layout, device: DEVICE_A, id: SecureRandom.uuid)
    order_body(keys, expected, device: device, id: id).tap { |body| body[:sidebar_order][:layout] = layout }
  end

  test "category structure: saved with the order under one revision and seen by the website and other devices" do
    layout = {custom: [{id: TRAVEL, name: "Travel"}], names: {financial: "Money"}, assign: {budgets: TRAVEL}, order: [TRAVEL, "intelligence", "financial"]}
    reply = send_update(layout_body(%w[overview budgets], 0, layout))
    assert_equal true, reply["order_applied"]
    assert_equal 1, reply.dig("sidebar_order", "revision")
    assert_equal [{"id" => TRAVEL, "name" => "Travel"}], reply.dig("sidebar_order", "layout", "custom")
    assert_equal({"budgets" => TRAVEL}, reply.dig("sidebar_order", "layout", "assign"))

    get PATH, headers: headers_for(@user)
    assert_equal "Money", response.parsed_body.dig("sidebar_order", "layout", "names", "financial")

    # The website shows it: Budget under Travel, first; Money renamed.
    show_in_sidebar!(@user, %w[budgets transactions])
    sign_in @user
    get finance_settings_category_path("features")
    assert_equal [TRAVEL, "intelligence", "financial"], css_select("#module-nav [data-nav-group]").map { |node| node["data-nav-group"] }
    assert_equal ["Travel", "Money"], css_select("#module-nav .bw-nav-group-title").map(&:text).values_at(0, 2)
    assert_equal %w[budgets overview ai_assistant transactions], css_select("#module-nav .bw-business-nav a[data-module]").map { |item| item["data-module"] }
  end

  test "category structure: an order without a layout (older apps) keeps the saved structure; a stale one conflicts" do
    send_update(layout_body(%w[budgets], 0, {custom: [{id: TRAVEL, name: "Travel"}], assign: {budgets: TRAVEL}}))
    reply = send_update(order_body(%w[accounts budgets], 1, device: DEVICE_B))
    assert_equal true, reply["order_applied"]
    assert_equal({"budgets" => TRAVEL}, reply.dig("sidebar_order", "layout", "assign"))

    stale = send_update(layout_body(%w[accounts], 1, {}))
    assert_equal false, stale["order_applied"]
    assert_equal({"custom" => [], "names" => {}, "assign" => {}, "order" => []}, stale.dig("order_conflict", "proposed_layout"))
    assert_equal({"budgets" => TRAVEL}, Finance::SidebarOrder.layout_for(@user)["assign"])
  end

  test "category structure: invalid parts are dropped, a non-object is refused, restoring defaults clears it" do
    reply = send_update(layout_body(%w[budgets], 0, {custom: [{id: "custom_BAD", name: "x"}, {id: TRAVEL, name: "  "}], assign: {budgets: "custom_notthere"}, names: {tax: "x" * 41}}))
    assert_equal true, reply["order_applied"]
    assert_equal({"custom" => [], "names" => {}, "assign" => {}, "order" => []}, reply.dig("sidebar_order", "layout"))

    put PATH, params: layout_body(%w[budgets], 1, ["nope"]), as: :json, headers: @auth
    assert_response :unprocessable_entity

    send_update(layout_body(%w[budgets], 1, {custom: [{id: TRAVEL, name: "Travel"}]}))
    sign_in @user
    post finance_reset_feature_library_path, params: {scope: "structure"}
    assert_equal({}, Finance::SidebarOrder.find_by(user_id: @user.id).layout)
  end

  test "a mutation stored before the layout existed is still recognized when the app retries it" do
    id = SecureRandom.uuid
    # The request hash as servers before 2026-12-02 computed it: the order was [keys, expected_revision].
    digest = Digest::SHA256.hexdigest(JSON.generate([DEVICE_A, 0, [], [%w[categories], 0]]))
    Finance::ModulePreferenceMutation.create!(user: @user, mutation_id: id, device_id: DEVICE_A, request_hash: digest, result: {"stored" => true})
    assert_equal({"stored" => true}, send_update(order_body(%w[categories], 0, id: id)))
    assert_response :success
  end
end
