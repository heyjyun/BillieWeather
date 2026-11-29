require "open3"
require "uri"
require "nokogiri"
require "bigdecimal"

module Finance
  module Fx
    module Providers
      class Unavailable < StandardError; end

      class Http
        def self.get(uri)
          # curl uses the deployment's verified OS trust store (including macOS Keychain).
          payload, status = Open3.capture2("curl", "--disable", "--silent", "--fail", "--proto", "=https",
            "--connect-timeout", "4", "--max-time", "12", "--max-filesize", "4000000", "--write-out", "\n%{http_code}", uri.to_s)
          body, _, http_status = payload.rpartition("\n")
          raise Unavailable, "http_#{http_status}" if status.exitstatus == 22
          raise Unavailable, "transport_#{status.exitstatus}" unless status.success?
          raise Unavailable, "http_#{http_status}" unless http_status == "200"
          body
        rescue Errno::ENOENT
          raise Unavailable, "transport_unavailable"
        end
      end

      class Frankfurter
        def initialize(http: Http)
          @http = http
        end

        def fetch(on: nil)
          uri = URI("https://api.frankfurter.dev/v2/rates")
          query = {base: "USD", expand: "providers"}
          query[:date] = Date.iso8601(on.to_s).iso8601 if on
          uri.query = URI.encode_www_form(query)
          rows = JSON.parse(@http.get(uri), decimal_class: BigDecimal)
          raise Unavailable, "invalid_rows" unless rows.is_a?(Array)
          fetched = Time.now.utc
          rates, observations, dates = {}, {}, {}
          rows.each do |row|
            code = row.fetch("quote")
            next unless Registry::UNITS.key?(code)
            day = Date.iso8601(row.fetch("date"))
            raise Unavailable, "invalid_row" if rates.key?(code) || row.fetch("base") != "USD" || day > (on || fetched.to_date)
            rate = row.fetch("rate")
            rates[code] = rate.is_a?(BigDecimal) ? rate.to_s("F") : rate.to_s
            contributors = Array(row["providers"]).reject { |p| p["excluded"] }.map { |p| Date.iso8601(p.fetch("date")) }
            raise Unavailable, "future_observation" if contributors.any? { |observation| observation > day }
            observations[code] = contributors.min.iso8601 if contributors.any?
            dates[code] = day.iso8601
          end
          raise Unavailable, "incomplete_batch" unless %w[EUR GBP JPY].all? { |c| rates[c] }
          # The USD/USD identity has no market observation. Snapshot also checks that its rate is one.
          dates.delete("USD")
          observations.delete("USD")
          Snapshot.new(base: "USD", provider: "Frankfurter", effective_on: dates.values.max, rates: rates,
            quote_dates: dates, observed_on: observations, fetched_at: fetched.iso8601)
        rescue KeyError, TypeError, ArgumentError, JSON::ParserError, NoMethodError => error
          raise Unavailable, "invalid_payload_#{error.class.name}"
        end
      end

      class Ecb
        def initialize(http: Http)
          @http = http
        end

        def fetch(on: nil)
          file = on ? "eurofxref-hist-90d.xml" : "eurofxref-daily.xml"
          body = @http.get(URI("https://www.ecb.europa.eu/stats/eurofxref/#{file}"))
          xml = Nokogiri::XML(body) { |config| config.strict.nonet }
          fetched = Time.now.utc
          cutoff = on || fetched.to_date
          dated = xml.xpath("//*[local-name()='Cube' and @time]").to_h { |node| [Date.iso8601(node["time"]), node] }
          raise Unavailable, "future_batch" if dated.keys.any? { |date| date > fetched.to_date }
          day = dated.keys.select { |date| date <= cutoff && date >= cutoff - 7 }.max
          raise Unavailable, "missing_day" unless day
          rates = {}
          dated.fetch(day).element_children.each do |node|
            code = node["currency"]
            next unless Registry::UNITS.key?(code)
            raise Unavailable, "duplicate_quote" if rates.key?(code)
            rates[code] = node["rate"]
          end
          raise Unavailable, "incomplete_batch" unless %w[USD GBP JPY].all? { |c| rates[c] }
          Snapshot.new(base: "EUR", provider: "European Central Bank", effective_on: day,
            rates: rates, fetched_at: fetched.iso8601)
        rescue ArgumentError, Nokogiri::XML::SyntaxError => error
          raise Unavailable, "invalid_payload_#{error.class.name}"
        end
      end
    end
  end
end
