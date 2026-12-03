require "bigdecimal"

module Finance
  module MarketData
    # All of a person's crypto holdings, valued in the reporting currency and added to accounts' net
    # worth the same way Finance::FixedAssets::Portfolio's `net_worth_addition` is (spec §13/§16): a
    # crypto account's own ledger balance is always 0 since holdings are never postings, so there is
    # no double-count risk the way there is for loan accounts linked to a fixed asset.
    class Portfolio
      attr_reader :user, :currency

      def self.for(user, currency: nil)
        new(user: user, currency: currency)
      end

      def initialize(user:, currency: nil)
        @user = user
        @currency = currency || Fx::Preferences.new(user).read[:base_currency]
      end

      def holdings
        @holdings ||= CryptoHolding.where(user_id: user.id).includes(:bank_account).to_a
      end

      def held? = holdings.any?

      # One row per holding: {asset_id, symbol, quantity, value, currency, source, status, last_updated,
      # complete, bank_account_id}. `value` is nil and `complete: false` when the price is unavailable —
      # never coerced to zero (spec §16: "never display a price as zero when it is only unavailable").
      def rows
        return [] unless held?
        @rows ||= Valuation.new(display_currency: currency).value_for_account(holdings)[:rows]
          .zip(holdings).map { |row, holding| row.merge(bank_account_id: holding.bank_account_id, included: holding.bank_account.include_in_net_worth?) }
      end

      # {amount:, unknown:, currency:} mirroring Finance::FixedAssets::Portfolio#net_worth_addition:
      # sums only the holdings with a known price and counts the rest, so a total is never silently
      # low (and never silently zero when every holding's price happens to be unavailable).
      def net_worth_addition
        included = rows.select { |row| row[:included] }
        unknown = included.count { |r| !r[:complete] }
        amount = included.sum(0.to_d) { |r| r[:complete] ? BigDecimal(r[:value].to_s) : 0.to_d }
        {amount: amount.round(2), unknown: unknown, currency: currency}
      end
    end
  end
end
