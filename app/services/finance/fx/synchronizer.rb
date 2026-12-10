module Finance
  module Fx
    # The store serializes the entire batch and persists throttle state even on failure.
    class Synchronizer
      def initialize(store:, providers: [Providers::Frankfurter.new, Providers::Ecb.new], clock: -> { Time.now.utc }, sleeper: ->(t) { sleep(t) })
        @store, @providers, @clock, @sleeper = store, providers, clock, sleeper
      end

      def sync_with_history
        status = sync
        return status if status == :busy
        # Each historical day has its own retry state. Current quotes can be cached or
        # unavailable while archival quotes are available.
        @store.pending_history(on: @clock.call.to_date).each { |day| sync(on: day) }
        status
      end

      def sync(on: nil)
        now = @clock.call
        day = Date.iso8601(on.to_s) if on
        raise ArgumentError, "future_date" if day && day > now.utc.to_date
        key = day&.iso8601 || "latest"
        @store.with_lock do
          state = @store.health(key)
          next :cached if state && Time.iso8601(state.fetch("retry_after")) > now
          previous = @store.latest(on: day || now.to_date)
          errors = []
          sheet = @providers.lazy.filter_map do |provider|
            candidate = fetch_with_retry(provider, day)
            validate!(candidate, previous, day || now.to_date)
            candidate
          rescue Providers::Unavailable => error
            errors << "#{provider.class.name.demodulize}: #{error.message}"
            nil
          end.first
          completed = @clock.call
          if sheet
            @store.save(sheet, synchronized_at: completed)
            @store.record(key, {"succeeded_at" => completed.iso8601, "retry_after" => (completed + ((day && day < now.to_date) ? 86400 : 3600)).iso8601,
              "snapshot_id" => sheet.id, "errors" => errors, "failures" => 0})
            :ok
          else
            failures = (state&.fetch("failures", 0) || 0) + 1
            @store.record(key, (state || {}).merge("errors" => errors, "failures" => failures,
              "retry_after" => (completed + [60 * 2**[failures - 1, 6].min, 3600].min).iso8601))
            :unavailable
          end
        end
      end

      private

      def fetch_with_retry(provider, day)
        provider.fetch(on: day)
      rescue Providers::Unavailable => error
        raise unless error.message.match?(/\A(?:http_5|transport_(?:6|7|28|52|55|56)\z)/)
        @sleeper.call(1)
        provider.fetch(on: day)
      end

      def validate!(sheet, previous, day)
        raise Providers::Unavailable, "out_of_range" unless (day - 7..day).cover?(sheet.effective_on)
        return unless previous
        raise Providers::Unavailable, "older_batch" if sheet.effective_on < previous.effective_on
        return if (sheet.effective_on - previous.effective_on) > 7
        # Compare quotes against a common USD numeraire even when provider bases differ.
        return unless sheet.rates["USD"] && previous.rates["USD"]
        (sheet.rates.keys & previous.rates.keys).each do |code|
          ratio = Registry.decimal(sheet.rates[code]) * Registry.decimal(previous.rates["USD"]) /
            (Registry.decimal(previous.rates[code]) * Registry.decimal(sheet.rates["USD"]))
          raise Providers::Unavailable, "abnormal_change_#{code}" unless (Rational(2, 3)..Rational(3, 2)).cover?(ratio)
        end
      end
    end
  end
end
