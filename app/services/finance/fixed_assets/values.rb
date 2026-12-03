require "bigdecimal"

module Finance
  module FixedAssets
    # The one contract for what an asset is worth (docs/architecture/fixed-assets.md § Value semantics). Every page,
    # report, Billie answer and total reads these figures instead of recomputing them, and they never stand in for
    # one another:
    #
    #   acquisition_cost          purchase price + acquisition costs (+ linked capital improvements in Metrics)
    #   book_value                Accounting Engine via BookValue (an accounting figure, NEVER a market value)
    #   estimated_market_value    newest confirmed UNVERIFIED valuation: the person's estimate, asking prices, a model
    #                             or provider estimate, a tax assessment, the purchase price recorded as a value
    #   verified_market_value     newest confirmed valuation backed by a professional appraisal or completed sales
    #   market_value              the newer of the two above (verified wins a tie), with `market_basis`
    #   outstanding_debt          the asset's allocated share of its linked loans' balances (Metrics#liabilities)
    #   book_equity / estimated_market_equity / verified_market_equity / market_equity   value − debt for each
    #
    # Unknown stays unknown: every figure is nil when an input is missing, never 0 and never borrowed from another
    # figure. Book value is never a market value (owner decision 2026-12-02): an asset without a market valuation has
    # an unknown market value, and a valuation that was only a copy of the book value (the earlier "Use the book
    # value" button, or method book_value) is kept in the history but not counted as a market value. Figures are
    # for the person's share, in the asset's currency.
    module Values
      VERIFIED_METHODS = %w[professional_appraisal completed_sales].freeze
      VERIFIED_SOURCES = %w[appraisal].freeze
      NOT_MARKET_METHODS = %w[book_value].freeze
      # Months after which a market valuation is shown as stale (no figure is ever refreshed automatically).
      STALE_MONTHS = {"real_estate" => 12, "vehicle" => 6, "equipment" => 12, "precious_metals" => 3}.freeze
      DEFAULT_STALE_MONTHS = 6
      LOCALES = %i[en es ja ko zh-CN zh-TW].freeze

      Figures = Data.define(:acquisition_cost, :book_value, :estimated_market_value, :estimated_on, :verified_market_value,
        :verified_on, :market_value, :market_basis, :market_on, :market_source, :market_stale, :outstanding_debt,
        :book_equity, :estimated_market_equity, :verified_market_equity, :market_equity)

      module_function

      # :verified, :estimated or :not_market (a copy of the book value).
      def kind(valuation)
        return :not_market if book_value_copy?(valuation)
        return :verified if VERIFIED_METHODS.include?(valuation.method) || VERIFIED_SOURCES.include?(valuation.source)
        :estimated
      end

      def market?(valuation) = kind(valuation) != :not_market

      # A valuation that only copied the accounting book value: method book_value, or the note the earlier
      # "Use the book value" button wrote (in any language). Recognised without changing the stored record.
      def book_value_copy?(valuation)
        return true if NOT_MARKET_METHODS.include?(valuation.method)
        note = valuation.note.to_s.strip
        note.present? && book_value_notes.include?(note)
      end

      def book_value_notes
        @book_value_notes ||= LOCALES.filter_map { |locale| I18n.t("billie.fixed_assets.insights.book_value_note", locale: locale, default: nil) }.to_set
      end

      # Newest confirmed valuation on or before `on` of the given kinds.
      def latest(asset, on:, kinds: %i[verified estimated])
        asset.valuations.to_a.select { |v| v.confirmed? && v.valued_on <= on && kinds.include?(kind(v)) }.max_by { |v| [v.valued_on, (kind(v) == :verified) ? 1 : 0, v.id.to_i] }
      end

      def latest_market(asset, on:) = latest(asset, on: on)

      def stale_months(asset) = STALE_MONTHS.fetch(asset.category.to_s, DEFAULT_STALE_MONTHS)

      # True when the market valuation is older than the asset type's threshold.
      def stale?(asset, valuation, today:) = !!(valuation && valuation.valued_on < (today << stale_months(asset)))

      def age_days(valuation, today:) = valuation && (today - valuation.valued_on).to_i

      # debt: the asset's allocated outstanding debt (nil = unknown). book: BookValue for 100% (nil = not calculable).
      # cost: acquisition cost for the person's share (nil = unknown).
      def figures(asset, today:, debt:, book:, cost:)
        share = asset.share
        scale = ->(amount) { amount && (amount * share).round(2) }
        disposed = asset.respond_to?(:disposed?) && asset.disposed?
        estimated = disposed ? nil : latest(asset, on: today, kinds: %i[estimated])
        verified = disposed ? nil : latest(asset, on: today, kinds: %i[verified])
        headline = [verified, estimated].compact.max_by { |v| [v.valued_on, (kind(v) == :verified) ? 1 : 0, v.id.to_i] }
        book_share = scale.call(book)
        minus = ->(value) { (value && debt) ? value - debt : nil }
        Figures.new(
          acquisition_cost: cost, book_value: book_share,
          estimated_market_value: scale.call(estimated&.amount), estimated_on: estimated&.valued_on,
          verified_market_value: scale.call(verified&.amount), verified_on: verified&.valued_on,
          market_value: scale.call(headline&.amount), market_basis: headline && kind(headline).to_s, market_on: headline&.valued_on,
          market_source: headline && (headline.method.presence || headline.source),
          market_stale: headline ? stale?(asset, headline, today: today) : nil,
          outstanding_debt: debt,
          book_equity: minus.call(book_share), estimated_market_equity: minus.call(scale.call(estimated&.amount)),
          verified_market_equity: minus.call(scale.call(verified&.amount)), market_equity: minus.call(scale.call(headline&.amount))
        )
      end
    end
  end
end
