require "bigdecimal"
require "date"
require "digest"
require "time"

module Finance
  module Fx
    # A daily reference sheet. An observation can predate the blend's effective date.
    class Snapshot
      attr_reader :base, :effective_on, :rates, :observed_on, :quote_dates, :provider, :fetched_at, :published_at, :id

      def initialize(base:, effective_on:, rates:, provider:, fetched_at:, observed_on: {}, quote_dates: nil, published_at: nil)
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
        if quote_dates
          raise ArgumentError, "incomplete_quote_dates" unless quote_dates.keys.sort == (@rates.keys - [@base]).sort
          @quote_dates = quote_dates.sort.to_h do |code, value|
            day = Date.iso8601(value)
            raise ArgumentError, "invalid_quote_date" if day > @effective_on
            [code, day.iso8601.freeze]
          end.freeze
        end
        @observed_on = observed_on.sort.to_h do |code, value|
          day = Date.iso8601(value)
          raise ArgumentError, "invalid_observation" if !@rates.key?(code) || day > @effective_on || (@quote_dates && day.iso8601 > @quote_dates.fetch(code))
          [code, day.iso8601.freeze]
        end.freeze
        content = [@provider, @base, @effective_on.iso8601, @rates.sort, @observed_on.sort]
        content << @quote_dates.sort if @quote_dates
        @id = Digest::SHA256.hexdigest(content.to_json).freeze
        freeze
      end

      def without_quotes(codes)
        dates = quote_dates&.except(*codes)
        self.class.new(base: base, effective_on: dates&.values&.max || effective_on, provider: provider,
          rates: rates.except(*codes), observed_on: observed_on.except(*codes), quote_dates: dates,
          fetched_at: fetched_at.iso8601, published_at: published_at&.iso8601)
      end

      def as_json(*)
        {id: id, base: base, effective_on: effective_on.iso8601, published_at: published_at&.iso8601,
         fetched_at: fetched_at.iso8601, provider: provider, rate_type: "daily_reference", rates: rates, observed_on: observed_on}.tap { |payload| payload[:quote_dates] = quote_dates if quote_dates }
      end
    end
  end
end
