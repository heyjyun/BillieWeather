module BillieCredits
  # The credit ledger's periodic upkeep (`rake billie:credits:maintenance`, BillieCredits::MaintenanceJob):
  #   1. expire holds past their expiry (Accounting.sweep_reservations!), so every reservation ends
  #      settled, released or expired;
  #   2. expire grants past their expiry (inert while the ledger policy disables expiry) and sweep any
  #      units left available on a closed grant;
  #   3. reconcile every wallet (Reconciliation.check_all).
  # Idempotent: a second run right after the first changes nothing. Prints and returns counts and public
  # ids only. Does nothing while the feature flag is off (the Production state on 2026-12-10).
  module Maintenance
    module_function

    def call(now: Time.current)
      return {status: "disabled"} unless Feature.enabled?
      holds = Accounting.sweep_reservations!(now: now)
      grants = Accounting.sweep_grants!(now: now)
      swept = Accounting.sweep_closed_grants!
      reconciliation = Reconciliation.check_all(limit: nil, now: now)
      ok = holds[:failed].zero? && holds[:remaining].zero? && grants[:failed].zero? && reconciliation[:ok]
      {status: ok ? "ok" : "partial", holds: holds, grants: grants, closed_grants_swept: swept,
       reconciliation: reconciliation.slice(:wallets, :ok, :failure_count).merge(failures: reconciliation[:failures].first(20))}
    end
  end
end
