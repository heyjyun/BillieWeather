require "test_helper"

class BillieCommandEntityCoverageTest < ActiveSupport::TestCase
  Coverage = BillieCommand::Evals::EntityCoverage

  def metadata
    {"id" => "example", "book_id" => "book-a", "incident_id" => "incident-a", "variant_family" => "family-a",
     "stage" => "record_resolution", "entity_kind" => "fixed_asset", "locale" => "en", "split" => "candidate",
     "expected_status" => "found"}
  end

  test "combines manifests, counts each case once, and accounts for withheld statuses" do
    first = metadata
    second = first.merge("id" => "paraphrase", "locale" => "zh", "expected_status" => "clarify")
    sealed = first.except("expected_status").merge("id" => "sealed", "book_id" => "book-b", "incident_id" => "incident-b",
      "variant_family" => "family-b", "entity_kind" => "account", "stage" => "slot_matching", "split" => "heldout")
    result = Coverage.summarize([first, second, sealed, first.dup].each)
    assert_equal 3, result[:distinct_cases]
    assert_equal({"book_id" => 2, "incident_id" => 2, "variant_family" => 2}, result[:distinct_lineage])
    assert_equal({
      "expected_status" => {"clarify" => 1, "found" => 1}, "locale" => {"en" => 2, "zh" => 1},
      "stage" => {"record_resolution" => 2, "slot_matching" => 1}, "entity_kind" => {"account" => 1, "fixed_asset" => 2},
      "split" => {"candidate" => 2, "heldout" => 1}
    }, result[:counts_by])
    assert_equal 1, result[:withheld_expected_statuses]
    assert_equal 797, result[:remaining_cases]
    refute result[:case_count_target_met]
  end

  test "800 individual cases in one family establish only the numerical target" do
    result = Coverage.summarize(800.times.lazy.map { |i| metadata.merge("id" => "case-#{i}") })
    assert result[:case_count_target_met]
    assert_equal 0, result[:remaining_cases]
    assert_equal 1, result[:distinct_lineage].fetch("variant_family")
    assert_equal "unassessed", result[:representativeness]
    assert_equal "unassessed", result[:independent_verification]
    refute result[:release_approved]
  end

  test "rejects inconsistent duplicate authoring metadata and raw corpus fields without echoing content" do
    assert_raises(ArgumentError) { Coverage.summarize([metadata, metadata.merge("split" => "train")]) }
    assert_raises(ArgumentError) { Coverage.summarize([metadata.except("locale")]) }
    error = assert_raises(ArgumentError) { Coverage.summarize([metadata.merge("text" => "private raw mention")]) }
    refute_includes error.message, "private raw mention"
  end
end
