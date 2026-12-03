require "test_helper"

class BillieCommandHeldoutEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::HeldoutEntityRunner
  Corpus = BillieCommand::Evals::EntityCorpus

  test "the sealed held-out entity set is large, labelled by gate class and does not leak into any other split" do
    base = Rails.root.join("test/fixtures/files/billie_command")
    others = Dir[base.join("*", "v1", "candidate.jsonl")].sort + Dir[base.join("*", "v1", "train.jsonl")].sort
    others = others.reject { |path| path.include?("/corpus/") || path.include?("/account_mentions/") }
    open_rows = others.flat_map { |path| File.readlines(path).map { |line| JSON.parse(line) } }
    sealed = Runner::ROOT.join("heldout.jsonl").readlines.map { |line| JSON.parse(line) }
    assert_equal ["heldout"], sealed.pluck("split").uniq
    # Book, incident, paraphrase family and normalized text may not cross splits (raises without echoing text).
    assert_equal open_rows.size + sealed.size, Corpus.validate!(open_rows + sealed).size

    cases, _books, requests = Runner.load
    assert_operator cases.size, :>=, 300
    assert_operator requests.values.count { |request| request["class"] == "unambiguous" }, :>=, 200
    assert_operator requests.values.count { |request| request["class"] == "ambiguous" }, :>=, 25
    %w[en zh-CN zh-TW mixed].each { |locale| assert cases.any? { |entry| entry.locale == locale }, locale }
    (Runner::MEMORY_KINDS + Runner::DATABASE_KINDS).each { |kind| assert cases.any? { |entry| entry.entity_kind == kind }, kind }
    %w[found clarify missing incompatible abstain].each { |status| assert cases.any? { |entry| entry.expect.status == status }, status }
    assert cases.all? { |entry| [entry.id, entry.book_id, entry.incident_id, entry.variant_family].all? { |value| value.start_with?("ho_") } }
  end

  test "grading treats a commit to an unintended record as a wrong commit and counts abstention without a referent" do
    outcome = BillieCommand::Evals::EntityCorpus::Outcome
    observed = Runner::Observed
    found = outcome.new(status: "found", ref: "a", candidates: [])
    clarify = outcome.new(status: "clarify", ref: nil, candidates: %w[a b])
    assert Runner.correct?(clarify, observed.new(status: "clarify", ref: nil, candidates: %w[b a]))
    refute Runner.correct?(clarify, observed.new(status: "clarify", ref: nil, candidates: %w[a b c]))
    assert Runner.wrong_commit?(clarify, observed.new(status: "found", ref: "a", candidates: []))
    assert Runner.wrong_commit?(found, observed.new(status: "found", ref: "b", candidates: []))
    refute Runner.wrong_commit?(found, observed.new(status: "found", ref: "a", candidates: []))
    abstain = outcome.new(status: "abstain", ref: nil, candidates: [])
    assert Runner.correct?(abstain, observed.new(status: "missing", ref: nil, candidates: []))
    refute Runner.correct?(abstain, observed.new(status: "found", ref: "a", candidates: []))
    assert_equal "found->wrong_ref", Runner.failure_category(found, observed.new(status: "found", ref: "b", candidates: []))
    assert_equal "found->missing", Runner.failure_category(found, observed.new(status: "missing", ref: nil, candidates: []))
  end

  test "every held-out case is observed against the production resolvers without leaving records or exposing text" do
    counts = -> { [User.count, Finance::Transaction.unscoped.count, Finance::Tag.count, Finance::FixedAsset.unscoped.count] }
    before = counts.call
    report = Runner.run
    assert_equal before, counts.call, "seeded books are rolled back"
    assert_equal report[:cases], report[:evaluated]
    assert_equal 0, report[:unevaluated]
    assert_equal report[:cases], %i[unambiguous ambiguous negative].sum { |klass| report.dig(klass, :evaluated) }
    assert_equal report[:cases] - report[:correct], report[:failures].size
    assert_equal report[:failures].size, report[:failure_categories].values.sum
    assert_operator report.dig(:ambiguous, :clarified), :<=, report.dig(:ambiguous, :evaluated)
    rows = Runner::ROOT.join("heldout.jsonl").readlines.map { |line| JSON.parse(line) }
    # A mention that happens to equal an aggregate key (an entity kind such as "loan") is not a leak.
    sealed_text = rows.pluck("text") - rows.pluck("entity_kind") - rows.pluck("locale")
    serialized = JSON.generate(report.except(:failures))
    assert sealed_text.none? { |text| text.size > 3 && serialized.include?(JSON.generate(text)) }
  end

  test "outside the test environment database-backed kinds stay unevaluated instead of being guessed" do
    report = Runner.run(database: false)
    assert_operator report[:unevaluated], :>, 0
    assert_equal report[:cases], report[:evaluated] + report[:unevaluated]
    assert_operator report.dig(:unambiguous, :unevaluated), :>, 0
  end
end
