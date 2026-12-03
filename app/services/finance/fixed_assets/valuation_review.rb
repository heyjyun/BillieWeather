module Finance
  module FixedAssets
    # What happens to a Valuation Engine result (FixedAssetValuation statuses):
    #
    # - suggest!  stores the engine result as a "suggested" valuation with its evidence. Not the asset's value.
    # - use!      the person accepts it (optionally adjusted): it becomes "confirmed" and therefore the value.
    # - dismiss!  kept as history with status "dismissed".
    # - correct!  a confirmed valuation is never overwritten: a new confirmed row points at it (corrects_id) and
    #             the old one becomes "corrected".
    #
    # Refresh policy: weekly / monthly / quarterly / manual per asset. A due review only reminds the person (no
    # outside request is made, because no market-data provider is connected). Automatic application needs the
    # person's explicit authorization (valuation_auto_apply) and still applies only an engine estimate with at
    # least medium confidence from provider or completed-sale evidence; nothing else is applied automatically.
    module ValuationReview
      INTERVALS = {"weekly" => 7, "monthly" => 30, "quarterly" => 91}.freeze
      AUTO_METHODS = %w[completed_sales provider_estimate].freeze

      module_function

      def suggest!(asset:, user:, result:)
        raise ArgumentError, "not_estimated" unless result.estimated?
        asset.valuations.create!(user: user, amount: result.amount, valued_on: result.valued_on, source: "market_estimate", status: "suggested",
          method: result.method, currency: result.currency, range_low: result.range_low, range_high: result.range_high, confidence: result.confidence,
          comparable_count: result.comparable_count, condition_assumption: result.condition_assumption,
          evidence: result.evidence.first(ValuationEngine::MAX_COMPARABLES).map { |row| row.transform_keys(&:to_s) })
      end

      def use!(valuation:, amount: nil, valued_on: nil)
        raise ArgumentError, "not_suggested" unless valuation.suggested?
        attrs = {status: "confirmed", confirmed_at: Time.current}
        if amount && amount != valuation.amount
          attrs[:amount] = amount
          attrs[:note] = [valuation.note, I18n.t("billie.fixed_assets.valuation_engine.adjusted_note")].compact.join(" ").first(200)
          attrs[:source] = "manual"
        end
        attrs[:valued_on] = valued_on if valued_on
        valuation.update!(attrs)
        schedule_next!(valuation.fixed_asset)
        valuation
      end

      def dismiss!(valuation:)
        raise ArgumentError, "not_suggested" unless valuation.suggested?
        valuation.update!(status: "dismissed")
      end

      def correct!(valuation:, user:, amount:, valued_on: nil, note: nil)
        raise ArgumentError, "not_confirmed" unless valuation.confirmed?
        FixedAssetValuation.transaction do
          fresh = valuation.fixed_asset.valuations.create!(user: user, amount: amount, valued_on: valued_on || valuation.valued_on, source: valuation.source,
            method: valuation.method, currency: valuation.currency, status: "confirmed", corrects_id: valuation.id, note: note.to_s.first(200).presence)
          valuation.update!(status: "corrected")
          fresh
        end
      end

      def next_review_on(asset, from:)
        days = INTERVALS[asset.valuation_refresh]
        days && from + days
      end

      # The person reviewed the value and kept it: the next review moves on; no valuation is created or changed.
      def mark_reviewed!(asset, today:)
        raise ArgumentError, "manual" if asset.valuation_refresh == "manual"
        schedule_next!(asset, from: today)
      end

      # Held assets whose review is due today for one person (the reminders shown on the Fixed Assets pages).
      def due_for(user, today: user.finance_today)
        FixedAsset.where(user_id: user.id).where.not(valuation_refresh: "manual").where(disposed_on: nil, archived_at: nil).select { |asset| due?(asset, today: today) }
      end

      def schedule_next!(asset, from: asset.user.finance_today)
        asset.update_columns(valuation_next_review_on: next_review_on(asset, from: from), updated_at: Time.current)
      end

      def due?(asset, today:)
        asset.valuation_refresh != "manual" && !asset.disposed? && !asset.archived? &&
          (asset.valuation_next_review_on.nil? || asset.valuation_next_review_on <= today)
      end

      # Scheduled review (Finance::FixedAssetValuationRefreshJob, daily: config/puma.rb in Development and on Render,
      # `rake fixed_assets:valuation_reviews` elsewhere). No external request is made and no value is created: an asset
      # without a review date gets today, so it shows "Review due" (asset page, observations, Billie) until the person
      # records a value, uses an estimate or marks it reviewed.
      def run_due!(limit: 500)
        processed = 0
        FixedAsset.where.not(valuation_refresh: "manual").where(disposed_on: nil, archived_at: nil)
          .where("valuation_next_review_on IS NULL OR valuation_next_review_on <= ?", Date.current).limit(limit).includes(:user).find_each do |asset|
          today = asset.user.finance_today
          next unless due?(asset, today: today)
          asset.update_columns(valuation_next_review_on: today, updated_at: Time.current) if asset.valuation_next_review_on.nil?
          processed += 1
        end
        processed
      end
    end
  end
end
