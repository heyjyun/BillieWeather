module Finance
  module FixedAssets
    # Valuation Engine (docs/architecture/fixed-assets.md § Valuation). Estimates what an asset would fetch today
    # from evidence that really exists, and says how good that evidence is. It never invents a price, a sale, a
    # source or a confidence.
    #
    # Pipeline: identification → attribute extraction → market data → comparable matching → normalization →
    # estimation → confidence → user review → valuation record.
    #
    # Evidence, strongest first:
    #   1. completed sales the person found (comparables with kind "sold")
    #   2. a professional appraisal on record
    #   3. market-data providers — none is connected (PROVIDERS lists each candidate and why it is not used)
    #   4. asking prices (comparables with kind "asking"), always labelled as asking prices, never as sales
    #   5. reference figures that are not market prices: the accounting book value and the purchase price,
    #      shown for context only and never turned into a market estimate
    #
    # The result is a suggestion. It becomes the asset's value only when the person chooses Use (or Adjust); a
    # dismissed suggestion is kept as history. Sensitive identifiers (Taxonomy::SENSITIVE_KEYS) are never part
    # of a provider query.
    class ValuationEngine
      MAX_COMPARABLES = 20
      Comparable = Data.define(:kind, :amount, :currency, :date, :label, :condition)
      Result = Data.define(:status, :amount, :range_low, :range_high, :currency, :valued_on, :method, :sources, :comparable_count, :confidence,
        :condition_assumption, :evidence, :references, :limitations) do
        def estimated? = status == :estimated
        def to_h = super.merge(amount: amount&.to_s("F"), range_low: range_low&.to_s("F"), range_high: range_high&.to_s("F"))
      end

      # Candidate providers researched for the redesign (2026-12-02). None has an approved commercial agreement,
      # credentials or budget in this project, and scraping is not allowed, so every one is unavailable. The
      # reasons are shown to the person and documented in docs/handoff/fixed-assets/VALUATION_PROVIDERS.md.
      PROVIDERS = {
        "ebay" => {categories: %w[equipment precious_metals other vehicle], reason: "partner_agreement_required"},
        "swappa" => {categories: %w[equipment], reason: "no_public_api"},
        "back_market" => {categories: %w[equipment], reason: "no_public_api"},
        "mpb" => {categories: %w[equipment], reason: "no_public_api"},
        "keh" => {categories: %w[equipment], reason: "no_public_api"},
        "kelley_blue_book" => {categories: %w[vehicle], reason: "commercial_license_required"},
        "edmunds" => {categories: %w[vehicle], reason: "commercial_license_required"},
        "chrono24" => {categories: %w[precious_metals], reason: "no_public_api"},
        "watchcharts" => {categories: %w[precious_metals], reason: "paid_api_not_authorized"},
        "zillow" => {categories: %w[real_estate], reason: "partner_agreement_required"},
        "redfin" => {categories: %w[real_estate], reason: "no_public_api"},
        "property_records" => {categories: %w[real_estate], reason: "jurisdiction_specific_not_configured"}
      }.freeze

      def self.providers_for(category) = PROVIDERS.select { |_, p| p[:categories].include?(category.to_s) }.map { |key, p| {key: key, available: false, reason: p[:reason]} }

      def initialize(asset:, today:, comparables: [], condition: nil)
        @asset, @today = asset, today
        @comparables = parse(comparables)
        @condition = condition.to_s.squish.first(200).presence || asset.details.to_h["condition"]
      end

      def estimate
        sold = @comparables.select { |c| c.kind == "sold" }
        asking = @comparables.select { |c| c.kind == "asking" }
        foreign = @comparables.reject { |c| c.currency == currency }
        limitations = []
        limitations << :no_provider_connected
        limitations << :currency_mismatch_ignored if foreign.any?
        appraisal = latest_appraisal

        if sold.any?
          build(:completed_sales, sold, limitations + ((sold.size < 3) ? [:few_comparables] : []))
        elsif appraisal
          result(status: :estimated, amount: appraisal.amount, low: appraisal.range_low, high: appraisal.range_high, method: "professional_appraisal",
            sources: ["appraisal:#{appraisal.valued_on.iso8601}"], count: 0, confidence: appraisal_confidence(appraisal),
            evidence: [{kind: "appraisal", amount: appraisal.amount.to_s("F"), date: appraisal.valued_on.iso8601}], limitations: limitations + (stale?(appraisal.valued_on) ? [:stale_appraisal] : []))
        elsif asking.any?
          build(:asking_prices, asking, limitations + [:asking_prices_only])
        else
          result(status: :insufficient_evidence, amount: nil, low: nil, high: nil, method: nil, sources: [], count: 0, confidence: nil, evidence: [],
            limitations: limitations + [:no_market_evidence])
        end
      end

      private

      def currency = @asset.currency

      def parse(rows)
        Array(rows).first(MAX_COMPARABLES).filter_map do |row|
          row = row.respond_to?(:to_unsafe_h) ? row.to_unsafe_h : row.to_h
          row = row.with_indifferent_access
          amount = Input.money(row[:amount])
          next unless amount.is_a?(BigDecimal) && amount.positive?
          date = Input.date(row[:date])
          date = nil unless date.is_a?(Date) && date <= @today
          kind = row[:kind].presence_in(%w[sold asking]) || "sold"
          Comparable.new(kind: kind, amount: amount, currency: row[:currency].to_s.upcase.presence || currency, date: date,
            label: row[:label].to_s.gsub(/\p{Cc}/, " ").squish.first(120).presence, condition: row[:condition].to_s.squish.first(40).presence)
        end
      end

      def latest_appraisal
        @asset.valuations.to_a.select { |v| v.confirmed? && (v.source == "appraisal" || v.method == "professional_appraisal") }.max_by(&:valued_on)
      end

      # Median of same-currency comparables; the range is the middle of the observed prices (min..max for fewer
      # than 4, interquartile otherwise). Confidence comes only from how many there are, how recent and how
      # spread out they are.
      def build(method, rows, limitations)
        usable = rows.select { |c| c.currency == currency }
        if usable.empty?
          return result(status: :insufficient_evidence, amount: nil, low: nil, high: nil, method: nil, sources: [], count: 0, confidence: nil, evidence: [],
            limitations: limitations + [:no_market_evidence])
        end
        prices = usable.map(&:amount).sort
        median = median(prices)
        low, high = (prices.size < 4) ? [prices.first, prices.last] : [quantile(prices, 0.25), quantile(prices, 0.75)]
        undated = usable.count { |c| c.date.nil? }
        old = usable.count { |c| c.date && stale?(c.date) }
        limitations += [:undated_comparables] if undated.positive?
        limitations += [:old_comparables] if old.positive?
        result(status: :estimated, amount: median.round(2), low: low.round(2), high: high.round(2), method: method.to_s,
          sources: usable.map { |c| c.label || "comparable" }.uniq.first(10), count: usable.size,
          confidence: confidence(method, usable.size, prices, median, undated + old),
          evidence: usable.map { |c| {kind: c.kind, amount: c.amount.to_s("F"), currency: c.currency, date: c.date&.iso8601, label: c.label, condition: c.condition}.compact },
          limitations: limitations)
      end

      def confidence(method, count, prices, median, weak)
        return "low" if method == :asking_prices || count < 3 || median.zero?
        spread = (prices.last - prices.first) / median
        return "low" if spread > "0.5".to_d || weak * 2 >= count
        (count >= 6 && spread <= "0.2".to_d && weak.zero?) ? "high" : "medium"
      end

      def appraisal_confidence(appraisal) = stale?(appraisal.valued_on) ? "medium" : "high"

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

      def references
        refs = {}
        refs[:purchase_price] = @asset.cost_basis.to_s("F") if @asset.cost_basis
        book = Depreciation.book_value(@asset, on: @today)
        refs[:book_value] = book.to_s("F") if book
        refs
      end

      def result(status:, amount:, low:, high:, method:, sources:, count:, confidence:, evidence:, limitations:)
        Result.new(status: status, amount: amount, range_low: low, range_high: high, currency: currency, valued_on: @today, method: method, sources: sources,
          comparable_count: count, confidence: confidence, condition_assumption: @condition, evidence: evidence, references: references, limitations: limitations.uniq)
      end
    end
  end
end
