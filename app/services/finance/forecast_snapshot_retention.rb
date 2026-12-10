module Finance
  # Which forecast snapshots are no longer evidence of anything, and their removal.
  #
  # A snapshot is kept while any of these holds:
  # * it is younger than KEEP_DAYS (counted from the day it was generated; the longest horizon is 90 days,
  #   so every kept forecast can still be compared with a full year of what followed);
  # * the person left feedback on it (their own words are not ours to expire);
  # * its outcome is evidence of a learned forecast pattern (Finance::ForecastPatterns reads those rows).
  #
  # Everything else goes with its assumptions and outcome (ON DELETE CASCADE). Nothing calls this on its own:
  # `rake finance:forecast_snapshots:prune` reports by default and deletes only with APPLY=1, and no
  # scheduled job runs it (an owner decision, recorded in the WS11 campaign record).
  module ForecastSnapshotRetention
    KEEP_DAYS = 400
    BATCH = 500

    module_function

    # Snapshots that may be removed as of `as_of`, oldest first.
    def prunable(as_of: Date.current, keep_days: KEEP_DAYS)
      evidence = KnowledgeRevision.where(match_key: ForecastPatterns::ALL_KEYS).pluck(:evidence).flatten.grep(Integer).uniq
      scope = ForecastSnapshot.where("finance_forecast_snapshots.generated_on < ?", as_of - keep_days)
        .where.not(id: ForecastFeedback.select(:forecast_snapshot_id))
      scope = scope.where.not(id: ForecastOutcome.where(id: evidence).select(:forecast_snapshot_id)) if evidence.any?
      scope.order(:generated_on, :id)
    end

    # {eligible:, deleted:}. Deletes in batches of BATCH, each in its own short transaction, at most `limit` rows.
    def run(apply: false, as_of: Date.current, keep_days: KEEP_DAYS, limit: 50_000)
      scope = prunable(as_of: as_of, keep_days: keep_days)
      eligible = scope.count
      return {eligible: eligible, deleted: 0} unless apply
      deleted = 0
      while deleted < limit
        ids = scope.limit([BATCH, limit - deleted].min).pluck(:id)
        break if ids.empty?
        deleted += ForecastSnapshot.where(id: ids).delete_all
      end
      {eligible: eligible, deleted: deleted}
    end
  end
end
