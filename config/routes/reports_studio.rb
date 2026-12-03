# Reports 2.0 (docs/architecture/reports-2.md) JSON endpoints for the Reports Studio bundle
# (clients/universal/web/reports.tsx) and the desktop apps. The page itself stays the existing
# `resource :ledger_report, path: "reports"` route in config/routes.rb (GET /app/reports), which now
# mounts the studio. Loaded by config/initializers/reports_studio_routes.rb after config/routes.rb.
# Every route below exists only while Finance::Reports::Studio.enabled? (404 otherwise).
Rails.application.routes.draw do
  constraints(->(_request) { Finance::Reports::Studio.enabled? }) do
    namespace :finance, path: "app" do
      scope "reports", controller: :reports_studio, defaults: {format: :json}, as: :reports_studio do
        get "facts", action: :facts, as: :facts
        get "preferences", action: :preferences, as: :preferences
        put "preferences", action: :update_preferences
        get "saved", action: :saved_index, as: :saved
        post "saved", action: :saved_create
        patch "saved/:uuid", action: :saved_update, as: :saved_item
        delete "saved/:uuid", action: :saved_destroy
        get "snapshots", action: :snapshots_index, as: :snapshots
        post "snapshots", action: :snapshots_create
        get "snapshots/:uuid", action: :snapshots_show, as: :snapshot
        delete "snapshots/:uuid", action: :snapshots_destroy
        get "exports", action: :exports_index, as: :exports
        post "exports", action: :exports_create
      end
      # Library-first natural language (Level 0/1 run client-side; this is Level 2/3 server-side BAIE),
      # optional commentary on a finished result, and learning signals.
      scope "reports", controller: :reports_ai, defaults: {format: :json}, as: :reports_ai do
        post "resolve", action: :resolve, as: :resolve
        post "commentary", action: :commentary, as: :commentary
        post "signals", action: :signals, as: :signals
      end
    end

    # Desktop apps (bearer token): sync of saved definitions/personal templates and the same AI endpoints.
    scope "api/client/v1", module: "client_api/v1", as: "client_api_v1", defaults: {format: :json} do
      scope "reports", controller: :reports, as: :reports do
        get "sync", action: :sync_index, as: :sync
        post "sync", action: :sync_push
        post "resolve", action: :resolve, as: :resolve
        post "commentary", action: :commentary, as: :commentary
        post "signals", action: :signals, as: :signals
      end
    end
  end
end
