require "bigdecimal"

module Finance
  module FixedAssets
    module Valuation
      # One normalized piece of valuation evidence, whatever produced it (an internal source such as the person's own
      # comparables, or an authorized external provider). Persisted as a string-keyed hash in
      # finance_fixed_asset_valuations.evidence (jsonb), so no migration is needed.
      #
      # kind:
      #   completed_sale            a sale that actually happened (strongest)
      #   appraisal                 a professional appraisal
      #   asking_price              a listing price; never treated as a sale
      #   user_estimate             the person's own estimate; never a verified market value
      #   purchase_price_reference  reference only, never a market value
      #   book_value_reference      reference only (accounting book value), never a market value
      # source:            machine key of the provider / internal source that produced it (e.g. "user_comparables")
      # attribution:       human-readable source text shown with the figure (site, appraiser, "Entered by you")
      # observed_at:       the day the price was observed / the sale closed / the appraisal was made (Date or nil)
      # confidence_weight: 0..1, how much this item may contribute to confidence (defaults per kind)
      class Evidence < Data.define(:kind, :source, :attribution, :observed_at, :currency, :amount, :url, :confidence_weight,
        :label, :condition, :range_low, :range_high)
        KINDS = %w[completed_sale appraisal asking_price user_estimate purchase_price_reference book_value_reference].freeze
        # Strongest first. References are never ranked: they cannot become a market value.
        MARKET_RANK = %w[completed_sale appraisal asking_price user_estimate].freeze
        VERIFIED_KINDS = %w[completed_sale appraisal].freeze
        REFERENCE_KINDS = %w[purchase_price_reference book_value_reference].freeze
        DEFAULT_WEIGHTS = {
          "completed_sale" => BigDecimal(1), "appraisal" => BigDecimal(1), "asking_price" => BigDecimal("0.3"),
          "user_estimate" => BigDecimal("0.2"), "purchase_price_reference" => BigDecimal(0), "book_value_reference" => BigDecimal(0)
        }.freeze
        # Evidence stored before the provider architecture used the comparable kinds.
        LEGACY_KINDS = {"sold" => "completed_sale", "asking" => "asking_price"}.freeze
        TEXT_LIMIT = 120

        class Invalid < ArgumentError; end

        def initialize(kind:, source:, amount:, currency:, attribution: nil, observed_at: nil, url: nil, confidence_weight: nil,
          label: nil, condition: nil, range_low: nil, range_high: nil)
          kind = LEGACY_KINDS.fetch(kind.to_s, kind.to_s)
          raise Invalid, "unknown evidence kind #{kind}" unless KINDS.include?(kind)
          source = text(source, 60)
          raise Invalid, "evidence needs a source" if source.nil?
          amount = self.class.decimal(amount)
          raise Invalid, "evidence amount must be a positive number" unless amount&.positive?
          currency = currency.to_s.strip.upcase
          raise Invalid, "evidence currency must be an ISO code" unless currency.match?(/\A[A-Z]{3}\z/)
          weight = confidence_weight.nil? ? DEFAULT_WEIGHTS.fetch(kind) : self.class.decimal(confidence_weight)
          raise Invalid, "confidence weight must be between 0 and 1" unless weight && weight >= 0 && weight <= 1
          weight = BigDecimal(0) if REFERENCE_KINDS.include?(kind)
          super(
            kind: kind, source: source, amount: amount, currency: currency, attribution: text(attribution, TEXT_LIMIT),
            observed_at: self.class.date(observed_at), url: safe_url(url), confidence_weight: weight, label: text(label, TEXT_LIMIT),
            condition: text(condition, 40), range_low: self.class.decimal(range_low), range_high: self.class.decimal(range_high)
          )
        end

        def self.decimal(value)
          return if value.nil? || (value.is_a?(String) && value.strip.empty?)
          number = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s, exception: false)
          number&.finite? ? number : nil
        end

        def self.date(value)
          return if value.nil? || value.to_s.strip.empty?
          return value.to_date if value.respond_to?(:to_date) && !value.is_a?(String)
          Date.iso8601(value.to_s.strip)
        rescue ArgumentError
          nil
        end

        # Rebuilds evidence from a stored jsonb hash (also reads the pre-architecture shape: kind sold/asking, date).
        # nil when the hash cannot be evidence.
        def self.from_h(hash)
          h = hash.to_h.transform_keys(&:to_s)
          new(kind: h["kind"], source: h["source"].presence || "legacy", amount: h["amount"], currency: h["currency"].presence || h["fallback_currency"],
            attribution: h["attribution"], observed_at: h["observed_at"] || h["date"], url: h["url"], confidence_weight: h["confidence_weight"],
            label: h["label"], condition: h["condition"], range_low: h["range_low"], range_high: h["range_high"])
        rescue Invalid
          nil
        end

        def reference? = REFERENCE_KINDS.include?(kind)
        def market? = !reference?
        def verified? = VERIFIED_KINDS.include?(kind)
        def rank = MARKET_RANK.index(kind)

        # String keys, decimals as strings, dates ISO 8601; nil values dropped. This is what is stored.
        def to_h
          {
            "kind" => kind, "source" => source, "attribution" => attribution, "observed_at" => observed_at&.iso8601,
            "currency" => currency, "amount" => amount.to_s("F"), "url" => url, "confidence_weight" => confidence_weight.to_s("F"),
            "label" => label, "condition" => condition, "range_low" => range_low&.to_s("F"), "range_high" => range_high&.to_s("F")
          }.compact
        end

        private

        def text(value, limit)
          value = value.to_s.gsub(/\p{Cc}/, " ").squish
          value.empty? ? nil : value.first(limit)
        end

        def safe_url(value)
          return if value.nil? || value.to_s.strip.empty?
          uri = URI.parse(value.to_s.strip)
          (uri.is_a?(URI::HTTP) && uri.host.present?) ? uri.to_s.first(500) : nil
        rescue URI::InvalidURIError
          nil
        end
      end
    end
  end
end
