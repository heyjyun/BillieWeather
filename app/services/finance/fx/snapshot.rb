require "bigdecimal"
require "date"
require "digest"
require "time"

module Finance
  module Fx
    # A daily reference sheet. An observation can predate the blend's effective date.
    class Snapshot
      attr_reader :base, :effective_on, :rates, :observed_on, :provider, :fetched_at, :published_at, :id

      def initialize(base:, effective_on:, rates:, provider:, fetched_at:, observed_on: {}, published_at: nil)
        @base = String(base).dup.freeze
        @effective_on = Date.iso8601(effective_on.to_s)
        @fetched_at = Time.iso8601(fetched_at.to_s)
        @published_at = published_at && Time.iso8601(published_at.to_s)
        @provider = String(provider).dup.freeze
        raise ArgumentError, "invalid_snapshot" if !Registry::UNITS.key?(@base) || @provider.empty? || @effective_on > @fetched_at.utc.to_date || (@published_at && @published_at > @fetched_at)
        @rates = rates.sort.to_h do |code, text|
          raise ArgumentError, "invalid_quote" unless Registry::UNITS.key?(code) && text.is_a?(String) && Registry.decimal(text).positive?
          [code, BigDecimal(text).to_s("F").freeze]
        end
        raise ArgumentError, "invalid_base" if @rates.key?(@base) && Registry.decimal(@rates[@base]) != 1
        @rates[@base] = "1"
        @rates.freeze
        @observed_on = observed_on.sort.to_h do |code, value|
          day = Date.iso8601(value)
          raise ArgumentError, "invalid_observation" unless @rates.key?(code) && day <= @effective_on
          [code, day.iso8601.freeze]
        end.freeze
        @id = Digest::SHA256.hexdigest([@provider, @base, @effective_on.iso8601, @rates.sort, @observed_on.sort].to_json).freeze
        freeze
      end

      def as_json(*)
        {id: id, base: base, effective_on: effective_on.iso8601, published_at: published_at&.iso8601,
         fetched_at: fetched_at.iso8601, provider: provider, rate_type: "daily_reference", rates: rates, observed_on: observed_on}
      end
    end
  end
end
