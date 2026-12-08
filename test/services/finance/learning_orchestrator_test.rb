require "test_helper"
require_relative "../../support/billie_method_stub"

class Finance::LearningOrchestratorTest < ActiveSupport::TestCase
  O = Finance::LearningOrchestrator
  setup do
    @user = create(:onboarded_user)
    @scope = O.scope_for(@user, "tenant")
    @scope.record!("s0_classified", quantity: 2)
  end

  def start(scope = @scope, user = @user, key = SecureRandom.uuid)
    O.claim(scope, source: "local", actor: user, request_id: key)
  end

  def finish(run, scope = @scope)
    O.complete(scope, run.id, source: "local", actor: @user, proposal: O.proposal_for(run))
  end

  test "success advances only the frozen cursor and reanchors the affected deadline" do
    other = O.scope_for(create(:onboarded_user), "tenant")
    deadline = other.next_cloud_learning_due_at
    key = SecureRandom.uuid
    run = start(@scope, @user, key)
    assert_equal run.id, start(@scope, @user, key).id
    @scope.record!("s0_abstained")
    finish(run)
    @scope.reload
    assert_equal 1, @scope.last_processed_evidence_cursor
    assert_equal 2, @scope.evidence_cursor
    assert_in_delta 168.hours, @scope.next_cloud_learning_due_at - @scope.last_successful_local_learning_at, 0.001
    timestamp = @scope.last_successful_learning_at
    finish(run)
    assert_equal timestamp, @scope.reload.last_successful_learning_at
    @scope.update!(last_successful_learning_at: 5.days.ago, next_cloud_learning_due_at: 2.days.from_now)
    finish(start)
    assert_operator @scope.reload.next_cloud_learning_due_at, :>, 6.days.from_now
    assert_equal deadline, other.reload.next_cloud_learning_due_at
    assert_equal 0, O.tick
    assert_equal(-1.0, O.report(@scope)[:metrics]["s0_coverage_delta"])
  end

  test "live leases defer due fallback and expired or cancelled local owners cannot publish" do
    @scope.update!(next_cloud_learning_due_at: 1.minute.ago)
    due = @scope.reload.next_cloud_learning_due_at
    run = start
    assert_equal 0, O.tick
    assert_raises(O::Conflict) { O.heartbeat(@scope, run.id, create(:onboarded_user)) }
    O.heartbeat(@scope, run.id, @user, "personal_unmetered")
    assert_nil run.reload.cost_micros
    @scope.update!(learning_lease_expires_at: 1.second.ago)
    assert_raises(O::Conflict) { finish(run) }
    assert_equal due, @scope.reload.next_cloud_learning_due_at
    assert_equal 1, O.tick
    assert_equal "expired", run.reload.status
    assert @scope.reload.last_successful_cloud_learning_at
    assert_nil @scope.last_successful_local_learning_at
    assert_equal 0, O.tick
    @scope.record!("s0_abstained")
    second = start
    O.cancel(@scope, second.id, @user)
    assert_raises(O::Conflict) { finish(second) }
    assert_nil @scope.reload.last_successful_local_learning_at
  end

  test "disabled fallback and empty scopes are skipped and untrusted proposals cannot reset the deadline" do
    O.configure(@scope, 3600, false)
    @scope.update!(next_cloud_learning_due_at: 1.hour.ago)
    assert_equal 0, O.tick
    run = start
    assert_raises(ArgumentError) {
      O.complete(@scope, run.id, source: "local", actor: @user,
        proposal: {"action" => "validate_candidates", "versions" => [999]})
    }
    assert_nil @scope.reload.last_successful_learning_at
    finish(run)
    O.configure(@scope, 3600, true)
    @scope.update!(next_cloud_learning_due_at: 1.hour.ago)
    assert_equal 0, O.tick
    refute O.report(@scope).to_json.include?(@user.email)
    assert_raises(O::Conflict) { start }
  end

  test "reviewed public knowledge already covered by System 0 is recorded as superseded, not published, and the run still succeeds" do
    global = O.scope_for(@user, "global")
    run = finish(start(global), global)
    assert_equal "succeeded", run.status
    statuses = run.statistics["reviewed"].to_h { |entry| [entry["id"], [entry["status"], entry["system0_key"]]] }
    assert_equal({1 => ["superseded", "food.groceries"], 2 => ["superseded", "food.coffee"], 3 => ["superseded", "shopping"]}, statuses)
    snapshot = Finance::Knowledge.snapshot(@user)
    assert_equal 1, snapshot.fetch(:global_version)
    assert_empty snapshot[:rules], "System 0 already files these merchants; nothing redundant is published"
    assert_equal "Coffee & tea", Finance::Categorizer.new(user: @user).categorize("sbux", -1), "System 0 decides"
  end

  # The publication mechanism on a reviewed entry System 0 does not know (a real gap): it publishes, syncs to
  # clients with its own version, and rolls back to zero.
  test "reviewed public knowledge for a System 0 gap publishes with an independent version, syncs and rolls back to zero" do
    gap = {1 => ["amzn digital", "amazon", "shopping"]}
    with_catalog(gap) do
      global = O.scope_for(@user, "global")
      finish(start(global), global)
      snapshot = Finance::Knowledge.snapshot(@user)
      assert_equal 1, snapshot.fetch(:global_version)
      assert_equal ["amzn digital"], snapshot[:rules].pluck(:merchant)
      assert_equal "Shopping", Finance::Categorizer.new(user: @user).categorize("amzn digital", -1)
      O.rollback(global, 0, @user)
      after = Finance::Knowledge.snapshot(@user, since: snapshot[:version], digest: snapshot[:digest])
      assert_equal 2, after[:global_version]
      assert_empty after[:rules]
      assert_equal 1, @scope.reload.evidence_cursor
      assert_nil @scope.last_successful_learning_at
    end
  end

  def with_catalog(catalog)
    original = Finance::ReviewedKnowledge::CATALOG
    Finance::ReviewedKnowledge.send(:remove_const, :CATALOG)
    Finance::ReviewedKnowledge.const_set(:CATALOG, catalog.freeze)
    Finance::ReviewedKnowledge.refresh!
    yield
  ensure
    Finance::ReviewedKnowledge.send(:remove_const, :CATALOG)
    Finance::ReviewedKnowledge.const_set(:CATALOG, original)
  end

  test "rollback revalidates a published monthly observation against current facts" do
    key = Finance::InsightPatterns::KEYS.first
    months = [Date.current.beginning_of_month - 2.months, Date.current.beginning_of_month.prev_month]
    sample = {missing_valuations: 0, monthly: months.map { |month| {month: month, net: -1, expenses: 2} }}
    evidence = months.map { |month| month.year * 100 + month.month }
    version = @user.with_lock do
      original = Finance::Knowledge.record_pattern(@user, key, "active", "evaluation", evidence)
      Finance::Knowledge.record_pattern(@user, key, "revoked", "correction", evidence)
      original.version
    end
    extend BillieMethodStub

    stub_method(Finance::Snapshot, :new, Struct.new(:to_h).new(sample)) do
      sample[:missing_valuations] = 1
      assert_raises(ArgumentError) { O.rollback(@scope, version, @user) }
      sample[:missing_valuations] = 0
      O.rollback(@scope, version, @user)
    end
    assert_equal "active", Finance::Knowledge.head(@user, key).state
    assert_nil @scope.reload.last_successful_learning_at
  end

  test "financial erasure removes cooperative state, leases and evidence" do
    run = start
    Finance::DataDeletion.call(user: @user)
    refute Finance::LearningRun.exists?(run.id)
    refute Finance::LearningScope.exists?(@scope.id)
    refute Finance::LearningEvent.exists?(learning_scope_id: @scope.id)
  end
end

class Finance::LearningLeaseConcurrencyTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  test "two independent connections racing local and cloud produce one live lease" do
    user = create(:onboarded_user)
    scope = Finance::LearningScope.for_user(user)
    scope.record!("decision_feedback")
    scope.update!(next_cloud_learning_due_at: 2.seconds.ago)
    ready = Queue.new
    gate = Queue.new
    threads = %w[local cloud].map do |source|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          copy = Finance::LearningScope.find(scope.id)
          ready << true
          gate.pop
          Finance::LearningOrchestrator.claim(copy, source: source, actor: (source == "local") ? user : nil,
            request_id: SecureRandom.uuid).id
        rescue Finance::LearningOrchestrator::Conflict, ActiveRecord::RecordNotFound
          nil
        end
      end
    end
    2.times { ready.pop }
    2.times { gate << true }
    winners = threads.filter_map(&:value)
    assert_equal [scope.reload.active_learning_run_id], winners
    assert_equal 1, scope.runs.where(status: "running").count
  ensure
    user&.destroy!
  end
end
