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

  test "workspace storage is independent of AI Insight and removed with the account" do
    Tax::WorkspaceStore.new(@user).update(action: "a") { |_| nil }
    assert_empty @user.finance_insights
    assert_equal 1, Tax::WorkspaceRecord.where(user_id: @user.id).count
    assert_difference -> { Tax::WorkspaceRevision.count }, -1 do
      assert_difference -> { Tax::WorkspaceRecord.count }, -1 do
        @user.destroy
      end
    end
  end

  test "Delete my financial data removes the Tax workspace and its history" do
    store = Tax::WorkspaceStore.new(@user)
    2.times { store.update(action: "a") { |_| nil } }
    Finance::DataDeletion.call(user: @user)
    assert_equal 0, Tax::WorkspaceRecord.where(user_id: @user.id).count
    assert_equal 0, Tax::WorkspaceRevision.where(user_id: @user.id).count
    assert_equal 0, store.load.revision
  end

  test "every revision is digested and hash-chained; verify detects rewritten or missing revisions" do
    store = Tax::WorkspaceStore.new(@user)
    3.times { |i| store.update(action: "fact") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("household.dependents", i, source: "user_input") } }
    result = store.verify
    assert result.ok, result.problems.inspect
    assert_equal 3, result.revisions
    rows = Tax::WorkspaceRevision.where(user_id: @user.id).order(:revision).to_a
    assert_nil rows.first.parent_chain_digest
    assert_equal rows.first.chain_digest, rows.second.parent_chain_digest
    assert_equal Tax::WorkspaceRecord.find_by(user_id: @user.id).chain_digest, rows.last.chain_digest

    tampered = rows.second.document.merge("settings" => {"active_subject_id" => "tx_other"})
    Tax::WorkspaceRevision.where(id: rows.second.id).update_all(document: tampered)
    refute store.verify.ok
    assert_includes store.verify.problems, "digest 2"

    Tax::WorkspaceRevision.where(id: rows.second.id).update_all(document: rows.second.document)
    assert store.verify.ok
    Tax::WorkspaceRevision.where(id: rows.second.id).delete_all
    assert_includes store.verify.problems, "gap before 3"
  end

  test "revisions are read-only and belong to the workspace's own account" do
    store = Tax::WorkspaceStore.new(@user)
    store.update(action: "a") { |_| nil }
    row = Tax::WorkspaceRevision.find_by(user_id: @user.id)
    assert_raises(ActiveRecord::ReadOnlyRecord) { row.update!(action: "changed") }
    other = create(:onboarded_user)
    foreign = Tax::WorkspaceRevision.new(workspace: row.workspace, user: other, revision: 9, action: "x", origin: "app", document: row.document,
      document_digest: row.document_digest, chain_digest: row.chain_digest, created_at: Time.current)
    refute foreign.valid?
    assert_raises(ActiveRecord::RecordNotUnique) do
      Tax::WorkspaceRevision.insert!({tax_workspace_id: row.tax_workspace_id, user_id: @user.id, revision: 1, action: "dup", origin: "app",
        document: row.document, document_digest: row.document_digest, chain_digest: row.chain_digest, created_at: Time.current})
    end
  end

  test "restoring an older revision saves it as a new revision and keeps the chain valid" do
    store = Tax::WorkspaceStore.new(@user)
    store.update(action: "fact") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("income.rental", true, source: "user_input") }
    store.update(action: "fact") { |ws| Tax::Profile.new(ws, tax_year: 2025).set!("income.rental", false, source: "user_input") }
    store.restore!(1, expected_revision: 2)
    restored = store.load
    assert_equal 3, restored.revision
    assert_equal true, Tax::Profile.new(restored, tax_year: 2025).value("income.rental")
    assert_equal "restored", restored.audit.last["action"]
    assert_equal %w[restore app app], store.history.map { |row| row["origin"] }
    assert store.verify.ok
    assert_raises(Tax::WorkspaceStore::Conflict) { store.restore!(1, expected_revision: 2) }
  end

  test "the migration copies interim finance_insights rows with their revisions, timestamps and digests, and reconciles" do
    require Rails.root.join("db/migrate/20261203120000_create_tax_domain")
    other = create(:onboarded_user)
    base = Tax::Workspace.blank
    documents = (1..3).map do |number|
      Tax::Profile.new(base, tax_year: 2025).set!("household.dependents", number, source: "user_input")
      base.data.deep_dup.merge("revision" => number, "meta" => {"action" => "fact", "saved_at" => number.days.ago.utc.iso8601})
    end
    connection = ActiveRecord::Base.connection
    insert = ->(user, document, at) do
      connection.insert("INSERT INTO finance_insights (user_id, source, kind, content, generated_at, created_at, updated_at) VALUES " \
        "(#{user.id}, 'workspace', 'tax_workspace', #{connection.quote(document.to_json)}::jsonb, #{connection.quote(at)}, now(), now())")
    end
    documents.each_with_index { |document, index| insert.call(@user, document, (3 - index).days.ago) }
    insert.call(other, documents.first, 1.hour.ago)
    insert.call(other, {"format" => 99, "revision" => 5}, 1.minute.ago) # not a workspace: skipped
    connection.insert("INSERT INTO finance_insights (user_id, source, kind, content, generated_at, created_at, updated_at) VALUES " \
      "(#{@user.id}, 'managed', 'general', '{}'::jsonb, now(), now(), now())") # AI Insight: untouched

    CreateTaxDomain.new.send(:copy_interim_rows)

    store = Tax::WorkspaceStore.new(@user)
    assert_equal 3, store.load.revision
    assert_equal 3, Tax::Profile.new(store.load, tax_year: 2025).value("household.dependents")
    assert_equal [3, 2, 1], store.history.map { |row| row["revision"] }
    assert_equal %w[migration] * 3, store.history.map { |row| row["origin"] }
    assert_in_delta 3.days.ago.to_f, Tax::WorkspaceRevision.find_by(user_id: @user.id, revision: 1).created_at.to_f, 5
    assert store.verify.ok, store.verify.problems.inspect
    assert_equal 1, Tax::WorkspaceStore.new(other).load.revision
    assert_equal 6, connection.select_value("SELECT count(*) FROM finance_insights WHERE user_id IN (#{@user.id}, #{other.id})").to_i, "interim rows are kept"
    assert_nil Tax::WorkspaceRevision.find_by(user_id: @user.id, revision: 1).parent_chain_digest

    store.update(action: "after_migration") { |_| nil }
    assert store.verify.ok
    assert_equal 4, store.load.revision

    Rails.application.load_tasks unless Rake::Task.task_defined?("tax:storage:reconcile")
    output = capture_io { Rake::Task["tax:storage:reconcile"].execute }.first
    assert_match(/mismatches=0/, output)
    output = capture_io { Rake::Task["tax:storage:verify"].execute }.first
    assert_match(/failures=0/, output)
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
