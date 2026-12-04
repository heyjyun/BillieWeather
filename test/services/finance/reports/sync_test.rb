require "test_helper"

# Finance::Reports::Sync (desktop ↔ cloud saved definitions): revisions, conflicts, tombstones, paging and
# owner isolation. The same revision rules as the desktop store (clients/universal/src/reports/localStore.ts):
# create → 0, each accepted edit +1, a stale or blind write is a conflict and never overwrites, an edit to a
# deleted row is refused.
class Finance::Reports::SyncTest < ActiveSupport::TestCase
  DEFINITION = {"schema" => "billie-report/1", "title" => "Dining", "period" => {"preset" => "last_3_months"}, "comparison" => "none",
                "currency" => "base", "filters" => [], "blocks" => [{"id" => "s1", "type" => "section", "section" => "data_quality"}]}.freeze

  setup do
    @user = create(:user)
    @other = create(:user)
    @sync = Finance::Reports::Sync.new(@user)
  end

  def change(uuid, base, **extra) = {"uuid" => uuid, "baseRevision" => base, "title" => "T", "definition" => DEFINITION}.merge(extra.transform_keys(&:to_s))

  test "revisions: create 0, edit +1, stale and blind writes are conflicts that never overwrite" do
    uuid = SecureRandom.uuid
    assert_equal [0], @sync.push([change(uuid, nil)])["applied"].map { |a| a["revision"] }
    assert_equal [1], @sync.push([change(uuid, 0, title: "B")])["applied"].map { |a| a["revision"] }
    stale = @sync.push([change(uuid, 0, title: "stale")])
    assert_empty stale["applied"]
    assert_equal [uuid, "B", 1], stale["conflicts"].sole.then { |c| [c["uuid"], c.dig("server", "title"), c.dig("server", "revision")] }
    blind = @sync.push([change(uuid, nil, title: "blind")])
    assert_equal "B", blind["conflicts"].sole.dig("server", "title")
    assert_equal "B", Finance::ReportDefinition.for_user(@user).find_by!(uuid: uuid).title
  end

  test "tombstones travel, a stale delete is a conflict, an edit to a tombstone is refused unless restored" do
    uuid = SecureRandom.uuid
    @sync.push([change(uuid, nil)])
    assert_equal "conflict", @sync.push([change(uuid, 5, deleted: true)])["conflicts"].any? ? "conflict" : "applied"
    deleted = @sync.push([change(uuid, 0, deleted: true)])["applied"].sole
    assert_equal [true, 1], deleted.values_at("deleted", "revision")
    row = Finance::ReportDefinition.for_user(@user).find_by!(uuid: uuid)
    assert row.deleted?
    pulled = @sync.pull["definitions"].sole
    assert_equal [uuid, 1], pulled.values_at("uuid", "revision")
    assert pulled["deletedAt"].present?, "the tombstone is pulled"
    refused = @sync.push([change(uuid, 1, title: "edit after delete")])
    assert_equal "deleted", refused["rejected"].sole["error"]
    assert row.reload.deleted?
    restored = @sync.push([change(uuid, 1, title: "restored", restore: true)])
    assert_equal 2, restored["applied"].sole["revision"]
    assert_not row.reload.deleted?
    assert_equal "restored", row.title
    # Deleting an unknown uuid is a harmless no-op.
    assert_equal [{"uuid" => (u = SecureRandom.uuid), "revision" => nil, "deleted" => true}], @sync.push([change(u, nil, deleted: true)])["applied"]
  end

  test "pull pages by updated_at with a cursor that never skips rows" do
    uuids = Array.new(5) { SecureRandom.uuid }
    uuids.each_with_index { |uuid, i| travel_to(Time.utc(2026, 12, 1, 0, 0, i)) { @sync.push([change(uuid, nil)]) } }
    seen = []
    since = nil
    loop do
      page = @sync.pull(since: since, limit: 2)
      seen.concat(page["definitions"].map { |d| d["uuid"] })
      since = Time.iso8601(page["serverTime"])
      break unless page["more"]
    end
    assert_equal uuids, seen
    assert_empty @sync.pull(since: since)["definitions"]
    travel_to(1.day.from_now) { @sync.push([change(uuids.first, 0, title: "later")]) }
    assert_equal [uuids.first], @sync.pull(since: since)["definitions"].map { |d| d["uuid"] }
  end

  test "owner isolation: the same uuid is a different row per person and is never visible across" do
    uuid = SecureRandom.uuid
    @sync.push([change(uuid, nil, title: "mine")])
    theirs = Finance::Reports::Sync.new(@other)
    assert_empty theirs.pull["definitions"]
    assert_equal 0, theirs.push([change(uuid, nil, title: "theirs")])["applied"].sole["revision"], "no conflict with another person's row"
    assert_equal "mine", Finance::ReportDefinition.for_user(@user).find_by!(uuid: uuid).title
    assert_equal ["theirs"], theirs.pull["definitions"].map { |d| d["title"] }
    theirs.push([change(uuid, 0, deleted: true)])
    assert_not Finance::ReportDefinition.for_user(@user).find_by!(uuid: uuid).deleted?
  end

  test "invalid input is rejected per change, never raised" do
    result = @sync.push([{"uuid" => "nope"}, change(SecureRandom.uuid, nil, definition: {"schema" => "billie-report/1", "blocks" => "x"}), change(SecureRandom.uuid, nil, kind: "evil"), "string"])
    assert_equal %w[invalid invalid_definition invalid invalid], result["rejected"].map { |r| r["error"] }
    assert_raises(ArgumentError) { @sync.push("nope") }
    assert_raises(ArgumentError) { @sync.push(Array.new(201) { change(SecureRandom.uuid, nil) }) }
  end

  test "snapshots are immutable and only listed for their owner" do
    snapshot = Finance::ReportSnapshot.create!(user: @user, title: "S", definition: DEFINITION, result: {"schema" => "billie-report-result/1"},
      period_end: Date.new(2026, 11, 30), generated_at: Time.current, currency: "USD", calculation_version: "reports-calc/1", facts_digest: "a" * 64)
    assert_raises(ActiveRecord::ReadOnlyRecord) { snapshot.update!(title: "changed") }
    assert_raises(ActiveRecord::ReadOnlyRecord) { Finance::ReportSnapshot.find(snapshot.id).update!(result: {}) }
    assert_empty Finance::ReportSnapshot.for_user(@other)
  end
end
