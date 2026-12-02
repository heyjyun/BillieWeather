require "test_helper"

# Provider-independent valuation architecture: registry and unavailable reasons, evidence ranking, labelling of
# unverified results, exclusion of sensitive identifiers from provider requests, and evidence persistence.
# No network: external providers are the registered (unavailable) ones or the MOCKED FakeProvider below.
class Finance::FixedAssets::ValuationProvidersTest < ActiveSupport::TestCase
  TODAY = Date.new(2026, 11, 15)
  V = Finance::FixedAssets::Valuation

  # MOCKED external provider: returns the evidence it was built with and records what it received.
  class FakeProvider < Finance::FixedAssets::Valuation::Provider
    attr_reader :calls

    def initialize(evidence: [], types: CAPABILITIES, error: nil)
      @evidence, @types, @error, @calls = evidence, types, error, []
    end

    def key = "fake_market_data"
    def asset_types = @types
    def available? = true

    def fetch(asset, request)
      @calls << [asset, request]
      raise @error if @error
      @evidence
    end
  end

  setup do
    @user = create(:onboarded_user, usage_region: "US")
  end

  def asset(**attributes)
    defaults = {user: @user, name: "Synthetic car", category: "vehicle", asset_type: "car", currency: "USD", purchase_price: 30_000}
    Finance::FixedAsset.create!(defaults.merge(acquired_on: Date.new(2023, 1, 1)).merge(attributes))
  end

  def evidence(kind, amount, days_ago: 10, source: "fake_market_data", **extra)
    V::Evidence.new(kind: kind, source: source, attribution: "Synthetic source", amount: amount, currency: "USD", observed_at: TODAY - days_ago, **extra)
  end

  def engine(record, providers: [], comparables: [])
    registry = V::Registry.new(V::Registry.internal(comparables: comparables, today: TODAY, currency: record.currency) + providers)
    Finance::FixedAssets::ValuationEngine.new(asset: record, today: TODAY, registry: registry)
  end

  test "every real provider is registered as unavailable with a reason; capabilities cover each asset type" do
    assert V::Registry::EXTERNAL.none?(&:available?)
    assert V::Registry::EXTERNAL.all? { |p| V::ExternalProvider::REASONS.include?(p.unavailable_reason) }
    assert_raises(V::Provider::Unavailable) { V::Registry::EXTERNAL.first.fetch(nil, nil) }
    %w[real_estate vehicle equipment precious_metals other].each do |category|
      list = V::Registry.providers_for(category)
      assert list.any?, "#{category} has candidates"
      assert list.all? { |p| p[:available] == false && p[:reason].present? }
    end
    assert_equal %w[chrono24 ebay watchcharts], V::Registry.providers_for("precious_metals").map { |p| p[:key] }.sort
    assert_equal V::Registry.providers_for("vehicle"), Finance::FixedAssets::ValuationEngine.providers_for("vehicle")
    internal = V::Registry.internal(today: TODAY, currency: "USD")
    assert internal.all? { |p| p.internal? && p.available? }
    assert_equal %w[user_comparables appraisal_record user_estimate_record], internal.map(&:key)
    assert_raises(ArgumentError) { V::Registry.new([FakeProvider.new, FakeProvider.new]) }
  end

  test "with only the registered providers no request leaves the app and the limitation says so" do
    result = Finance::FixedAssets::ValuationEngine.new(asset: asset, today: TODAY).estimate
    assert_equal :insufficient_evidence, result.status
    assert_includes result.limitations, :no_provider_connected
    assert_nil result.label
  end

  test "ranking: completed sales beat an appraisal, which beats asking prices; references never become a value" do
    record = asset
    record.valuations.create!(user: @user, amount: 26_000, valued_on: TODAY - 30, source: "appraisal")
    sold = FakeProvider.new(evidence: [evidence("completed_sale", 20_000), evidence("completed_sale", 22_000, days_ago: 20),
      evidence("completed_sale", 21_000, days_ago: 40), evidence("asking_price", 40_000),
      evidence("book_value_reference", 1, source: "fake_market_data"), evidence("purchase_price_reference", 99_999)])
    result = engine(record, providers: [sold]).estimate
    assert_equal [:estimated, "completed_sales", 21_000, 3, true, "verified_market_value"],
      [result.status, result.method, result.amount, result.comparable_count, result.verified, result.label]
    assert_equal [20_000, 22_000], [result.range_low, result.range_high]       # min..max for fewer than 4
    assert_equal "medium", result.confidence                                    # 3 recent sales, spread 2,000 / 21,000
    assert result.evidence.all? { |e| e["kind"] == "completed_sale" }, "references and asking prices are not used"
    assert_equal "30000.0", result.references[:purchase_price], "purchase price stays a reference"

    appraisal = engine(record, providers: [FakeProvider.new(evidence: [evidence("asking_price", 40_000)])]).estimate
    assert_equal ["professional_appraisal", 26_000, "high", true], [appraisal.method, appraisal.amount, appraisal.confidence, appraisal.verified]
    assert_equal "appraisal", appraisal.evidence.sole["kind"]

    only_refs = engine(asset(name: "Synthetic car 2"), providers: [FakeProvider.new(evidence: [evidence("book_value_reference", 5_000),
      evidence("purchase_price_reference", 30_000)])]).estimate
    assert_equal :insufficient_evidence, only_refs.status, "references never become market value"
  end

  test "asking prices only: an estimate labelled not a verified market value, always low confidence" do
    result = engine(asset, comparables: [{kind: "asking", amount: "25000", date: (TODAY - 3).iso8601, label: "Synthetic listing"},
      {kind: "asking", amount: "27000"}]).estimate
    assert_equal [:estimated, "asking_prices", 26_000, "low", false, "not_verified_market_value"],
      [result.status, result.method, result.amount, result.confidence, result.verified, result.label]
    assert_includes result.limitations, :asking_prices_only
    assert_includes result.limitations, :not_verified_market_value
    assert_equal %w[asking_price asking_price], result.evidence.map { |e| e["kind"] }
  end

  test "only the person's own estimate: shown as such, never suggested as a market value" do
    record = asset
    record.valuations.create!(user: @user, amount: 24_000, valued_on: TODAY - 60, source: "manual")
    result = engine(record).estimate
    assert_equal [:user_estimate_only, 24_000, false, "not_verified_market_value", "user_estimate"],
      [result.status, result.amount, result.verified, result.label, result.method]
    assert_not result.estimated?, "the controller never stores it as a suggestion"
    assert_includes result.limitations, :user_estimate_only
  end

  test "sensitive identifiers never reach an external provider request; the asset record is not passed either" do
    details = {
      "vin" => "SYNTHVIN0000000001", "registration" => "SYN-123", "make" => "Synthetic", "model" => "Model S",
      "model_year" => 2022, "mileage" => "30000", "notes" => "private note", "location" => "Synthetic street 1",
      "insurance_policy" => "POL-SECRET"
    }
    record = asset(details: details, location: "Synthetic town", note: "do not share")
    fake = FakeProvider.new(evidence: [evidence("completed_sale", 21_000)])
    engine(record, providers: [fake]).estimate
    asset_arg, request = fake.calls.sole
    assert_nil asset_arg, "external providers never receive the asset record"
    assert_equal({"make" => "Synthetic", "model" => "Model S", "model_year" => 2022, "mileage" => "30000.0"}, request.attributes)
    serialized = request.to_h.to_json
    %w[SYNTHVIN0000000001 SYN-123 POL-SECRET private\ note Synthetic\ street Synthetic\ town do\ not\ share Synthetic\ car].each do |secret|
      assert_not_includes serialized, secret
    end
    assert_equal "vehicle", request.capability

    Finance::FixedAssets::Taxonomy::SENSITIVE_KEYS.each do |key|
      assert_raises(V::Request::SensitiveField, key) do
        V::Request.new(capability: "vehicle", category: "vehicle", asset_type: "car", currency: "USD", as_of: TODAY, attributes: {key => "x"})
      end
    end
    assert_raises(ArgumentError) { V::Request.new(capability: "vehicle", category: "vehicle", asset_type: nil, currency: "USD", as_of: TODAY, attributes: {"name" => "x"}) }

    estate = asset(name: "Synthetic flat", category: "real_estate", asset_type: "residential_property",
      details: {"property_address" => "1 Synthetic Road", "property_size" => "80", "area_unit" => "sqm"})
    request = Finance::FixedAssets::ValuationEngine.new(asset: estate, today: TODAY).request
    assert_equal %w[area_unit property_size], request.attributes.keys.sort
    assert_equal "real_estate", request.capability
  end

  test "a failing or wrong-currency provider adds a limitation, never a figure" do
    failing = FakeProvider.new(error: V::Provider::Error.new("synthetic outage"))
    result = engine(asset, providers: [failing]).estimate
    assert_equal :insufficient_evidence, result.status
    assert_includes result.limitations, :provider_error

    euro = FakeProvider.new(evidence: [V::Evidence.new(kind: "completed_sale", source: "fake_market_data", amount: 1, currency: "EUR")])
    assert_includes engine(asset(name: "Synthetic car 3"), providers: [euro]).estimate.limitations, :currency_mismatch_ignored
    assert_equal [], engine(asset(name: "Synthetic car 4"), providers: [FakeProvider.new(types: %w[real_estate], evidence: [evidence("completed_sale", 1)])])
      .estimate.evidence, "a provider is asked only for its own asset types"
  end

  test "evidence validates its inputs and round-trips through jsonb, including the legacy shape" do
    assert_raises(V::Evidence::Invalid) { V::Evidence.new(kind: "rumour", source: "x", amount: 1, currency: "USD") }
    assert_raises(V::Evidence::Invalid) { V::Evidence.new(kind: "completed_sale", source: "x", amount: 0, currency: "USD") }
    assert_raises(V::Evidence::Invalid) { V::Evidence.new(kind: "completed_sale", source: "", amount: 1, currency: "USD") }
    assert_nil V::Evidence.new(kind: "completed_sale", source: "x", amount: 1, currency: "USD", url: "javascript:alert(1)").url
    assert_equal 0, V::Evidence.new(kind: "book_value_reference", source: "x", amount: 1, currency: "USD", confidence_weight: 1).confidence_weight

    e = evidence("completed_sale", "21000.5", url: "https://example.test/sale/1")
    assert_equal e, V::Evidence.from_h(JSON.parse(e.to_h.to_json))
    legacy = V::Evidence.from_h({"kind" => "sold", "amount" => "1500.0", "currency" => "USD", "date" => "2026-11-01", "label" => "Synthetic"})
    assert_equal ["completed_sale", Date.new(2026, 11, 1), "legacy"], [legacy.kind, legacy.observed_at, legacy.source]
  end

  test "a suggestion stores each evidence item's kind, source, attribution and timestamp in the evidence jsonb" do
    record = asset
    fake = FakeProvider.new(evidence: [evidence("completed_sale", 20_000, url: "https://example.test/a"), evidence("completed_sale", 22_000, days_ago: 5)])
    result = engine(record, providers: [fake]).estimate
    valuation = Finance::FixedAssets::ValuationReview.suggest!(asset: record, user: @user, result: result)
    stored = Finance::FixedAssetValuation.find(valuation.id).evidence
    assert_equal 2, stored.size
    first = stored.first
    assert_equal ["completed_sale", "fake_market_data", "Synthetic source", (TODAY - 10).iso8601, "USD", "20000.0", "https://example.test/a"],
      first.values_at("kind", "source", "attribution", "observed_at", "currency", "amount", "url")
    assert_equal [valuation.method, "suggested"], ["completed_sales", valuation.status]
    assert_equal stored.map { |h| V::Evidence.from_h(h) }.map(&:amount), [20_000, 22_000]
  end
end
