module Finance
  module FixedAssets
    # Display Options for My Assets: which figures a card shows. Global defaults (FixedAssetPreference) with
    # per-asset overrides (FixedAsset#display_overrides: {"show" => [...], "hide" => [...]}). Value Change and
    # other gain/loss figures are hidden by default so ordinary depreciation is not pushed at the person.
    #
    # Presentation only. A choice never changes a calculation or a record, and negative equity is always shown
    # (`always_visible`) because it is a material risk.
    module DisplayOptions
      METRICS = %w[current_value outstanding_debt net_equity monthly_payment repayment_progress value_change acquisition_cost
        unrealized_gain_loss investment_return monthly_net_cash_flow interest_paid interest_rate valuation_date net_book_value
        accumulated_depreciation].freeze
      DEFAULT = %w[current_value outstanding_debt net_equity].freeze

      module_function

      def global(user)
        pref = FixedAssetPreference.for(user)
        cols = pref&.columns.presence
        {columns: cols || DEFAULT, strong_loss_color: pref&.strong_loss_color || false, revision: pref&.revision || 0, default: cols.nil?}
      end

      # The metrics shown on one asset's card, in METRICS order.
      def for_asset(asset, global_columns)
        overrides = asset.display_overrides || {}
        shown = (global_columns + Array(overrides["show"])) - Array(overrides["hide"])
        METRICS & shown
      end

      # Negative equity stays visible even when the person hid Net Equity.
      def always_visible(metrics_row)
        equity = metrics_row[:equity]
        (equity && equity.negative?) ? %w[net_equity] : []
      end

      def save_global!(user, columns:, strong_loss_color: false)
        pref = FixedAssetPreference.find_or_initialize_by(user_id: user.id)
        pref.update!(columns: Array(columns), strong_loss_color: ActiveModel::Type::Boolean.new.cast(strong_loss_color) || false)
        pref
      end

      def reset_global!(user)
        FixedAssetPreference.where(user_id: user.id).delete_all
      end

      def clean_overrides(raw)
        hash = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw.to_h
        %w[show hide].each_with_object({}) do |key, out|
          list = Array(hash[key] || hash[key.to_sym]).map(&:to_s) & METRICS
          out[key] = list if list.any?
        end
      end
    end
  end
end
