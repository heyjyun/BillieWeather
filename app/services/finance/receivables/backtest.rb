module Finance
  module Receivables
    # Backtest harness skeleton for receivable scorers. Replays one person's own history at monthly
    # cut-off dates: at each as_of, every invoice the scorer scored is labeled with whether it was
    # actually collected within 90 days. Metrics are reported ONLY when at least MIN_LABELED outcomes
    # have a fully elapsed 90-day window; otherwise the result is insufficient_data with the count.
    # Reads only; writes nothing.
    class Backtest
      MIN_LABELED = 30
      HORIZON = 90
      BANDS = [[0.0, 0.5], [0.5, 0.75], [0.75, 0.9], [0.9, 1.01]].freeze

      def initialize(user:, scorer: Scorers::DEFAULT, today: nil, months: 24)
        @user = user
        @scorer = scorer
        @today = today || user.finance_today
        @months = months
      end

      def call
        cutoffs = (1..@months).map { |back| (@today << back).end_of_month }.select { |date| date + HORIZON <= @today }
        outcomes = cutoffs.flat_map do |as_of|
          analysis = Analysis.new(user: @user, as_of: as_of, scorer: @scorer)
          analysis.scored_rows.select { |row| row[:open] && row[:score]&.scored }.map do |row|
            invoice = row[:invoice]
            settled = Receivables.settled_on(invoice, as_of + HORIZON)
            {as_of: as_of, predicted: row[:score].probability(HORIZON), collected: !settled.nil?}
          end
        end
        base = {scorer: @scorer, horizon_days: HORIZON, cutoffs: cutoffs.size, labeled_outcomes: outcomes.size, minimum_required: MIN_LABELED}
        return base.merge(status: "insufficient_data") if outcomes.size < MIN_LABELED

        brier = outcomes.sum { |item| (item[:predicted] - (item[:collected] ? 1 : 0))**2 } / outcomes.size
        bands = BANDS.map do |low, high|
          inside = outcomes.select { |item| item[:predicted] >= low && item[:predicted] < high }
          rate = (inside.count { |item| item[:collected] }.to_f / inside.size).round(4) if inside.any?
          {band: [low, [high, 1.0].min], count: inside.size, observed_rate: rate}
        end
        base.merge(status: "ok", brier_score: brier.round(4), bands: bands)
      end
    end
  end
end
