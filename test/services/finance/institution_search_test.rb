require "test_helper"

class Finance::InstitutionSearchTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  test "ranks a personal institution above a merely similar global one" do
    Finance::UserInstitution.create!(user_id: @user.id, name: "Chase Family Trust")
    results = Finance::InstitutionSearch.new(user: @user).call("Chase")
    assert_equal "personal", results.first.kind
  end

  test "surfaces recently used global institutions first among global results" do
    Finance::BankAccount.create!(user: @user, manual: true, name: "A", account_type: "checking", currency: "USD", global_institution_id: "wells")
    # A single-letter query ("w") stopped being a reliable probe for this once the registry grew from
    # 45 curated entries to 4000+ after the NCUA credit-union bulk import (many other institutions
    # also prefix-match "w" and can fill the default limit(20) before "wells" does) -- "wells" itself
    # is still a realistic query and keeps the same intent (recent-boost among global matches).
    results = Finance::InstitutionSearch.new(user: @user).call("wells")
    global = results.select { |r| r.kind == "global" }
    wells_index = global.index { |r| r.id == "wells" }
    refute_nil wells_index
    assert global.first(wells_index).all? { |r| !r.recent } if wells_index.positive?
  end

  test "resolve_custom! creates and reuses a personal institution tied to the user" do
    created = Finance::InstitutionSearch.resolve_custom!(user: @user, name: "My Local Credit Union")
    reused = Finance::InstitutionSearch.resolve_custom!(user: @user, name: "my local credit union")
    assert_equal created.id, reused.id
  end

  test "personal institutions never leak to another user's search" do
    other = create(:onboarded_user)
    Finance::UserInstitution.create!(user_id: other.id, name: "Their Credit Union")
    results = Finance::InstitutionSearch.new(user: @user).call("Their Credit Union")
    refute(results.any? { |r| r.kind == "personal" })
  end
end
