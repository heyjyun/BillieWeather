require "test_helper"

class ClientAccountClassificationRevisionTest < ActionDispatch::IntegrationTest
  setup do
    @owner = create(:onboarded_user)
    token, = ClientApi::SessionToken.issue(@owner)
    @headers = {"Authorization" => "Bearer #{token}"}
  end

  test "native clients conditionally download their own collection, retry a create and refuse stale edits" do
    %w[user_institutions account_tags account_categories].each do |kind|
      path = "/api/client/v1/#{kind}"
      uuid = SecureRandom.uuid
      post path, headers: @headers, params: {name: "Travel", uuid: uuid}, as: :json
      assert_response :created
      original = response.parsed_body
      post path, headers: @headers, params: {name: "Travel", uuid: uuid}, as: :json
      assert_response :created
      assert_equal original, response.parsed_body
      get path, headers: @headers
      assert_response :success
      get path, headers: @headers.merge("If-None-Match" => response.headers.fetch("ETag"))
      assert_response :not_modified
      patch "#{path}/#{original.fetch("id")}", headers: @headers, params: {name: "New name", revision: original.fetch("revision")}, as: :json
      assert_response :success
      updated = response.parsed_body
      delete "#{path}/#{original.fetch("id")}", headers: @headers, params: {revision: original.fetch("revision")}, as: :json
      assert_response :conflict
      delete "#{path}/#{original.fetch("id")}", headers: @headers, params: {revision: updated.fetch("revision")}, as: :json
      assert_response :no_content
    end
  end

  test "merging never deletes itself and retains standing rules and transaction suppressions" do
    a = @owner.finance_tags.create!(name: "One")
    b = @owner.finance_tags.create!(name: "Two")
    first = @owner.finance_tag_rules.create!(tag: a, merchant_key: "coffee")
    @owner.finance_tag_rules.create!(tag: b, merchant_key: "coffee")
    extra = @owner.finance_tag_rules.create!(tag: a, merchant_key: "hotel")
    path = "/api/client/v1/account_tags/#{a.id}/merge"
    post path, headers: @headers, params: {target_id: a.id}, as: :json
    assert_response :success
    assert a.reload
    entry = Finance::Transaction.create!(user: @owner, booked_on: "2026-11-01", description: "Coffee", original_description: "Coffee", amount: "-3", category: "Uncategorized", entry_origin: "manual")
    first.suppressions.create!(user: @owner, transaction_id: entry.id)
    post path, headers: @headers, params: {target_id: b.id}, as: :json
    assert_response :success
    assert_equal b.id, extra.reload.tag_id
    assert b.tag_rules.find_by!(merchant_key: "coffee").suppressions.exists?(transaction_id: entry.id)
    assert_not Finance::Tag.exists?(a.id)
  end
end
