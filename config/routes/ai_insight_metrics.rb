# AI Insight 2.0 Phase 2, Workstream 1 (docs/architecture/ai-insight-2-phase2-contract.md): Support
# Admin > AI Insight Metrics. A separate file from config/routes/ai_insight.rb (and
# config/routes/billie_command.rb, which already owns "supportadmin/command-intelligence") so this
# fork and the Phase 2 execution-wiring fork don't both need to claim the same route file. Loaded by
# config/initializers/ai_insight_metrics_routes.rb.
Rails.application.routes.draw do
  scope "supportadmin", module: :admin, as: :admin do
    get "insight-metrics", to: "insight_metrics#index", as: :insight_metrics
  end
end
