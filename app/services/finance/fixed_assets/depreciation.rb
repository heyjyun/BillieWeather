module Finance
  module FixedAssets
    # Compatibility shim. Book depreciation is calculated only by Accounting::Engine, through BookValue, so every
    # page shows the same figures. This module keeps the old method names for any remaining caller; it holds no
    # depreciation logic of its own. Legacy `declining_balance` is double-declining (Accounting::Policy maps it).
    # Figures are for 100% of the asset; nil means not specified / not calculable, never 0.
    module Depreciation
      module_function

      def book_value(asset, on:) = BookValue.book_value(asset, on: on)

      def accumulated(asset, on:) = BookValue.accumulated(asset, on: on)

      # Depreciation charged in the calendar months the period touches (see BookValue.charge).
      def charge(asset, from:, to:) = BookValue.charge(asset, from: from, to: to)
    end
  end
end
