require "test_helper"

# The rate archive an app downloads: the newest batch, and (PWA-035) older history in pages, so a device can
# value entries older than its first refresh. Synthetic sheets only.
class ClientApi::V1::FxControllerTest < ActionDispatch::IntegrationTest
  setup do
    @user = create(:onboarded_user)
    @headers = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
    @store = Finance::Fx::Store.new
    Finance::Fx::Store::Sheet.delete_all
  end

  test "history pages walk back one sheet per day, the one a valuation uses, until the archive ends" do
    first = Date.new(2026, 3, 1)
    150.times { |offset| save(first + offset, "Synthetic", "0.9") }
    # Two more revisions of one old day: Frankfurter wins over a later sheet of another provider.
    save(first + 10, "Frankfurter", "0.8", at: 1)
    save(first + 10, "Later", "0.7", at: 2)

    get "/api/client/v1/finance/fx", params: {archive: "1"}, headers: @headers
    assert_response :success
    newest = response.parsed_body["archive"].map { |item| item.dig("snapshot", "effective_on") }
    assert_equal 32, newest.length
    assert_nil response.parsed_body["history"]

    seen = []
    cursor = newest.min
    pages = 0
    while cursor
      get "/api/client/v1/finance/fx", params: {archive: "1", before: cursor}, headers: @headers
      assert_response :success
      body = response.parsed_body
      assert_nil body["archive"], "a history page does not repeat the newest batch"
      days = body["history"].map { |item| item.dig("snapshot", "effective_on") }
      assert_operator days.length, :<=, ClientApi::V1::FxController::HISTORY_PAGE
      assert_equal days.sort.reverse, days
      assert days.all? { |day| day < cursor }
      seen.concat(body["history"])
      cursor = body["history_before"]
      pages += 1
      assert_operator pages, :<, 10
    end
    assert_equal 2, pages
    days = seen.map { |item| item.dig("snapshot", "effective_on") }
    assert_equal (first...(first + 118)).map(&:iso8601), days.sort
    assert_equal days.uniq, days
    assert_equal "Frankfurter", seen.find { |item| item.dig("snapshot", "effective_on") == (first + 10).iso8601 }.dig("snapshot", "provider")
    assert seen.all? { |item| Time.iso8601(item["synchronized_at"]) }
  end

  test "recent and paged history identify an accepted revision even after the original sheet is reselected" do
    day = Date.new(2026, 3, 5)
    save(day, "Frankfurter", "0.8")
    original = @store.latest(on: day)
    stamp = Time.utc(2026, 3, 5, 21)
    fallback = Finance::Fx::Snapshot.new(base: "USD", effective_on: day, provider: "European Central Bank",
      fetched_at: stamp.iso8601, rates: {"GBP" => "0.7"})
    @store.with_lock { @store.publish(fallback, synchronized_at: stamp) }
    get "/api/client/v1/finance/fx", params: {archive: "1"}, headers: @headers
    assert_response :success
    recent = response.parsed_body
    assert_equal fallback.id, recent.dig("snapshot", "id")
    assert_equal 1, recent.fetch("selection_revision")
    assert_equal 1, recent.fetch("archive").find { |row| row.dig("snapshot", "id") == fallback.id }.fetch("selection_revision")

    get "/api/client/v1/finance/fx", params: {archive: "1", before: (day + 1).iso8601}, headers: @headers
    assert_response :success
    history = response.parsed_body.fetch("history")
    assert_equal [fallback.id], history.map { |row| row.dig("snapshot", "id") }
    assert_equal 1, history.first.fetch("selection_revision")

    @store.with_lock { @store.publish(original, synchronized_at: stamp + 1.hour) }
    get "/api/client/v1/finance/fx", params: {archive: "1", known: recent.fetch("archive_version")}, headers: @headers
    assert_response :success
    assert_equal 2, response.parsed_body.fetch("selection_revision")
    assert_equal original.id, response.parsed_body.dig("archive", 0, "snapshot", "id")
  end

  test "a late selection outside the recent archive remains reachable from an older cursor" do
    day = Date.new(2026, 3, 1)
    40.times { |offset| save(day + offset, "Synthetic", "0.9") }
    get "/api/client/v1/finance/fx", params: {archive: "1"}, headers: @headers
    previous = response.parsed_body.fetch("archive_version")
    old = @store.latest(on: day)
    @store.with_lock { @store.publish(old, synchronized_at: Time.utc(2026, 4, 15)) }
    get "/api/client/v1/finance/fx", params: {archive: "1", known: previous}, headers: @headers
    assert_response :success
    assert_nil response.parsed_body["archive"]
    assert_equal 1, response.parsed_body.fetch("selection_through")

    get "/api/client/v1/finance/fx", params: {selection_after: 0}, headers: @headers
    assert_response :success
    body = response.parsed_body
    assert_equal 1, body.fetch("selection_after")
    assert_equal [old.id], body.fetch("selections").map { |row| row.dig("snapshot", "id") }

    get "/api/client/v1/finance/fx", params: {selection_after: body.fetch("selection_after")}, headers: @headers
    assert_equal [], response.parsed_body.fetch("selections")
  end

  test "a malformed cursor is ignored and an anonymous request is refused" do
    save(Date.new(2026, 3, 1), "Synthetic", "0.9")
    get "/api/client/v1/finance/fx", params: {archive: "1", before: "not-a-day"}, headers: @headers
    assert_response :success
    assert_nil response.parsed_body["history"]
    assert_equal 1, response.parsed_body["archive"].length
    get "/api/client/v1/finance/fx", params: {archive: "1", before: "2026-12-01"}
    assert_response :unauthorized
  end

  private

  def save(day, provider, eur, at: 0)
    stamp = Time.utc(day.year, day.month, day.day, 20 + at)
    snapshot = Finance::Fx::Snapshot.new(base: "USD", effective_on: day.iso8601, provider: provider, fetched_at: stamp.iso8601, rates: {"USD" => "1", "EUR" => eur})
    @store.save(snapshot, synchronized_at: stamp)
  end
end
