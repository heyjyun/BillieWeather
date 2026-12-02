module Finance
  module Financing
    # Uniform result envelope for every Financing Engine calculation.
    #
    #   status  :ok          -> `value` holds a Data value object
    #           :incomplete  -> a required input is missing; `missing` lists the field symbols
    #           :unsupported -> the structure cannot be computed correctly; `reason` is a symbol
    #
    # The engine never fabricates a number: when it cannot compute something it says so here.
    Result = Data.define(:status, :value, :missing, :reason) do
      def self.ok(value, missing: [])
        new(status: :ok, value: value, missing: missing, reason: nil)
      end

      def self.incomplete(missing)
        new(status: :incomplete, value: nil, missing: Array(missing), reason: nil)
      end

      def self.unsupported(reason)
        new(status: :unsupported, value: nil, missing: [], reason: reason)
      end

      def ok? = status == :ok
      def incomplete? = status == :incomplete
      def unsupported? = status == :unsupported
    end
  end
end
