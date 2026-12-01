# frozen_string_literal: true

require "active_support"
require "active_support/cache"
require "active_support/core_ext/string/filters"
require "active_support/core_ext/numeric/bytes"
require "active_support/core_ext/enumerable"

# Shared cache and rate-limit counters in the application's PostgreSQL database (table billie_cache_entries),
# replacing Redis on Cloud Run. Every instance sees the same counters, and a restart forgets nothing.
#
# - Counters (Rails `rate_limit`, Ai::Gateway's circuit flag) use one INSERT ... ON CONFLICT DO UPDATE per hit.
#   PostgreSQL takes the row lock for the conflicting key, so concurrent increments from any number of processes
#   serialize on that row and each one returns a distinct count. A single-row statement cannot deadlock with
#   another single-row statement.
# - Fixed windows, like RedisCacheStore: the expiry is set when the counter starts and is not extended by later
#   hits. An expired counter restarts at `amount` with a new window.
# - Expiry uses the database clock, so instances with skewed clocks agree.
# - Expired rows are invisible to reads and removed in small batches (SKIP LOCKED, so cleanup never waits on a
#   live counter) by an occasional write and by `bin/rails billie:cache:cleanup`.
# - Database errors are logged without the key or value and treated as a cache miss (reads), a failed write, or
#   an unknown count (increment returns nil, which Rails' rate_limit lets through), the same failure policy as
#   RedisCacheStore. The request itself needs the same database, so an outage is visible elsewhere first.
#
# Only SQL that any PostgreSQL 13+ accepts; the future Python API can share the table and the statements.
class BilliePostgresCacheStore < ActiveSupport::Cache::Store
  TABLE = "billie_cache_entries"
  MAX_VALUE_BYTES = 1.megabyte
  CLEANUP_BATCH = 500
  CLEANUP_EVERY = 256

  INCREMENT_SQL = <<~SQL.squish.freeze
    INSERT INTO #{TABLE} AS e (key, counter, value, expires_at, updated_at)
    VALUES ($1, $2, NULL, CASE WHEN $3::double precision IS NULL THEN NULL
                               ELSE statement_timestamp() + make_interval(secs => $3::double precision) END,
            statement_timestamp())
    ON CONFLICT (key) DO UPDATE SET
      counter = CASE WHEN e.counter IS NULL OR (e.expires_at IS NOT NULL AND e.expires_at <= statement_timestamp())
                     THEN EXCLUDED.counter ELSE e.counter + EXCLUDED.counter END,
      expires_at = CASE WHEN e.counter IS NULL OR (e.expires_at IS NOT NULL AND e.expires_at <= statement_timestamp())
                        THEN EXCLUDED.expires_at ELSE e.expires_at END,
      value = NULL,
      updated_at = statement_timestamp()
    RETURNING counter
  SQL

  WRITE_SQL = <<~SQL.squish.freeze
    INSERT INTO #{TABLE} AS e (key, counter, value, expires_at, updated_at)
    VALUES ($1, NULL, $2, CASE WHEN $3::double precision IS NULL THEN NULL
                               ELSE statement_timestamp() + make_interval(secs => $3::double precision) END,
            statement_timestamp())
    ON CONFLICT (key) DO UPDATE SET counter = NULL, value = EXCLUDED.value, expires_at = EXCLUDED.expires_at,
      updated_at = EXCLUDED.updated_at
  SQL

  # unless_exist: only replaces a row that has expired. RETURNING tells whether this call won.
  ADD_SQL = "#{WRITE_SQL} WHERE e.expires_at IS NOT NULL AND e.expires_at <= statement_timestamp() RETURNING 1"

  READ_SQL = <<~SQL.squish.freeze
    SELECT key, counter, value FROM #{TABLE}
    WHERE key = ANY($1::text[]) AND (expires_at IS NULL OR expires_at > statement_timestamp())
  SQL

  CLEANUP_SQL = <<~SQL.squish.freeze
    DELETE FROM #{TABLE} WHERE key IN (
      SELECT key FROM #{TABLE} WHERE expires_at <= statement_timestamp()
      ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)
  SQL

  def self.supports_cache_versioning?
    true
  end

  # model: the Active Record class whose connection pool to use (tests pass their own).
  def initialize(options = nil)
    options = (options || {}).dup
    @model = options.delete(:model) # resolved on use, so building the store at boot does not load Active Record
    @error_handler = options.delete(:error_handler) || method(:report_error)
    @writes = 0
    super
  end

  def increment(name, amount = 1, **options)
    options = merged_options(options)
    key = normalize_key(name, options)
    instrument(:increment, key, amount: amount) do
      ttl = options[:expires_in]&.to_f
      failsafe(:increment) { query(INCREMENT_SQL, [key, Integer(amount), ttl]).rows.first&.first }
    end
  end

  def decrement(name, amount = 1, **options)
    increment(name, -amount, **options)
  end

  # Supports glob patterns (`*` and `?`), which are what Redis offered. A Regexp cannot be translated faithfully
  # into PostgreSQL's regex dialect, so it is refused rather than guessed.
  def delete_matched(matcher, options = nil)
    raise ArgumentError, "#{self.class} matches glob strings, not #{matcher.class}" unless matcher.is_a?(String)
    options = merged_options(options)
    pattern = normalize_key(matcher, options)
    like = pattern.gsub(/[\\%_]/) { |c| "\\#{c}" }.tr("*?", "%_")
    instrument(:delete_matched, matcher) do
      failsafe(:delete_matched) { with_connection { |c| c.exec_delete("DELETE FROM #{TABLE} WHERE key LIKE $1", "Cache", binds(like)) } }
    end
  end

  def cleanup(options = nil)
    total = 0
    instrument(:cleanup, "expired") do
      loop do
        removed = failsafe(:cleanup) { with_connection { |c| c.exec_delete(CLEANUP_SQL, "Cache", binds(CLEANUP_BATCH)) } }.to_i
        total += removed
        break if removed < CLEANUP_BATCH
      end
    end
    total
  end

  # Clears only this store's namespace when it has one; otherwise the whole table.
  def clear(options = nil)
    namespace = merged_options(options)[:namespace]
    failsafe(:clear) do
      with_connection do |c|
        if namespace
          c.exec_delete("DELETE FROM #{TABLE} WHERE key LIKE $1", "Cache", binds("#{escape_like(namespace.to_s)}:%"))
        else
          c.exec_delete("DELETE FROM #{TABLE}", "Cache")
        end
      end
    end
  end

  private

  def read_entry(key, **options)
    read_multi_entries_by_key([key], **options)[key]
  end

  def read_multi_entries(names, **options)
    keys = names.index_by { |name| normalize_key(name, options) }
    found = read_multi_entries_by_key(keys.keys, **options)
    keys.each_with_object({}) do |(key, name), results|
      entry = handle_expired_entry(found[key], key, options)
      next if entry.nil? || entry.mismatched?(normalize_version(name, options))
      results[name] = entry.value
    end
  end

  def read_multi_entries_by_key(keys, **options)
    rows = failsafe(:read, {}) { query(READ_SQL, [PG::TextEncoder::Array.new.encode(keys)]).rows }
    rows.each_with_object({}) do |(key, counter, value), found|
      found[key] =
        if counter
          ActiveSupport::Cache::Entry.new(counter.to_i)
        elsif value
          deserialize_entry(unescape(value), **options)
        end
    end
  end

  def write_entry(key, entry, **options)
    payload = serialize_entry(entry, **options)
    return false if payload.bytesize > MAX_VALUE_BYTES
    ttl = entry.expires_at && [entry.expires_at - Time.now.to_f, 0.001].max
    result = failsafe(:write, false) do
      bytes = ActiveRecord::Relation::QueryAttribute.new("value", payload.b, ActiveRecord::Type::Binary.new)
      sql = options[:unless_exist] ? ADD_SQL : "#{WRITE_SQL} RETURNING 1"
      rows = with_connection do |c|
        c.exec_query(sql, "Cache", [text(key), bytes, float(ttl)]).rows
      end
      rows.any?
    end
    maybe_cleanup
    result
  end

  def write_multi_entries(entries, **options)
    entries.each { |key, entry| write_entry(key, entry, **options) }
  end

  def delete_entry(key, **options)
    failsafe(:delete, false) { with_connection { |c| c.exec_delete("DELETE FROM #{TABLE} WHERE key = $1", "Cache", binds(key)) }.positive? }
  end

  def delete_multi_entries(entries, **options)
    entries.count { |key| delete_entry(key, **options) }
  end

  def query(sql, values)
    with_connection { |c| c.exec_query(sql, "Cache", values.map { |v| typed(v) }) }
  end

  # A statement inside the caller's transaction runs in a savepoint, so a cache failure never aborts it.
  def with_connection
    model.connection_pool.with_connection do |connection|
      if connection.transaction_open?
        connection.transaction(requires_new: true) { yield connection }
      else
        yield connection
      end
    end
  end

  def model = @model || ActiveRecord::Base

  def maybe_cleanup
    @writes += 1
    cleanup if (@writes % CLEANUP_EVERY).zero?
  end

  def failsafe(method, fallback = nil)
    yield
  rescue ActiveRecord::ActiveRecordError, PG::Error => error
    @error_handler.call(method: method, error: error)
    fallback
  end

  def report_error(method:, error:)
    ActiveSupport.error_reporter&.report(error, handled: true, severity: :warning, source: "billie_cache")
    Rails.logger&.warn("Shared cache #{method} failed: #{error.class}") if defined?(Rails)
  end

  def unescape(value)
    (value.is_a?(String) && value.start_with?("\\x")) ? model.connection_pool.with_connection { |c| c.unescape_bytea(value) } : value
  end

  def escape_like(value) = value.gsub(/[\\%_]/) { |c| "\\#{c}" }

  def binds(*values) = values.map { |v| typed(v) }

  def typed(value)
    case value
    when Integer then ActiveRecord::Relation::QueryAttribute.new("n", value, ActiveRecord::Type::Integer.new(limit: 8))
    when Float, nil then float(value)
    else text(value)
    end
  end

  def text(value) = ActiveRecord::Relation::QueryAttribute.new("key", value, ActiveRecord::Type::String.new)

  def float(value) = ActiveRecord::Relation::QueryAttribute.new("ttl", value, ActiveRecord::Type::Float.new)
end
