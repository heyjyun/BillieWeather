require "test_helper"

class ClientTagRulesTest < ActionDispatch::IntegrationTest
  PATH = "/api/client/v1/finance/tag-rules"

  test "merging matching category conditions keeps their suppression and active state" do
    owner = create(:onboarded_user)
    tag = Finance::Tag.create!(user: owner, name: "Study")
    from = Finance::Category.create_for!(owner, name: "Fixture Course Reading", kind: "expense")
    to = Finance::Category.create_for!(owner, name: "Fixture Course Materials", kind: "expense")
    source = Finance::TagRule.create!(user: owner, tag: tag, category: from.name)
    twin = Finance::TagRule.create!(user: owner, tag: tag, category: to.name, active: false)
    entry = Finance::Transaction.create!(user: owner, booked_on: "2026-01-01", description: "X", amount: "-2.00", category: from.name, entry_origin: "manual")
    Finance::TagRuleApplier.suppress!(user: owner, transaction: entry, tag_id: tag.id)
    from.merge_into!(to)
    assert twin.reload.active?
    assert_equal [twin.id], owner.finance_tag_rules.pluck(:id)
    assert_equal [entry.id], twin.suppressions.pluck(:transaction_id)
  end

  test "website and native use the same scoped rules and stale writes are refused" do
    user = create(:onboarded_user)
    other = create(:onboarded_user)
    tag = Finance::Tag.create!(user: user, name: "Study")
    foreign = Finance::Tag.create!(user: other, name: "Private")
    headers = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}
    get PATH
    assert_response :unauthorized
    get PATH, headers: headers
    assert_response :success
    assert_equal [tag.id.to_s], response.parsed_body["tags"].pluck("id")
    post PATH, params: {tag_rule: {tag_id: foreign.id, merchant_key: "North Books"}}, headers: headers, as: :json
    assert_response :unprocessable_entity
    post PATH, params: {tag_rule: {tag_id: tag.id, merchant_key: "North Books", category: nil}}, headers: headers, as: :json
    assert_response :created
    id = response.parsed_body["id"]
    revision = response.parsed_body["revision"]
    patch "#{PATH}/#{id}", params: {tag_rule: {active: false}, revision: revision}, headers: headers, as: :json
    assert_response :success
    refute response.parsed_body["active"]
    delete "#{PATH}/#{id}", params: {revision: revision}, headers: headers, as: :json
    assert_response :conflict
    get "/api/client/v1/finance/categories", headers: headers
    assert_response :success
    assert_equal [id], response.parsed_body.fetch("tag_rule_book").fetch("tag_rules").pluck("id")
    delete "#{PATH}/#{id}", headers: headers, as: :json
    assert_response :success
  end
end
