require "test_helper"

class Tax::WorkspaceTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  test "visiting never writes; each save is a new revision and older ones stay readable" do
    store = Tax::WorkspaceStore.new(@user)
    assert_equal 0, store.load.revision
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count
    store.update(action: "fact") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("income.employment", true, source: "user_input") }
    store.update(action: "fact") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("income.employment", false, source: "user_input") }
    assert_equal 2, store.load.revision
    assert_equal true, Tax::Profile.new(store.revision(1), tax_year: 2025).value("income.employment")
    assert_equal false, Tax::Profile.new(store.load, tax_year: 2025).value("income.employment")
    assert_equal %w[fact fact], store.history.map { |row| row["action"] }
  end

  test "a stale revision is refused instead of overwriting" do
    store = Tax::WorkspaceStore.new(@user)
    store.update(action: "a") { |_| nil }
    assert_raises(Tax::WorkspaceStore::Conflict) { store.update(action: "b", expected_revision: 0) { |_| nil } }
  end

  test "workspace rows never appear as AI Insight or tax insights, and are removed with the account" do
    Tax::WorkspaceStore.new(@user).update(action: "a") { |_| nil }
    assert_empty @user.finance_insights.general
    assert_empty @user.finance_insights.tax
    assert_difference -> { Tax::WorkspaceRevision.unscoped.where(kind: "tax_workspace").count }, -1 do
      @user.destroy
    end
  end

  test "tenant isolation: one person's workspace is invisible to another" do
    other = create(:onboarded_user)
    Tax::WorkspaceStore.new(@user).update(action: "a") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("income.rental", true, source: "user_input") }
    assert_nil Tax::Profile.new(Tax::WorkspaceStore.new(other).load, tax_year: 2025).value("income.rental")
  end

  test "AI and records cannot set consequential facts or overwrite confirmed ones" do
    workspace = Tax::Workspace.blank
    profile = Tax::Profile.new(workspace, tax_year: 2025)
    assert_raises(Tax::Profile::ConfirmationRequired) { profile.set!("filing.status", "single", source: "ai_inference") }
    profile.set!("income.investment", true, source: "user_input")
    profile.set!("income.investment", false, source: "financial_records")
    assert_equal "contradicted", profile.status("income.investment")
    assert_includes profile.contradictions.map { |row| row["key"] }, "income.investment"
    profile.set!("income.investment", true, source: "user_input")
    assert_equal "confirmed", profile.status("income.investment")
  end

  test "proposals apply only accepted facts, as the person's confirmation, and record learning" do
    workspace = Tax::Workspace.blank
    subject = workspace.active_subject["id"]
    proposal = Tax::Proposals.create!(workspace, subject_id: subject, tax_year: 2025, source: "language",
      changes: [{"key" => "income.employment", "value" => true}, {"key" => "filing.status", "value" => "single"}, {"key" => "bogus", "value" => 1}, {"key" => "household.dependents", "value" => "-3"}])
    assert_equal %w[income.employment filing.status], proposal["changes"].map { |change| change["key"] }
    Tax::Proposals.apply!(workspace, proposal["id"], accepted_keys: ["income.employment"])
    profile = Tax::Profile.new(workspace, subject_id: subject, tax_year: 2025)
    assert profile.true?("income.employment")
    assert_equal "user_confirmation", profile.fact("income.employment").dig("provenance", "source")
    assert_nil profile.value("filing.status")
    assert_equal %w[fact_confirmed fact_rejected], workspace.learning.map { |event| event["kind"] }
  end

  test "follow-up questions follow the situation and never repeat an answered or 'don't know' fact" do
    workspace = Tax::Workspace.blank
    profile = Tax::Profile.new(workspace, tax_year: 2025)
    assert_equal "residency.country", Tax::Questions.next_for(profile).first.key
    profile.set!("residency.country", "US", source: "user_input", year_scope: :all)
    profile.set!("income.employment", true, source: "user_input")
    profile.mark_unknown!("income.self_employment")
    keys = Tax::Questions.next_for(profile, limit: 10).map(&:key)
    refute_includes keys, "income.self_employment"
    assert_includes keys, "filing.status"
    assert_includes keys, "income.employment.annual_amount"
    refute_includes keys, "business.entity_type", "business questions only for business owners"
  end
end
