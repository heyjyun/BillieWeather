require "test_helper"
require_relative "../../support/billie_method_stub"

require_relative "../../support/managed_ai_helpers"

class Finance::KnowledgeTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    @entries = 3.times.map { |i| import(i + 1) }
    @ledger = Finance::Ledger.new(@user)
  end

  def import(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  def classify(user = @user)
    Finance::Categorizer.new(user: user).categorize("Zorblax Atelier", -1)
  end

  def predict(confidence = 0.98)
    with_managed do
      http = Struct.new(:use_ssl, :open_timeout, :read_timeout, :write_timeout, :max_retries, :ipaddr).new
      requests = 0
      http.define_singleton_method(:request) do |request, &reader|
        raise "unexpected endpoint" unless request.path == "/v1beta/decisions" && request["x-goog-api-key"] == "synthetic-credential-S1" && request["Authorization"].nil?
        requests += 1
        body = JSON.parse(request.body)
        shopping = JSON.parse(body.fetch("input")).fetch("categories").key("Shopping")
        answers = body.fetch("questions").transform_values { {type: "choice", choice: shopping, probabilities: {shopping => confidence}, confidence: confidence} }
        raw = JSON.generate(answers: answers, usage: {total_input_tokens: 321, total_output_tokens: 0, total_tokens: 321})
        response = Net::HTTPOK.new("1.1", "200", "OK")
        response.instance_variable_set(:@read, true)
        response.define_singleton_method(:read_body) { |&chunk| chunk ? chunk.call(raw) : raw }
        reader.call(response)
        response
      end
      result = stub_method(Net::HTTP, :new, http) { Finance::AiCategorizer.new(user: @user, consent: true).call }
      assert_equal 1, requests
      assert_equal 321, @user.ai_usage_events.where(provider: "gemini_decisions", status: "ok").sole.input_tokens
      result
    end
  end

  def review(entry, category = "Shopping")
    @ledger.update(entry, {category: category}, verify_category: true)
    checkpoint = Finance::Knowledge.head(@user, "zorblax atelier")
    2.times { FinanceKnowledgeJob.perform_now(@user.id, checkpoint.version) } if checkpoint.state == "validated"
  end

  test "managed suggestion becomes private S0 knowledge after independent review and a held-out match" do
    assert_equal "Uncategorized", classify
    assert_equal 1, predict.sent
    assert_equal 1, Finance::Knowledge.history(@user).count
    assert_equal "candidate", Finance::Knowledge.head(@user, "zorblax atelier").state
    assert_equal "Uncategorized", classify
    review(@entries[0])
    review(@entries[0])
    assert_equal [@entries[0].id], Finance::Knowledge.head(@user, "zorblax atelier").evidence
    review(@entries[1])
    assert_equal "shadow", Finance::Knowledge.head(@user, "zorblax atelier").state
    assert_equal "Uncategorized", classify
    review(@entries[2])
    active = Finance::Knowledge.head(@user, "zorblax atelier")
    assert_equal "active", active.state
    assert_equal @entries.map(&:id), active.evidence
    assert_equal active.version, @user.reload.finance_knowledge_version
    cached = Finance::Knowledge.snapshot(@user)
    assert_equal [["zorblax atelier", "personal"]], cached[:rules].map { |r| r.values_at(:merchant, :source) }, "synchronized with its source, so the desktop ranks it like the server"
    unchanged = Finance::Knowledge.snapshot(@user, since: cached[:version], digest: cached[:digest])
    assert_equal cached[:version], unchanged[:base]
    assert_empty unchanged[:rules]
    other = create(:onboarded_user, :with_managed_ai_consent)
    assert_equal "Uncategorized", classify(other)
    assert_empty Finance::Knowledge.snapshot(other)[:rules]
    assert_raises(ActiveRecord::RecordNotFound) { Finance::Knowledge.rollback!(other, active.version) }
    stub_method(Ai::Gateway, :complete, ->(**) { flunk "S0 called a provider" }) do
      assert_equal "Shopping", classify
      future = import(4)
      assert_equal "Shopping", future.category
      assert_equal "baie-s0", future.category_model
      future.update_columns(category: "Uncategorized", category_source: "auto")
      result = Finance::AiCategorizer.new(user: @user, consent: true).call
      assert_equal [1, 0], [result.updated, result.sent]
      assert_equal 2, @user.ai_usage_events.where(route: "local", provider_attempts: 0).count
      metrics = Finance::IntelligenceMetrics.report(@user)
      assert_equal 2, metrics[:usage]["Classification batches completed locally this month"]
      assert_equal 1, metrics[:simulations]["S1 / categorize attempts"]
      assert_equal 0, metrics[:usage]["Live attempts this month"]
      assert_nil metrics[:performance]["Provider latency P50 (ms)"]
      refute_includes metrics.to_json, "zorblax"
      review(future, "Health")
    end
    assert_equal "Uncategorized", classify
    assert_equal "candidate", Finance::Knowledge.head(@user, "zorblax atelier").state
    assert Finance::Knowledge.history(@user).where(state: "revoked").exists?
    assert_empty Finance::Knowledge.snapshot(@user)[:rules]
    delta = Finance::Knowledge.snapshot(@user, since: cached[:version], digest: cached[:digest])
    assert_equal ["zorblax atelier"], delta[:removed]
    restored = Finance::Knowledge.rollback!(@user, active.version)
    assert_operator restored.version, :>, active.version
    assert_equal "Shopping", classify
    @ledger.delete(@entries.first)
    assert_equal "revoked", Finance::Knowledge.head(@user, "zorblax atelier").state
    assert_equal "Uncategorized", classify
    assert_raises(ArgumentError) { Finance::Knowledge.rollback!(@user, active.version) }
    Finance::MerchantRule.remember!(user: @user, description: "Zorblax Atelier", amount: -1, category: "Health")
    assert_equal "Health", classify
    Finance::DataDeletion.call(user: @user)
    assert_empty Finance::Knowledge.history(@user)
    assert_empty Finance::Knowledge.snapshot(@user)[:rules]
  end

  test "a managed decision below the 0.95 threshold changes nothing and never becomes knowledge" do
    predict(0.94)
    assert_equal ["Uncategorized"], @entries.map { |entry| entry.reload.category }.uniq
    assert_empty Finance::Knowledge.history(@user)
    assert_in_delta 0.94, @user.ai_usage_events.where(provider: "gemini_decisions").sole.decision_confidence
    assert_equal "Uncategorized", classify
  end

  test "indexed lookups stay tenant scoped with thousands of synthetic revisions" do
    category = Finance::CategoryTree.new(@user).node("Shopping")
    now = Time.current
    records = ("aaaa".."zzzz").first(2048).map.with_index(1) do |suffix, version|
      {user_id: @user.id, version: version, match_key: "synthetic #{suffix}", category_id: category.id,
       state: "candidate", source: "managed_decision", created_at: now, expires_at: now + 90.days}
    end
    Finance::KnowledgeRevision.insert_all!(records)
    @user.update!(finance_knowledge_version: records.length)
    merchant = records.last.fetch(:match_key)
    assert_equal records.length, Finance::Knowledge.head(@user, merchant).version
    query = Finance::Knowledge.history(@user).where(match_key: merchant).order(version: :desc).limit(1)
    plan = Finance::KnowledgeRevision.with_connection do |db|
      db.execute("ANALYZE finance_knowledge_revisions")
      db.select_values("EXPLAIN #{query.to_sql}").join("\n")
    end
    assert_includes plan, "index_knowledge_key_revision"
    assert_empty Finance::Knowledge.active_categories(@user, Finance::CategoryTree.new(@user))
  end

  test "ordinary form save, repeated predictions and untrusted descriptions do not validate a rule" do
    predict
    @ledger.update(@entries[0], {category: "Shopping", note: "receipt checked"})
    assert_empty Finance::Knowledge.head(@user, "zorblax atelier").evidence
    @user.with_lock { Finance::Knowledge.discover(@user, @entries[0].reload, Finance::CategoryTree.new(@user)) }
    assert_equal 1, Finance::Knowledge.history(@user).count
    ["x;puts('data')", "A/B", "Bearer sample-token", "merchant@example.com", "card 1111222233334444"].each do |text|
      assert_nil Finance::Knowledge.merchant(text)
    end
  end
end
