module Finance
  module FixedAssets
    # Valuation Engine (docs/architecture/fixed-assets.md § Valuation). Estimates what an asset would fetch today
    # from evidence that really exists, and says how good that evidence is. It never invents a price, a sale, a
    # source or a confidence.
    #
    # Sources are Valuation::Provider objects from a Valuation::Registry: internal ones (the person's comparables,
    # an appraisal on record, the person's own estimate) and external market-data providers. Every external provider
    # is registered as unavailable today (no agreement, licence or credential; no scraping), so no network request
    # is ever made. External providers get only a sanitized Valuation::Request (never Taxonomy::SENSITIVE_KEYS) and
    # never the asset record.
    #
    # Evidence (Valuation::Evidence), strongest first:
    #   1. completed sales            → median, range, confidence from count / recency / spread / weights
    #   2. a professional appraisal   → its amount and range
    #   3. asking prices              → estimate labelled "not a verified market value", always low confidence
    #   4. the person's own estimate  → shown as such (status :user_estimate_only), never suggested as market value
    #   References (purchase price, accounting book value) are context only and never become a market value.
    #
    # The result is a suggestion. It becomes the asset's value only when the person chooses Use (or Adjust).
    class ValuationEngine
      MAX_COMPARABLES = Valuation::UserComparables::MAX
      Result = Data.define(:status, :amount, :range_low, :range_high, :currency, :valued_on, :method, :sources, :comparable_count, :confidence,
        :condition_assumption, :evidence, :references, :limitations, :verified, :label) do
        def estimated? = status == :estimated
        def to_h = super.merge(amount: amount&.to_s("F"), range_low: range_low&.to_s("F"), range_high: range_high&.to_s("F"))
      end
      VERIFIED_LABEL = "verified_market_value"
      UNVERIFIED_LABEL = "not_verified_market_value"

      # External providers for a category, as {key:, available:, reason:} (all unavailable today).
      def self.providers_for(category) = Valuation::Registry.providers_for(category)

      def initialize(asset:, today:, comparables: [], condition: nil, registry: nil)
        @asset, @today = asset, today
        @registry = registry || Valuation::Registry.default(comparables: comparables, today: today, currency: asset.currency)
        @condition = condition.to_s.squish.first(200).presence || asset.details.to_h["condition"]
      end

      # The sanitized request every provider receives.
      def request = @request ||= Valuation::Request.for(@asset, today: @today)

      def estimate
        limitations = []
        evidence = collect(limitations)
        foreign = evidence.reject { |e| e.currency == currency }
        limitations << :currency_mismatch_ignored if foreign.any?
        usable = (evidence - foreign).select(&:market?).reject { |e| e.observed_at && e.observed_at > @today }
        by_kind = usable.group_by(&:kind)
        sold = by_kind.fetch("completed_sale", [])
        appraisal = by_kind.fetch("appraisal", []).max_by { |e| e.observed_at || Date.new(1900) }
        asking = by_kind.fetch("asking_price", [])
        own = by_kind.fetch("user_estimate", []).max_by { |e| e.observed_at || Date.new(1900) }

        if sold.any?
          build(:completed_sales, sold, limitations + ((sold.size < 3) ? [:few_comparables] : []), verified: true)
        elsif appraisal
          date = appraisal.observed_at
          result(status: :estimated, amount: appraisal.amount, low: appraisal.range_low, high: appraisal.range_high, method: "professional_appraisal",
            sources: [date ? "appraisal:#{date.iso8601}" : "appraisal"], count: 0, confidence: appraisal_confidence(date),
            evidence: [appraisal], limitations: limitations + ((date.nil? || stale?(date)) ? [:stale_appraisal] : []), verified: true)
        elsif asking.any?
          build(:asking_prices, asking, limitations + [:asking_prices_only, :not_verified_market_value], verified: false)
        elsif own
          result(status: :user_estimate_only, amount: own.amount, low: nil, high: nil, method: "user_estimate", sources: [], count: 0,
            confidence: "low", evidence: [own], limitations: limitations + [:user_estimate_only, :not_verified_market_value, :no_market_evidence],
            verified: false)
        else
          insufficient(limitations + [:no_market_evidence])
        end
      end

      private

      def currency = @asset.currency

      # Asks every available provider that covers the asset's capability. External providers get `nil` instead of the
      # asset; a provider failure is recorded as a limitation, never turned into a figure.
      def collect(limitations)
        providers = @registry.for_capability(request.capability)
        limitations << :no_provider_connected if providers.reject(&:internal?).none?(&:available?)
        providers.select(&:available?).flat_map do |provider|
          Array(provider.fetch(provider.internal? ? @asset : nil, request)).grep(Valuation::Evidence)
        rescue Valuation::Provider::Error, Valuation::Evidence::Invalid
          limitations << :provider_error
          []
        rescue => error
          raise if provider.internal?
          Rails.logger.warn("Valuation provider #{provider.key} failed (#{error.class}).")
          limitations << :provider_error
          []
        end
      end

      # Median of the evidence amounts; the range is min..max for fewer than 4 items, interquartile otherwise.
      # Confidence comes only from how many there are, how recent, how spread out, and their confidence weights.
      def build(method, rows, limitations, verified:)
        prices = rows.map(&:amount).sort
        median = median(prices)
        low, high = (prices.size < 4) ? [prices.first, prices.last] : [quantile(prices, 0.25), quantile(prices, 0.75)]
        undated = rows.count { |e| e.observed_at.nil? }
        old = rows.count { |e| e.observed_at && stale?(e.observed_at) }
        limitations += [:undated_comparables] if undated.positive?
        limitations += [:old_comparables] if old.positive?
        weight = rows.sum(BigDecimal(0), &:confidence_weight) / rows.size
        result(status: :estimated, amount: median.round(2), low: low.round(2), high: high.round(2), method: method.to_s,
          sources: rows.map { |e| e.attribution || e.label || e.source }.uniq.first(10), count: rows.size,
          confidence: confidence(method, rows.size, prices, median, undated + old, weight), evidence: rows, limitations: limitations,
          verified: verified)
      end

      def confidence(method, count, prices, median, weak, weight)
        return "low" if method == :asking_prices || count < 3 || median.zero? || weight < BigDecimal("0.5")
        spread = (prices.last - prices.first) / median
        return "low" if spread > "0.5".to_d || weak * 2 >= count
        (count >= 6 && spread <= "0.2".to_d && weak.zero? && weight >= BigDecimal("0.8")) ? "high" : "medium"
      end

      def appraisal_confidence(date) = (date.nil? || stale?(date)) ? "medium" : "high"

      def stale?(date) = date < @today - 365

      def median(list)
        mid = list.size / 2
        list.size.odd? ? list[mid] : (list[mid - 1] + list[mid]) / 2
      end

      def quantile(list, q)
        pos = (list.size - 1) * q
        lower = list[pos.floor]
        upper = list[pos.ceil]
        lower + (upper - lower) * (pos - pos.floor)
      end

      # Context only, never a market value: purchase price and the accounting book value (BookValue, the same figure
      # as the register and the asset page). An unsaved asset has no accounting policy, so usually no book value.
      def references
        refs = {}
        refs[:purchase_price] = @asset.cost_basis.to_s("F") if @asset.cost_basis
        book = BookValue.book_value(@asset, on: @today)
        refs[:book_value] = book.to_s("F") if book
        refs
      end

      def insufficient(limitations)
        result(status: :insufficient_evidence, amount: nil, low: nil, high: nil, method: nil, sources: [], count: 0, confidence: nil, evidence: [],
          limitations: limitations, verified: false)
      end

      def result(status:, amount:, low:, high:, method:, sources:, count:, confidence:, evidence:, limitations:, verified:)
        label = amount && (verified ? VERIFIED_LABEL : UNVERIFIED_LABEL)
        Result.new(status: status, amount: amount, range_low: low, range_high: high, currency: currency, valued_on: @today, method: method, sources: sources,
          comparable_count: count, confidence: confidence, condition_assumption: @condition, evidence: evidence.map(&:to_h), references: references,
          limitations: limitations.uniq, verified: verified, label: label)
      end
    end
  end
end
