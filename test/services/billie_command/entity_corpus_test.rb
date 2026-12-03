require "test_helper"

class BillieCommandEntityCorpusTest < ActiveSupport::TestCase
  Corpus = BillieCommand::Evals::EntityCorpus

  def row(n, split = "train")
    {"id" => "case_#{n}", "split" => split, "book_id" => "book_#{n}", "incident_id" => "incident_#{n}",
     "variant_family" => "phrase_#{n}", "locale" => "zh-CN", "stage" => "record_resolution", "entity_kind" => "account",
     "text" => "synthetic mention #{n}", "expect" => {"status" => "found", "ref" => "account_#{n}"}}
  end

  test "typed outcomes detach from mutable fixtures and preserve raw evaluation text" do
    input = row(1)
    entry = Corpus.validate!([input]).sole
    input["expect"]["ref"].replace("changed")
    assert_equal "account_1", entry.expect.ref
    assert_equal [], entry.expect.candidates
    assert_equal "synthetic mention 1", entry.text
    assert_predicate entry.text, :frozen?
    %w[missing incompatible abstain].each do |status|
      assert_equal status, Corpus.validate!([row(1).merge("expect" => {"status" => status})]).sole.expect.status
    end
    clarify = {"status" => "clarify", "candidates" => %w[account_1 account_2]}
    assert_equal clarify["candidates"], Corpus.validate!([row(2).merge("expect" => clarify)]).sole.expect.candidates
  end

  test "an expected split rejects misplaced rows before inspecting text or labels" do
    candidate = row(1, "candidate")
    assert_equal ["candidate"], Corpus.validate!([candidate], expected_split: "candidate").map(&:split)
    %w[train heldout].each do |split|
      misplaced = row(2, split).merge("text" => nil, "expect" => nil)
      error = assert_raises(Corpus::Invalid) { Corpus.validate!([candidate, misplaced], expected_split: "candidate") }
      assert_equal "entity corpus case 2: unexpected split", error.message
    end
    unread = Enumerator.new { raise "input enumerated before checking expected split" }
    assert_raises(Corpus::Invalid) { Corpus.validate!(unread, expected_split: "typo") }
  end

  test "identities never repeat and separate splits cannot share books incidents or variant families" do
    first = row(1)
    %w[id book_id incident_id variant_family].each do |field|
      second = row(2, "heldout").merge(field => first[field])
      error = assert_raises(Corpus::Invalid) { Corpus.validate!([first, second]) }
      assert_includes error.message, field
      refute_includes error.message, first[field]
    end
    assert_raises(Corpus::Invalid) { Corpus.validate!([first, first]) }
    same_book = row(2).merge(first.slice("book_id", "incident_id", "variant_family"))
    assert_equal 2, Corpus.validate!([first, same_book]).size
  end

  test "normalization catches width casefold and whitespace variants without printing text" do
    first = row(1).merge("text" => "Ｓtraße　ＳＡＦＥ")
    second = row(2, "candidate").merge("text" => "  STRASSE\n safe ")
    error = assert_raises(Corpus::Invalid) { Corpus.validate!([first, second]) }
    assert_includes error.message, "text crosses splits with case 1"
    refute_includes error.message.downcase, "safe"
  end

  test "malformed expectations and oversized or invalid input fail without exposing a value" do
    invalid = [{"status" => "found"}, {"status" => "abstain", "ref" => "account_1"},
               {"status" => "clarify", "candidates" => ["account_1"]},
               {"status" => "clarify", "candidates" => %w[account_1 account_1]},
               {"status" => "clarify", "candidates" => Array.new(Corpus::MAX_CANDIDATES + 1, "x")},
               {"status" => "found", "ref" => 42}, {"status" => "unsupported_status"}]
    invalid.each { |expectation| assert_raises(Corpus::Invalid) { Corpus.validate!([row(1).merge("expect" => expectation)]) } }
    ["　", "x" * (Corpus::MAX_TEXT_BYTES + 1), "\xff".b].each do |text|
      assert_raises(Corpus::Invalid) { Corpus.validate!([row(1).merge("text" => text)]) }
    end
    assert_raises(Corpus::Invalid) { Corpus.validate!([row(1).merge("split" => "external")]) }
    assert_raises(Corpus::Invalid) { Corpus.validate!([]) }
  end
end
