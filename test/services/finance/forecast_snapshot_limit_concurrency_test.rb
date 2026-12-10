require "test_helper"
require "timeout"

class Finance::ForecastSnapshotLimitConcurrencyTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  test "two different forecast shapes competing for the last place capture exactly one snapshot" do
    user = create(:user)
    forecast = {days: 30, method: :linear, requested_engine: :linear, currency: "USD",
      income_adjustment: 0, expense_adjustment: 0}
    limit = Finance::ForecastSnapshotter::DAILY_LIMIT
    (limit - 1).times do |i|
      Finance::ForecastSnapshotter.capture!(user: user, forecast: forecast.merge(income_adjustment: i))
    end

    processes = Queue.new
    workers = []
    User.transaction do
      # A row lock holds both old writers at their foreign key check after they count.
      # A serialized writer instead waits before reserving the remaining place.
      User.lock.find(user.id)
      workers = [limit, limit + 1].map do |adjustment|
        Thread.new do
          ActiveRecord::Base.connection_pool.with_connection do |connection|
            processes << connection.select_value("SELECT pg_backend_pid()")
            Finance::ForecastSnapshotter.capture!(user: User.find(user.id), forecast: forecast.merge(income_adjustment: adjustment))
          end
        end
      end
      Timeout.timeout(15) do
        pids = workers.map { Integer(processes.pop) }
        sql = "SELECT COUNT(*) FROM pg_stat_activity WHERE pid IN (#{pids.join(',')}) AND cardinality(pg_blocking_pids(pid)) > 0"
        ActiveRecord::Base.uncached do
          sleep 0.01 until ActiveRecord::Base.connection.select_value(sql) == workers.size
        end
      end
    end
    assert_equal 1, workers.filter_map(&:value).size
    assert_equal limit, Finance::ForecastSnapshot.for_user(user).count
  ensure
    workers&.each(&:join)
    user&.destroy!
  end
end
