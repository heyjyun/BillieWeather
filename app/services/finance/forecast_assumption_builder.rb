module Finance
  # Data Loop B (docs/architecture/cash-flow-forecast-2.md): turns the individually-expected future
  # events a Finance::CashFlowForecast#to_h result already computed (recurring rule occurrences,
  # probability-weighted expected receivable collections) into confirmable/disputable
  # Finance::ForecastAssumption rows, once, at the moment a new Finance::ForecastSnapshot is captured.
  # Deliberately idempotent (find_or_create on the same dedup key the migration enforces) so capturing
  # the same snapshot shape twice in one day never duplicates a person's open questions.
  module ForecastAssumptionBuilder
    module_function

    def build!(user:, snapshot:, forecast:)
      wanted = Array(forecast[:recurring_occurrences]).map do |occurrence|
        {kind: "recurring_occurrence", source_kind: "recurring_rule",
         source_id: occurrence[:rule_id], expected_on: occurrence[:date], expected_amount: occurrence[:amount],
         currency: occurrence[:currency], confidence: confidence_for(occurrence[:amount_kind])}
      end
      Array(forecast[:expected_collections]).each do |entry|
        wanted << {kind: "expected_collection", source_kind: "receivable_invoice",
                   source_id: entry[:invoice_id], expected_on: entry[:expected_on], expected_amount: entry[:expected_amount],
                   currency: entry[:currency], confidence: entry[:confidence]}
      end
      return [] if wanted.empty?
      # Every view of an already-captured snapshot used to run one SELECT per assumption (13 on the
      # seeded forecast page). The snapshot's existing rows are read once; only rows that are missing
      # go through find_or_create_by! (which still handles a concurrent capture of the same snapshot).
      existing = ForecastAssumption.for_user(user).where(forecast_snapshot_id: snapshot.id).index_by { |row| dedup_key(row) }
      wanted.map do |attrs|
        key = dedup_key(ForecastAssumption.new(attrs.slice(*DEDUP_ATTRIBUTES)))
        existing[key] ||= find_or_build(user: user, snapshot: snapshot, **attrs)
      end
    rescue => error
      Rails.logger.error("Forecast assumption build failed (#{error.class}).")
      []
    end

    def confidence_for(amount_kind)
      %w[variable estimated].include?(amount_kind.to_s) ? "estimated" : "known"
    end

    # The columns of index_finance_forecast_assumptions_dedup besides forecast_snapshot_id, compared
    # after the model's own type casting (so "2026-12-05" and Date.new(2026, 12, 5) are the same key).
    DEDUP_ATTRIBUTES = %i[kind source_kind source_id expected_on].freeze

    def dedup_key(row) = DEDUP_ATTRIBUTES.map { |name| row[name] }

    def find_or_build(user:, snapshot:, **attrs)
      ForecastAssumption.for_user(user).find_or_create_by!(forecast_snapshot_id: snapshot.id, **attrs.slice(:kind, :source_kind, :source_id, :expected_on)) do |row|
        row.assign_attributes(attrs)
      end
    end
    private_class_method :find_or_build, :dedup_key
  end
end
