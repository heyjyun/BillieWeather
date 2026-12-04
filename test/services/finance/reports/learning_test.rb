require "test_helper"

# Reports learning loop: implicit vs explicit, learned personal templates, no cross-user promotion; and sync.
class FinanceReportsLearningTest < ActiveSupport::TestCase
  DEFINITION = {"schema" => "billie-report/1", "title" => "Dining", "period" => {"preset" => "last_3_months"}, "comparison" => "none",
                "currency" => "base", "filters" => [], "blocks" => [{"id" => "s1", "type" => "section", "section" => "data_quality"}]}.freeze

  setup do
    @user = create(:user)
    @other = create(:user)
  end

  test "exports are implicit, saves and thumbs are explicit" do
    Finance::Reports::Learning.record(@user, "report_exported", format: "pdf")
    Finance::Reports::Learning.record(@user, "report_saved")
    assert_equal [false, true], Finance::ReportSignal.for_user(@user).order(:id).pluck(:explicit)
  end

  test "a learned personal template needs a repeated request and explicit approval, and stays private" do
    text = "Dining out the last three months"
    assert_nil Finance::Reports::Learning.approve(@user, definition_json: DEFINITION, request_text: text)
    learned = Finance::Reports::Learning.approve(@user, definition_json: DEFINITION, request_text: text.upcase + "!")
    assert_equal %w[template learned], [learned.kind, learned.origin]
    assert_equal Finance::Reports::Learning.fingerprint(text), learned.definition.dig("origin", "command")
    assert_equal learned, Finance::Reports::Learning.approve(@user, definition_json: DEFINITION, request_text: text)
    assert_equal 1, Finance::Reports::Learning.learned_configurations(@user).size
    assert_empty Finance::Reports::Learning.learned_configurations(@other)
    refute Finance::Reports::Learning.global_candidates_enabled?
  end

  test "an invalid definition is never learned" do
    2.times { assert_nil Finance::Reports::Learning.approve(@user, definition_json: DEFINITION.merge("blocks" => [{"id" => "x", "type" => "script"}]), request_text: "x") }
  end

  test "sync refuses a stale revision as a conflict and returns the newer server copy" do
    sync = Finance::Reports::Sync.new(@user)
    uuid = SecureRandom.uuid
    first = sync.push([{"uuid" => uuid, "baseRevision" => nil, "title" => "A", "definition" => DEFINITION}])
    assert_equal 0, first["applied"].sole["revision"]
    second = sync.push([{"uuid" => uuid, "baseRevision" => 0, "title" => "B", "definition" => DEFINITION}])
    assert_equal 1, second["applied"].sole["revision"]
    stale = sync.push([{"uuid" => uuid, "baseRevision" => 0, "title" => "C", "definition" => DEFINITION}])
    assert_equal "B", stale["conflicts"].sole.dig("server", "title")
    assert_equal "B", Finance::ReportDefinition.find_by(uuid: uuid).title
    deleted = sync.push([{"uuid" => uuid, "baseRevision" => 1, "deleted" => true}])
    assert deleted["applied"].sole["deleted"]
    assert Finance::ReportDefinition.find_by(uuid: uuid).deleted?
    assert_equal uuid, sync.pull["definitions"].sole["uuid"]
    assert_empty Finance::Reports::Sync.new(@other).pull["definitions"]
  end

  test "sync never touches another person's definition with the same uuid and rejects invalid definitions" do
    uuid = SecureRandom.uuid
    Finance::Reports::Sync.new(@other).push([{"uuid" => uuid, "title" => "Theirs", "definition" => DEFINITION}])
    result = Finance::Reports::Sync.new(@user).push([{"uuid" => uuid, "title" => "Mine", "definition" => DEFINITION},
      {"uuid" => SecureRandom.uuid, "title" => "Bad", "definition" => {"schema" => "nope"}}])
    assert_equal ["invalid_definition"], result["rejected"].map { |r| r["error"] }
    assert_equal "Theirs", Finance::ReportDefinition.for_user(@other).find_by(uuid: uuid).title
  end
end
