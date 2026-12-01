module Finance
  module FixedAssets
    # Book value under the asset's depreciation method. Depreciation is an accounting estimate and never cash:
    # it lowers book value, not any account balance. Everything is on 100% of the asset; callers apply the share.
    #
    # - straight_line: (cost − residual) / useful life, per whole month since acquisition.
    # - declining_balance: double-declining, 2 / useful life (in months) of the remaining book value each month,
    #   never below the residual value, and exactly the residual value once the useful life has passed.
    module Depreciation
      module_function

      # nil when the method is "none" or an input is missing.
      def book_value(asset, on:)
        return unless asset.depreciating?
        cost = asset.cost_basis
        life = asset.useful_life_months
        return unless cost && life && asset.acquired_on
        residual = [asset.residual_value.to_d, cost].min
        months = months_between(asset.acquired_on, on)
        return cost if months <= 0
        return residual if months >= life
        case asset.depreciation_method
        when "straight_line"
          cost - (cost - residual) * months / life
        when "declining_balance"
          rate = [2.to_d / life, 1.to_d].min
          [cost * (1 - rate)**months, residual].max
        end.round(2)
      end

      def accumulated(asset, on:)
        value = book_value(asset, on: on)
        value && (asset.cost_basis - value)
      end

      # Depreciation charged between two days (non-cash).
      def charge(asset, from:, to:)
        start = book_value(asset, on: from)
        finish = book_value(asset, on: to)
        start && finish && (start - finish)
      end

      # Whole months from acquisition to the day.
      def months_between(from, to)
        return 0 if to < from
        months = (to.year - from.year) * 12 + (to.month - from.month)
        months -= 1 if to.day < from.day && !(to == to.end_of_month && from.day > to.day)
        [months, 0].max
      end
    end
  end
end
