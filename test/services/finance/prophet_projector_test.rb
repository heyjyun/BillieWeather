require "test_helper"
require "support/billie_method_stub"

# The Prophet fit cache: what its key covers, what a view costs in fits, and what concurrent views cost.
# Fits are replaced by a counting stand-in except in the one test that runs Prophet itself.
class Finance::ProphetProjectorTest < ActiveSupport::TestCase
  include BillieMethodStub

  # Counts fits, can hold them open, and returns values that depend on the series so mix-ups show.
  class CountingProjector < Finance::ProphetProjector
    class << self
      attr_accessor :fits, :running, :most_running, :gate, :started
    end

    def self.reset!
      self.fits = []
      self.running = 0
      self.most_running = 0
      self.gate = nil
      self.started = Queue.new
      @count = Mutex.new
    end

    def self.count = @count

    private

    def predict(series, first_date)
      total = series.values.sum(&:to_f)
      CountingProjector.count.synchronize do
        CountingProjector.fits << total
        CountingProjector.running += 1
        CountingProjector.most_running = [CountingProjector.most_running, CountingProjector.running].max
      end
      CountingProjector.started << true
      CountingProjector.gate&.pop
      CountingProjector.count.synchronize { CountingProjector.running -= 1 }
      {yhat: Array.new(MAX_HORIZON) { |i| total + i }, lower: Array.new(MAX_HORIZON, total - 1), upper: Array.new(MAX_HORIZON, total + 1)}
    end
  end

  setup do
    CountingProjector.reset!
    @today = Date.new(2026, 11, 30)
    @income = {@today - 70 => 1500, @today - 40 => 1500, @today - 10 => BigDecimal("1500.50")}
    @expenses = (0...30).to_h { |i| [@today - 2 * i, BigDecimal("12.34") + i] }
    @cache = ActiveSupport::Cache::MemoryStore.new
    @prefix = [Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE, 42]
    @workers = []
  end

  # A test that fails while fits are held open must not leave them open: a fit still in flight keeps its key in
  # SingleFlight, and every later view of the same series in this process would wait for it forever.
  teardown do
    gate = CountingProjector.gate
    CountingProjector.gate = nil
    16.times { gate << true } if gate
    @workers.each do |worker|
      worker.join(10) || worker.kill
    rescue StandardError
      nil # the thread's own error was already asserted (Thread#join re-raises it)
    end
    flights = Finance::ProphetProjector::SingleFlight.instance_variable_get(:@flights)
    assert_empty flights, "a fit was left in flight"
  end

  def with_cache(&block) = stub_method(Rails, :cache, @cache, &block)

  def project(income: @income, expenses: @expenses, today: @today, cache_key: @prefix, klass: CountingProjector)
    klass.new(daily_income: income, daily_expenses: expenses, today: today, cache_key: cache_key).call
  end

  def digest(series, first_date: @today - 70, today: @today) = Finance::ProphetProjector.series_digest(series, first_date: first_date, today: today)

  test "the key covers every input of a fit" do
    base = digest(@income)
    assert_equal base, digest(@income.dup)
    assert_equal base, digest(@income.transform_values { |value| BigDecimal(value.to_s) }), "the model reads floats: the same amount is the same key"
    assert_equal base, digest(@income.merge(@today - 5 => 0)), "a quiet day is zero whether it is listed or not"
    assert_equal base, digest(@income.merge(@today + 1 => 99)), "days after the frame are not read"
    changed = {
      "an amount" => digest(@income.merge(@today - 10 => BigDecimal("1500.51"))),
      "a cent on another day" => digest(@income.merge(@today - 40 => BigDecimal("1500.01"))),
      "an entry moved by a day" => digest(@income.except(@today - 10).merge(@today - 9 => BigDecimal("1500.50"))),
      "an entry removed" => digest(@income.except(@today - 40)),
      "an entry added" => digest(@income.merge(@today - 3 => 20)),
      "amounts swapped between days" => digest({@today - 70 => BigDecimal("1500.50"), @today - 40 => 1500, @today - 10 => 1500}),
      "the calendar day" => digest(@income, today: @today + 1),
      "the first day of the frame" => digest(@income, first_date: @today - 71)
    }
    changed.each { |what, key| refute_equal base, key, "#{what} must change the key" }
    assert_equal changed.size, changed.values.uniq.size
    assert_match(/\A[0-9a-f]{64}\z/, base)
  end

  test "the key changes with the model settings" do
    base = digest(@income)
    signature = Finance::ProphetProjector::MODEL_SIGNATURE
    assert_includes signature, Prophet::VERSION
    assert_includes signature, Finance::ProphetProjector::INTERVAL_WIDTH.to_s
    Finance::ProphetProjector.send(:remove_const, :MODEL_SIGNATURE)
    Finance::ProphetProjector.const_set(:MODEL_SIGNATURE, "#{signature}|changed")
    refute_equal base, digest(@income)
  ensure
    Finance::ProphetProjector.send(:remove_const, :MODEL_SIGNATURE)
    Finance::ProphetProjector.const_set(:MODEL_SIGNATURE, signature)
  end

  test "rows are the two fits, day by day" do
    rows = project(cache_key: nil)
    income_total = @income.values.sum(&:to_f)
    expense_total = @expenses.values.sum(&:to_f)
    assert_equal Finance::ProphetProjector::MAX_HORIZON, rows.size
    rows.each_with_index do |day, i|
      assert_equal @today + i + 1, day.date
      assert_equal [income_total + i, income_total - 1, income_total + 1], [day.income, day.income_lower, day.income_upper]
      assert_equal [expense_total + i, expense_total - 1, expense_total + 1], [day.expenses, day.expenses_lower, day.expenses_upper]
    end
  end

  test "a view costs two fits once, and none while nothing changed" do
    with_cache do
      first = project
      assert_equal 2, CountingProjector.fits.size
      assert_equal first, project
      assert_equal first, project(income: @income.dup, expenses: @expenses.transform_values { |value| BigDecimal(value.to_s) })
      assert_equal 2, CountingProjector.fits.size, "the cached fits were used"
    end
  end

  test "a change refits only the series it changed, and the cached result is the fitted one" do
    with_cache do
      project
      changed_income = @income.merge(@today - 10 => 900)
      after_income = project(income: changed_income)
      assert_equal 3, CountingProjector.fits.size, "spending was not refitted"
      assert_equal changed_income.values.sum(&:to_f), CountingProjector.fits.last
      project(expenses: @expenses.merge(@today - 1 => 5))
      assert_equal 4, CountingProjector.fits.size, "income was not refitted"
      project(today: @today + 1)
      assert_equal 6, CountingProjector.fits.size, "a new day is a new frame for both"
      uncached = project(income: changed_income, cache_key: nil)
      assert_equal uncached, after_income, "a cached view equals a fresh fit"
    end
  end

  test "without a prefix nothing is read from or written to the cache" do
    with_cache do
      2.times { project(cache_key: nil) }
      assert_equal 4, CountingProjector.fits.size
      assert_empty @cache.instance_variable_get(:@data)
    end
  end

  test "an entry of the wrong shape is fitted again, not used" do
    with_cache do
      project
      keys = @cache.instance_variable_get(:@data).keys
      assert_equal 2, keys.size
      keys.each { |key| @cache.write(key, {"yhat" => [1.0]}) }
      rows = project
      assert_equal 4, CountingProjector.fits.size
      assert_equal @income.values.sum(&:to_f), rows.first.income
    end
  end

  test "entries live under the person's prefix, so deleting their data removes them" do
    with_cache do
      project
      project(cache_key: [Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE, 421])
      assert_equal 4, @cache.instance_variable_get(:@data).size
      Finance::DataDeletion.clear_cached_forecasts(42, cache: @cache)
      remaining = @cache.instance_variable_get(:@data).keys
      assert_equal 2, remaining.size
      assert remaining.all? { |key| key.include?("/421/") }, remaining.inspect
    end
  end

  test "the two series are fitted side by side" do
    CountingProjector.gate = Queue.new
    worker = Thread.new { project(cache_key: nil) }
    @workers << worker
    2.times { Timeout.timeout(10) { CountingProjector.started.pop } }
    assert_equal 2, CountingProjector.most_running
    2.times { CountingProjector.gate << true }
    assert_equal Finance::ProphetProjector::MAX_HORIZON, worker.value.size
  end

  test "identical views that arrive together share one fit per series" do
    CountingProjector.gate = Queue.new
    with_cache do
      workers = Array.new(6) { Thread.new { project } }
      @workers.concat(workers)
      2.times { Timeout.timeout(10) { CountingProjector.started.pop } }
      sleep 0.2 # the other five reach the cache miss and find the fits in flight
      2.times { CountingProjector.gate << true }
      results = workers.map { |worker| Timeout.timeout(10) { worker.value } }
      assert_equal 1, results.uniq.size
      assert_equal 2, CountingProjector.fits.size, "six views, one fit per series"
    end
  end

  test "a failed fit fails every view that waited for it and is not remembered" do
    failing = Class.new(CountingProjector) do
      private

      def predict(series, first_date)
        super
        raise "stan failed"
      end
    end
    CountingProjector.gate = Queue.new
    with_cache do
      workers = Array.new(3) do
        Thread.new do
          Thread.current.report_on_exception = false
          project(klass: failing)
        end
      end
      @workers.concat(workers)
      2.times { Timeout.timeout(10) { CountingProjector.started.pop } }
      sleep 0.2
      2.times { CountingProjector.gate << true }
      workers.each { |worker| assert_raises(RuntimeError) { Timeout.timeout(10) { worker.value } } }
      CountingProjector.gate = nil
      assert_equal Finance::ProphetProjector::MAX_HORIZON, project.size, "the next view fits again"
    end
  end

  test "Prophet itself: the point forecast of a cached view is the forecast of a fresh fit" do
    income = (0...120).to_h { |i| [@today - i, ((i % 30).zero? ? 3000 : 0)] }.reject { |_, value| value.zero? }
    expenses = (0...120).to_h { |i| [@today - i, 20 + (i % 7) * 3] }
    with_cache do
      cached = project(income: income, expenses: expenses, klass: Finance::ProphetProjector)
      assert_equal cached, project(income: income, expenses: expenses, klass: Finance::ProphetProjector)
      fresh = project(income: income, expenses: expenses, klass: Finance::ProphetProjector, cache_key: nil)
      # The point forecast is an optimisation result and repeats exactly; the bands are sampled.
      assert_equal fresh.map(&:income), cached.map(&:income)
      assert_equal fresh.map(&:expenses), cached.map(&:expenses)
      assert cached.all? { |day| day.income >= 0 && day.expenses >= 0 && day.income_lower <= day.income_upper }
    end
  end
end
