require "test_helper"
require "support/billie_method_stub"

# VL2-E adversarial checks for 3d1818f9 (Prophet fit cache). Copy into test/services/finance/ of an export.
class Finance::ProphetProjectorVl2eTest < ActiveSupport::TestCase
  include BillieMethodStub

  class Stand < Finance::ProphetProjector
    class << self
      attr_accessor :fits
    end

    private

    def predict(series, _first_date)
      Stand.fits << series.values.sum(&:to_f)
      total = series.values.sum(&:to_f)
      {yhat: Array.new(MAX_HORIZON, total), lower: Array.new(MAX_HORIZON, total), upper: Array.new(MAX_HORIZON, total)}
    end
  end

  setup do
    Stand.fits = []
    @today = Date.new(2026, 11, 30)
    @cache = ActiveSupport::Cache::MemoryStore.new
    @ns = Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE
  end

  def project(income, expenses, prefix)
    Stand.new(daily_income: income, daily_expenses: expenses, today: @today, cache_key: prefix).call
  end

  test "two people never read each other's entries, even when one person's series differ only by owner" do
    stub_method(Rails, :cache, @cache) do
      a = project({@today - 70 => 111}, {@today - 60 => 5}, [@ns, 1])
      b = project({@today - 70 => 999}, {@today - 60 => 5}, [@ns, 11])
      assert_equal 111.0, a.first.income
      assert_equal 999.0, b.first.income
      # Same inputs for a third person: they fit their own (their prefix), never reading person 1's entry.
      project({@today - 70 => 111}, {@today - 60 => 5}, [@ns, 111])
      assert_equal 6, Stand.fits.size
      keys = @cache.instance_variable_get(:@data).keys
      assert keys.all? { |key| key.start_with?("#{@ns}/1/", "#{@ns}/11/", "#{@ns}/111/") }, keys.inspect
      Finance::DataDeletion.clear_cached_forecasts(1, cache: @cache)
      remaining = @cache.instance_variable_get(:@data).keys
      assert remaining.none? { |key| key.start_with?("#{@ns}/1/") }
      assert_equal 4, remaining.size, "deleting person 1 leaves 11 and 111 alone"
    end
  end

  test "an exclusion carried in the prefix (as CashFlowForecast does) refits the unchanged spending series too" do
    stub_method(Rails, :cache, @cache) do
      income = {@today - 70 => 100, @today - 10 => 50}
      expenses = {@today - 60 => 5}
      project(income, expenses, [@ns, 1, "stamp"])
      project(income.except(@today - 10), expenses, [@ns, 1, "stamp", "exclude-income", "digest"])
      assert_equal 4, Stand.fits.size, "spending is refitted because the prefix changed (claim: income only)"
    end
  end

  test "an empty series and an all-zero series share a digest" do
    first = @today - 70
    assert_equal Finance::ProphetProjector.series_digest({}, first_date: first, today: @today),
      Finance::ProphetProjector.series_digest({@today - 5 => 0}, first_date: first, today: @today)
  end

  test "both series empty: call raises instead of returning zeros (callers gate on eligible?)" do
    assert_raises(NoMethodError) { Stand.new(daily_income: {}, daily_expenses: {}, today: @today).call }
    refute Finance::ProphetProjector.eligible?({}, {}, today: @today)
  end
end
