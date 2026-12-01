require "test_helper"

class Finance::Fx::ProvidersTest < ActiveSupport::TestCase
  Fx = Finance::Fx
  FakeHttp = Struct.new(:payload) do
    def get(uri) = payload
  end

  test "Frankfurter keeps exact decimals, observation dates and unknown publication time" do
    rows = %w[EUR GBP JPY].map do |c|
      %({"base":"USD","quote":"#{c}","date":"2024-05-10","rate":1.123456789012345678,"providers":[{"date":"2024-05-09"},{"date":"2024-05-10","excluded":true}]})
    end
    rows << %({"base":"USD","quote":"USD","date":"2024-05-10","rate":1})
    rows << %({"base":"USD","quote":"CAD","date":"2024-05-09","rate":1.2,"providers":[{"date":"2024-05-03"},{"date":"2024-05-09"}]})
    rows << %({"base":"USD","quote":"AED","date":"2024-05-09","rate":3.67,"providers":[{"date":"2024-05-08","excluded":true}]})
    provider = Fx::Providers::Frankfurter.new(http: FakeHttp.new("[#{rows.join(",")}]"))
    sheet = provider.fetch(on: Date.new(2024, 5, 10))
    assert_nil sheet.published_at
    assert_equal "1.123456789012345678", sheet.rates.fetch("EUR")
    assert_equal "2024-05-09", sheet.observed_on.fetch("EUR")
    valuation = Fx::Valuation.new(snapshot: sheet, on: Date.new(2024, 5, 10))
    result = valuation.convert(amount: "1", from: "CAD", to: "AED")
    assert_equal ["2024-05-09", "2024-05-10", "2024-05-03", "stale"], result.values_at(:effective_on, :snapshot_effective_on, :observed_on, :freshness)
    assert_includes result[:warnings], "observation_date_unavailable"
    assert_nil sheet.observed_on["AED"]
    roundtrip = Fx::Snapshot.new(**sheet.as_json.except(:id, :rate_type))
    assert_equal sheet.id, roundtrip.id
    assert_raises(Fx::Providers::Unavailable) { provider.fetch(on: Date.new(2024, 5, 1)) }
    assert_raises(Fx::Providers::Unavailable) { Fx::Providers::Frankfurter.new(http: FakeHttp.new("[]")).fetch }
  end

  test "ECB returns an internally consistent sheet using the prior business date on weekends" do
    body = "<Cube><Cube time='2024-05-10'><Cube currency='USD' rate='1.08'/><Cube currency='GBP' rate='0.86'/><Cube currency='JPY' rate='170'/></Cube></Cube>"
    provider = Fx::Providers::Ecb.new(http: FakeHttp.new(body))
    sheet = provider.fetch(on: Date.new(2024, 5, 12))
    assert_equal "EUR", sheet.base
    assert_equal Date.new(2024, 5, 10), sheet.effective_on
    assert_raises(Fx::Providers::Unavailable) { provider.fetch(on: Date.new(2024, 5, 9)) }
  end

  class MemoryStore
    attr_reader :states, :sheets
    def initialize
      @states, @sheets = {}, {}
      @lock = Mutex.new
    end

    def with_lock(&block)
      return :busy unless @lock.try_lock
      begin
        block.call
      ensure
        @lock.unlock
      end
    end

    def health(key) = @states[key]
    def record(key, state) = @states[key] = state
    def save(sheet, synchronized_at:) = @sheets[sheet.id] ||= sheet
    def latest(on:, id: nil) = @sheets.values.select { |s| s.effective_on <= on && (!id || s.id == id) }.max_by(&:effective_on)
  end

  class Source
    attr_reader :calls
    def initialize(&fetch)
      @fetch, @calls = fetch, 0
    end

    def fetch(on:)
      @calls += 1
      @fetch.call
    end
  end

  test "fallback, duplicate cooldown, abnormal changes and failure backoff preserve last good data" do
    store = MemoryStore.new
    now = Time.utc(2024, 5, 10, 18)
    sheet = ->(eur) { Fx::Snapshot.new(base: "USD", effective_on: now.to_date, provider: "Mock", rates: {"EUR" => eur}, fetched_at: now.iso8601) }
    value = "0.82"
    outage = Source.new { raise Fx::Providers::Unavailable, "http_503" }
    fallback = Source.new { sheet.call(value) }
    sync = Fx::Synchronizer.new(store: store, providers: [outage, fallback], clock: -> { now }, sleeper: ->(_) {})
    assert_equal :ok, sync.sync
    assert_equal [2, 1], [outage.calls, fallback.calls]
    assert_equal :cached, sync.sync
    now += 3601
    assert_equal :ok, sync.sync
    assert_equal 1, store.sheets.size
    value = "82"
    now += 3601
    assert_equal :unavailable, sync.sync
    assert_equal :cached, sync.sync
    assert_equal 1, store.sheets.size
    assert_equal "0.82", store.latest(on: now.to_date).rates["EUR"]
    history = Fx::History.new(store: store)
    assert_nil history.convert(on: now.to_date - 1, amount: "10", from: "USD", to: "EUR")[:converted_amount]
    assert_equal "8.20", history.convert(on: now.to_date, amount: "10", from: "USD", to: "EUR")[:converted_amount]
  end

  test "overlapping synchronizations do not issue a second request" do
    entered, release = Queue.new, Queue.new
    provider = Source.new {
      entered << true
      release.pop
      raise Fx::Providers::Unavailable, "invalid_rows"
    }
    sync = Fx::Synchronizer.new(store: MemoryStore.new, providers: [provider])
    running = Thread.new { sync.sync }
    entered.pop
    assert_equal :busy, sync.sync
    release << true
    assert_equal :unavailable, running.value
    assert_equal 1, provider.calls
  end
end
