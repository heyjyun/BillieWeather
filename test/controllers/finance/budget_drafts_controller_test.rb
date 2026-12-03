require "test_helper"

# HTTP layer of Finance::BudgetDrafts: authentication, the person is always current_user, explicit
# confirmation must be a JSON true, idempotent replay, and status codes for refusals.
class Finance::BudgetDraftsControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
  end

  def plan = {name: "Groceries", method: "category", period: "month", amount: "600", lines: [{label: "Market", amount: "400"}, {label: "Bulk", amount: "150"}]}

  def json_post(path, body) = post(path, params: body, as: :json)

  test "requires sign-in" do
    json_post proposal_finance_budget_drafts_path, {plan: plan}
    assert_response :unauthorized
  end

  test "propose, confirm once, replay, undo" do
    sign_in @user
    json_post proposal_finance_budget_drafts_path, {plan: plan}
    assert_response :success
    body = response.parsed_body
    assert_equal "550.00", body.dig("preview", "totals", "planned")
    assert_equal 0, Finance::Budget.count

    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-1", confirmed: "true"}
    assert_response :unprocessable_content
    assert_equal "confirmation_required", response.parsed_body["code"], "a string is not an explicit confirmation"

    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-1", confirmed: true}
    assert_response :success
    confirmed = response.parsed_body
    assert_equal "active", confirmed.dig("budget", "status")

    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-1", confirmed: true}
    assert_response :success
    assert response.parsed_body["replayed"]
    assert_equal 1, Finance::Budget.count

    json_post undo_finance_budget_drafts_path, {undo_token: confirmed["undo_token"]}
    assert_response :success
    assert_equal 0, Finance::Budget.count
  end

  test "invalid plans are 422 with field errors" do
    sign_in @user
    json_post proposal_finance_budget_drafts_path, {plan: plan.merge(amount: "abc")}
    assert_response :unprocessable_content
    assert_includes response.parsed_body["errors"], {"field" => "amount", "code" => "invalid_amount"}
  end

  test "another user's proposal token and drafts are refused" do
    sign_in @user
    json_post proposal_finance_budget_drafts_path, {plan: plan}
    body = response.parsed_body
    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-2", confirmed: true, activate: false}
    draft = response.parsed_body["budget"]
    assert_equal "draft", draft["status"]

    sign_out @user
    sign_in @other
    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-3", confirmed: true}
    assert_response :forbidden
    get finance_budget_draft_path(draft["id"])
    assert_response :not_found
    post activate_finance_budget_draft_path(draft["id"]), params: {expected_version: draft["version"], confirmed: true}, as: :json
    assert_response :not_found
    delete finance_budget_draft_path(draft["id"]), params: {expected_version: draft["version"]}, as: :json
    assert_response :not_found
    get finance_budget_drafts_path
    assert_equal [], response.parsed_body["drafts"]
    assert_equal "draft", Finance::Budget.find(draft["id"]).status
  end

  test "saved drafts list, load, activate" do
    sign_in @user
    json_post proposal_finance_budget_drafts_path, {plan: plan}
    body = response.parsed_body
    json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-4", confirmed: true, activate: false}
    draft = response.parsed_body["budget"]
    get finance_budget_drafts_path
    assert_equal [draft["id"]], response.parsed_body["drafts"].map { |d| d["id"] }
    get finance_budget_draft_path(draft["id"])
    assert_response :success
    assert_equal "Market", response.parsed_body.dig("plan", "lines", 0, "label")
    post activate_finance_budget_draft_path(draft["id"]), params: {expected_version: draft["version"], confirmed: true}, as: :json
    assert_response :success
    assert_equal "active", Finance::Budget.find(draft["id"]).status
  end

  test "an expired proposal is 410" do
    sign_in @user
    json_post proposal_finance_budget_drafts_path, {plan: plan}
    body = response.parsed_body
    travel Finance::BudgetDrafts.ttl + 1.minute do
      json_post confirm_finance_budget_drafts_path, {token: body["token"], plan: body["plan"], idempotency_key: "web-confirm-5", confirmed: true}
      assert_response :gone
    end
    assert_equal 0, Finance::Budget.count
  end
end
