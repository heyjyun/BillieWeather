# Unified AI Runtime (docs/architecture/ai-runtime.md). Additive only: new tables, no change to
# existing ones.
class CreateAiRuntime < ActiveRecord::Migration[8.1]
  def change
    # One AI account or endpoint a person connected. Credentials are per user and encrypted at rest
    # (Active Record encryption, config/initializers/ai_credentials.rb); never shared between users.
    create_table :ai_connections do |t|
      t.references :user, null: false, foreign_key: true, type: :integer
      t.string :provider, null: false
      t.string :label
      t.string :base_url
      t.string :model
      t.text :secret
      t.string :status, null: false, default: "unverified"
      t.jsonb :capabilities, null: false, default: {}
      t.datetime :data_sharing_consented_at
      t.datetime :last_verified_at
      t.string :last_error
      t.datetime :revoked_at
      t.timestamps
    end
    add_index :ai_connections, [:user_id, :provider]

    # How a person wants AI requests routed. No row = defaults (BillieWeather AI on its Free plan,
    # manual selection, no fallback).
    create_table :ai_preferences do |t|
      t.references :user, null: false, foreign_key: true, type: :integer, index: {unique: true}
      t.bigint :default_connection_id
      t.string :default_model
      t.jsonb :task_overrides, null: false, default: {}
      t.jsonb :fallbacks, null: false, default: []
      t.boolean :managed_ai_enabled, null: false, default: true
      t.boolean :local_only, null: false, default: false
      t.boolean :allow_cloud, null: false, default: true
      t.boolean :automatic_selection, null: false, default: false
      t.bigint :monthly_token_limit
      t.bigint :monthly_spend_limit_micros
      t.timestamps
    end

    # BillieWeather AI plans. Prices and allowances are set by administrators, never hard-coded.
    create_table :ai_plans do |t|
      t.string :key, null: false, index: {unique: true}
      t.string :name, null: false
      t.integer :position, null: false, default: 0
      t.boolean :active, null: false, default: true
      t.integer :price_cents
      t.string :currency, null: false, default: "USD"
      t.string :interval, null: false, default: "month"
      t.bigint :monthly_token_allowance
      t.integer :monthly_request_allowance
      t.bigint :monthly_cost_cap_micros
      t.integer :requests_per_minute
      t.jsonb :allowed_models, null: false, default: []
      t.jsonb :routing, null: false, default: {}
      t.timestamps
    end

    create_table :ai_subscriptions do |t|
      t.references :user, null: false, foreign_key: true, type: :integer, index: {unique: true}
      t.string :plan_key, null: false
      t.string :status, null: false, default: "active"
      t.string :billing_provider, null: false, default: "none"
      t.string :external_reference
      t.datetime :current_period_start
      t.datetime :current_period_end
      t.boolean :cancel_at_period_end, null: false, default: false
      t.datetime :canceled_at
      t.timestamps
    end

    # Models BillieWeather AI may use and what they cost BillieWeather, in micro-dollars per
    # million tokens. Also used to estimate the cost of a person's own API usage.
    create_table :ai_model_prices do |t|
      t.string :provider, null: false
      t.string :model, null: false
      t.bigint :input_micros_per_mtok, null: false, default: 0
      t.bigint :output_micros_per_mtok, null: false, default: 0
      t.boolean :managed, null: false, default: false
      t.boolean :active, null: false, default: true
      t.timestamps
    end
    add_index :ai_model_prices, [:provider, :model], unique: true

    # Append-only execution audit log and usage meter: one row per AI request, allowed or refused.
    create_table :ai_usage_events do |t|
      t.references :user, null: false, foreign_key: true, type: :integer, index: false
      t.bigint :connection_id
      t.string :route, null: false
      t.string :provider, null: false
      t.string :model
      t.string :task, null: false
      t.string :status, null: false
      t.string :error_code
      t.integer :input_tokens, null: false, default: 0
      t.integer :output_tokens, null: false, default: 0
      t.bigint :cost_micros, null: false, default: 0
      t.boolean :billable_to_billieweather, null: false, default: false
      t.integer :duration_ms
      t.jsonb :tool_calls, null: false, default: []
      t.datetime :created_at, null: false
    end
    add_index :ai_usage_events, [:user_id, :created_at]
  end
end
