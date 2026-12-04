# Billie Credits System (docs/architecture/billie-credits-api.md, phases 30-36 and 38-40). Purely additive:
# six new tables, nothing existing changes. There is no balance column on users or wallets. A wallet's
# balance is the sum of its grants' per-grant projection columns, which the writer
# (BillieCredits::Accounting) maintains in the same transaction as the immutable ledger lines, and
# BillieCredits::Reconciliation replays the lines to check that projection.
#
# - billie_credit_wallets: one per user, the row every writer locks first (after the membership grant).
# - billie_credit_grants: one issued batch of units from one source, with its own projection
#   (available/reserved/consumed/revoked/expired always sum to units). expires_at stays inert unless the
#   ledger policy enables expiry (owner decision D02).
# - billie_credit_operations: the idempotency record of each write: (wallet, key) is unique, the request
#   digest detects a different request reusing a key, and the stored result is what a replay returns.
# - billie_credit_entries: immutable ledger lines (integer units), each tied to one operation and one
#   grant, optionally to a reservation and to the line it reverses.
# - billie_credit_reservations: estimate -> reserve -> settle / release / expire.
# - billie_credit_reward_claims: pending -> validated -> issued, or rejected / reversed, with policy version,
#   provenance to the contribution, the membership grant seen at each decision, and the reviewer.
# - billie_credit_audit_events: membership changes and every eligibility / review / policy decision.
# - billie_credit_policy_versions: developer-edited reward, ledger and pricing policies. Each save is a new
#   immutable version; the newest per kind is in force, and with none saved the PROVISIONAL seed files in
#   config/billie_credits/ apply. No grants or policies are seeded here.
class CreateBillieCreditsTables < ActiveRecord::Migration[8.1]
  SOURCES = "('subscription','purchased','contribution','referral','promotional','compensation')"

  def change
    create_table :billie_credit_wallets do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :user_id, null: false
      t.string :status, limit: 16, null: false, default: "active"
      t.timestamps
    end
    add_foreign_key :billie_credit_wallets, :users, on_delete: :cascade
    add_index :billie_credit_wallets, :user_id, unique: true
    add_index :billie_credit_wallets, :public_id, unique: true
    add_check_constraint :billie_credit_wallets, "status IN ('active','frozen')", name: "billie_credit_wallets_status"

    create_table :billie_credit_grants do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :wallet_id, null: false
      t.string :source, limit: 16, null: false
      t.bigint :units, null: false
      t.bigint :available_units, null: false
      t.bigint :reserved_units, null: false, default: 0
      t.bigint :consumed_units, null: false, default: 0
      t.bigint :revoked_units, null: false, default: 0
      t.bigint :expired_units, null: false, default: 0
      t.string :status, limit: 16, null: false, default: "active"
      t.datetime :expires_at
      t.jsonb :restrictions, null: false, default: {}
      t.string :provenance_type, limit: 40
      t.string :provenance_ref, limit: 120
      t.string :allocation_period_key, limit: 40
      t.string :policy_version, limit: 40
      t.bigint :reward_claim_id
      t.bigint :created_by_id
      t.timestamps
    end
    add_foreign_key :billie_credit_grants, :billie_credit_wallets, column: :wallet_id, on_delete: :cascade
    add_index :billie_credit_grants, :public_id, unique: true
    add_index :billie_credit_grants, [:wallet_id, :status]
    add_index :billie_credit_grants, [:id, :wallet_id], unique: true, name: "index_billie_credit_grants_on_id_and_wallet"
    add_index :billie_credit_grants, :reward_claim_id, unique: true, where: "reward_claim_id IS NOT NULL"
    add_index :billie_credit_grants, [:wallet_id, :source, :allocation_period_key], unique: true,
      where: "allocation_period_key IS NOT NULL", name: "index_billie_credit_grants_one_allocation_per_period"
    add_check_constraint :billie_credit_grants, "source IN #{SOURCES}", name: "billie_credit_grants_source"
    add_check_constraint :billie_credit_grants, "status IN ('active','revoked','expired','exhausted')", name: "billie_credit_grants_status"
    add_check_constraint :billie_credit_grants,
      "units > 0 AND available_units >= 0 AND reserved_units >= 0 AND consumed_units >= 0 AND revoked_units >= 0 AND expired_units >= 0 " \
      "AND available_units + reserved_units + consumed_units + revoked_units + expired_units = units",
      name: "billie_credit_grants_projection_balanced"
    add_check_constraint :billie_credit_grants, "source <> 'contribution' OR reward_claim_id IS NOT NULL",
      name: "billie_credit_grants_contribution_has_claim"

    create_table :billie_credit_operations do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :wallet_id, null: false
      t.string :kind, limit: 24, null: false
      t.string :idempotency_key, limit: 160, null: false
      t.string :request_digest, limit: 64, null: false
      t.jsonb :result, null: false, default: {}
      t.bigint :actor_id
      t.datetime :created_at, null: false
    end
    add_foreign_key :billie_credit_operations, :billie_credit_wallets, column: :wallet_id, on_delete: :cascade
    add_index :billie_credit_operations, [:wallet_id, :idempotency_key], unique: true
    add_index :billie_credit_operations, :public_id, unique: true

    create_table :billie_credit_reservations do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :wallet_id, null: false
      t.string :status, limit: 16, null: false, default: "held"
      t.bigint :units, null: false
      t.bigint :settled_units, null: false, default: 0
      t.string :feature_key, limit: 80, null: false
      t.string :pricing_version, limit: 40
      t.string :task_ref, limit: 120
      t.datetime :expires_at, null: false
      t.datetime :closed_at
      t.string :close_reason, limit: 40
      t.timestamps
    end
    add_foreign_key :billie_credit_reservations, :billie_credit_wallets, column: :wallet_id, on_delete: :cascade
    add_index :billie_credit_reservations, :public_id, unique: true
    add_index :billie_credit_reservations, [:wallet_id, :status]
    add_index :billie_credit_reservations, [:status, :expires_at]
    add_check_constraint :billie_credit_reservations, "status IN ('held','settled','released','expired')", name: "billie_credit_reservations_status"
    add_check_constraint :billie_credit_reservations, "units > 0 AND settled_units >= 0 AND settled_units <= units",
      name: "billie_credit_reservations_units"

    create_table :billie_credit_entries do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :wallet_id, null: false
      t.bigint :operation_id, null: false
      t.integer :line, null: false
      t.bigint :grant_id, null: false
      t.bigint :reservation_id
      t.bigint :reverses_entry_id
      t.string :kind, limit: 16, null: false
      t.bigint :units, null: false
      t.string :memo, limit: 200
      t.datetime :created_at, null: false
    end
    add_foreign_key :billie_credit_entries, :billie_credit_wallets, column: :wallet_id, on_delete: :cascade
    add_foreign_key :billie_credit_entries, :billie_credit_operations, column: :operation_id, on_delete: :cascade
    add_foreign_key :billie_credit_entries, :billie_credit_grants, column: [:grant_id, :wallet_id], primary_key: [:id, :wallet_id],
      on_delete: :cascade, name: "fk_billie_credit_entries_grant_in_wallet"
    add_foreign_key :billie_credit_entries, :billie_credit_reservations, column: :reservation_id, on_delete: :cascade
    add_foreign_key :billie_credit_entries, :billie_credit_entries, column: :reverses_entry_id
    add_index :billie_credit_entries, :public_id, unique: true
    add_index :billie_credit_entries, [:operation_id, :line], unique: true
    add_index :billie_credit_entries, [:wallet_id, :id]
    add_index :billie_credit_entries, :grant_id
    add_index :billie_credit_entries, :reservation_id
    add_index :billie_credit_entries, :reverses_entry_id, unique: true, where: "reverses_entry_id IS NOT NULL"
    add_check_constraint :billie_credit_entries, "units > 0", name: "billie_credit_entries_units_positive"
    add_check_constraint :billie_credit_entries, "kind IN ('issue','reserve','release','settle','reverse_charge','revoke','expire')",
      name: "billie_credit_entries_kind"

    create_table :billie_credit_reward_claims do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :user_id, null: false
      t.string :status, limit: 16, null: false, default: "pending"
      t.string :contribution_type, limit: 40, null: false
      t.string :contribution_ref, limit: 120, null: false
      t.string :duplicate_key, limit: 64
      t.string :policy_version, limit: 40, null: false
      t.jsonb :activities, null: false, default: []
      t.jsonb :validated_activities
      t.bigint :quoted_units, null: false
      t.bigint :approved_units
      t.jsonb :suspicion_flags, null: false, default: []
      t.bigint :submitted_honor_id, null: false
      t.bigint :validated_honor_id
      t.bigint :issued_honor_id
      t.string :review_mode, limit: 16
      t.integer :quality_adjustment_percent
      t.bigint :reviewer_id
      t.datetime :validated_at
      t.datetime :issued_at
      t.bigint :grant_id
      t.datetime :rejected_at
      t.string :rejection_reason, limit: 500
      t.datetime :reversed_at
      t.bigint :reversed_by_id
      t.string :reversal_reason, limit: 500
      t.bigint :reversed_units
      t.timestamps
    end
    add_foreign_key :billie_credit_reward_claims, :users, on_delete: :cascade
    add_index :billie_credit_reward_claims, :public_id, unique: true
    add_index :billie_credit_reward_claims, [:user_id, :contribution_type, :contribution_ref], unique: true,
      name: "index_billie_credit_reward_claims_one_per_contribution"
    add_index :billie_credit_reward_claims, [:user_id, :duplicate_key], unique: true, where: "duplicate_key IS NOT NULL AND status <> 'rejected'",
      name: "index_billie_credit_reward_claims_content_duplicate"
    add_index :billie_credit_reward_claims, [:user_id, :created_at]
    add_index :billie_credit_reward_claims, [:status, :created_at]
    add_index :billie_credit_reward_claims, :grant_id, unique: true, where: "grant_id IS NOT NULL"
    add_check_constraint :billie_credit_reward_claims, "status IN ('pending','validated','issued','rejected','reversed')",
      name: "billie_credit_reward_claims_status"
    add_check_constraint :billie_credit_reward_claims, "quoted_units >= 0 AND (approved_units IS NULL OR approved_units >= 0)",
      name: "billie_credit_reward_claims_units"
    add_check_constraint :billie_credit_reward_claims, "status NOT IN ('validated','issued') OR ((reviewer_id IS NOT NULL OR review_mode = 'automated') AND validated_honor_id IS NOT NULL AND approved_units IS NOT NULL)",
      name: "billie_credit_reward_claims_review_recorded"
    add_check_constraint :billie_credit_reward_claims, "status <> 'issued' OR (grant_id IS NOT NULL AND issued_honor_id IS NOT NULL)",
      name: "billie_credit_reward_claims_issue_recorded"

    create_table :billie_credit_audit_events do |t|
      t.uuid :public_id, null: false, default: -> { "gen_random_uuid()" }
      t.bigint :user_id
      t.bigint :actor_id
      t.string :action, limit: 48, null: false
      t.string :decision, limit: 16, null: false
      t.string :reason, limit: 80
      t.bigint :honor_id
      t.string :subject_type, limit: 40
      t.bigint :subject_id
      t.string :policy_version, limit: 40
      t.jsonb :details, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_foreign_key :billie_credit_audit_events, :users, on_delete: :cascade
    add_index :billie_credit_audit_events, :public_id, unique: true
    add_index :billie_credit_audit_events, [:user_id, :created_at]
    add_index :billie_credit_audit_events, [:action, :created_at]
    add_index :billie_credit_audit_events, [:subject_type, :subject_id]
    add_check_constraint :billie_credit_audit_events, "decision IN ('allowed','denied','recorded')", name: "billie_credit_audit_events_decision"
  
    create_table :billie_credit_policy_versions do |t|
      t.string :kind, limit: 16, null: false
      t.integer :version, null: false
      t.jsonb :settings, null: false
      t.string :note, limit: 500
      t.bigint :created_by_id
      t.datetime :created_at, null: false
    end
    add_index :billie_credit_policy_versions, [:kind, :version], unique: true
    add_check_constraint :billie_credit_policy_versions, "kind IN ('rewards','ledger','pricing') AND version > 1",
      name: "billie_credit_policy_versions_kind_version"
  end
end
