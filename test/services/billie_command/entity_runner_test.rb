require "test_helper"

class BillieCommandEntityRunnerTest < ActiveSupport::TestCase
  test "book, incident and phrase lineage are checked across domain files" do
    base = Rails.root.join("test/fixtures/files/billie_command")
    files = %w[entities entity_domains transaction_entities budget_entities tag_entities receivable_entities institution_entities].map { |dir| base.join(dir, "v1", "candidate.jsonl") }
    records = files.flat_map { |path| path.readlines.map { |line| JSON.parse(line) } }
    assert_equal ["candidate"], records.pluck("split").uniq
    assert_equal records.size, BillieCommand::Evals::EntityCorpus.validate!(records).size
  end

  test "each stored category can be selected verbatim after Unicode-normalized names collide" do
    names = ["Project Food", "Ｐｒｏｊｅｃｔ Ｆｏｏｄ"]
    resolver = BillieCommand::Execution::EntityResolver.new(nil, Struct.new(:categories).new(names))
    result = resolver.category_resolution("project food")
    assert_equal :ambiguous, result.status
    assert_equal names, result.options.pluck(:value)
    names.each { |name| assert_equal name, resolver.category(name) }
  end

  # Open failures, by case id: none ("car loan" for "Auto Loan" needed synonym knowledge; its case collided with the sealed split and was removed).
  KNOWN_OPEN = %w[].freeze

  test "scores stored synthetic outcomes against the production record resolver" do
    result = BillieCommand::Evals::EntityRunner.run
    assert_operator result[:cases], :>=, 220
    assert_empty result[:failures] - KNOWN_OPEN, "new entity failures"
    assert_equal result[:cases] - result[:failures].size, result[:correct]
    assert_equal %w[account category], result[:by_kind].keys.sort
  end
end
