require "test_helper"

class CategoryQueryScopeTest < ActiveSupport::TestCase
  Step = Data.define(:params)
  HANDLERS = [BillieCommand::Handlers::TransactionQuery, BillieCommand::Handlers::BudgetQuery].freeze

  setup do
    @user = create(:onboarded_user)
    @names = ["Workshop travel", "Workshop supplies"]
    account = @user.finance_bank_accounts.create!(manual: true, name: "Workshop", account_type: "checking", currency: "USD")
    @names.each do |name|
      @user.finance_categories.create!(name: name, category_kind: "expense")
      @user.finance_budgets.create!(period: "month", category: name, amount: 100)
      @user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: "-5.00",
        booked_on: @user.finance_today, description: name, category: name, category_source: "user")
    end
    @context = BillieCommand::ContextBuilder.new(@user).build(locale: "en")
    @resolver = BillieCommand::Execution::EntityResolver.new(@user, @context)
  end

  test "explicit ambiguous or unknown category requests clarification before returning financial results" do
    HANDLERS.each do |handler|
      ambiguous = run_query(handler, {"category" => "Workshop"})
      missing = run_query(handler, {"category" => "Absent category"})
      [ambiguous, missing].each do |outcome|
        assert_nil outcome.card
        assert_equal "category", outcome.clarifications.sole[:field]
        assert_equal "category_unknown", outcome.clarifications.sole[:code]
      end
      assert_equal @names.sort, ambiguous.clarifications.sole[:options].pluck(:value).sort
    end
  end

  test "absent filter includes both records and an exact selection includes just its match" do
    HANDLERS.each do |handler|
      all = run_query(handler, {}).card
      assert_equal 2, all[:count]
      @names.each do |name|
        result = run_query(handler, {"category" => name}).card
        assert_equal 1, result[:count]
        assert_equal name, result[:items].sole[:label]
      end
    end
  end

  private

  def run_query(handler, params)
    handler.new(user: @user, context: @context, resolver: @resolver, urls: ->(name, **) { "/#{name}" }).run(Step.new(params))
  end
end
