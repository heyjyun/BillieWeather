# Fixed Assets redesign, Phase 1 (docs/architecture/fixed-assets.md, docs/progress/FIXED_ASSETS_REDESIGN.md).
# Additive only: new nullable or defaulted columns and one new table. Every existing row keeps exactly what it
# shows today: asset use and financing default to "unspecified" (never zero debt), details/accounting/display
# overrides default to {}, valuation refresh defaults to manual, and every existing valuation is "confirmed".
class FixedAssetsRedesignPhase1 < ActiveRecord::Migration[8.1]
  def change
    change_table_columns = [
      [:asset_type, :string, {limit: 40}],
      [:asset_use, :string, {limit: 20, null: false, default: "unspecified"}],
      [:financing_status, :string, {limit: 20, null: false, default: "unspecified"}],
      [:details, :jsonb, {null: false, default: {}}],
      [:accounting, :jsonb, {null: false, default: {}}],
      [:valuation_refresh, :string, {limit: 20, null: false, default: "manual"}],
      [:valuation_auto_apply, :boolean, {null: false, default: false}],
      [:valuation_next_review_on, :date, {}],
      [:display_overrides, :jsonb, {null: false, default: {}}]
    ]
    change_table_columns.each { |name, type, options| add_column :finance_fixed_assets, name, type, **options }
    add_check_constraint :finance_fixed_assets, "asset_use IN ('unspecified','personal','investment','business','mixed')", name: "finance_fixed_assets_asset_use"
    add_check_constraint :finance_fixed_assets, "financing_status IN ('unspecified','fully_owned','financed')", name: "finance_fixed_assets_financing_status"
    add_check_constraint :finance_fixed_assets, "valuation_refresh IN ('manual','weekly','monthly','quarterly')", name: "finance_fixed_assets_valuation_refresh"
    add_check_constraint :finance_fixed_assets, "jsonb_typeof(details) = 'object' AND jsonb_typeof(accounting) = 'object' AND jsonb_typeof(display_overrides) = 'object'", name: "finance_fixed_assets_json_objects"
    add_index :finance_fixed_assets, [:valuation_next_review_on], where: "valuation_refresh <> 'manual' AND disposed_on IS NULL", name: "index_finance_fixed_assets_on_valuation_review"

    add_column :finance_fixed_asset_valuations, :currency, :string, limit: 3
    add_column :finance_fixed_asset_valuations, :method, :string, limit: 30
    add_column :finance_fixed_asset_valuations, :range_low, :decimal, precision: 15, scale: 2
    add_column :finance_fixed_asset_valuations, :range_high, :decimal, precision: 15, scale: 2
    add_column :finance_fixed_asset_valuations, :confidence, :string, limit: 10
    add_column :finance_fixed_asset_valuations, :comparable_count, :integer
    add_column :finance_fixed_asset_valuations, :evidence, :jsonb, null: false, default: []
    add_column :finance_fixed_asset_valuations, :condition_assumption, :string, limit: 200
    add_column :finance_fixed_asset_valuations, :status, :string, limit: 12, null: false, default: "confirmed"
    add_column :finance_fixed_asset_valuations, :corrects_id, :bigint
    add_column :finance_fixed_asset_valuations, :confirmed_at, :datetime
    add_check_constraint :finance_fixed_asset_valuations, "status IN ('confirmed','suggested','dismissed','corrected')", name: "finance_fixed_asset_valuations_status"
    add_check_constraint :finance_fixed_asset_valuations, "confidence IS NULL OR confidence IN ('low','medium','high')", name: "finance_fixed_asset_valuations_confidence"
    add_check_constraint :finance_fixed_asset_valuations, "jsonb_typeof(evidence) = 'array'", name: "finance_fixed_asset_valuations_evidence"
    add_check_constraint :finance_fixed_asset_valuations, "range_low IS NULL OR range_high IS NULL OR range_low <= range_high", name: "finance_fixed_asset_valuations_range"
    add_check_constraint :finance_fixed_asset_valuations, "currency IS NULL OR currency ~ '^[A-Z]{3}$'", name: "finance_fixed_asset_valuations_currency"

    # Display Options: one row per person (global defaults). Per-asset overrides live on the asset.
    create_table :finance_fixed_asset_preferences do |t|
      t.bigint :user_id, null: false
      t.jsonb :columns, null: false, default: []
      t.boolean :strong_loss_color, null: false, default: false
      t.integer :revision, null: false, default: 0
      t.timestamps
    end
    add_index :finance_fixed_asset_preferences, :user_id, unique: true
    add_foreign_key :finance_fixed_asset_preferences, :users, on_delete: :cascade
    add_check_constraint :finance_fixed_asset_preferences, "jsonb_typeof(columns) = 'array'", name: "finance_fixed_asset_preferences_columns"
  end
end
