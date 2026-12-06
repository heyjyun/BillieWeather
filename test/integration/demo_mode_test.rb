require "test_helper"

# Explore Demo (Finance::DemoAccount): no registration, synthetic data per browser, nothing real reachable.
class DemoModeTest < ActionDispatch::IntegrationTest
  PAGES = {finance_dashboard_path: "overview", finance_transactions_path: "transactions", finance_accounts_path: "accounts",
           finance_ledger_report_path: "reports", finance_forecast_path: "forecast"}.freeze

  def explore
    post demo_path
    assert_redirected_to finance_dashboard_path
    User.order(:id).last
  end

  test "a visitor explores without signing up and gets their own synthetic data" do
    # The public home page no longer links the demo (incomplete, 2026-12-01); the POST endpoint itself remains.
    get billie_home_path
    assert_select "form[action='#{demo_path}'], #explore-demo", count: 0
    demo = explore
    assert demo.demo?
    assert demo.email.end_with?("@demo.billieweather.invalid")
    assert_equal 4, demo.finance_bank_accounts.count
    assert demo.finance_transactions.count >= 30
    follow_redirect!
    assert_response :success
    assert_select "#demo-banner"
    PAGES.each_key do |path|
      get send(path)
      assert_response :success, path
      assert_select "#demo-banner"
    end
    get finance_ai_assistant_path if respond_to?(:finance_ai_assistant_path)
    assert_includes [200, 302], response.status
  end

  test "each visitor is isolated, and real users' data is never visible" do
    person = create(:onboarded_user)
    account = person.finance_bank_accounts.create!(custom_name: "Private Checking", name: "Private Checking", account_type: "checking",
      opening_balance: "10", manual: true, currency: "USD", sort_order: 1)
    first = explore
    reset!
    second = explore
    assert_not_equal first.id, second.id
    get finance_accounts_path
    refute_includes response.body, "Private Checking"
    get edit_finance_account_path(first.finance_bank_accounts.first)
    assert_includes [404, 302], response.status, "another visitor's account is not reachable"
    get edit_finance_account_path(account)
    assert_includes [404, 302], response.status, "a real person's account is not reachable"
  end

  test "a demo visitor gets 404 on administrator pages even if the account were listed as an administrator" do
    demo = explore
    previous = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = demo.finance_owner_uid
    ["/supportadmin", "/supportadmin/credits", "/supportadmin/login-history", "/demo-studio"].each do |path|
      get path
      assert_response :not_found, path
    end
  ensure
    previous.nil? ? ENV.delete("BILLIE_ADMIN_OWNER_IDS") : ENV["BILLIE_ADMIN_OWNER_IDS"] = previous
  end

  test "real documents, credentials, AI and developer tools need a real account" do
    demo = explore
    file = Rack::Test::UploadedFile.new(StringIO.new("Date,Description,Amount\n2026-10-03,ZXQ,-1\n"), "text/csv", original_filename: "s.csv")
    post finance_statements_path, params: {file: file}
    assert_redirected_to new_user_registration_path
    patch password_finance_settings_path, params: {user: {current_password: "x", password: "y", password_confirmation: "y"}}
    assert_redirected_to new_user_registration_path
    previous = ENV["BILLIE_ADMIN_OWNER_IDS"]
    ENV["BILLIE_ADMIN_OWNER_IDS"] = demo.finance_owner_uid
    assert_not demo.developer?, "a demo account is never a developer, even if listed"
    ENV["BILLIE_ADMIN_OWNER_IDS"] = previous
    error = assert_raises(Ai::Error) { Ai::Policy.check!(demo, nil, nil) } # refused before anything else is consulted
    assert_equal :blocked_by_policy, error.code
    post "/api/client/v1/session", params: {email: demo.email, password: "guess"}, as: :json
    assert_response :unauthorized
  end

  test "demo creation is rate limited per network and capped" do
    # The test cache is a NullStore; count in a real store the way rate_limits_test.rb does.
    store = DemoController.cache_store
    memory = ActiveSupport::Cache::MemoryStore.new
    store.define_singleton_method(:increment) { |*args, **options| memory.increment(*args, **options) }
    5.times do
      post demo_path, env: {"REMOTE_ADDR" => "198.51.100.7"}
      assert_redirected_to finance_dashboard_path
      reset!
    end
    post demo_path, env: {"REMOTE_ADDR" => "198.51.100.7"}
    assert_redirected_to billie_home_path
    reset!
    stub_const = Finance::DemoAccount.method(:create!)
    Finance::DemoAccount.define_singleton_method(:create!) { |**| raise Finance::DemoAccount::Unavailable }
    post demo_path, env: {"REMOTE_ADDR" => "203.0.113.9"}
    assert_redirected_to billie_home_path
  ensure
    store.singleton_class.send(:remove_method, :increment) if store.singleton_class.method_defined?(:increment, false)
    Finance::DemoAccount.define_singleton_method(:create!, stub_const) if stub_const
  end

  test "expired demos are deleted with all their data; real accounts and fresh demos stay" do
    person = create(:onboarded_user)
    old = Finance::DemoAccount.create!
    old.update_columns(created_at: 2.days.ago)
    fresh = Finance::DemoAccount.create!
    assert_equal 1, Finance::DemoAccount.cleanup!
    assert_nil User.find_by(id: old.id)
    assert_equal 0, Finance::Transaction.where(user_id: old.id).count
    assert User.find_by(id: fresh.id)
    assert User.find_by(id: person.id)
  end
end
