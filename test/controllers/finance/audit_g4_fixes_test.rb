require "test_helper"

# Moderate audit fixes PWA-079, PWA-146, PWA-151, PWA-142, PWA-006.
class FinanceAuditG4FixesTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include ActionView::Helpers::TranslationHelper

  setup do
    @user = create(:onboarded_user)
    sign_in @user
  end

  test "recurring tag filter treats percent and underscore literally and ignores array params" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    @user.finance_recurring_rules.create!(name: "Gym", frequency: "monthly", interval: 1, start_on: Date.current,
      template: {"kind" => "expense", "amount" => "10", "account_id" => account.id, "tag_names" => "fitness"})
    get finance_recurring_rules_path(format: :json, tag: "%")
    assert_response :success
    assert_empty response.parsed_body.fetch("rules"), "% must not match every rule"
    get finance_recurring_rules_path(format: :json, tag: "fit")
    assert_equal 1, response.parsed_body.fetch("rules").size
    get finance_recurring_rules_path(format: :json, tag: ["fit"])
    assert_response :success
  end

  test "apply_tag caps the number of transactions per request" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    ids = 3.times.map { |i|
      Finance::Ledger.new(@user).create(kind: "expense", amount: "5.00", account_id: account.id, booked_on: Date.current, description: "Item #{i}").id
    }
    tag = @user.finance_tags.create!(name: "Bulk")
    klass = Finance::CategoriesController
    assert_equal 500, klass::MAX_BULK_TAG_TRANSACTIONS
    klass.send(:remove_const, :MAX_BULK_TAG_TRANSACTIONS)
    klass.const_set(:MAX_BULK_TAG_TRANSACTIONS, 2)
    begin
      post finance_categories_apply_tag_path(tag.id), params: {transaction_ids: ids}
    ensure
      klass.send(:remove_const, :MAX_BULK_TAG_TRANSACTIONS)
      klass.const_set(:MAX_BULK_TAG_TRANSACTIONS, 500)
    end
    assert_response :success
    assert_equal 2, response.parsed_body["applied"]
  end

  test "local_report_time is localized per locale" do
    get finance_recurring_rules_path
    view = @controller.view_context
    time = Time.utc(2026, 11, 9, 22, 30)
    @user.update_columns(time_zone: "Pacific Time (US & Canada)")
    {"en" => "November 9, 2026, 2:30 PM PST", "ja" => "2026年11月9日 14:30 PST", "es" => "9 de noviembre de 2026, 14:30 PST"}.each do |locale, expected|
      I18n.with_locale(locale) { assert_equal expected, view.local_report_time(time, @user), locale }
    end
  end

  test "the seven previously default-only keys exist in every locale" do
    keys = %w[billie.registration.web_closed billie.knowledge.verify billie.knowledge.changed billie.knowledge.pattern
      billie.knowledge.net_outflow billie.knowledge.spending_growth billie.ledger.recurring.destination_amount_help]
    I18n.available_locales.each do |locale|
      keys.each { |key| assert I18n.exists?(key, locale, fallbacks: false), "#{key} missing in #{locale}" }
    end
  end

  test "ai_available? logs the failure class and message instead of swallowing it" do
    controller = Finance::AccountsController.new
    controller.define_singleton_method(:current_user) { User.new }
    logged = []
    Ai::Router.stub(:available?, ->(*, **) { raise "router exploded" }) do
      Rails.logger.stub(:warn, ->(message = nil, &block) { logged << (message || block&.call) }) do
        assert_equal false, controller.send(:ai_available?)
      end
    end
    assert logged.any? { |line| line.include?("RuntimeError") && line.include?("router exploded") }, logged.inspect
  end
end
