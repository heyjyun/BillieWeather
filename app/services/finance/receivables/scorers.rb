module Finance
  module Receivables
    # Registry of receivable scorers. Every scorer takes a Features::Vector and returns a
    # Scorers::Score. Only "baseline-heuristic-v1" exists; a trained model registers here under a new
    # name once Backtest shows it on enough labeled outcomes (see docs/architecture/receivables-risk.md).
    module Scorers
      DEFAULT = "baseline-heuristic-v1"

      # probability_within: ->(days) { Float or nil }. Probabilities are nil when the scorer abstains
      # (insufficient history). `calibrated` is true only for a scorer validated on labeled outcomes.
      Score = Data.define(:scored, :eventual_probability, :expected_days, :risk_level, :risk_basis, :confidence,
        :calibrated, :contributions, :probability_within) do
        def probability(days) = (scored ? probability_within.call(days) : nil)
      end

      module_function

      def registry = {DEFAULT => Baseline}

      def fetch(name = DEFAULT)
        registry.fetch(name.to_s) { raise ArgumentError, "unknown receivables scorer #{name}" }.new
      end
    end
  end
end
