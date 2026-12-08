module BilliePerf
  # What one request costs: database round trips (every statement sent, cache hits and schema lookups left
  # out), their kinds, time inside the database driver, wall time, allocated objects and response size.
  class Probe
    Sample = Struct.new(:queries, :writes, :locks, :transactions, :db_ms, :wall_ms, :allocations, :bytes, :status, :statements, keyword_init: true)

    WRITE = /\A\s*(INSERT|UPDATE|DELETE)\b/i
    LOCK = /\bFOR (UPDATE|SHARE|NO KEY UPDATE)\b|pg_advisory/i

    def self.measure
      sample = Sample.new(queries: 0, writes: 0, locks: 0, transactions: 0, db_ms: 0.0, statements: [])
      subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |event|
        payload = event.payload
        next if payload[:cached] || payload[:name] == "SCHEMA"
        sql = payload[:sql].to_s
        sample.queries += 1
        sample.db_ms += event.duration
        sample.transactions += 1 if payload[:name] == "TRANSACTION"
        sample.writes += 1 if sql.match?(WRITE)
        sample.locks += 1 if sql.match?(LOCK)
        sample.statements << [event.duration.round(2), sql]
      end
      allocated = GC.stat(:total_allocated_objects)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      response = yield
      sample.wall_ms = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000
      sample.allocations = GC.stat(:total_allocated_objects) - allocated
      sample.status, sample.bytes = response
      sample
    ensure
      ActiveSupport::Notifications.unsubscribe(subscriber)
    end

    def self.percentile(values, p)
      sorted = values.sort
      sorted[[(p / 100.0 * sorted.size).ceil - 1, 0].max]
    end

    # Statements grouped by shape (numbers and quoted values removed), most frequent first: repeated
    # shapes are the N+1 and duplicate-read candidates.
    def self.shapes(statements)
      statements.group_by { |_, sql| sql.gsub(/'[^']*'/, "?").gsub(/\b\d+\b/, "?").gsub("$?", "?").squish.first(220) }
        .map { |shape, rows| [rows.size, rows.sum(&:first).round(1), shape] }.sort_by { |count, ms, _| [-count, -ms] }
    end
  end
end
