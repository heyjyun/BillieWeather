module Finance
  module FixedAssets
    # Currency conversion for Fixed Assets through the central exchange-rate service (Finance::Fx): the same
    # daily reference snapshot the Financial Overview and Accounts & Assets use. A missing rate is nil, never
    # an assumed 1:1.
    class Converter
      def initialize(on:, store: Fx::Store.new)
        @on = on
        @snapshot = store.latest(on: on)
        @valuation = Fx::Valuation.new(snapshot: @snapshot, on: on)
      end

      attr_reader :snapshot

      def convert(amount, from, to)
        return if amount.nil? || from.blank? || to.blank?
        return amount.to_d if from == to
        value = @valuation.convert(amount: amount.to_d.to_s("F"), from: from, to: to)[:converted_amount]
        value && BigDecimal(value)
      end
    end
  end
end
