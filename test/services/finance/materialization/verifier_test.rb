require "test_helper"
require_relative "../account_facts_test"

class Finance::Materialization::VerifierTest < ActiveSupport::TestCase
  M = Finance::Materialization

  setup do
    @user = create(:user)
    @today = Date.new(2026, 6, 15)
    Finance::Profile.find_or_create_by!(user: @user)
    builder = Finance::AccountFactsTest.new("builder")
    builder.instance_variable_set(:@today, @today)
    builder.build_ledger(@user, seed: 31, entries: 150)
  end

  def events(kind) = M::Event.where(user_id: @user.id, kind: kind)

  test "nothing stored yet is reported, not built" do
    assert_equal "unbuilt", M.verify(@user.id).status
    assert_not M::State.exists?(user_id: @user.id)
  end

  test "current facts verify" do
    M.refresh(@user.id)
    result = M.verify(@user.id)
    assert result.ok?
    assert_equal "ok", M::State.find_by(user_id: @user.id).verified_status
    assert_empty events("mismatch")
  end

  test "a damaged fact is found, rebuilt from the ledger and verified again" do
    M.refresh(@user.id)
    fact = M::AccountFact.where(user_id: @user.id).order(:id).first
    M::AccountFact.where(id: fact.id).update_all("posted_sum = posted_sum + 10")
    M::FlowFact.where(user_id: @user.id).order(:id).limit(2).delete_all
    ledger_before = Finance::Transaction.where(user_id: @user.id).order(:id).pluck(:id, :amount, :updated_at)

    report = M.verify(@user.id, repair: false)
    assert_equal "mismatch", report.status
    assert_operator report.differences, :>=, 3
    assert_includes report.buckets, "account:#{fact.bank_account_id}:#{fact.period}"
    assert_equal "mismatch", M::State.find_by(user_id: @user.id).verified_status

    result = M.verify(@user.id)
    assert_equal "repaired", result.status
    state = M::State.find_by(user_id: @user.id)
    assert_equal ["ok", 1], [state.verified_status, state.repair_count]
    assert_equal fact.posted_sum, M::AccountFact.find_by(user_id: @user.id, bank_account_id: fact.bank_account_id, currency: fact.currency, period: fact.period).posted_sum
    assert_equal 1, events("repair").count
    assert_equal ledger_before, Finance::Transaction.where(user_id: @user.id).order(:id).pluck(:id, :amount, :updated_at), "repair never writes ledger rows"
    assert M.verify(@user.id).ok?
  end

  test "a write the signal missed is caught by verification" do
    M.refresh(@user.id)
    ActiveRecord::Base.connection.execute("ALTER TABLE finance_transactions DISABLE TRIGGER finance_mz_upd")
    Finance::Transaction.where(user_id: @user.id).limit(3).update_all("amount = amount + 3")
    ActiveRecord::Base.connection.execute("ALTER TABLE finance_transactions ENABLE TRIGGER finance_mz_upd")
    assert M.fresh?(@user.id), "the facts look current: this is the failure the verifier exists for"
    assert_equal "repaired", M.verify(@user.id).status
  end

  test "facts that still differ after a rebuild are quarantined once, and readers compute live" do
    M.refresh(@user.id)
    M::AccountFact.where(user_id: @user.id).limit(1).update_all("posted_sum = posted_sum + 1")
    verifier = M::Verifier.new(@user.id)
    stub = ->(*) { [true, 2, ["account:0:2026-01-01"]] }
    verifier.stub(:compare, stub) do
      assert_equal "quarantined", verifier.call.status
    end
    assert_not M.fresh?(@user.id)
    assert_equal 1, events("quarantine").count
    profile = Finance::Profile.find_by(user: @user)
    M.with_mode("on") do
      facts = Finance::AccountFacts.new(user: @user, today: @today, profile_currency: profile.currency)
      live = Finance::Transaction.connection.select_all(facts.send(:live_sql)).to_a
      assert_equal Finance::AccountFacts.comparable(live).size, facts.groups.values.sum(&:size)
    end
    assert_equal "ok", M.release(@user.id).status
    assert M.fresh?(@user.id)
  end

  test "deleting an owner's data removes everything derived from it" do
    M.refresh(@user.id)
    M.record("build", user_id: @user.id)
    Finance::DataDeletion.call(user: @user)
    assert_equal [0, 0, 0, 0], [M::AccountFact, M::FlowFact, M::State, M::Event].map { |model| model.where(user_id: @user.id).count }
    assert_equal 0, ActiveRecord::Base.connection.select_value("SELECT COUNT(*) FROM finance_change_log WHERE user_id = #{@user.id}")
  end

  test "revisions move with every recorded change and are per domain" do
    first = M.revision(@user.id)
    ledger = M.revision(@user.id, domain: "ledger")
    assert_equal first, M.revision(@user.id), "no change, same revision"
    Finance::Tag.create!(user: @user, name: "rev")
    assert_not_equal first, M.revision(@user.id)
    assert_equal ledger, M.revision(@user.id, domain: "ledger"), "a tag is not a ledger change"
    Finance::Transaction.where(user_id: @user.id).limit(1).update_all(kind: "transfer")
    assert_not_equal ledger, M.revision(@user.id, domain: "ledger")
  end
end
