require "test_helper"

class BillieCommandEntityRunnerTest < ActiveSupport::TestCase
  test "book, incident and phrase lineage are checked across domain files" do
    base = Rails.root.join("test/fixtures/files/billie_command")
    files = %w[entities entity_domains].flat_map { |dir| base.join(dir, "v1").glob("*.jsonl") }
    records = files.flat_map { |path| path.readlines.map { |line| JSON.parse(line) } }
    assert_equal records.size, BillieCommand::Evals::EntityCorpus.validate!(records).size
  end

  test "scores stored synthetic outcomes against the production record resolver" do
    result = BillieCommand::Evals::EntityRunner.run
    assert_operator result[:cases], :>=, 16
    assert_empty result[:failures]
    assert_equal result[:cases], result[:correct]
  end
end
