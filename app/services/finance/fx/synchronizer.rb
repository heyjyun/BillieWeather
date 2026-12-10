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
          quarantine = quarantine_for(state, day)
          sheet = @providers.lazy.filter_map do |provider|
            candidate = fetch_with_retry(provider, day)
            accepted_sheet(candidate, previous, day || now.to_date, quarantine, errors)
          rescue Providers::Unavailable => error
            errors << "#{provider.class.name.demodulize}: #{error.message}"
            nil
          end.first
          completed = @clock.call
          if sheet
            @store.publish(sheet, synchronized_at: completed)
            @store.record(key, {"succeeded_at" => completed.iso8601, "retry_after" => (completed + ((day && day < now.to_date) ? 86400 : 3600)).iso8601,
              "snapshot_id" => sheet.id, "quarantined" => quarantine, "errors" => errors, "failures" => 0})
            :ok
          else
            failures = (state&.fetch("failures", 0) || 0) + 1
            @store.record(key, (state || {}).merge("errors" => errors, "quarantined" => quarantine, "failures" => failures,
              "retry_after" => (completed + [60 * 2**[failures - 1, 6].min, 3600].min).iso8601))
            :unavailable
          end
        end
      end

      private

      # A history walk must keep active holds even after the current sheet has moved
      # on. Apply a hold only to dates that can see its last trusted quote.
      def quarantine_for(state, day)
        quarantine = state&.fetch("quarantined", {})&.dup || {}
        return quarantine unless day

        active = @store.health("latest")&.fetch("quarantined", {}) || {}
        references = {}
        active.each do |code, id|
          reference = references.fetch(id) { references[id] = @store.latest(on: day, id: id) }
          quarantine[code] = id if reference
        end
        quarantine
      end

      def fetch_with_retry(provider, day)
        provider.fetch(on: day)
      rescue Providers::Unavailable => error
        raise unless error.message.match?(/\A(?:http_5|transport_(?:6|7|28|52|55|56)\z)/)
        @sleeper.call(1)
        provider.fetch(on: day)
      end

      def accepted_sheet(sheet, previous, day, quarantine, errors)
        validate_date!(sheet, previous, day)
        references = {}
        rejected = sheet.rates.keys.select do |code|
          # Keep the last accepted reference for a suspended quote, even after a partial
          # sheet becomes latest. All other quotes share the normal previous snapshot.
          prior_id = quarantine[code]
          prior = prior_id ? (references[prior_id] ||= @store.latest(on: day, id: prior_id)) : previous
          missing_reference = prior_id && (!prior || !prior.rates["USD"] || !sheet.rates["USD"])
          if missing_reference || abnormal?(sheet, code, prior)
            quarantine[code] ||= prior.id
            errors << "#{sheet.provider}: abnormal_change_#{code}"
            true
          else
            false
          end
        end
        # A suspect base compromises every cross-rate. A base alone is not a usable batch.
        if rejected.include?(sheet.base) || (sheet.rates.keys - rejected - [sheet.base]).empty?
          raise Providers::Unavailable, "no_reliable_quotes"
        end
        accepted = rejected.empty? ? sheet : sheet.without_quotes(rejected)
        validate_date!(accepted, previous, day)
        accepted.rates.each_key { |code| quarantine.delete(code) }
        accepted
      end

      def validate_date!(sheet, previous, day)
        raise Providers::Unavailable, "out_of_range" unless (day - 7..day).cover?(sheet.effective_on)
        raise Providers::Unavailable, "older_batch" if previous && sheet.effective_on < previous.effective_on
      end

      def abnormal?(sheet, code, previous)
        return false unless previous && (sheet.effective_on - previous.effective_on).between?(0, 7)
        return false unless sheet.rates["USD"] && previous.rates["USD"] && previous.rates[code]
        ratio = Registry.decimal(sheet.rates.fetch(code)) * Registry.decimal(previous.rates.fetch("USD")) /
          (Registry.decimal(previous.rates.fetch(code)) * Registry.decimal(sheet.rates.fetch("USD")))
        !(Rational(2, 3)..Rational(3, 2)).cover?(ratio)
      end
    end
  end
end
