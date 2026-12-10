require "test_helper"

# VL2-c adversarial probe for 11fa2dfc (N-H3 replay contract): the uuid replay of a create must stay inside the
# caller's own rows. Another user's uuid must neither return that user's tag nor create a second row with it.
class ClassificationReplayCrossUserProbeTest < ActionDispatch::IntegrationTest
  UUID = "5b0e2a5c-1d1e-4f53-9a77-0c3c7f6f9a10"

  def auth(user) = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(user).first}"}

  test "another user's uuid is not replayed across accounts" do
    victim = create(:onboarded_user)
    attacker = create(:onboarded_user)
    post "/api/client/v1/account_tags", params: {uuid: UUID, name: "Private"}, headers: auth(victim), as: :json
    assert_response :created
    victim_id = response.parsed_body.fetch("id")

    post "/api/client/v1/account_tags", params: {uuid: UUID, name: "Mine"}, headers: auth(attacker), as: :json
    refute_equal 201, response.status, "the attacker's create must not succeed with a uuid already used"
    refute_includes response.body, "Private"
    refute_includes response.body, victim_id.to_s if response.status == 200
    assert_equal 0, attacker.finance_tags.count
    assert_equal ["Private"], victim.finance_tags.pluck(:name)
  end

  test "a replay with the same uuid but a different name returns the stored row unchanged" do
    user = create(:onboarded_user)
    post "/api/client/v1/account_tags", params: {uuid: UUID, name: "Travel"}, headers: auth(user), as: :json
    first = response.parsed_body
    post "/api/client/v1/account_tags", params: {uuid: UUID, name: "Other"}, headers: auth(user), as: :json
    assert_response :created
    assert_equal first.fetch("id"), response.parsed_body.fetch("id")
    assert_equal ["Travel"], user.finance_tags.pluck(:name)
  end
end
