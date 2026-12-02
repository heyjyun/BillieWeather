require "test_helper"

# Billie in Tax for the apps (POST /api/client/v1/tax/assistant and …/confirm): bearer auth, same contract as the
# website, answers never write, proposals need confirmation, edits are re-validated, another account is unreachable.
class ClientApiTaxAssistantTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"

  setup do
    @user = create(:onboarded_user, email: "tax-app@example.com", password: PASSWORD, password_confirmation: PASSWORD)
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def workspace = Tax::WorkspaceStore.new(@user).load

  test "requires a valid token" do
    post "/api/client/v1/tax/assistant", params: {text: "How much will I owe?"}, as: :json
    assert_response :unauthorized
  end

  test "answers in the requested language without writing; actions return an editable proposal" do
    post "/api/client/v1/tax/assistant", params: {text: "还缺哪些信息？", year: 2025, locale: "zh-CN", ai_consent: false}, headers: @auth, as: :json
    assert_response :success
    body = response.parsed_body
    assert_equal "answer", body["kind"]
    assert_equal I18n.t("billie.tax.common.disclaimer", locale: "zh-CN"), body.dig("answer", "disclaimer")
    assert_equal 0, body["revision"]

    post "/api/client/v1/tax/assistant", params: {text: "I live in the US and I started freelancing", year: 2025}, headers: @auth, as: :json
    body = response.parsed_body
    assert_equal "proposal", body["kind"]
    proposal = body["proposal"]
    assert_equal "profile.update", proposal["action"]
    assert proposal["items"].all? { |item| item.key?("ref") && item.key?("type") && item.key?("value") }
    assert_nil Tax::Profile.new(workspace, tax_year: 2025).value("income.self_employment")

    post "/api/client/v1/tax/assistant/#{proposal["id"]}/confirm", params: {revision: body["revision"], items: [{ref: "residency.country", value: "ZZ", selected: true}]}, headers: @auth, as: :json
    assert_response :unprocessable_entity, "an invalid edited value is refused"
    post "/api/client/v1/tax/assistant/#{proposal["id"]}/confirm", params: {revision: body["revision"], items: [{ref: "residency.country", value: "US", selected: true}]}, headers: @auth, as: :json
    assert_response :success
    assert_equal "applied", response.parsed_body["kind"]
    assert Tax::Profile.new(workspace, tax_year: 2025).true?("income.self_employment")
  end

  test "a stale revision gets 409 and another account's proposal is not found" do
    Tax::WorkspaceStore.new(@user).update(action: "x") { |_| nil }
    post "/api/client/v1/tax/assistant", params: {text: "I started freelancing", revision: 0}, headers: @auth, as: :json
    assert_response :conflict
    other = create(:onboarded_user)
    theirs = Tax::WorkspaceStore.new(other).update(action: "x") do |ws|
      Tax::Proposals.create!(ws, subject_id: ws.active_subject["id"], tax_year: 2025, changes: [{"key" => "income.rental", "value" => true}], source: "language")
    end
    post "/api/client/v1/tax/assistant/#{theirs["id"]}/confirm", params: {items: []}, headers: @auth, as: :json
    assert_response :not_found
    assert_nil Tax::Profile.new(Tax::WorkspaceStore.new(other).load, tax_year: 2025).value("income.rental")
  end
end
