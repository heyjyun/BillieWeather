require "test_helper"

# The contract the device outbox (clients/universal accountClassificationCache.ts) relies on when a reply is lost
# and the same change is sent again (N-H3): a create is replayed by its uuid; a revision-checked change is refused
# the second time (409 or 404), and the list then shows the state the change asked for, which is how the device
# tells "already done" from a real conflict.
class ClientClassificationReplayContractTest < ActionDispatch::IntegrationTest
  UUID = "03a276bf-3ae3-4482-a971-41204ec532c1"

  setup do
    @user = create(:onboarded_user)
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  def rows = get("/api/client/v1/account_tags", headers: @auth).then { response.parsed_body.fetch("tags") }

  test "a create sent twice with the same uuid stores one row and answers the same id" do
    ids = 2.times.map do
      post "/api/client/v1/account_tags", params: {uuid: UUID, name: "Travel"}, headers: @auth, as: :json
      assert_response :created
      response.parsed_body.fetch("id")
    end
    assert_equal 1, ids.uniq.size
    assert_equal 1, @user.finance_tags.where(name: "Travel").count
  end

  test "a rename sent twice is refused the second time and the list shows the requested name" do
    tag = Finance::Tag.create!(user_id: @user.id, name: "Trip")
    change = {revision: rows.first.fetch("revision"), name: "Travel"}
    patch "/api/client/v1/account_tags/#{tag.id}", params: change, headers: @auth, as: :json
    assert_response :success
    patch "/api/client/v1/account_tags/#{tag.id}", params: change, headers: @auth, as: :json
    assert_response :conflict
    assert_equal "changed", response.parsed_body.fetch("error")
    assert_equal ["Travel"], rows.pluck("name")
  end

  test "a second device's rename against the revision it reviewed is refused and the first device's name stays" do
    tag = Finance::Tag.create!(user_id: @user.id, name: "Trip")
    reviewed = rows.first.fetch("revision")
    patch "/api/client/v1/account_tags/#{tag.id}", params: {revision: reviewed, name: "Travel"}, headers: @auth, as: :json
    assert_response :success
    patch "/api/client/v1/account_tags/#{tag.id}", params: {revision: reviewed, name: "Holiday"}, headers: @auth, as: :json
    assert_response :conflict
    assert_equal "Travel", tag.reload.name
  end

  test "a merge or a removal sent twice answers 404 the second time; the source is gone and the target remains" do
    source = Finance::Tag.create!(user_id: @user.id, name: "Old")
    target = Finance::Tag.create!(user_id: @user.id, name: "Kept")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD")
    account.tag_ids = [source.id]
    by_id = rows.index_by { |row| row.fetch("id") }
    merge = {revision: by_id.fetch(source.id).fetch("revision"), target_id: target.id, target_revision: by_id.fetch(target.id).fetch("revision")}
    post "/api/client/v1/account_tags/#{source.id}/merge", params: merge, headers: @auth, as: :json
    assert_response :success
    post "/api/client/v1/account_tags/#{source.id}/merge", params: merge, headers: @auth, as: :json
    assert_response :not_found
    assert_equal [target.id], rows.pluck("id")
    assert_equal [target.id], account.reload.tag_ids

    removal = {revision: rows.first.fetch("revision")}
    delete "/api/client/v1/account_tags/#{target.id}", params: removal, headers: @auth, as: :json
    assert_response :no_content
    delete "/api/client/v1/account_tags/#{target.id}", params: removal, headers: @auth, as: :json
    assert_response :not_found
    assert_empty rows
  end
end
