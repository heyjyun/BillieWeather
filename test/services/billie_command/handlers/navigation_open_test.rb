require "test_helper"

# navigation.open: the Reports deep link (tab + request) that a BillieCommand client (Ask Billie, the
# AI agent) can use to open the Reports page at a specific tab, optionally running a Build-with-AI
# request immediately. Other pages are unaffected: tab/request only apply to page "reports".
class NavigationOpenTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}#{params.empty? ? "" : "?#{params.to_query}"}" }
    @validator = Execution::Validator.new(user: @user, context: @context)
  end

  def handler = NavigationOpen.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def step(parameters)
    @validator.step({"intent" => "navigation.open", "parameters" => parameters, "missing_fields" => [], "ambiguities" => []})
  end

  test "opens a page with no tab or request unchanged" do
    outcome = handler.run(step({"page" => "transactions"}))
    assert_equal "/finance_transactions", outcome.card[:url]
  end

  test "reports with no tab or request has no hash" do
    outcome = handler.run(step({"page" => "reports"}))
    assert_equal "/finance_ledger_report", outcome.card[:url]
  end

  test "reports with a tab opens that Reports Studio tab" do
    outcome = handler.run(step({"page" => "reports", "tab" => "library"}))
    assert_equal "/finance_ledger_report#library", outcome.card[:url]
  end

  test "reports with a request defaults the tab to builder and encodes the request" do
    outcome = handler.run(step({"page" => "reports", "request" => "spending by category last 3 months"}))
    assert_equal "/finance_ledger_report#builder?request=spending+by+category+last+3+months", outcome.card[:url]
  end

  test "an invalid tab is dropped by the validator and produces no hash" do
    step_raw = @validator.step({"intent" => "navigation.open", "parameters" => {"page" => "reports", "tab" => "evil"}, "missing_fields" => [], "ambiguities" => []})
    refute step_raw.params.key?("tab")
    outcome = handler.run(step_raw)
    assert_equal "/finance_ledger_report", outcome.card[:url]
  end

  test "tab and request are ignored outside the reports page" do
    outcome = handler.run(step({"page" => "transactions", "tab" => "library", "request" => "ignored"}))
    assert_equal "/finance_transactions", outcome.card[:url]
  end

  test "request text is percent-encoded, not just space-escaped" do
    outcome = handler.run(step({"page" => "reports", "request" => "rent & utilities?"}))
    assert_equal "/finance_ledger_report#builder?request=rent+%26+utilities%3F", outcome.card[:url]
  end
end
