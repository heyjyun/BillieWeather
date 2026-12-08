# Sends several independent read queries to PostgreSQL in ONE network round trip (libpq pipeline mode) and
# puts their results into Active Record's per-request query cache, under exactly the keys Active Record
# itself uses. The code that needs the data is unchanged: when it runs its query, the query cache answers.
#
# Why: Production's database is a network hop away (measured ~22 ms per round trip, Cloud Run -> Neon), and a
# finance page issues its queries one after another, so most of a warm page's time is waiting for round trips
# (docs/operations/PERFORMANCE_2026-12-06.md). Ten small lookups cost ~220 ms sequentially and ~22 ms together.
#
#   BillieQueryPipeline.warm(user.finance_bank_accounts.ordered, Finance::Statement.where(user_id: user.id))
#
# Properties this relies on, and keeps:
# * Only SELECTs are sent (relations or raw SELECT strings; anything else is refused).
# * Nothing is stored beyond the request: the query cache is cleared by Active Record after every request and
#   on every write through the connection, so a warmed result can never outlive the data it was read from
#   any longer than a query the page ran itself at that moment.
# * A query that is warmed but never asked for costs server work, not correctness; a query that is asked for
#   with different SQL than was warmed simply runs as before. Mistakes here are performance regressions
#   (caught by test/performance/query_budget_test.rb), never wrong data.
# * Any failure (unsupported adapter, pooler without pipeline support, a failing statement, no answer within
#   TIMEOUT seconds) is logged and the request continues on the ordinary path. After FAILURE_LIMIT failures in
#   a row the process stops batching for COOL_OFF seconds, so a database path that cannot do this costs a few
#   requests a retry, not every request. BILLIE_QUERY_PIPELINE=0 turns it off.
#
# It uses Active Record internals (to_sql_and_binds, type_casted_binds, cast_result, with_raw_connection, the
# query cache store). test/lib/billie_query_pipeline_test.rb pins that behaviour: an Active Record upgrade that
# changes them fails those tests instead of silently disabling the batching.
module BillieQueryPipeline
  # A raw SELECT with the name it carries in logs. The SQL must be the exact string the consumer runs.
  Sql = Struct.new(:sql, :name)
  Entry = Struct.new(:key, :sql, :casted, :name)

  MAX_STATEMENTS = 40
  FAILURE_LIMIT = 3
  COOL_OFF = 600
  TIMEOUT = 15.0
  TimedOut = Class.new(StandardError)
  STATE = {failures: 0, paused_until: nil, lock: Mutex.new}

  class << self
    attr_writer :timeout

    def timeout = @timeout || TIMEOUT

    def enabled?
      ENV["BILLIE_QUERY_PIPELINE"] != "0" && !paused?
    end

    def paused?
      paused_until = STATE[:paused_until]
      !paused_until.nil? && Process.clock_gettime(Process::CLOCK_MONOTONIC) < paused_until
    end

    # Forget earlier failures (tests).
    def reset!
      STATE[:lock].synchronize { STATE.update(failures: 0, paused_until: nil) }
    end

    def sql(sql, name = "SQL") = Sql.new(sql, name)

    # Runs the queries that are not cached yet in one round trip. Returns how many were sent (0 when batching
    # does not apply or failed; callers never need the value).
    def warm(*queries)
      return 0 unless enabled?
      connection = ActiveRecord::Base.lease_connection
      return 0 unless usable?(connection)
      # Not Array#flatten: it would call to_ary on a relation and load it.
      queries = queries.flat_map { |query| query.is_a?(Array) ? query : [query] }.compact
      entries = queries.filter_map { |query| entry_for(connection, query) }.uniq(&:key)
      entries.reject! { |entry| connection.query_cache[entry.key] }
      entries = entries.first(MAX_STATEMENTS)
      return 0 if entries.size < 2
      results = instrument(connection, entries) { execute(connection, entries) }
      lock = connection.instance_variable_get(:@lock)
      lock.synchronize do
        entries.zip(results) { |entry, result| connection.query_cache.compute_if_absent(entry.key) { result } }
      end
      STATE[:lock].synchronize { STATE[:failures] = 0 } unless STATE[:failures].zero?
      entries.size
    rescue => error
      Rails.logger.warn("[BillieQueryPipeline] skipped: #{error.class}: #{error.message.to_s.first(200)}")
      recover(connection, force: error.is_a?(TimedOut))
      failed(error.is_a?(TimedOut) ? FAILURE_LIMIT : 1)
      0
    end

    private

    # Inside a transaction, a failing statement would abort that transaction and a timeout would replace its
    # connection, so batching stays out of every open transaction. The one exception is the transaction that
    # wraps a test (the only open one, not joinable), without which nothing here could be tested.
    def usable?(connection)
      return false unless connection.adapter_name == "PostgreSQL" && connection.query_cache_enabled && connection.query_cache
      open = connection.open_transactions
      open.zero? || (Rails.env.test? && open == 1 && !connection.current_transaction.joinable?)
    end

    def entry_for(connection, query)
      case query
      when ActiveRecord::Relation
        return if query.null_relation? || query.eager_loading? || query.locked? || query.model.lease_connection != connection
        source, name = query.arel, "#{query.model.name} Load"
      when Sql
        source, name = query.sql, query.name
      else
        raise ArgumentError, "BillieQueryPipeline takes relations or BillieQueryPipeline.sql(...)"
      end
      sql, binds, = connection.send(:to_sql_and_binds, source, [], nil, false)
      # A relation may start with WITH (its CTEs are relations too). Raw SQL must be a plain SELECT: Active
      # Record's write_query? takes `WITH x AS (DELETE ...) SELECT ...` for a read.
      return if connection.write_query?(sql) || !sql.match?(query.is_a?(Sql) ? /\A\s*SELECT\b/i : /\A\s*(SELECT|WITH)\b/i)
      return if query.is_a?(Sql) && sql.match?(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\b|;/i)
      Entry.new(binds.empty? ? sql : [sql, binds], connection.send(:preprocess_query, sql), connection.send(:type_casted_binds, binds), name)
    end

    def execute(connection, entries)
      connection.send(:with_raw_connection, allow_retry: false, materialize_transactions: true) do |raw|
        connection.send(:update_typemap_for_default_timezone)
        raw.enter_pipeline_mode
        synced = false
        begin
          entries.each { |entry| raw.send_query_params(entry.sql, entry.casted) }
          raw.pipeline_sync
          deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + timeout
          results = entries.map do
            result = next_result(raw, deadline)
            raise ActiveRecord::StatementInvalid, "pipeline returned no result" if result.nil?
            result.check
            next_result(raw, deadline) # the nil that ends this statement's results
            connection.send(:cast_result, result)
          end
          synced = next_result(raw, deadline)&.result_status == PG::PGRES_PIPELINE_SYNC
          raise ActiveRecord::StatementInvalid, "pipeline did not synchronize" unless synced
          connection.send(:verified!)
          results
        rescue TimedOut
          synced = true # nothing more to read: the connection is replaced (#recover)
          raise
        ensure
          drain(raw) unless synced
          raw.exit_pipeline_mode unless raw.is_busy
        end
      end
    end

    # get_result that gives up at the deadline instead of waiting for ever on a path that never answers.
    def next_result(raw, deadline)
      loop do
        raw.consume_input
        break unless raw.is_busy
        remaining = deadline - Process.clock_gettime(Process::CLOCK_MONOTONIC)
        raise TimedOut, "no answer within #{timeout} s" unless remaining.positive? && raw.socket_io.wait_readable(remaining)
      end
      raw.get_result
    end

    def failed(weight)
      STATE[:lock].synchronize do
        STATE[:failures] += weight
        next if STATE[:failures] < FAILURE_LIMIT
        STATE.update(failures: 0, paused_until: Process.clock_gettime(Process::CLOCK_MONOTONIC) + COOL_OFF)
        Rails.logger.error("[BillieQueryPipeline] paused for #{COOL_OFF} s after repeated failures; pages use ordinary queries")
      end
    end

    # After an error the server skips the remaining statements up to the sync point; read to it so the
    # connection can leave pipeline mode.
    def drain(raw)
      (MAX_STATEMENTS * 3).times do
        result = raw.get_result
        break if result && result.result_status == PG::PGRES_PIPELINE_SYNC
      end
    rescue PG::Error
      nil
    end

    def instrument(connection, entries)
      names = entries.map(&:name).tally.map { |name, count| (count > 1) ? "#{name} x#{count}" : name }.join(", ")
      payload = {sql: "/* pipeline: #{entries.size} statements in one round trip: #{names} */", name: "Pipeline", binds: [], type_casted_binds: [],
                 connection: connection, cached: false, statements: entries.size}
      ActiveSupport::Notifications.instrument("sql.active_record", payload) do
        results = yield
        payload[:row_count] = results.sum(&:length)
        results
      end
    end

    # A connection left in pipeline mode (or still waiting for an answer) cannot run ordinary queries: replace it.
    def recover(connection, force: false)
      return unless connection
      raw = connection.instance_variable_get(:@raw_connection)
      return unless force || (raw.respond_to?(:pipeline_status) && raw.pipeline_status != PG::PQ_PIPELINE_OFF)
      connection.reconnect!
    rescue => error
      Rails.logger.warn("[BillieQueryPipeline] reconnect failed: #{error.class}")
    end
  end
end
