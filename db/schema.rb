# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2026_12_10_110000) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "pg_catalog.plpgsql"
  enable_extension "pgcrypto"

  create_table "account_onboarding_invitation_lists", force: :cascade do |t|
    t.bigint "team_id", null: false
    t.jsonb "invitations"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["team_id"], name: "index_account_onboarding_invitation_lists_on_team_id"
  end

  create_table "action_mailbox_inbound_emails", force: :cascade do |t|
    t.integer "status", default: 0, null: false
    t.string "message_id", null: false
    t.string "message_checksum", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["message_id", "message_checksum"], name: "index_action_mailbox_inbound_emails_uniqueness", unique: true
  end

  create_table "action_text_rich_texts", force: :cascade do |t|
    t.string "name", null: false
    t.text "body"
    t.string "record_type", null: false
    t.bigint "record_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["record_type", "record_id", "name"], name: "index_action_text_rich_texts_uniqueness", unique: true
  end

  create_table "active_storage_attachments", force: :cascade do |t|
    t.string "name", null: false
    t.string "record_type", null: false
    t.bigint "record_id", null: false
    t.bigint "blob_id", null: false
    t.datetime "created_at", precision: nil, null: false
    t.index ["blob_id"], name: "index_active_storage_attachments_on_blob_id"
    t.index ["record_type", "record_id", "name", "blob_id"], name: "index_active_storage_attachments_uniqueness", unique: true
  end

  create_table "active_storage_blobs", force: :cascade do |t|
    t.string "key", null: false
    t.string "filename", null: false
    t.string "content_type"
    t.text "metadata"
    t.bigint "byte_size", null: false
    t.string "checksum"
    t.datetime "created_at", precision: nil, null: false
    t.string "service_name", null: false
    t.index ["key"], name: "index_active_storage_blobs_on_key", unique: true
  end

  create_table "active_storage_variant_records", force: :cascade do |t|
    t.bigint "blob_id", null: false
    t.string "variation_digest", null: false
    t.index ["blob_id", "variation_digest"], name: "index_active_storage_variant_records_uniqueness", unique: true
  end

  create_table "addresses", force: :cascade do |t|
    t.string "addressable_type", null: false
    t.bigint "addressable_id", null: false
    t.string "address_one"
    t.string "address_two"
    t.string "city"
    t.integer "region_id"
    t.string "region_name"
    t.integer "country_id"
    t.string "postal_code"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["addressable_type", "addressable_id"], name: "index_addresses_on_addressable"
  end

  create_table "ai_connections", force: :cascade do |t|
    t.integer "user_id", null: false
    t.string "provider", null: false
    t.string "label"
    t.string "base_url"
    t.string "model"
    t.text "secret"
    t.string "status", default: "unverified", null: false
    t.jsonb "capabilities", default: {}, null: false
    t.datetime "data_sharing_consented_at"
    t.datetime "last_verified_at"
    t.string "last_error"
    t.datetime "revoked_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "provider"], name: "index_ai_connections_on_user_id_and_provider"
    t.index ["user_id"], name: "index_ai_connections_on_user_id"
  end

  create_table "ai_model_prices", force: :cascade do |t|
    t.string "provider", null: false
    t.string "model", null: false
    t.bigint "input_micros_per_mtok", default: 0, null: false
    t.bigint "output_micros_per_mtok", default: 0, null: false
    t.boolean "managed", default: false, null: false
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "billing_unit", limit: 16
    t.bigint "micros_per_unit"
    t.index ["provider", "model"], name: "index_ai_model_prices_on_provider_and_model", unique: true
  end

  create_table "ai_plans", force: :cascade do |t|
    t.string "key", null: false
    t.string "name", null: false
    t.integer "position", default: 0, null: false
    t.boolean "active", default: true, null: false
    t.integer "price_cents"
    t.string "currency", default: "USD", null: false
    t.string "interval", default: "month", null: false
    t.bigint "monthly_token_allowance"
    t.integer "monthly_request_allowance"
    t.bigint "monthly_cost_cap_micros"
    t.integer "requests_per_minute"
    t.jsonb "allowed_models", default: [], null: false
    t.jsonb "routing", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["key"], name: "index_ai_plans_on_key", unique: true
  end

  create_table "ai_preferences", force: :cascade do |t|
    t.integer "user_id", null: false
    t.bigint "default_connection_id"
    t.string "default_model"
    t.jsonb "task_overrides", default: {}, null: false
    t.jsonb "fallbacks", default: [], null: false
    t.boolean "managed_ai_enabled", default: true, null: false
    t.boolean "local_only", default: false, null: false
    t.boolean "allow_cloud", default: true, null: false
    t.boolean "automatic_selection", default: false, null: false
    t.bigint "monthly_token_limit"
    t.bigint "monthly_spend_limit_micros"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "agent_read_only", default: false, null: false
    t.string "review_cadence"
    t.jsonb "last_review"
    t.boolean "custom_connections_enabled"
    t.bigint "custom_connections_revision", default: 0, null: false
    t.datetime "custom_connections_changed_at"
    t.string "response_locale", limit: 10
    t.jsonb "baie_layers", default: {}, null: false
    t.index ["user_id"], name: "index_ai_preferences_on_user_id", unique: true
  end

  create_table "ai_subscriptions", force: :cascade do |t|
    t.integer "user_id", null: false
    t.string "plan_key", null: false
    t.string "status", default: "active", null: false
    t.string "billing_provider", default: "none", null: false
    t.string "external_reference"
    t.datetime "current_period_start"
    t.datetime "current_period_end"
    t.boolean "cancel_at_period_end", default: false, null: false
    t.datetime "canceled_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.bigint "billing_event_sequence"
    t.index ["user_id"], name: "index_ai_subscriptions_on_user_id", unique: true
  end

  create_table "ai_usage_events", force: :cascade do |t|
    t.integer "user_id", null: false
    t.bigint "connection_id"
    t.string "route", null: false
    t.string "provider", null: false
    t.string "model"
    t.string "task", null: false
    t.string "status", null: false
    t.string "error_code"
    t.integer "input_tokens", default: 0, null: false
    t.integer "output_tokens", default: 0, null: false
    t.bigint "cost_micros", default: 0, null: false
    t.boolean "billable_to_billieweather", default: false, null: false
    t.integer "duration_ms"
    t.jsonb "tool_calls", default: [], null: false
    t.datetime "created_at", null: false
    t.datetime "reserved_until"
    t.bigint "accounted_tokens"
    t.bigint "accounted_cost_micros"
    t.boolean "usage_reported"
    t.integer "provider_attempts"
    t.boolean "simulated", default: false, null: false
    t.string "intelligence_layer", limit: 2
    t.string "runtime_environment", limit: 16
    t.string "credential_reference", limit: 80
    t.string "requested_model", limit: 120
    t.bigint "estimated_tokens"
    t.bigint "estimated_cost_micros"
    t.bigint "actual_cost_micros"
    t.string "estimated_billing_unit", limit: 16
    t.bigint "estimated_billing_quantity"
    t.string "billing_unit", limit: 16
    t.bigint "billing_quantity"
    t.decimal "decision_confidence", precision: 7, scale: 6
    t.integer "s0_decisions"
    t.integer "learned_decisions"
    t.index ["user_id", "created_at"], name: "index_ai_usage_events_on_user_id_and_created_at"
  end

  create_table "billie_cache_entries", primary_key: "key", id: :text, force: :cascade do |t|
    t.bigint "counter"
    t.binary "value"
    t.datetime "expires_at"
    t.datetime "updated_at", null: false
    t.index ["expires_at"], name: "index_billie_cache_entries_on_expires_at", where: "(expires_at IS NOT NULL)"
  end

  create_table "billie_command_eval_runs", force: :cascade do |t|
    t.string "corpus_version", limit: 32, null: false
    t.string "split", limit: 16, null: false
    t.string "subject", limit: 80, null: false
    t.string "status", limit: 12, null: false
    t.integer "cases", default: 0, null: false
    t.jsonb "metrics", default: {}, null: false
    t.jsonb "by_family", default: {}, null: false
    t.jsonb "by_locale", default: {}, null: false
    t.jsonb "failures", default: [], null: false
    t.boolean "gate_passed"
    t.bigint "actor_id"
    t.datetime "started_at", null: false
    t.datetime "finished_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["created_at"], name: "index_billie_command_eval_runs_on_created_at"
  end

  create_table "billie_command_executions", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "command_request_id", null: false
    t.bigint "user_id", null: false
    t.string "status", limit: 32, null: false
    t.string "risk", limit: 8, null: false
    t.jsonb "plan", default: {}, null: false
    t.string "plan_digest", limit: 64, null: false
    t.jsonb "preview", default: {}, null: false
    t.jsonb "record_versions", default: {}, null: false
    t.string "confirmation_digest", limit: 64
    t.datetime "expires_at", null: false
    t.string "idempotency_key", limit: 100, null: false
    t.jsonb "result"
    t.jsonb "undo_payload"
    t.string "undo_token_digest", limit: 64
    t.datetime "undo_expires_at"
    t.datetime "undone_at"
    t.datetime "committed_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["command_request_id"], name: "index_billie_command_executions_on_command_request_id"
    t.index ["undo_token_digest"], name: "index_billie_command_executions_on_undo_token_digest", unique: true, where: "(undo_token_digest IS NOT NULL)"
    t.index ["user_id", "created_at"], name: "index_billie_command_executions_on_user_id_and_created_at"
    t.index ["user_id", "idempotency_key"], name: "index_billie_command_executions_on_user_id_and_idempotency_key", unique: true
  end

  create_table "billie_command_preferences", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "kind", limit: 24, null: false
    t.string "key", limit: 80, null: false
    t.string "value", limit: 120, null: false
    t.string "status", limit: 12, null: false
    t.string "provenance", limit: 24, null: false
    t.integer "uses", default: 0, null: false
    t.datetime "last_used_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "kind", "key"], name: "index_billie_command_preferences_on_user_id_and_kind_and_key", unique: true
  end

  create_table "billie_command_requests", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "request_id", null: false
    t.string "schema_version", limit: 8, null: false
    t.string "client", limit: 16, null: false
    t.string "locale", limit: 16
    t.string "current_page", limit: 40
    t.string "input_digest", limit: 64
    t.integer "input_length", default: 0, null: false
    t.text "normalized_input"
    t.datetime "raw_expires_at"
    t.string "status", limit: 24, null: false
    t.string "command_type", limit: 16
    t.string "intent", limit: 48
    t.jsonb "intents", default: [], null: false
    t.string "route", limit: 24
    t.string "rule_id", limit: 80
    t.string "rule_version", limit: 16
    t.string "provider", limit: 40
    t.string "model", limit: 120
    t.string "prompt_version", limit: 16
    t.integer "input_tokens"
    t.integer "output_tokens"
    t.bigint "cost_micros"
    t.string "cost_kind", limit: 12
    t.jsonb "usage_event_ids", default: [], null: false
    t.boolean "repair_attempted", default: false, null: false
    t.integer "parse_ms"
    t.integer "execution_ms"
    t.integer "total_ms"
    t.string "validation_outcome", limit: 24
    t.string "confirmation_outcome", limit: 24
    t.string "execution_outcome", limit: 24
    t.string "error_code", limit: 48
    t.boolean "corrected", default: false, null: false
    t.boolean "undone", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "origin", limit: 16
    t.jsonb "interpretation"
    t.datetime "interpretation_expires_at"
    t.index ["created_at"], name: "index_billie_command_requests_on_created_at"
    t.index ["raw_expires_at"], name: "index_billie_command_requests_on_raw_expires_at", where: "(raw_expires_at IS NOT NULL)"
    t.index ["user_id", "created_at"], name: "index_billie_command_requests_on_user_id_and_created_at"
    t.index ["user_id", "request_id"], name: "index_billie_command_requests_on_user_id_and_request_id", unique: true
  end

  create_table "billie_command_retention_runs", force: :cascade do |t|
    t.string "status", limit: 12, null: false
    t.jsonb "counts", default: {}, null: false
    t.integer "failures", default: 0, null: false
    t.string "error", limit: 300
    t.datetime "started_at", null: false
    t.datetime "finished_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["started_at"], name: "index_billie_command_retention_runs_on_started_at"
  end

  create_table "billie_command_rule_events", force: :cascade do |t|
    t.bigint "rule_id", null: false
    t.string "action", limit: 24, null: false
    t.string "from_status", limit: 16
    t.string "to_status", limit: 16
    t.string "reason", limit: 200
    t.bigint "actor_id"
    t.jsonb "data", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["rule_id", "created_at"], name: "index_billie_command_rule_events_on_rule_id_and_created_at"
    t.index ["rule_id"], name: "index_billie_command_rule_events_on_rule_id"
  end

  create_table "billie_command_rules", force: :cascade do |t|
    t.string "rule_key", limit: 80, null: false
    t.integer "version", null: false
    t.string "intent", limit: 48, null: false
    t.string "locales", default: [], null: false, array: true
    t.string "status", limit: 16, null: false
    t.string "risk_class", limit: 8, default: "read", null: false
    t.jsonb "definition", default: {}, null: false
    t.jsonb "provenance", default: {}, null: false
    t.jsonb "evaluation", default: {}, null: false
    t.jsonb "coverage", default: {}, null: false
    t.jsonb "conflicts", default: [], null: false
    t.string "definition_digest", limit: 64, null: false
    t.datetime "promoted_at"
    t.datetime "disabled_at"
    t.string "status_reason", limit: 200
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["definition_digest"], name: "index_billie_command_rules_on_definition_digest"
    t.index ["intent", "status"], name: "index_billie_command_rules_on_intent_and_status"
    t.index ["rule_key", "version"], name: "index_billie_command_rules_on_rule_key_and_version", unique: true
    t.index ["status"], name: "index_billie_command_rules_on_status"
  end

  create_table "billie_command_samples", force: :cascade do |t|
    t.bigint "user_id"
    t.string "scope", limit: 12, null: false
    t.string "source", limit: 24, null: false
    t.string "locale", limit: 16
    t.string "intent", limit: 48, null: false
    t.text "template", null: false
    t.string "template_digest", limit: 64, null: false
    t.jsonb "slots", default: [], null: false
    t.jsonb "label", default: {}, null: false
    t.boolean "negative", default: false, null: false
    t.datetime "expires_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["expires_at"], name: "index_billie_command_samples_on_expires_at", where: "(expires_at IS NOT NULL)"
    t.index ["scope", "intent", "locale"], name: "index_billie_command_samples_on_scope_and_intent_and_locale"
    t.index ["template_digest"], name: "index_billie_command_samples_on_template_digest"
    t.index ["user_id"], name: "index_billie_command_samples_on_user_id"
  end

  create_table "billie_command_shadow_results", force: :cascade do |t|
    t.bigint "rule_id", null: false
    t.uuid "command_request_id"
    t.string "authoritative_route", limit: 24, null: false
    t.string "outcome", limit: 16, null: false
    t.jsonb "differences", default: [], null: false
    t.datetime "created_at", null: false
    t.index ["rule_id", "created_at"], name: "index_billie_command_shadow_results_on_rule_id_and_created_at"
    t.index ["rule_id"], name: "index_billie_command_shadow_results_on_rule_id"
  end

  create_table "billie_command_turns", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "conversation_id", null: false
    t.uuid "command_request_id"
    t.integer "position", null: false
    t.string "kind", limit: 16, null: false
    t.jsonb "facts", default: {}, null: false
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["expires_at"], name: "index_billie_command_turns_on_expires_at"
    t.index ["user_id", "conversation_id", "position"], name: "index_billie_command_turns_on_conversation", unique: true
    t.check_constraint "\"position\" >= 1", name: "billie_command_turns_position"
    t.check_constraint "kind::text = ANY (ARRAY['ANSWER'::character varying::text, 'ACTION'::character varying::text, 'HYBRID'::character varying::text, 'CLARIFICATION'::character varying::text, 'FOLLOW_UP'::character varying::text, 'OTHER'::character varying::text])", name: "billie_command_turns_kind"
  end

  create_table "billie_credit_audit_events", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "user_id"
    t.bigint "actor_id"
    t.string "action", limit: 48, null: false
    t.string "decision", limit: 16, null: false
    t.string "reason", limit: 80
    t.bigint "honor_id"
    t.string "subject_type", limit: 40
    t.bigint "subject_id"
    t.string "policy_version", limit: 40
    t.jsonb "details", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["action", "created_at"], name: "index_billie_credit_audit_events_on_action_and_created_at"
    t.index ["public_id"], name: "index_billie_credit_audit_events_on_public_id", unique: true
    t.index ["subject_type", "subject_id"], name: "idx_on_subject_type_subject_id_5a6ec9a417"
    t.index ["user_id", "created_at"], name: "index_billie_credit_audit_events_on_user_id_and_created_at"
    t.check_constraint "decision::text = ANY (ARRAY['allowed'::character varying::text, 'denied'::character varying::text, 'recorded'::character varying::text])", name: "billie_credit_audit_events_decision"
  end

  create_table "billie_credit_entries", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "wallet_id", null: false
    t.bigint "operation_id", null: false
    t.integer "line", null: false
    t.bigint "grant_id", null: false
    t.bigint "reservation_id"
    t.bigint "reverses_entry_id"
    t.string "kind", limit: 16, null: false
    t.bigint "units", null: false
    t.string "memo", limit: 200
    t.datetime "created_at", null: false
    t.index ["grant_id"], name: "index_billie_credit_entries_on_grant_id"
    t.index ["operation_id", "line"], name: "index_billie_credit_entries_on_operation_id_and_line", unique: true
    t.index ["public_id"], name: "index_billie_credit_entries_on_public_id", unique: true
    t.index ["reservation_id"], name: "index_billie_credit_entries_on_reservation_id"
    t.index ["reverses_entry_id"], name: "index_billie_credit_entries_on_reverses_entry_id", unique: true, where: "(reverses_entry_id IS NOT NULL)"
    t.index ["wallet_id", "id"], name: "index_billie_credit_entries_on_wallet_id_and_id"
    t.check_constraint "kind::text = ANY (ARRAY['issue'::character varying::text, 'reserve'::character varying::text, 'release'::character varying::text, 'settle'::character varying::text, 'reverse_charge'::character varying::text, 'revoke'::character varying::text, 'expire'::character varying::text])", name: "billie_credit_entries_kind"
    t.check_constraint "units > 0", name: "billie_credit_entries_units_positive"
  end

  create_table "billie_credit_grants", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "wallet_id", null: false
    t.string "source", limit: 16, null: false
    t.bigint "units", null: false
    t.bigint "available_units", null: false
    t.bigint "reserved_units", default: 0, null: false
    t.bigint "consumed_units", default: 0, null: false
    t.bigint "revoked_units", default: 0, null: false
    t.bigint "expired_units", default: 0, null: false
    t.string "status", limit: 16, default: "active", null: false
    t.datetime "expires_at"
    t.jsonb "restrictions", default: {}, null: false
    t.string "provenance_type", limit: 40
    t.string "provenance_ref", limit: 120
    t.string "allocation_period_key", limit: 40
    t.string "policy_version", limit: 40
    t.bigint "reward_claim_id"
    t.bigint "created_by_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["id", "wallet_id"], name: "index_billie_credit_grants_on_id_and_wallet", unique: true
    t.index ["public_id"], name: "index_billie_credit_grants_on_public_id", unique: true
    t.index ["reward_claim_id"], name: "index_billie_credit_grants_on_reward_claim_id", unique: true, where: "(reward_claim_id IS NOT NULL)"
    t.index ["wallet_id", "source", "allocation_period_key"], name: "index_billie_credit_grants_one_allocation_per_period", unique: true, where: "(allocation_period_key IS NOT NULL)"
    t.index ["wallet_id", "status"], name: "index_billie_credit_grants_on_wallet_id_and_status"
    t.check_constraint "source::text <> 'contribution'::text OR reward_claim_id IS NOT NULL", name: "billie_credit_grants_contribution_has_claim"
    t.check_constraint "source::text = ANY (ARRAY['subscription'::character varying::text, 'purchased'::character varying::text, 'contribution'::character varying::text, 'referral'::character varying::text, 'promotional'::character varying::text, 'compensation'::character varying::text])", name: "billie_credit_grants_source"
    t.check_constraint "status::text = ANY (ARRAY['active'::character varying::text, 'revoked'::character varying::text, 'expired'::character varying::text, 'exhausted'::character varying::text])", name: "billie_credit_grants_status"
    t.check_constraint "units > 0 AND available_units >= 0 AND reserved_units >= 0 AND consumed_units >= 0 AND revoked_units >= 0 AND expired_units >= 0 AND (available_units + reserved_units + consumed_units + revoked_units + expired_units) = units", name: "billie_credit_grants_projection_balanced"
  end

  create_table "billie_credit_operations", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "wallet_id", null: false
    t.string "kind", limit: 24, null: false
    t.string "idempotency_key", limit: 160, null: false
    t.string "request_digest", limit: 64, null: false
    t.jsonb "result", default: {}, null: false
    t.bigint "actor_id"
    t.datetime "created_at", null: false
    t.index ["public_id"], name: "index_billie_credit_operations_on_public_id", unique: true
    t.index ["wallet_id", "idempotency_key"], name: "idx_on_wallet_id_idempotency_key_7656e4b8e5", unique: true
  end

  create_table "billie_credit_policy_versions", force: :cascade do |t|
    t.string "kind", limit: 16, null: false
    t.integer "version", null: false
    t.jsonb "settings", null: false
    t.string "note", limit: 500
    t.bigint "created_by_id"
    t.datetime "created_at", null: false
    t.index ["kind", "version"], name: "index_billie_credit_policy_versions_on_kind_and_version", unique: true
    t.check_constraint "(kind::text = ANY (ARRAY['rewards'::character varying::text, 'ledger'::character varying::text, 'pricing'::character varying::text])) AND version > 1", name: "billie_credit_policy_versions_kind_version"
  end

  create_table "billie_credit_reservations", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "wallet_id", null: false
    t.string "status", limit: 16, default: "held", null: false
    t.bigint "units", null: false
    t.bigint "settled_units", default: 0, null: false
    t.string "feature_key", limit: 80, null: false
    t.string "pricing_version", limit: 40
    t.string "task_ref", limit: 120
    t.datetime "expires_at", null: false
    t.datetime "closed_at"
    t.string "close_reason", limit: 40
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["public_id"], name: "index_billie_credit_reservations_on_public_id", unique: true
    t.index ["status", "expires_at"], name: "index_billie_credit_reservations_on_status_and_expires_at"
    t.index ["wallet_id", "status"], name: "index_billie_credit_reservations_on_wallet_id_and_status"
    t.check_constraint "status::text = ANY (ARRAY['held'::character varying::text, 'settled'::character varying::text, 'released'::character varying::text, 'expired'::character varying::text])", name: "billie_credit_reservations_status"
    t.check_constraint "units > 0 AND settled_units >= 0 AND settled_units <= units", name: "billie_credit_reservations_units"
  end

  create_table "billie_credit_reward_claims", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "user_id", null: false
    t.string "status", limit: 16, default: "pending", null: false
    t.string "contribution_type", limit: 40, null: false
    t.string "contribution_ref", limit: 120, null: false
    t.string "duplicate_key", limit: 64
    t.string "policy_version", limit: 40, null: false
    t.jsonb "activities", default: [], null: false
    t.jsonb "validated_activities"
    t.bigint "quoted_units", null: false
    t.bigint "approved_units"
    t.jsonb "suspicion_flags", default: [], null: false
    t.bigint "submitted_honor_id", null: false
    t.bigint "validated_honor_id"
    t.bigint "issued_honor_id"
    t.string "review_mode", limit: 16
    t.integer "quality_adjustment_percent"
    t.bigint "reviewer_id"
    t.datetime "validated_at"
    t.datetime "issued_at"
    t.bigint "grant_id"
    t.datetime "rejected_at"
    t.string "rejection_reason", limit: 500
    t.datetime "reversed_at"
    t.bigint "reversed_by_id"
    t.string "reversal_reason", limit: 500
    t.bigint "reversed_units"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["grant_id"], name: "index_billie_credit_reward_claims_on_grant_id", unique: true, where: "(grant_id IS NOT NULL)"
    t.index ["public_id"], name: "index_billie_credit_reward_claims_on_public_id", unique: true
    t.index ["status", "created_at"], name: "index_billie_credit_reward_claims_on_status_and_created_at"
    t.index ["user_id", "contribution_type", "contribution_ref"], name: "index_billie_credit_reward_claims_one_per_contribution", unique: true
    t.index ["user_id", "created_at"], name: "index_billie_credit_reward_claims_on_user_id_and_created_at"
    t.index ["user_id", "duplicate_key"], name: "index_billie_credit_reward_claims_content_duplicate", unique: true, where: "((duplicate_key IS NOT NULL) AND ((status)::text <> 'rejected'::text))"
    t.check_constraint "(status::text <> ALL (ARRAY['validated'::character varying::text, 'issued'::character varying::text])) OR (reviewer_id IS NOT NULL OR review_mode::text = 'automated'::text) AND validated_honor_id IS NOT NULL AND approved_units IS NOT NULL", name: "billie_credit_reward_claims_review_recorded"
    t.check_constraint "quoted_units >= 0 AND (approved_units IS NULL OR approved_units >= 0)", name: "billie_credit_reward_claims_units"
    t.check_constraint "status::text <> 'issued'::text OR grant_id IS NOT NULL AND issued_honor_id IS NOT NULL", name: "billie_credit_reward_claims_issue_recorded"
    t.check_constraint "status::text = ANY (ARRAY['pending'::character varying::text, 'validated'::character varying::text, 'issued'::character varying::text, 'rejected'::character varying::text, 'reversed'::character varying::text])", name: "billie_credit_reward_claims_status"
  end

  create_table "billie_credit_wallets", force: :cascade do |t|
    t.uuid "public_id", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "user_id", null: false
    t.string "status", limit: 16, default: "active", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["public_id"], name: "index_billie_credit_wallets_on_public_id", unique: true
    t.index ["user_id"], name: "index_billie_credit_wallets_on_user_id", unique: true
    t.check_constraint "status::text = ANY (ARRAY['active'::character varying::text, 'frozen'::character varying::text])", name: "billie_credit_wallets_status"
  end

  create_table "community_honors", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "kind", null: false
    t.datetime "granted_at", null: false
    t.bigint "granted_by_id"
    t.datetime "confirmed_at"
    t.string "payment_method"
    t.text "note"
    t.datetime "revoked_at"
    t.bigint "revoked_by_id"
    t.text "revoke_reason"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["granted_by_id"], name: "index_community_honors_on_granted_by_id"
    t.index ["revoked_by_id"], name: "index_community_honors_on_revoked_by_id"
    t.index ["user_id", "kind"], name: "index_community_honors_one_active_per_kind", unique: true, where: "(revoked_at IS NULL)"
    t.index ["user_id"], name: "index_community_honors_on_user_id"
    t.check_constraint "kind::text <> 'founding_patron'::text OR confirmed_at IS NOT NULL AND payment_method IS NOT NULL", name: "community_honors_patron_confirmed"
    t.check_constraint "kind::text = ANY (ARRAY['founding_member'::character varying::text, 'founding_patron'::character varying::text])", name: "community_honors_kind_allowed"
    t.check_constraint "payment_method IS NULL OR (payment_method::text = ANY (ARRAY['alipay'::character varying::text, 'wechat_pay'::character varying::text, 'zelle'::character varying::text, 'venmo'::character varying::text, 'other'::character varying::text]))", name: "community_honors_payment_method_allowed"
  end

  create_table "community_payment_methods", force: :cascade do |t|
    t.string "key", null: false
    t.boolean "note_supported", default: true, null: false
    t.bigint "updated_by_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "enabled", default: false, null: false
    t.index ["key"], name: "index_community_payment_methods_on_key", unique: true
    t.index ["updated_by_id"], name: "index_community_payment_methods_on_updated_by_id"
    t.check_constraint "key::text = ANY (ARRAY['alipay'::character varying::text, 'wechat_pay'::character varying::text, 'zelle'::character varying::text, 'venmo'::character varying::text])", name: "community_payment_methods_key_allowed"
  end

  create_table "community_support_accesses", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.datetime "granted_at", null: false
    t.bigint "granted_by_id"
    t.datetime "revoked_at"
    t.bigint "revoked_by_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["granted_by_id"], name: "index_community_support_accesses_on_granted_by_id"
    t.index ["revoked_by_id"], name: "index_community_support_accesses_on_revoked_by_id"
    t.index ["user_id"], name: "index_community_support_accesses_on_user_id", unique: true
  end

  create_table "demo_studio_operators", force: :cascade do |t|
    t.integer "user_id", null: false
    t.uuid "finance_owner_uid", null: false
    t.string "verified_email", limit: 254, null: false
    t.datetime "verified_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["finance_owner_uid"], name: "index_demo_studio_operators_on_finance_owner_uid", unique: true
    t.index ["user_id"], name: "index_demo_studio_operators_on_user_id", unique: true
  end

  create_table "demo_studio_workspaces", force: :cascade do |t|
    t.integer "owner_user_id"
    t.uuid "owner_finance_uid", null: false
    t.integer "workspace_user_id"
    t.string "name", limit: 60, null: false
    t.string "profile_key", limit: 40, null: false
    t.bigint "seed", null: false
    t.integer "months", null: false
    t.string "base_currency", limit: 3, null: false
    t.jsonb "currencies", default: [], null: false
    t.date "as_of"
    t.string "status", limit: 20, default: "pending", null: false
    t.boolean "active", default: false, null: false
    t.jsonb "summary", default: {}, null: false
    t.jsonb "ground_truth", default: {}, null: false
    t.jsonb "evaluation", default: {}, null: false
    t.jsonb "consistency", default: {}, null: false
    t.text "error"
    t.datetime "generated_at"
    t.datetime "evaluated_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["owner_finance_uid"], name: "index_demo_studio_workspaces_on_owner_finance_uid"
    t.index ["owner_user_id"], name: "index_demo_studio_workspaces_on_owner_user_id"
    t.index ["workspace_user_id"], name: "index_demo_studio_workspaces_on_workspace_user_id", unique: true
    t.check_constraint "jsonb_typeof(currencies) = 'array'::text", name: "demo_studio_workspaces_currencies"
    t.check_constraint "months >= 1 AND months <= 24", name: "demo_studio_workspaces_months"
    t.check_constraint "status::text = ANY (ARRAY['pending'::character varying::text, 'generating'::character varying::text, 'ready'::character varying::text, 'failed'::character varying::text])", name: "demo_studio_workspaces_status"
  end

  create_table "feedback_learning_signals", force: :cascade do |t|
    t.bigint "report_id", null: false
    t.bigint "user_id", null: false
    t.string "schema_version", limit: 32, null: false
    t.string "kind", limit: 32, null: false
    t.string "scope", limit: 16, null: false
    t.jsonb "payload", default: {}, null: false
    t.datetime "consumed_at"
    t.string "consumer", limit: 40
    t.datetime "created_at", null: false
    t.index ["created_at", "id"], name: "index_feedback_learning_signals_pending", where: "(consumed_at IS NULL)"
    t.index ["report_id"], name: "index_feedback_learning_signals_on_report_id"
  end

  create_table "feedback_report_events", force: :cascade do |t|
    t.bigint "report_id", null: false
    t.string "from_status", limit: 16
    t.string "to_status", limit: 16, null: false
    t.string "actor", limit: 16, null: false
    t.bigint "actor_id"
    t.string "reason", limit: 200
    t.datetime "created_at", null: false
    t.index ["report_id", "created_at"], name: "index_feedback_report_events_on_report_id_and_created_at"
  end

  create_table "feedback_reports", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "surface", limit: 16, null: false
    t.string "subject_type", limit: 32, null: false
    t.string "subject_ref", limit: 64, null: false
    t.string "kind", limit: 16, default: "issue", null: false
    t.string "rating", limit: 16
    t.string "failure_type", limit: 32
    t.string "status", limit: 16, default: "submitted", null: false
    t.text "description"
    t.text "expected_behavior"
    t.jsonb "corrections", default: {}, null: false
    t.jsonb "answers", default: {}, null: false
    t.string "client", limit: 16
    t.string "fingerprint", limit: 64
    t.boolean "diagnostics_consent", default: false, null: false
    t.string "diagnostics_digest", limit: 64
    t.jsonb "diagnostics"
    t.boolean "global_improvement_consent", default: false, null: false
    t.string "consent_version", limit: 32
    t.datetime "consented_at"
    t.string "root_cause", limit: 32
    t.string "severity", limit: 8
    t.string "cluster_key", limit: 120
    t.boolean "reproducible"
    t.integer "quality_score"
    t.jsonb "quality_flags", default: [], null: false
    t.string "correction_scope", limit: 16
    t.string "global_outcome", limit: 32
    t.boolean "reward_eligible", default: false, null: false
    t.string "reward_status", limit: 16, default: "none", null: false
    t.string "reward_grant_id", limit: 80
    t.jsonb "reward_quote"
    t.string "reward_claim_ref", limit: 80
    t.datetime "attachments_expire_at"
    t.bigint "reviewed_by_id"
    t.datetime "reviewed_at"
    t.datetime "withdrawn_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["attachments_expire_at"], name: "index_feedback_reports_on_attachments_expire_at", where: "(attachments_expire_at IS NOT NULL)"
    t.index ["cluster_key"], name: "index_feedback_reports_on_cluster_key", where: "(cluster_key IS NOT NULL)"
    t.index ["status", "created_at"], name: "index_feedback_reports_on_status_and_created_at"
    t.index ["user_id", "created_at"], name: "index_feedback_reports_on_user_id_and_created_at"
    t.index ["user_id", "fingerprint"], name: "index_feedback_reports_open_fingerprint", unique: true, where: "((withdrawn_at IS NULL) AND (fingerprint IS NOT NULL))"
    t.check_constraint "status::text = ANY (ARRAY['submitted'::character varying::text, 'triaged'::character varying::text, 'validated'::character varying::text, 'rejected'::character varying::text, 'resolved'::character varying::text, 'withdrawn'::character varying::text])", name: "feedback_reports_status"
  end

  create_table "feedback_tombstones", force: :cascade do |t|
    t.bigint "report_id", null: false
    t.bigint "signal_id"
    t.string "reason", limit: 16, null: false
    t.datetime "created_at", null: false
    t.index ["report_id"], name: "index_feedback_tombstones_on_report_id"
  end

  create_table "finance_account_categories", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "parent_id"
    t.string "built_in_key", limit: 30
    t.string "name", limit: 60, null: false
    t.integer "sort_order", default: 0, null: false
    t.boolean "hidden", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, COALESCE(parent_id, (0)::bigint), lower((name)::text)", name: "index_finance_account_categories_on_owner_parent_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_account_categories_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_account_categories_on_uuid", unique: true
  end

  create_table "finance_account_currency_ledgers", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "bank_account_id", null: false
    t.string "currency_code", limit: 3, null: false
    t.string "status", default: "active", null: false
    t.string "origin", null: false
    t.bigint "ledger_account_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id", "currency_code"], name: "index_finance_currency_ledgers_one_per_currency", unique: true
    t.index ["id", "user_id"], name: "index_finance_currency_ledgers_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_account_currency_ledgers_on_uuid", unique: true
    t.check_constraint "currency_code::text ~ '^[A-Z]{3}$'::text", name: "finance_currency_ledgers_code"
    t.check_constraint "origin::text = ANY (ARRAY['primary'::character varying::text, 'posting'::character varying::text, 'observation'::character varying::text, 'user'::character varying::text])", name: "finance_currency_ledgers_origin"
    t.check_constraint "status::text = ANY (ARRAY['active'::character varying::text, 'closed'::character varying::text])", name: "finance_currency_ledgers_status"
  end

  create_table "finance_account_display_preferences", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "bank_account_id", null: false
    t.string "currency_display_mode", default: "single", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id"], name: "index_finance_account_display_preferences_on_bank_account_id"
    t.index ["user_id", "bank_account_id"], name: "index_finance_account_display_prefs_unique", unique: true
    t.index ["user_id"], name: "index_finance_account_display_preferences_on_user_id"
    t.check_constraint "currency_display_mode::text = ANY (ARRAY['single'::character varying::text, 'multi'::character varying::text])", name: "finance_account_display_mode"
  end

  create_table "finance_account_period_facts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "bank_account_id", null: false
    t.string "currency", default: "", null: false
    t.date "period", null: false
    t.integer "entries", null: false
    t.decimal "posted_sum", precision: 38, scale: 4, null: false
    t.integer "confirmed_rows", null: false
    t.date "last_on", null: false
    t.date "last_adjustment_on"
    t.string "statement_currencies", default: [], null: false, array: true
    t.index ["user_id", "bank_account_id", "currency", "period"], name: "index_finance_account_period_facts_key", unique: true
    t.check_constraint "entries > 0", name: "finance_account_period_facts_entries"
  end

  create_table "finance_account_tags", primary_key: ["account_id", "tag_id"], force: :cascade do |t|
    t.bigint "account_id", null: false
    t.bigint "tag_id", null: false
    t.bigint "user_id", null: false
    t.index ["tag_id"], name: "index_finance_account_tags_on_tag_id"
    t.index ["user_id", "tag_id"], name: "index_finance_account_tags_on_owner_tag"
  end

  create_table "finance_assistant_messages", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "role", limit: 16, null: false
    t.text "content", null: false
    t.string "page", limit: 40
    t.boolean "financial_context", default: false, null: false
    t.string "provider", limit: 120
    t.datetime "created_at", null: false
    t.jsonb "response_artifact"
    t.string "book_key", limit: 80
    t.index ["user_id", "book_key", "created_at", "id"], name: "index_finance_assistant_messages_on_user_book_time"
    t.index ["user_id", "created_at", "id"], name: "index_finance_assistant_messages_on_user_and_time"
    t.check_constraint "char_length(content) <= 8000", name: "finance_assistant_message_length"
    t.check_constraint "role::text = ANY (ARRAY['user'::character varying::text, 'assistant'::character varying::text])", name: "finance_assistant_message_role"
  end

  create_table "finance_audit_events", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "actor", default: "user", null: false
    t.string "action", null: false
    t.string "subject_type", null: false
    t.string "subject_id"
    t.uuid "batch_id"
    t.string "summary", limit: 300
    t.jsonb "changes_data", default: {}, null: false
    t.jsonb "undo_data"
    t.datetime "created_at", null: false
    t.index ["batch_id"], name: "index_finance_audit_events_on_batch_id"
    t.index ["user_id", "created_at"], name: "index_finance_audit_events_on_user_id_and_created_at"
    t.index ["uuid"], name: "index_finance_audit_events_on_uuid", unique: true
  end

  create_table "finance_bank_accounts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "identity_key"
    t.string "bank_name"
    t.string "name", null: false
    t.string "last4"
    t.string "kind", default: "unknown", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "custom_name"
    t.string "account_type", default: "other", null: false
    t.string "currency", limit: 3
    t.decimal "opening_balance", precision: 15, scale: 2, default: "0.0", null: false
    t.date "opening_balance_on"
    t.decimal "credit_limit", precision: 15, scale: 2
    t.integer "statement_day"
    t.integer "due_day"
    t.boolean "include_in_net_worth", default: true, null: false
    t.text "note"
    t.integer "sort_order", default: 0, null: false
    t.datetime "archived_at"
    t.boolean "manual", default: false, null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.boolean "balance_pending", default: false, null: false
    t.boolean "balance_snapshot", default: false, null: false
    t.string "account_subtype"
    t.string "global_institution_id", limit: 40
    t.bigint "user_institution_id"
    t.bigint "account_category_id"
    t.boolean "category_auto_assigned", default: true, null: false
    t.string "crypto_kind", limit: 20
    t.string "balance_source", limit: 20, default: "manual", null: false
    t.index ["account_category_id"], name: "index_finance_bank_accounts_on_account_category_id"
    t.index ["global_institution_id"], name: "index_finance_bank_accounts_on_global_institution_id"
    t.index ["id", "user_id"], name: "index_finance_bank_accounts_on_id_and_owner", unique: true
    t.index ["user_id", "identity_key"], name: "index_finance_bank_accounts_on_user_id_and_identity_key", unique: true
    t.index ["user_institution_id"], name: "index_finance_bank_accounts_on_user_institution_id"
    t.index ["uuid"], name: "index_finance_bank_accounts_on_uuid", unique: true
    t.check_constraint "account_subtype IS NULL OR account_subtype::text = 'term_deposit'::text AND account_type::text = 'savings'::text OR account_subtype::text = 'retirement'::text AND account_type::text = 'investment'::text OR account_subtype::text = 'mortgage'::text AND account_type::text = 'loan'::text OR account_subtype::text = 'auto_loan'::text AND account_type::text = 'loan'::text OR account_subtype::text = 'personal_loan'::text AND account_type::text = 'loan'::text OR account_subtype::text = 'custom'::text AND account_type::text = 'other'::text", name: "finance_bank_accounts_subtype"
    t.check_constraint "account_type::text = ANY (ARRAY['checking'::character varying::text, 'savings'::character varying::text, 'cash'::character varying::text, 'payment_app'::character varying::text, 'investment'::character varying::text, 'receivable'::character varying::text, 'credit_card'::character varying::text, 'loan'::character varying::text, 'other'::character varying::text])", name: "finance_bank_accounts_type"
    t.check_constraint "balance_source::text = ANY (ARRAY['default'::character varying::text, 'manual'::character varying::text, 'statement_import'::character varying::text, 'bank_sync'::character varying::text, 'calculated'::character varying::text])", name: "finance_bank_accounts_balance_source"
    t.check_constraint "crypto_kind IS NULL OR (crypto_kind::text = ANY (ARRAY['exchange'::character varying::text, 'self_custody'::character varying::text, 'other'::character varying::text]))", name: "finance_bank_accounts_crypto_kind"
    t.check_constraint "crypto_kind IS NULL OR account_type::text = 'investment'::text", name: "finance_bank_accounts_crypto_kind_requires_investment"
    t.check_constraint "due_day IS NULL OR due_day >= 1 AND due_day <= 31", name: "finance_bank_accounts_due_day"
    t.check_constraint "global_institution_id IS NULL OR user_institution_id IS NULL", name: "finance_bank_accounts_one_institution_reference"
    t.check_constraint "manual OR identity_key IS NOT NULL", name: "finance_bank_accounts_identity_or_manual"
    t.check_constraint "statement_day IS NULL OR statement_day >= 1 AND statement_day <= 31", name: "finance_bank_accounts_statement_day"
  end

  create_table "finance_books", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 60, null: false
    t.string "base_currency", limit: 3, null: false
    t.string "book_type", default: "personal", null: false
    t.integer "month_start_day", default: 1, null: false
    t.boolean "default_book", default: false, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "fx_auto_refresh", default: true, null: false
    t.boolean "fx_show_original", default: true, null: false
    t.boolean "fx_show_change", default: false, null: false
    t.index ["user_id"], name: "index_finance_books_on_user_id"
    t.index ["user_id"], name: "index_finance_books_one_default", unique: true, where: "default_book"
    t.index ["uuid"], name: "index_finance_books_on_uuid", unique: true
    t.check_constraint "book_type::text = ANY (ARRAY['personal'::character varying::text, 'business'::character varying::text])", name: "finance_books_type"
    t.check_constraint "month_start_day >= 1 AND month_start_day <= 28", name: "finance_books_month_start"
  end

  create_table "finance_budget_allocations", force: :cascade do |t|
    t.bigint "budget_id", null: false
    t.string "label", null: false
    t.string "category"
    t.decimal "planned_amount", precision: 15, scale: 2, null: false
    t.string "kind"
    t.integer "position", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["budget_id"], name: "index_finance_budget_allocations_on_budget_id"
  end

  create_table "finance_budget_goals", force: :cascade do |t|
    t.bigint "budget_id", null: false
    t.decimal "target_amount", precision: 15, scale: 2, null: false
    t.date "target_date"
    t.string "frequency"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["budget_id"], name: "index_finance_budget_goals_on_budget_id", unique: true
  end

  create_table "finance_budget_notifications", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "budget_id", null: false
    t.string "kind", null: false
    t.string "dedupe_key", limit: 200, null: false
    t.date "period_starts_on"
    t.jsonb "payload", default: {}, null: false
    t.datetime "read_at"
    t.datetime "dismissed_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["budget_id", "created_at"], name: "index_finance_budget_notifications_on_budget_id_and_created_at"
    t.index ["user_id", "dedupe_key"], name: "index_finance_budget_notifications_on_user_id_and_dedupe_key", unique: true
    t.check_constraint "kind::text = ANY (ARRAY['approaching_limit'::text, 'over_limit'::text, 'forecast_over'::text, 'deadline_upcoming'::text, 'recurring_upcoming'::text, 'savings_milestone'::text, 'funding_shortfall'::text, 'period_review'::text])", name: "finance_budget_notifications_kind"
  end

  create_table "finance_budget_period_restatements", force: :cascade do |t|
    t.bigint "budget_period_id", null: false
    t.bigint "budget_id", null: false
    t.bigint "user_id", null: false
    t.integer "version", null: false
    t.string "reason", limit: 40, null: false
    t.string "policy", limit: 20, null: false
    t.boolean "applied", default: true, null: false
    t.decimal "previous_spent", precision: 15, scale: 2
    t.decimal "previous_carried_in", precision: 15, scale: 2, null: false
    t.decimal "previous_carry_out", precision: 15, scale: 2
    t.integer "previous_unconverted_count", default: 0, null: false
    t.decimal "spent", precision: 15, scale: 2, null: false
    t.decimal "carried_in", precision: 15, scale: 2, null: false
    t.decimal "carry_out", precision: 15, scale: 2, null: false
    t.integer "unconverted_count", default: 0, null: false
    t.jsonb "trigger", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["budget_id"], name: "index_finance_budget_period_restatements_on_budget_id"
    t.index ["budget_period_id", "version"], name: "index_budget_period_restatements_on_period_version", unique: true
    t.index ["user_id"], name: "index_finance_budget_period_restatements_on_user_id"
    t.check_constraint "policy::text = ANY (ARRAY['restatement'::text, 'grace_period'::text])", name: "finance_budget_period_restatements_policy"
    t.check_constraint "reason::text = ANY (ARRAY['late_transactions'::text, 'transaction_corrections'::text, 'reclassification'::text, 'carry_chain'::text])", name: "finance_budget_period_restatements_reason"
    t.check_constraint "version >= 1", name: "finance_budget_period_restatements_version"
  end

  create_table "finance_budget_periods", force: :cascade do |t|
    t.bigint "budget_id", null: false
    t.bigint "user_id", null: false
    t.date "starts_on", null: false
    t.date "ends_on"
    t.decimal "planned_amount", precision: 15, scale: 2, null: false
    t.decimal "carried_in", precision: 15, scale: 2, default: "0.0", null: false
    t.decimal "spent", precision: 15, scale: 2
    t.decimal "carry_out", precision: 15, scale: 2
    t.string "currency", limit: 3
    t.jsonb "lines", default: [], null: false
    t.jsonb "overrides", default: {}, null: false
    t.integer "unconverted_count", default: 0, null: false
    t.string "status", default: "open", null: false
    t.datetime "closed_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "basis"
    t.index ["budget_id", "starts_on"], name: "index_finance_budget_periods_on_budget_id_and_starts_on", unique: true
    t.index ["user_id"], name: "index_finance_budget_periods_on_user_id"
    t.check_constraint "ends_on IS NULL OR ends_on >= starts_on", name: "finance_budget_periods_dates"
    t.check_constraint "status::text = ANY (ARRAY['open'::text, 'closed'::text])", name: "finance_budget_periods_status"
  end

  create_table "finance_budget_revisions", force: :cascade do |t|
    t.bigint "budget_id", null: false
    t.bigint "changed_by_id", null: false
    t.jsonb "snapshot", default: {}, null: false
    t.string "reason"
    t.datetime "created_at", null: false
    t.index ["budget_id"], name: "index_finance_budget_revisions_on_budget_id"
  end

  create_table "finance_budget_templates", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "category", null: false
    t.string "name", null: false
    t.string "description"
    t.jsonb "keywords", default: [], null: false
    t.string "recommended_method", null: false
    t.string "recommended_period", null: false
    t.jsonb "recommended_scope", default: {}, null: false
    t.string "icon"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_finance_budget_templates_on_user_id"
  end

  create_table "finance_budgets", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "period", default: "month", null: false
    t.string "category"
    t.bigint "project_id"
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.integer "alert_percent", default: 90, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "name"
    t.string "purpose"
    t.string "method", default: "simple", null: false
    t.string "status", default: "active", null: false
    t.string "currency"
    t.bigint "parent_budget_id"
    t.string "view_preference"
    t.jsonb "method_inputs", default: {}, null: false
    t.jsonb "period_config", default: {}, null: false
    t.date "starts_on"
    t.date "ends_on"
    t.jsonb "scope_rules", default: {}, null: false
    t.jsonb "rollover_policy", default: {}, null: false
    t.jsonb "notification_preferences", default: {}, null: false
    t.jsonb "automation", default: {}, null: false
    t.string "source_template", limit: 120
    t.index "user_id, period, COALESCE(category, ''::character varying), COALESCE(project_id, (0)::bigint)", name: "index_finance_budgets_on_scope", unique: true
    t.index ["parent_budget_id"], name: "index_finance_budgets_on_parent_budget_id"
    t.index ["project_id"], name: "index_finance_budgets_on_project_id"
    t.index ["user_id", "status", "ends_on"], name: "index_finance_budgets_on_owner_status_end"
    t.index ["user_id"], name: "index_finance_budgets_on_user_id"
    t.index ["uuid"], name: "index_finance_budgets_on_uuid", unique: true
    t.check_constraint "alert_percent >= 1 AND alert_percent <= 100", name: "finance_budgets_alert"
    t.check_constraint "amount > 0::numeric", name: "finance_budgets_amount"
    t.check_constraint "ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on", name: "finance_budgets_dates"
    t.check_constraint "method::text = ANY (ARRAY['simple'::text, 'category'::text, 'envelope'::text, 'percentage'::text, 'zero_based'::text, 'goal'::text, 'revenue_expense'::text, 'hybrid'::text])", name: "finance_budgets_method"
    t.check_constraint "period::text = ANY (ARRAY['month'::character varying::text, 'year'::character varying::text])", name: "finance_budgets_period"
    t.check_constraint "status::text = ANY (ARRAY['draft'::text, 'scheduled'::text, 'active'::text, 'paused'::text, 'completed'::text, 'archived'::text])", name: "finance_budgets_status"
  end

  create_table "finance_capture_tokens", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", limit: 60, null: false
    t.string "token_digest", limit: 64, null: false
    t.string "token_prefix", limit: 12, null: false
    t.datetime "last_used_at"
    t.datetime "expires_at", null: false
    t.datetime "revoked_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["token_digest"], name: "index_finance_capture_tokens_on_token_digest", unique: true
    t.index ["user_id", "revoked_at"], name: "index_finance_capture_tokens_on_user_id_and_revoked_at"
    t.check_constraint "token_digest::text ~ '^[0-9a-f]{64}$'::text", name: "finance_capture_tokens_digest"
  end

  create_table "finance_categories", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", limit: 40, null: false
    t.bigint "parent_id"
    t.string "system_key", limit: 80
    t.string "category_kind", default: "expense", null: false
    t.integer "sort_order", default: 0, null: false
    t.boolean "hidden", default: false, null: false
    t.boolean "expanded", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_categories_on_user_and_lower_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_categories_on_id_and_user", unique: true
    t.index ["user_id", "parent_id"], name: "index_finance_categories_on_user_and_parent"
    t.index ["user_id", "system_key"], name: "index_finance_categories_on_user_and_system_key", unique: true, where: "(system_key IS NOT NULL)"
    t.check_constraint "category_kind::text = ANY (ARRAY['income'::character varying::text, 'expense'::character varying::text, 'transfer'::character varying::text])", name: "finance_categories_kind"
    t.check_constraint "parent_id IS NULL OR parent_id <> id", name: "finance_categories_not_own_parent"
  end

  create_table "finance_category_proposals", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "parent_name", limit: 40, null: false
    t.string "name", limit: 40, null: false
    t.jsonb "payload", default: {}, null: false
    t.string "status", limit: 20, default: "pending", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "status"], name: "index_finance_category_proposals_on_user_and_status"
    t.check_constraint "status::text = ANY (ARRAY['pending'::character varying::text, 'approved'::character varying::text, 'dismissed'::character varying::text])", name: "finance_category_proposals_status"
  end

  create_table "finance_category_settings", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", limit: 40, null: false
    t.string "parent_name", limit: 40
    t.string "category_kind", default: "expense", null: false
    t.integer "sort_order", default: 0, null: false
    t.boolean "hidden", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_category_settings_on_user_and_lower_name", unique: true
    t.check_constraint "category_kind::text = ANY (ARRAY['expense'::character varying::text, 'income'::character varying::text])", name: "finance_category_settings_kind"
  end

  create_table "finance_change_log", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "domain", limit: 24, null: false
    t.string "effect", limit: 8, null: false
    t.bigint "account_key"
    t.date "period"
    t.datetime "created_at", default: -> { "CURRENT_TIMESTAMP" }, null: false
    t.index ["user_id", "id"], name: "index_finance_change_log_on_owner"
    t.check_constraint "effect::text <> 'keys'::text OR account_key IS NOT NULL AND period IS NOT NULL", name: "finance_change_log_keys"
    t.check_constraint "effect::text = ANY (ARRAY['touch'::character varying::text, 'keys'::character varying::text, 'all'::character varying::text])", name: "finance_change_log_effect"
  end

  create_table "finance_classification_outcomes", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "entry_id", null: false
    t.bigint "usage_event_id", null: false
    t.bigint "predicted_category_id", null: false
    t.boolean "current_prediction", default: true, null: false
    t.boolean "correct"
    t.datetime "reviewed_at"
    t.datetime "created_at", null: false
    t.index ["usage_event_id"], name: "index_finance_classification_outcomes_on_usage_event_id"
    t.index ["user_id", "entry_id", "usage_event_id"], name: "index_outcome_entry_event", unique: true
    t.index ["user_id", "reviewed_at"], name: "idx_on_user_id_reviewed_at_e606309665"
    t.index ["user_id"], name: "index_finance_classification_outcomes_on_user_id"
  end

  create_table "finance_command_executions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "idempotency_key", limit: 100, null: false
    t.string "action_id", limit: 60, null: false
    t.string "request_digest", limit: 64, null: false
    t.jsonb "result", default: {}, null: false
    t.jsonb "undo_payload"
    t.string "undo_token_digest", limit: 64
    t.datetime "undo_expires_at"
    t.datetime "undone_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["undo_token_digest"], name: "index_finance_command_executions_on_undo_token_digest", unique: true, where: "(undo_token_digest IS NOT NULL)"
    t.index ["user_id", "created_at"], name: "index_finance_command_executions_on_user_id_and_created_at"
    t.index ["user_id", "idempotency_key"], name: "index_finance_command_executions_on_user_and_key", unique: true
  end

  create_table "finance_connected_accounts", force: :cascade do |t|
    t.bigint "institution_connection_id", null: false
    t.bigint "user_id", null: false
    t.bigint "bank_account_id"
    t.string "external_account_id", limit: 160, null: false
    t.string "account_type", limit: 24
    t.string "currency", limit: 3
    t.string "display_name", limit: 160
    t.string "mask", limit: 8
    t.decimal "current_balance", precision: 20, scale: 4
    t.decimal "available_balance", precision: 20, scale: 4
    t.datetime "last_balance_synced_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["id", "user_id"], name: "index_finance_connected_accounts_on_id_and_owner", unique: true
    t.index ["institution_connection_id", "external_account_id"], name: "index_finance_connected_accounts_connection_and_external_id", unique: true
  end

  create_table "finance_connection_events", force: :cascade do |t|
    t.bigint "institution_connection_id", null: false
    t.bigint "user_id", null: false
    t.string "event_type", limit: 24, null: false
    t.string "actor", limit: 16, null: false
    t.datetime "occurred_at", null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["institution_connection_id", "occurred_at"], name: "idx_on_institution_connection_id_occurred_at_97b0dfd446"
    t.index ["user_id", "occurred_at"], name: "index_finance_connection_events_on_user_id_and_occurred_at"
    t.check_constraint "pg_column_size(metadata) <= 16384", name: "finance_connection_events_metadata_size"
  end

  create_table "finance_credit_facility_instruments", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "credit_facility_profile_id", null: false
    t.bigint "payment_instrument_id", null: false
    t.string "currency_code", limit: 3, null: false
    t.string "settles_into_currency", limit: 3
    t.string "settlement_mode"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["credit_facility_profile_id"], name: "index_finance_credit_facility_instruments_on_profile"
    t.index ["payment_instrument_id"], name: "index_finance_credit_facility_instruments_one_per_card", unique: true
    t.check_constraint "(settles_into_currency IS NULL) = (settlement_mode IS NULL)", name: "finance_credit_facility_instruments_mode_presence"
    t.check_constraint "currency_code::text ~ '^[A-Z]{3}$'::text", name: "finance_credit_facility_instruments_currency"
    t.check_constraint "settlement_mode IS NULL OR (settlement_mode::text = ANY (ARRAY['full'::character varying::text, 'partial'::character varying::text]))", name: "finance_credit_facility_instruments_mode"
    t.check_constraint "settles_into_currency IS NULL OR settles_into_currency::text ~ '^[A-Z]{3}$'::text AND settles_into_currency::text <> currency_code::text", name: "finance_credit_facility_instruments_settles_into"
  end

  create_table "finance_credit_facility_profiles", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "bank_account_id", null: false
    t.boolean "shared", default: false, null: false
    t.decimal "available_credit", precision: 15, scale: 2
    t.date "available_credit_on"
    t.string "outstanding_status", default: "unknown", null: false
    t.string "installment_status", default: "unknown", null: false
    t.string "source", default: "manual", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id"], name: "index_finance_credit_facility_profiles_one_per_account", unique: true
    t.index ["id", "user_id"], name: "index_finance_credit_facility_profiles_on_id_and_owner", unique: true
    t.check_constraint "(available_credit IS NULL) = (available_credit_on IS NULL)", name: "finance_credit_facility_available_dated"
    t.check_constraint "available_credit IS NULL OR available_credit >= 0::numeric", name: "finance_credit_facility_available"
    t.check_constraint "installment_status::text = ANY (ARRAY['unknown'::character varying::text, 'present'::character varying::text, 'none'::character varying::text])", name: "finance_credit_facility_installments"
    t.check_constraint "outstanding_status::text = ANY (ARRAY['unknown'::character varying::text, 'known'::character varying::text])", name: "finance_credit_facility_outstanding"
    t.check_constraint "source::text = ANY (ARRAY['text'::character varying::text, 'screenshot'::character varying::text, 'ai'::character varying::text, 'manual'::character varying::text, 'statement'::character varying::text])", name: "finance_credit_facility_source"
  end

  create_table "finance_crypto_holdings", force: :cascade do |t|
    t.bigint "bank_account_id", null: false
    t.bigint "user_id", null: false
    t.string "crypto_asset_id", limit: 20, null: false
    t.decimal "quantity", precision: 30, scale: 10, default: "0.0", null: false
    t.decimal "cost_basis", precision: 20, scale: 2
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id", "crypto_asset_id"], name: "index_finance_crypto_holdings_on_account_and_asset", unique: true
    t.index ["user_id"], name: "index_finance_crypto_holdings_on_user_id"
    t.check_constraint "cost_basis IS NULL OR cost_basis >= 0::numeric", name: "finance_crypto_holdings_cost_basis_non_negative"
    t.check_constraint "quantity >= 0::numeric", name: "finance_crypto_holdings_quantity_non_negative"
  end

  create_table "finance_currency_balances", force: :cascade do |t|
    t.bigint "bank_account_id", null: false
    t.string "currency", limit: 3, null: false
    t.decimal "amount", precision: 28, scale: 4, null: false
    t.date "observed_on", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id", "currency", "observed_on"], name: "index_currency_balances_observation", unique: true
    t.index ["bank_account_id"], name: "index_finance_currency_balances_on_bank_account_id"
  end

  create_table "finance_custom_categories", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", limit: 40, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_custom_categories_on_user_and_lower_name", unique: true
  end

  create_table "finance_financing_scenarios", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", limit: 100, null: false
    t.string "tool", limit: 30, null: false
    t.jsonb "inputs", default: {}, null: false
    t.bigint "fixed_asset_id"
    t.bigint "bank_account_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "updated_at"], name: "index_finance_financing_scenarios_on_user_id_and_updated_at"
    t.check_constraint "jsonb_typeof(inputs) = 'object'::text", name: "finance_financing_scenarios_inputs"
  end

  create_table "finance_fixed_asset_cash_flows", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "fixed_asset_id", null: false
    t.string "kind", limit: 30, null: false
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.string "frequency", limit: 20, default: "monthly", null: false
    t.date "starts_on"
    t.date "ends_on"
    t.date "next_due_on"
    t.bigint "recurring_rule_id"
    t.string "note", limit: 200
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["fixed_asset_id", "user_id"], name: "index_finance_fixed_asset_cash_flows_on_asset"
    t.index ["recurring_rule_id", "user_id"], name: "index_finance_fixed_asset_cash_flows_on_rule", unique: true, where: "(recurring_rule_id IS NOT NULL)"
    t.index ["user_id", "next_due_on"], name: "index_finance_fixed_asset_cash_flows_on_owner_due"
    t.index ["uuid"], name: "index_finance_fixed_asset_cash_flows_on_uuid", unique: true
    t.check_constraint "amount > 0::numeric AND amount < '10000000000000'::bigint::numeric", name: "finance_fixed_asset_cash_flows_amount"
    t.check_constraint "ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on", name: "finance_fixed_asset_cash_flows_dates"
    t.check_constraint "frequency::text = ANY (ARRAY['monthly'::character varying::text, 'quarterly'::character varying::text, 'annually'::character varying::text, 'one_time'::character varying::text])", name: "finance_fixed_asset_cash_flows_frequency"
    t.check_constraint "kind::text = ANY (ARRAY['rental_income'::character varying::text, 'other_income'::character varying::text, 'operating_expense'::character varying::text, 'maintenance'::character varying::text, 'insurance'::character varying::text, 'property_tax'::character varying::text, 'debt_service'::character varying::text, 'capital_improvement'::character varying::text, 'other_expense'::character varying::text])", name: "finance_fixed_asset_cash_flows_kind"
  end

  create_table "finance_fixed_asset_categories", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "parent_id"
    t.string "base_category", limit: 30, null: false
    t.string "name", limit: 60, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, COALESCE(parent_id, (0)::bigint), lower((name)::text)", name: "index_finance_fixed_asset_categories_on_owner_parent_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_fixed_asset_categories_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_fixed_asset_categories_on_uuid", unique: true
    t.check_constraint "base_category::text = ANY (ARRAY['real_estate'::character varying::text, 'vehicle'::character varying::text, 'equipment'::character varying::text, 'precious_metals'::character varying::text, 'other'::character varying::text])", name: "finance_fixed_asset_categories_base"
  end

  create_table "finance_fixed_asset_liabilities", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "fixed_asset_id", null: false
    t.bigint "bank_account_id", null: false
    t.decimal "original_principal", precision: 15, scale: 2
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.decimal "allocation_percent", precision: 7, scale: 4
    t.index ["fixed_asset_id", "user_id"], name: "index_finance_fixed_asset_liabilities_on_asset"
    t.index ["user_id", "bank_account_id"], name: "index_finance_fixed_asset_liabilities_on_owner_loan"
    t.index ["user_id", "fixed_asset_id", "bank_account_id"], name: "index_finance_fixed_asset_liabilities_on_owner_asset_account", unique: true
    t.check_constraint "allocation_percent IS NULL OR allocation_percent > 0::numeric AND allocation_percent <= 100::numeric", name: "finance_fixed_asset_liabilities_allocation"
    t.check_constraint "original_principal IS NULL OR original_principal > 0::numeric AND original_principal < '10000000000000'::bigint::numeric", name: "finance_fixed_asset_liabilities_principal"
  end

  create_table "finance_fixed_asset_preferences", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.jsonb "columns", default: [], null: false
    t.boolean "strong_loss_color", default: false, null: false
    t.integer "revision", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_finance_fixed_asset_preferences_on_user_id", unique: true
    t.check_constraint "jsonb_typeof(columns) = 'array'::text", name: "finance_fixed_asset_preferences_columns"
  end

  create_table "finance_fixed_asset_transactions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "fixed_asset_id", null: false
    t.bigint "transaction_id", null: false
    t.string "role", limit: 30, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["fixed_asset_id", "user_id"], name: "index_finance_fixed_asset_transactions_on_asset"
    t.index ["user_id", "transaction_id"], name: "index_finance_fixed_asset_transactions_on_owner_transaction", unique: true
    t.check_constraint "role::text = ANY (ARRAY['income'::character varying::text, 'operating_expense'::character varying::text, 'debt_service'::character varying::text, 'capital_improvement'::character varying::text, 'acquisition'::character varying::text, 'disposal'::character varying::text])", name: "finance_fixed_asset_transactions_role"
  end

  create_table "finance_fixed_asset_valuations", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "fixed_asset_id", null: false
    t.date "valued_on", null: false
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.string "source", limit: 20, default: "manual", null: false
    t.string "note", limit: 200
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "currency", limit: 3
    t.string "method", limit: 30
    t.decimal "range_low", precision: 15, scale: 2
    t.decimal "range_high", precision: 15, scale: 2
    t.string "confidence", limit: 10
    t.integer "comparable_count"
    t.jsonb "evidence", default: [], null: false
    t.string "condition_assumption", limit: 200
    t.string "status", limit: 12, default: "confirmed", null: false
    t.bigint "corrects_id"
    t.datetime "confirmed_at"
    t.index ["fixed_asset_id", "user_id", "valued_on"], name: "index_finance_fixed_asset_valuations_on_asset_date"
    t.index ["uuid"], name: "index_finance_fixed_asset_valuations_on_uuid", unique: true
    t.check_constraint "amount >= 0::numeric AND amount < '10000000000000'::bigint::numeric", name: "finance_fixed_asset_valuations_amount"
    t.check_constraint "confidence IS NULL OR (confidence::text = ANY (ARRAY['low'::character varying::text, 'medium'::character varying::text, 'high'::character varying::text]))", name: "finance_fixed_asset_valuations_confidence"
    t.check_constraint "currency IS NULL OR currency::text ~ '^[A-Z]{3}$'::text", name: "finance_fixed_asset_valuations_currency"
    t.check_constraint "jsonb_typeof(evidence) = 'array'::text", name: "finance_fixed_asset_valuations_evidence"
    t.check_constraint "range_low IS NULL OR range_high IS NULL OR range_low <= range_high", name: "finance_fixed_asset_valuations_range"
    t.check_constraint "source::text = ANY (ARRAY['manual'::character varying::text, 'appraisal'::character varying::text, 'market_estimate'::character varying::text, 'purchase_price'::character varying::text, 'tax_assessment'::character varying::text, 'ai_suggestion'::character varying::text, 'other'::character varying::text])", name: "finance_fixed_asset_valuations_source"
    t.check_constraint "status::text = ANY (ARRAY['confirmed'::character varying::text, 'suggested'::character varying::text, 'dismissed'::character varying::text, 'corrected'::character varying::text])", name: "finance_fixed_asset_valuations_status"
  end

  create_table "finance_fixed_assets", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 100, null: false
    t.string "category", limit: 30, null: false
    t.bigint "custom_category_id"
    t.string "usage", limit: 20, default: "personal", null: false
    t.string "currency", limit: 3, null: false
    t.decimal "ownership_percent", precision: 7, scale: 4, default: "100.0", null: false
    t.string "location", limit: 200
    t.date "acquired_on"
    t.decimal "purchase_price", precision: 15, scale: 2
    t.decimal "acquisition_costs", precision: 15, scale: 2
    t.string "depreciation_method", limit: 20, default: "none", null: false
    t.integer "useful_life_months"
    t.decimal "residual_value", precision: 15, scale: 2
    t.boolean "include_in_net_worth", default: true, null: false
    t.datetime "archived_at"
    t.date "disposed_on"
    t.decimal "disposal_price", precision: 15, scale: 2
    t.decimal "disposal_costs", precision: 15, scale: 2
    t.text "note"
    t.integer "sort_order", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "asset_type", limit: 40
    t.string "asset_use", limit: 20, default: "unspecified", null: false
    t.string "financing_status", limit: 20, default: "unspecified", null: false
    t.jsonb "details", default: {}, null: false
    t.jsonb "accounting", default: {}, null: false
    t.string "valuation_refresh", limit: 20, default: "manual", null: false
    t.boolean "valuation_auto_apply", default: false, null: false
    t.date "valuation_next_review_on"
    t.jsonb "display_overrides", default: {}, null: false
    t.string "disposal_method", limit: 20
    t.index ["custom_category_id", "user_id"], name: "index_finance_fixed_assets_on_custom_category"
    t.index ["id", "user_id"], name: "index_finance_fixed_assets_on_id_and_owner", unique: true
    t.index ["user_id", "archived_at", "sort_order"], name: "index_finance_fixed_assets_on_owner_listing"
    t.index ["uuid"], name: "index_finance_fixed_assets_on_uuid", unique: true
    t.index ["valuation_next_review_on"], name: "index_finance_fixed_assets_on_valuation_review", where: "(((valuation_refresh)::text <> 'manual'::text) AND (disposed_on IS NULL))"
    t.check_constraint "acquisition_costs IS NULL OR acquisition_costs >= 0::numeric AND acquisition_costs < '10000000000000'::bigint::numeric", name: "finance_fixed_assets_acquisition_costs"
    t.check_constraint "asset_use::text = ANY (ARRAY['unspecified'::character varying::text, 'personal'::character varying::text, 'investment'::character varying::text, 'business'::character varying::text, 'mixed'::character varying::text])", name: "finance_fixed_assets_asset_use"
    t.check_constraint "category::text = ANY (ARRAY['real_estate'::character varying::text, 'vehicle'::character varying::text, 'equipment'::character varying::text, 'precious_metals'::character varying::text, 'other'::character varying::text])", name: "finance_fixed_assets_category"
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_fixed_assets_currency"
    t.check_constraint "depreciation_method::text = ANY (ARRAY['none'::character varying::text, 'straight_line'::character varying::text, 'declining_balance'::character varying::text])", name: "finance_fixed_assets_depreciation_method"
    t.check_constraint "disposal_costs IS NULL OR disposal_costs >= 0::numeric AND disposal_costs < '10000000000000'::bigint::numeric", name: "finance_fixed_assets_disposal_costs"
    t.check_constraint "disposal_method IS NULL OR (disposal_method::text = ANY (ARRAY['sale'::character varying::text, 'trade_in'::character varying::text, 'donation'::character varying::text, 'retirement'::character varying::text, 'write_off'::character varying::text, 'other'::character varying::text]))", name: "finance_fixed_assets_disposal_method"
    t.check_constraint "disposal_price IS NULL OR disposal_price >= 0::numeric AND disposal_price < '10000000000000'::bigint::numeric", name: "finance_fixed_assets_disposal_price"
    t.check_constraint "disposed_on IS NOT NULL OR disposal_price IS NULL AND disposal_costs IS NULL", name: "finance_fixed_assets_disposal"
    t.check_constraint "financing_status::text = ANY (ARRAY['unspecified'::character varying::text, 'fully_owned'::character varying::text, 'financed'::character varying::text])", name: "finance_fixed_assets_financing_status"
    t.check_constraint "jsonb_typeof(details) = 'object'::text AND jsonb_typeof(accounting) = 'object'::text AND jsonb_typeof(display_overrides) = 'object'::text", name: "finance_fixed_assets_json_objects"
    t.check_constraint "ownership_percent > 0::numeric AND ownership_percent <= 100::numeric", name: "finance_fixed_assets_ownership"
    t.check_constraint "purchase_price IS NULL OR purchase_price >= 0::numeric AND purchase_price < '10000000000000'::bigint::numeric", name: "finance_fixed_assets_purchase_price"
    t.check_constraint "residual_value IS NULL OR residual_value >= 0::numeric AND residual_value < '10000000000000'::bigint::numeric", name: "finance_fixed_assets_residual_value"
    t.check_constraint "usage::text = ANY (ARRAY['personal'::character varying::text, 'income_producing'::character varying::text])", name: "finance_fixed_assets_usage"
    t.check_constraint "useful_life_months IS NULL OR useful_life_months >= 1 AND useful_life_months <= 1200", name: "finance_fixed_assets_useful_life"
    t.check_constraint "valuation_refresh::text = ANY (ARRAY['manual'::character varying::text, 'weekly'::character varying::text, 'monthly'::character varying::text, 'quarterly'::character varying::text])", name: "finance_fixed_assets_valuation_refresh"
  end

  create_table "finance_flow_period_facts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "account_key", null: false
    t.date "period", null: false
    t.string "currency", default: "", null: false
    t.string "kind", null: false
    t.string "category", null: false
    t.boolean "excluded", null: false
    t.boolean "cancelled", null: false
    t.integer "entries", null: false
    t.decimal "basis_sum", precision: 38, scale: 4, null: false
    t.integer "exact_entries", null: false
    t.decimal "exact_basis_sum", precision: 38, scale: 4, null: false
    t.integer "tax_review_entries", null: false
    t.date "first_on", null: false
    t.date "last_on", null: false
    t.bigint "first_id", null: false
    t.bigint "exact_first_id"
    t.index ["user_id", "account_key", "period", "currency", "kind", "category", "excluded", "cancelled"], name: "index_finance_flow_period_facts_key", unique: true
    t.index ["user_id", "period"], name: "index_finance_flow_period_facts_on_owner_period"
    t.check_constraint "entries > 0", name: "finance_flow_period_facts_entries"
  end

  create_table "finance_flow_valued_facts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "target", null: false
    t.bigint "account_key", null: false
    t.date "period", null: false
    t.string "kind"
    t.string "category"
    t.boolean "excluded"
    t.boolean "cancelled"
    t.decimal "value_sum"
    t.bigint "first_id"
    t.bigint "missing_ids", default: [], null: false, array: true
    t.index ["user_id", "target", "period"], name: "index_finance_flow_valued_facts_owner_period"
  end

  create_table "finance_flow_valued_periods", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "target", null: false
    t.date "period", null: false
    t.string "stamp", null: false
    t.datetime "created_at", null: false
    t.index ["user_id", "target", "period"], name: "index_finance_flow_valued_periods_key", unique: true
  end

  create_table "finance_forecast_assumptions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "forecast_snapshot_id", null: false
    t.string "kind", limit: 24, null: false
    t.string "source_kind", limit: 24
    t.bigint "source_id"
    t.date "expected_on", null: false
    t.decimal "expected_amount", precision: 15, scale: 2, null: false
    t.string "currency", limit: 3, null: false
    t.string "confidence", limit: 20
    t.string "status", limit: 20, default: "unconfirmed", null: false
    t.string "dispute_reason", limit: 30
    t.datetime "confirmed_at"
    t.datetime "disputed_at"
    t.datetime "withdrawn_at"
    t.bigint "matched_transaction_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["forecast_snapshot_id", "kind", "source_kind", "source_id", "expected_on"], name: "index_finance_forecast_assumptions_dedup", unique: true
    t.index ["user_id", "forecast_snapshot_id"], name: "index_finance_forecast_assumptions_owner_snapshot"
    t.index ["user_id", "status"], name: "index_finance_forecast_assumptions_owner_status"
    t.check_constraint "confidence IS NULL OR (confidence::text = ANY (ARRAY['known'::character varying::text, 'estimated'::character varying::text, 'variable'::character varying::text, 'low'::character varying::text, 'medium'::character varying::text, 'high'::character varying::text, 'insufficient_data'::character varying::text]))", name: "finance_forecast_assumptions_confidence"
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_forecast_assumptions_currency"
    t.check_constraint "dispute_reason IS NULL OR (dispute_reason::text = ANY (ARRAY['wont_happen'::character varying::text, 'different_amount'::character varying::text, 'different_date'::character varying::text, 'already_happened'::character varying::text, 'other'::character varying::text]))", name: "finance_forecast_assumptions_dispute_reason"
    t.check_constraint "kind::text = ANY (ARRAY['recurring_occurrence'::character varying::text, 'expected_collection'::character varying::text])", name: "finance_forecast_assumptions_kind"
    t.check_constraint "status::text = ANY (ARRAY['unconfirmed'::character varying::text, 'confirmed'::character varying::text, 'disputed'::character varying::text, 'matched'::character varying::text])", name: "finance_forecast_assumptions_status"
  end

  create_table "finance_forecast_feedbacks", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "forecast_snapshot_id", null: false
    t.string "rating", limit: 20, null: false
    t.jsonb "reasons", default: [], null: false
    t.text "explanation"
    t.datetime "withdrawn_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "forecast_snapshot_id"], name: "index_finance_forecast_feedbacks_owner_snapshot", unique: true
    t.check_constraint "jsonb_typeof(reasons) = 'array'::text", name: "finance_forecast_feedbacks_reasons_shape"
    t.check_constraint "rating::text = 'looks_right'::text AND reasons = '[]'::jsonb OR rating::text <> 'looks_right'::text", name: "finance_forecast_feedbacks_reasons_only_on_disagreement"
    t.check_constraint "rating::text = ANY (ARRAY['looks_right'::character varying::text, 'too_optimistic'::character varying::text, 'too_conservative'::character varying::text, 'missing_something'::character varying::text])", name: "finance_forecast_feedbacks_rating"
  end

  create_table "finance_forecast_outcomes", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "forecast_snapshot_id", null: false
    t.string "state", limit: 20, default: "pending", null: false
    t.datetime "evaluated_at", null: false
    t.date "coverage_through"
    t.decimal "predicted_ending_balance", precision: 15, scale: 2
    t.decimal "actual_ending_balance", precision: 15, scale: 2
    t.decimal "balance_error", precision: 15, scale: 2
    t.decimal "predicted_net_cash_flow", precision: 15, scale: 2
    t.decimal "actual_net_cash_flow", precision: 15, scale: 2
    t.decimal "predicted_inflows", precision: 15, scale: 2
    t.decimal "actual_inflows", precision: 15, scale: 2
    t.decimal "predicted_outflows", precision: 15, scale: 2
    t.decimal "actual_outflows", precision: 15, scale: 2
    t.jsonb "error_causes", default: [], null: false
    t.jsonb "evidence", default: {}, null: false
    t.string "currency", limit: 3, null: false
    t.integer "horizon_days", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "forecast_snapshot_id"], name: "index_finance_forecast_outcomes_owner_snapshot", unique: true
    t.index ["user_id", "state", "horizon_days"], name: "index_finance_forecast_outcomes_owner_state_horizon"
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_forecast_outcomes_currency"
    t.check_constraint "error_causes <@ '[\"missing_account_data\", \"unexpected_income\", \"unexpected_expense\", \"payment_delay\", \"payment_amount_difference\", \"incorrect_recurring_pattern\", \"one_time_transaction_distortion\", \"seasonal_variation\", \"currency_movement\", \"model_estimation_error\", \"unknown_cause\"]'::jsonb", name: "finance_forecast_outcomes_error_causes_taxonomy"
    t.check_constraint "horizon_days >= 1 AND horizon_days <= 90", name: "finance_forecast_outcomes_horizon_days"
    t.check_constraint "jsonb_typeof(error_causes) = 'array'::text", name: "finance_forecast_outcomes_error_causes_shape"
    t.check_constraint "state::text = ANY (ARRAY['pending'::character varying::text, 'partially_observed'::character varying::text, 'verified'::character varying::text, 'ambiguous'::character varying::text, 'insufficient_data'::character varying::text])", name: "finance_forecast_outcomes_state"
  end

  create_table "finance_forecast_snapshots", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.datetime "generated_at", null: false
    t.date "generated_on", null: false
    t.integer "days", null: false
    t.string "requested_engine", limit: 10, null: false
    t.string "method", limit: 10, null: false
    t.decimal "income_adjustment", precision: 8, scale: 2, default: "0.0", null: false
    t.decimal "expense_adjustment", precision: 8, scale: 2, default: "0.0", null: false
    t.bigint "excluded_income_ids", default: [], null: false, array: true
    t.string "currency", limit: 3, null: false
    t.bigint "fx_snapshot_id"
    t.decimal "starting_balance", precision: 15, scale: 2
    t.boolean "balance_available", default: false, null: false
    t.boolean "balance_complete", default: false, null: false
    t.boolean "has_history", default: false, null: false
    t.integer "history_days", default: 0, null: false
    t.decimal "daily_income", precision: 15, scale: 2, default: "0.0", null: false
    t.decimal "daily_expenses", precision: 15, scale: 2, default: "0.0", null: false
    t.decimal "projected_ending_balance", precision: 15, scale: 2
    t.jsonb "points", default: [], null: false
    t.jsonb "assumptions", default: [], null: false
    t.text "model_notice"
    t.string "data_readiness", limit: 12, null: false
    t.datetime "created_at", null: false
    t.index ["id", "user_id"], name: "index_finance_forecast_snapshots_on_id_and_owner", unique: true
    t.index ["user_id", "generated_at"], name: "index_finance_forecast_snapshots_owner_generated"
    t.index ["user_id", "generated_on", "days", "requested_engine", "income_adjustment", "expense_adjustment"], name: "index_finance_forecast_snapshots_owner_shape_day", unique: true
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_forecast_snapshots_currency"
    t.check_constraint "data_readiness::text = ANY (ARRAY['ready'::character varying::text, 'partial'::character varying::text, 'outdated'::character varying::text, 'insufficient'::character varying::text])", name: "finance_forecast_snapshots_data_readiness"
    t.check_constraint "days >= 1 AND days <= 90", name: "finance_forecast_snapshots_days"
    t.check_constraint "jsonb_typeof(points) = 'array'::text AND jsonb_typeof(assumptions) = 'array'::text", name: "finance_forecast_snapshots_shape"
    t.check_constraint "method::text = ANY (ARRAY['prophet'::character varying::text, 'chronos'::character varying::text, 'linear'::character varying::text])", name: "finance_forecast_snapshots_method"
    t.check_constraint "requested_engine::text = ANY (ARRAY['prophet'::character varying::text, 'chronos'::character varying::text, 'linear'::character varying::text])", name: "finance_forecast_snapshots_requested_engine"
    t.check_constraint "starting_balance IS NULL OR starting_balance > '-10000000000000'::bigint::numeric AND starting_balance < '10000000000000'::bigint::numeric", name: "finance_forecast_snapshots_starting_balance"
  end

  create_table "finance_fx_snapshots", id: { type: :string, limit: 64 }, force: :cascade do |t|
    t.date "effective_on", null: false
    t.datetime "synchronized_at", null: false
    t.jsonb "payload", null: false
    t.index ["effective_on", "synchronized_at"], name: "index_fx_snapshots_as_of"
    t.check_constraint "length(id::text) = 64 AND (payload ->> 'id'::text) = id::text AND jsonb_typeof(payload -> 'rates'::text) = 'object'::text", name: "finance_fx_snapshot_shape"
  end

  create_table "finance_fx_sync_states", id: :string, force: :cascade do |t|
    t.jsonb "details", null: false
  end

  create_table "finance_insight_events", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "insight_id", null: false
    t.string "kind", null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "occurred_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["insight_id", "kind"], name: "index_finance_insight_events_on_insight_and_kind"
    t.index ["insight_id"], name: "index_finance_insight_events_on_insight_id"
    t.index ["user_id", "insight_id", "occurred_at"], name: "index_finance_insight_events_on_user_and_insight"
    t.index ["user_id"], name: "index_finance_insight_events_on_user_id"
    t.check_constraint "kind::text = ANY (ARRAY['displayed'::character varying::text, 'opened'::character varying::text, 'evidence_reviewed'::character varying::text, 'action_initiated'::character varying::text, 'action_completed'::character varying::text, 'action_failed'::character varying::text, 'deferred'::character varying::text, 'dismissed'::character varying::text, 'restored'::character varying::text, 'outcome_observed'::character varying::text, 'outcome_verified'::character varying::text])", name: "finance_insight_events_kind"
  end

  create_table "finance_insights", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "source", null: false
    t.jsonb "content", default: {}, null: false
    t.datetime "generated_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "kind", default: "general", null: false
    t.string "category", limit: 40
    t.string "priority", limit: 10, default: "medium", null: false
    t.decimal "confidence", precision: 5, scale: 4
    t.jsonb "evidence", default: {}, null: false
    t.jsonb "impact", default: {}, null: false
    t.jsonb "data_freshness", default: {}, null: false
    t.jsonb "generation_meta", default: {}, null: false
    t.string "action_state", limit: 20, default: "new", null: false
    t.string "outcome_state", limit: 20, default: "pending", null: false
    t.index ["user_id", "action_state", "generated_at"], name: "index_finance_insights_on_user_id_and_action_state"
    t.index ["user_id", "generated_at"], name: "index_finance_insights_on_user_id_and_generated_at"
    t.index ["user_id", "kind", "generated_at"], name: "index_finance_insights_on_user_id_and_kind_and_generated_at"
    t.index ["user_id", "priority", "generated_at"], name: "index_finance_insights_on_user_id_and_priority"
    t.check_constraint "action_state::text = ANY (ARRAY['new'::character varying::text, 'reviewed'::character varying::text, 'action_initiated'::character varying::text, 'action_completed'::character varying::text, 'action_failed'::character varying::text, 'deferred'::character varying::text, 'dismissed'::character varying::text, 'restored'::character varying::text])", name: "finance_insights_action_state"
    t.check_constraint "confidence IS NULL OR confidence >= 0::numeric AND confidence <= 1::numeric", name: "finance_insights_confidence_range"
    t.check_constraint "outcome_state::text = ANY (ARRAY['pending'::character varying::text, 'observed'::character varying::text, 'verified'::character varying::text])", name: "finance_insights_outcome_state"
    t.check_constraint "priority::text = ANY (ARRAY['high'::character varying::text, 'medium'::character varying::text, 'low'::character varying::text])", name: "finance_insights_priority"
  end

  create_table "finance_institution_connections", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "institution_ref", limit: 160, null: false
    t.string "institution_name", limit: 160
    t.string "institution_country", limit: 2
    t.string "institution_category", limit: 40
    t.string "provider_key", limit: 40, null: false
    t.string "status", limit: 16, default: "pending", null: false
    t.string "external_item_id", limit: 160
    t.string "access_token"
    t.string "refresh_token"
    t.jsonb "consent_scope", default: {}, null: false
    t.datetime "consent_recorded_at"
    t.datetime "last_synced_at"
    t.string "health_status", limit: 16, default: "unknown", null: false
    t.string "last_error", limit: 500
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["id", "user_id"], name: "index_finance_institution_connections_on_id_and_owner", unique: true
    t.index ["user_id", "institution_ref"], name: "index_finance_institution_connections_active_owner_institution", unique: true, where: "((status)::text = ANY (ARRAY[('pending'::character varying)::text, ('connected'::character varying)::text]))"
    t.index ["user_id", "status"], name: "index_finance_institution_connections_on_user_id_and_status"
    t.check_constraint "health_status::text = ANY (ARRAY['unknown'::character varying::text, 'healthy'::character varying::text, 'degraded'::character varying::text, 'error'::character varying::text, 'revoked'::character varying::text])", name: "finance_institution_connections_health_status"
    t.check_constraint "status::text = ANY (ARRAY['pending'::character varying::text, 'connected'::character varying::text, 'error'::character varying::text, 'revoked'::character varying::text])", name: "finance_institution_connections_status"
  end

  create_table "finance_journal_dirty_sources", force: :cascade do |t|
    t.bigint "book_id", null: false
    t.string "source_type", limit: 60, null: false
    t.bigint "source_id", null: false
    t.integer "attempts", default: 0, null: false
    t.datetime "retry_at"
    t.string "last_error", limit: 120
    t.datetime "created_at", default: -> { "CURRENT_TIMESTAMP" }, null: false
    t.index ["book_id", "id"], name: "index_finance_journal_dirty_sources_on_book_and_id"
  end

  create_table "finance_journal_entries", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "book_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "functional_currency", limit: 3, null: false
    t.date "recognition_date", null: false
    t.date "posting_date", null: false
    t.string "entry_type", null: false
    t.string "status", default: "posted", null: false
    t.string "source_type", limit: 60
    t.bigint "source_id"
    t.string "source_key", limit: 120, null: false
    t.bigint "reverses_entry_id"
    t.string "memo", limit: 300
    t.string "created_by", default: "system", null: false
    t.datetime "created_at", null: false
    t.string "source_fingerprint", limit: 64
    t.index ["book_id", "source_key"], name: "index_finance_journal_entries_on_book_id_and_source_key", unique: true
    t.index ["book_id"], name: "index_finance_journal_entries_on_book_id"
    t.index ["id", "user_id"], name: "index_finance_journal_entries_on_id_and_owner", unique: true
    t.index ["reverses_entry_id"], name: "index_finance_journal_entries_on_reverses_entry_id", unique: true, where: "(reverses_entry_id IS NOT NULL)"
    t.index ["source_type", "source_id"], name: "index_finance_journal_entries_on_source_type_and_source_id"
    t.index ["uuid"], name: "index_finance_journal_entries_on_uuid", unique: true
    t.check_constraint "entry_type::text = ANY (ARRAY['transaction'::character varying::text, 'settlement'::character varying::text, 'repayment'::character varying::text, 'transfer'::character varying::text, 'accrual'::character varying::text, 'receipt'::character varying::text, 'revaluation'::character varying::text, 'adjustment'::character varying::text, 'reversal'::character varying::text, 'opening'::character varying::text])", name: "finance_journal_entries_type"
    t.check_constraint "reverses_entry_id IS NULL OR reverses_entry_id <> id", name: "finance_journal_entries_reverses_other"
    t.check_constraint "status::text = ANY (ARRAY['posted'::character varying::text, 'reversed'::character varying::text])", name: "finance_journal_entries_status"
  end

  create_table "finance_journal_lines", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "journal_entry_id", null: false
    t.bigint "ledger_account_id", null: false
    t.bigint "account_currency_ledger_id"
    t.decimal "functional_amount", precision: 28, scale: 4, null: false
    t.decimal "native_amount", precision: 28, scale: 4, null: false
    t.string "native_currency", limit: 3, null: false
    t.decimal "accounting_exchange_rate", precision: 30, scale: 12
    t.string "exchange_rate_reference", limit: 160
    t.string "memo", limit: 200
    t.datetime "created_at", null: false
    t.index ["account_currency_ledger_id", "user_id"], name: "index_finance_journal_lines_on_currency_ledger_owner", where: "(account_currency_ledger_id IS NOT NULL)"
    t.index ["journal_entry_id"], name: "index_finance_journal_lines_on_journal_entry_id"
    t.index ["ledger_account_id"], name: "index_finance_journal_lines_on_ledger_account_id"
    t.check_constraint "accounting_exchange_rate IS NULL OR accounting_exchange_rate > 0::numeric", name: "finance_journal_lines_rate"
    t.check_constraint "functional_amount <> 0::numeric OR native_amount <> 0::numeric", name: "finance_journal_lines_nonzero"
  end

  create_table "finance_journal_states", force: :cascade do |t|
    t.bigint "book_id", null: false
    t.datetime "audited_at"
    t.string "audited_revision", limit: 80
    t.integer "audits", default: 0, null: false
    t.integer "drift_found", default: 0, null: false
    t.datetime "last_drift_at"
    t.jsonb "last_drift"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["book_id"], name: "index_finance_journal_states_on_book_id", unique: true
  end

  create_table "finance_knowledge_revisions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "version", null: false
    t.integer "schema_version", default: 1, null: false
    t.string "match_key", limit: 80, null: false
    t.bigint "category_id"
    t.string "state", limit: 12, null: false
    t.string "source", limit: 32, null: false
    t.bigint "evidence", default: [], null: false, array: true
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.bigint "origin_usage_event_id"
    t.index ["user_id", "created_at"], name: "index_knowledge_layer_metrics", where: "(origin_usage_event_id IS NOT NULL)"
    t.index ["user_id", "match_key", "version"], name: "index_knowledge_key_revision", unique: true
    t.index ["user_id", "version"], name: "index_finance_knowledge_revisions_on_user_id_and_version", unique: true
    t.index ["user_id"], name: "index_finance_knowledge_revisions_on_user_id"
    t.check_constraint "(state::text = ANY (ARRAY['candidate'::character varying::text, 'validated'::character varying::text, 'shadow'::character varying::text, 'active'::character varying::text, 'revoked'::character varying::text, 'expired'::character varying::text])) AND cardinality(evidence) <= 3 AND version > 0", name: "finance_knowledge_revision_shape"
    t.check_constraint "category_id IS NOT NULL AND match_key::text ~ '^[a-z][a-z &''-]{2,78}[a-z]$'::text OR category_id IS NULL AND (match_key::text = ANY (ARRAY['pattern/net_outflow'::text, 'pattern/spending_growth'::text, 'pattern/net_cash_flow_underestimate'::text, 'pattern/net_cash_flow_overestimate'::text, 'pattern/scenario_net_underestimate'::text, 'pattern/scenario_net_overestimate'::text]))", name: "finance_knowledge_capability"
  end

  create_table "finance_learning_events", force: :cascade do |t|
    t.bigint "learning_scope_id", null: false
    t.bigint "cursor", null: false
    t.string "kind", null: false
    t.integer "quantity", default: 1, null: false
    t.datetime "created_at", null: false
    t.index ["learning_scope_id", "cursor"], name: "index_finance_learning_events_on_learning_scope_id_and_cursor", unique: true
    t.index ["learning_scope_id"], name: "index_finance_learning_events_on_learning_scope_id"
    t.check_constraint "cursor > 0 AND quantity > 0", name: "finance_learning_evidence_bounds"
  end

  create_table "finance_learning_queues", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.datetime "due_at", null: false
    t.datetime "checked_at"
    t.bigint "processed_version", default: 0, null: false
    t.integer "failures", default: 0, null: false
    t.string "authorization", limit: 64
    t.datetime "authorization_expires_at"
    t.datetime "next_nomination_at"
    t.index ["due_at", "user_id"], name: "index_finance_learning_queues_on_due_at_and_user_id"
    t.index ["next_nomination_at"], name: "index_finance_learning_queues_on_next_nomination_at", where: "(\"authorization\" IS NOT NULL)"
    t.index ["user_id"], name: "index_finance_learning_queues_on_user_id", unique: true
  end

  create_table "finance_learning_runs", id: :uuid, default: nil, force: :cascade do |t|
    t.bigint "learning_scope_id", null: false
    t.bigint "actor_id"
    t.uuid "request_id", null: false
    t.string "source", null: false
    t.string "status", null: false
    t.datetime "started_at", null: false
    t.datetime "heartbeat_at", null: false
    t.datetime "completed_at"
    t.bigint "from_cursor", null: false
    t.bigint "to_cursor", null: false
    t.bigint "knowledge_version"
    t.string "proposal_digest", limit: 64
    t.bigint "usage_event_id"
    t.bigint "cost_micros", default: 0
    t.jsonb "candidates", default: [], null: false
    t.jsonb "statistics", default: {}, null: false
    t.jsonb "published_rules", default: [], null: false
    t.string "catalog_digest"
    t.index ["learning_scope_id", "request_id"], name: "idx_on_learning_scope_id_request_id_b990048d32", unique: true
    t.index ["learning_scope_id", "started_at"], name: "idx_on_learning_scope_id_started_at_b43febb311"
    t.index ["learning_scope_id"], name: "index_finance_learning_runs_on_learning_scope_id"
    t.check_constraint "(source::text = 'local'::text AND actor_id IS NOT NULL OR source::text = 'cloud'::text AND actor_id IS NULL) AND (status::text = ANY (ARRAY['running'::character varying::text, 'succeeded'::character varying::text, 'partial'::character varying::text, 'expired'::character varying::text, 'cancelled'::character varying::text, 'failed'::character varying::text, 'rolled_back'::character varying::text])) AND from_cursor <= to_cursor", name: "finance_learning_run_shape"
  end

  create_table "finance_learning_scopes", force: :cascade do |t|
    t.string "scope_key", null: false
    t.bigint "learning_queue_id"
    t.datetime "last_successful_local_learning_at"
    t.datetime "last_successful_cloud_learning_at"
    t.datetime "last_successful_learning_at"
    t.datetime "next_cloud_learning_due_at", default: -> { "(CURRENT_TIMESTAMP + 'PT168H'::interval)" }, null: false
    t.integer "learning_interval_seconds", default: 604800, null: false
    t.uuid "active_learning_run_id"
    t.string "active_learning_source"
    t.datetime "learning_lease_expires_at"
    t.datetime "retry_at"
    t.bigint "knowledge_version", default: 0, null: false
    t.bigint "last_processed_evidence_cursor", default: 0, null: false
    t.bigint "evidence_cursor", default: 0, null: false
    t.boolean "cloud_fallback_enabled", default: true, null: false
    t.string "catalog_digest"
    t.jsonb "published_rules", default: [], null: false
    t.datetime "published_until"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["learning_queue_id"], name: "index_finance_learning_scopes_on_learning_queue_id", unique: true
    t.index ["next_cloud_learning_due_at", "id"], name: "finance_learning_due", where: "(cloud_fallback_enabled AND (evidence_cursor > last_processed_evidence_cursor))"
    t.index ["scope_key"], name: "index_finance_learning_scopes_on_scope_key", unique: true
    t.check_constraint "active_learning_run_id IS NULL AND active_learning_source IS NULL AND learning_lease_expires_at IS NULL OR active_learning_run_id IS NOT NULL AND active_learning_source IS NOT NULL AND (active_learning_source::text = ANY (ARRAY['local'::character varying::text, 'cloud'::character varying::text])) AND learning_lease_expires_at IS NOT NULL", name: "finance_learning_lease_shape"
    t.check_constraint "learning_interval_seconds >= 3600 AND learning_interval_seconds <= 7776000 AND last_processed_evidence_cursor >= 0 AND last_processed_evidence_cursor <= evidence_cursor", name: "finance_learning_cursor_limits"
    t.check_constraint "scope_key::text = 'global'::text AND learning_queue_id IS NULL OR scope_key::text ~~ 'tenant/%'::text AND learning_queue_id IS NOT NULL", name: "finance_learning_scope_owner"
  end

  create_table "finance_ledger_accounts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "book_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "code", limit: 20, null: false
    t.string "name", limit: 120, null: false
    t.string "account_class", null: false
    t.string "system_key", limit: 80
    t.bigint "bank_account_id"
    t.string "currency", limit: 3
    t.bigint "parent_id"
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["book_id", "code"], name: "index_finance_ledger_accounts_on_book_id_and_code", unique: true
    t.index ["book_id", "system_key"], name: "index_finance_ledger_accounts_on_book_id_and_system_key", unique: true, where: "(system_key IS NOT NULL)"
    t.index ["book_id"], name: "index_finance_ledger_accounts_on_book_id"
    t.index ["id", "user_id"], name: "index_finance_ledger_accounts_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_ledger_accounts_on_uuid", unique: true
    t.check_constraint "account_class::text = ANY (ARRAY['asset'::character varying::text, 'liability'::character varying::text, 'equity'::character varying::text, 'income'::character varying::text, 'expense'::character varying::text])", name: "finance_ledger_accounts_class"
  end

  create_table "finance_loan_rate_periods", force: :cascade do |t|
    t.bigint "profile_id", null: false
    t.date "effective_on"
    t.decimal "annual_rate", null: false
    t.string "source"
    t.string "note"
    t.index ["profile_id", "effective_on"], name: "index_finance_loan_rate_periods_on_profile_id_and_effective_on", unique: true
    t.index ["profile_id"], name: "index_finance_loan_rate_periods_on_profile_id"
    t.index ["profile_id"], name: "one_undated_rate_per_loan_profile", unique: true, where: "(effective_on IS NULL)"
    t.check_constraint "annual_rate >= 0::numeric AND annual_rate < 100::numeric", name: "loan_rate_period_valid_rate"
  end

  create_table "finance_loan_servicing_profiles", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "bank_account_id", null: false
    t.string "day_count", null: false
    t.decimal "fees", precision: 15, scale: 2
    t.decimal "escrow", precision: 15, scale: 2
    t.integer "version", null: false
    t.index ["bank_account_id"], name: "index_finance_loan_servicing_profiles_on_bank_account_id", unique: true
  end

  create_table "finance_loan_terms", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "bank_account_id", null: false
    t.string "lender", limit: 100
    t.string "loan_type", limit: 30
    t.decimal "original_principal", precision: 15, scale: 2
    t.decimal "contractual_rate", precision: 9, scale: 6
    t.decimal "apr", precision: 9, scale: 6
    t.string "rate_type", limit: 10
    t.string "payment_frequency", limit: 20
    t.decimal "scheduled_payment", precision: 15, scale: 2
    t.date "origination_on"
    t.date "maturity_on"
    t.date "next_payment_on"
    t.integer "term_months"
    t.integer "interest_only_months"
    t.decimal "balloon_amount", precision: 15, scale: 2
    t.decimal "fees", precision: 15, scale: 2
    t.string "prepayment_terms", limit: 200
    t.string "collateral", limit: 200
    t.string "status", limit: 20, default: "active", null: false
    t.text "note"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "bank_account_id"], name: "index_finance_loan_terms_on_user_id_and_bank_account_id", unique: true
    t.check_constraint "(contractual_rate IS NULL OR contractual_rate >= 0::numeric AND contractual_rate < 100::numeric) AND (apr IS NULL OR apr >= 0::numeric AND apr < 100::numeric)", name: "finance_loan_terms_rates"
    t.check_constraint "(original_principal IS NULL OR original_principal >= 0::numeric) AND (scheduled_payment IS NULL OR scheduled_payment >= 0::numeric) AND (fees IS NULL OR fees >= 0::numeric) AND (balloon_amount IS NULL OR balloon_amount >= 0::numeric)", name: "finance_loan_terms_amounts"
    t.check_constraint "(term_months IS NULL OR term_months >= 1 AND term_months <= 1200) AND (interest_only_months IS NULL OR interest_only_months >= 0 AND interest_only_months <= 1200)", name: "finance_loan_terms_terms"
    t.check_constraint "payment_frequency IS NULL OR (payment_frequency::text = ANY (ARRAY['weekly'::character varying::text, 'biweekly'::character varying::text, 'semimonthly'::character varying::text, 'monthly'::character varying::text, 'quarterly'::character varying::text, 'annually'::character varying::text]))", name: "finance_loan_terms_frequency"
    t.check_constraint "rate_type IS NULL OR (rate_type::text = ANY (ARRAY['fixed'::character varying::text, 'variable'::character varying::text]))", name: "finance_loan_terms_rate_type"
    t.check_constraint "status::text = ANY (ARRAY['active'::character varying::text, 'paid_off'::character varying::text, 'refinanced'::character varying::text, 'closed'::character varying::text])", name: "finance_loan_terms_status"
  end

  create_table "finance_local_database_audits", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "device_id", limit: 36
    t.string "database_id", limit: 36
    t.string "event", limit: 40, null: false
    t.jsonb "details", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["user_id"], name: "index_finance_local_database_audits_on_user_id"
  end

  create_table "finance_local_database_reports", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "device_id", limit: 36, null: false
    t.string "database_id", limit: 36, null: false
    t.string "name", limit: 60
    t.bigint "size_bytes"
    t.integer "statement_count"
    t.integer "transaction_count"
    t.integer "rule_count"
    t.date "period_start"
    t.date "period_end"
    t.datetime "modified_at"
    t.datetime "opened_at"
    t.bigint "sequence", null: false
    t.datetime "reported_at", null: false
    t.datetime "deleted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "status", limit: 16, default: "active", null: false
    t.string "status_reason", limit: 40
    t.datetime "status_changed_at"
    t.datetime "synced_at"
    t.index ["user_id", "database_id"], name: "index_local_database_reports_on_owner_database"
    t.index ["user_id", "device_id", "database_id"], name: "index_local_database_reports_on_owner_device_database", unique: true
  end

  create_table "finance_local_devices", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "device_id", limit: 36, null: false
    t.string "name", limit: 80
    t.bigint "purged_through", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "platform", limit: 16
    t.string "label", limit: 80
    t.datetime "last_reported_at"
    t.index ["user_id", "device_id"], name: "index_finance_local_devices_on_user_id_and_device_id", unique: true
  end

  create_table "finance_market_prices", force: :cascade do |t|
    t.string "asset_id", limit: 20, null: false
    t.string "vs_currency", limit: 10, null: false
    t.decimal "price", precision: 30, scale: 10, null: false
    t.string "source", limit: 40, null: false
    t.datetime "fetched_at", null: false
    t.boolean "stale", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["asset_id", "vs_currency"], name: "index_finance_market_prices_on_asset_id_and_vs_currency", unique: true
    t.check_constraint "price > 0::numeric", name: "finance_market_prices_price_positive"
  end

  create_table "finance_materialization_epochs", force: :cascade do |t|
    t.string "reason", limit: 120, null: false
    t.datetime "created_at", default: -> { "CURRENT_TIMESTAMP" }, null: false
  end

  create_table "finance_materialization_events", force: :cascade do |t|
    t.bigint "user_id"
    t.string "kind", limit: 32, null: false
    t.string "reader", limit: 48
    t.jsonb "details", default: {}, null: false
    t.datetime "created_at", default: -> { "CURRENT_TIMESTAMP" }, null: false
    t.index ["kind", "created_at"], name: "index_finance_materialization_events_on_kind"
    t.index ["user_id", "created_at"], name: "index_finance_materialization_events_on_owner"
  end

  create_table "finance_materialization_states", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "epoch", null: false
    t.string "engine_version", limit: 64, null: false
    t.bigint "revision", default: 0, null: false
    t.jsonb "revisions", default: {}, null: false
    t.datetime "built_at", null: false
    t.datetime "refreshed_at", null: false
    t.integer "build_count", default: 0, null: false
    t.integer "refresh_count", default: 0, null: false
    t.integer "repair_count", default: 0, null: false
    t.datetime "verified_at"
    t.string "verified_status", limit: 16
    t.datetime "repaired_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_finance_materialization_states_on_owner", unique: true
  end

  create_table "finance_merchant_rules", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "merchant_key", null: false
    t.boolean "income", default: false, null: false
    t.string "category", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "merchant_key", "income"], name: "index_finance_merchant_rules_on_user_merchant_direction", unique: true
  end

  create_table "finance_merchants", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 60, null: false
    t.text "note"
    t.integer "sort_order", default: 0, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_merchants_on_user_and_lower_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_merchants_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_merchants_on_uuid", unique: true
  end

  create_table "finance_module_preference_mutations", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "mutation_id", null: false
    t.uuid "device_id", null: false
    t.string "request_hash", limit: 64, null: false
    t.jsonb "result", null: false
    t.datetime "created_at", null: false
    t.index ["user_id", "mutation_id"], name: "index_finance_module_preference_mutations_on_user_and_id", unique: true
  end

  create_table "finance_module_preferences", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "module_key", limit: 40, null: false
    t.boolean "enabled", null: false
    t.bigint "revision", default: 1, null: false
    t.datetime "changed_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "updated_by_device_id"
    t.index ["user_id", "module_key"], name: "index_finance_module_preferences_one_per_module", unique: true
    t.check_constraint "module_key::text ~ '^[a-z_]{2,40}$'::text", name: "finance_module_preferences_key_format"
    t.check_constraint "revision > 0", name: "finance_module_preferences_revision"
  end

  create_table "finance_organize_runs", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "status", default: "preview", null: false
    t.string "engine", default: "rules", null: false
    t.jsonb "proposals", default: [], null: false
    t.uuid "batch_id"
    t.datetime "applied_at"
    t.datetime "undone_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_finance_organize_runs_on_user_id"
    t.index ["uuid"], name: "index_finance_organize_runs_on_uuid", unique: true
    t.check_constraint "status::text = ANY (ARRAY['preview'::character varying::text, 'applied'::character varying::text, 'undone'::character varying::text, 'discarded'::character varying::text])", name: "finance_organize_runs_status"
  end

  create_table "finance_payment_instruments", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "bank_account_id", null: false
    t.string "instrument_type", default: "physical_card", null: false
    t.string "label", limit: 60
    t.string "last4", limit: 4
    t.string "identity_key"
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["bank_account_id"], name: "index_finance_payment_instruments_on_bank_account_id"
    t.index ["id", "user_id"], name: "index_finance_payment_instruments_on_id_and_owner", unique: true
    t.index ["user_id", "identity_key"], name: "index_finance_payment_instruments_identity", unique: true, where: "(identity_key IS NOT NULL)"
    t.index ["uuid"], name: "index_finance_payment_instruments_on_uuid", unique: true
    t.check_constraint "identity_key IS NULL OR identity_key::text ~ '^[0-9a-f]{64}$'::text", name: "finance_payment_instruments_identity_key"
    t.check_constraint "instrument_type::text = ANY (ARRAY['physical_card'::character varying::text, 'virtual_card'::character varying::text, 'digital_wallet'::character varying::text, 'other'::character varying::text])", name: "finance_payment_instruments_type"
    t.check_constraint "last4 IS NULL OR last4::text ~ '^[0-9]{4}$'::text", name: "finance_payment_instruments_last4"
  end

  create_table "finance_pending_accounting_posts", force: :cascade do |t|
    t.bigint "book_id", null: false
    t.string "source_type", null: false
    t.bigint "source_id", null: false
    t.date "rate_on", null: false
    t.index ["book_id", "source_type", "source_id"], name: "idx_on_book_id_source_type_source_id_d7c2e221cd", unique: true
    t.index ["rate_on"], name: "index_finance_pending_accounting_posts_on_rate_on"
  end

  create_table "finance_profiles", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "currency", default: "USD", null: false
    t.decimal "current_balance", precision: 15, scale: 2, default: "0.0", null: false
    t.string "tax_country", default: "United States"
    t.string "tax_profile", default: "personal"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "balance_source"
    t.date "balance_as_of"
    t.decimal "cash_on_hand", precision: 15, scale: 2, default: "0.0", null: false
    t.date "cash_on_hand_on"
    t.jsonb "assistant_state", default: {}, null: false
    t.index ["user_id"], name: "index_finance_profiles_on_user_id", unique: true
  end

  create_table "finance_projects", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 60, null: false
    t.text "note"
    t.integer "sort_order", default: 0, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_projects_on_user_and_lower_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_projects_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_projects_on_uuid", unique: true
  end

  create_table "finance_receipt_matches", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "receipt_id", null: false
    t.bigint "transaction_id", null: false
    t.string "status", default: "suggested", null: false
    t.string "level", null: false
    t.integer "score", default: 0, null: false
    t.jsonb "reasons", default: [], null: false
    t.uuid "group_key"
    t.string "decided_by", default: "auto", null: false
    t.datetime "decided_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["receipt_id", "transaction_id"], name: "index_finance_receipt_matches_pair", unique: true
    t.index ["transaction_id"], name: "index_finance_receipt_matches_one_receipt", unique: true, where: "((status)::text = 'confirmed'::text)"
    t.index ["user_id", "status"], name: "index_finance_receipt_matches_on_owner_status"
    t.index ["uuid"], name: "index_finance_receipt_matches_on_uuid", unique: true
    t.check_constraint "NOT (status::text = 'confirmed'::text AND decided_by::text = 'auto'::text AND level::text <> 'exact'::text)", name: "finance_receipt_matches_auto_exact"
    t.check_constraint "decided_by::text = ANY (ARRAY['user'::character varying::text, 'auto'::character varying::text])", name: "finance_receipt_matches_decided_by"
    t.check_constraint "jsonb_typeof(reasons) = 'array'::text", name: "finance_receipt_matches_reasons"
    t.check_constraint "level::text = ANY (ARRAY['exact'::character varying::text, 'probable'::character varying::text, 'ambiguous'::character varying::text, 'manual'::character varying::text])", name: "finance_receipt_matches_level"
    t.check_constraint "score >= 0 AND score <= 100", name: "finance_receipt_matches_score"
    t.check_constraint "status::text = 'suggested'::text OR decided_at IS NOT NULL", name: "finance_receipt_matches_decided"
    t.check_constraint "status::text = ANY (ARRAY['suggested'::character varying::text, 'confirmed'::character varying::text, 'rejected'::character varying::text])", name: "finance_receipt_matches_status"
  end

  create_table "finance_receipts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "source", default: "upload", null: false
    t.string "status", default: "needs_review", null: false
    t.string "client_request_id", limit: 100
    t.string "filename", limit: 255
    t.string "content_type", limit: 100
    t.bigint "byte_size"
    t.string "sha256", limit: 64
    t.string "extraction_engine", limit: 60
    t.text "ocr_text"
    t.jsonb "extraction", default: {}, null: false
    t.jsonb "issues", default: [], null: false
    t.string "merchant_name", limit: 200
    t.date "purchased_on"
    t.string "purchased_at_time", limit: 5
    t.decimal "total", precision: 15, scale: 2
    t.decimal "subtotal", precision: 15, scale: 2
    t.decimal "tax", precision: 15, scale: 2
    t.decimal "tip", precision: 15, scale: 2
    t.decimal "discount", precision: 15, scale: 2
    t.string "currency", limit: 3
    t.string "direction", default: "purchase", null: false
    t.string "payment_method", limit: 20
    t.string "card_last4", limit: 4
    t.string "receipt_number", limit: 64
    t.string "category"
    t.jsonb "line_items", default: [], null: false
    t.jsonb "confirmed_fields", default: [], null: false
    t.datetime "reviewed_at"
    t.bigint "bank_account_id"
    t.bigint "transaction_id"
    t.bigint "duplicate_of_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["duplicate_of_id"], name: "index_finance_receipts_on_duplicate_of_id", where: "(duplicate_of_id IS NOT NULL)"
    t.index ["id", "user_id"], name: "index_finance_receipts_on_id_and_owner", unique: true
    t.index ["transaction_id"], name: "index_finance_receipts_one_entry", unique: true, where: "(transaction_id IS NOT NULL)"
    t.index ["user_id", "client_request_id"], name: "index_finance_receipts_idempotency", unique: true, where: "(client_request_id IS NOT NULL)"
    t.index ["user_id", "sha256"], name: "index_finance_receipts_one_file", unique: true, where: "(sha256 IS NOT NULL)"
    t.index ["user_id", "status", "purchased_on"], name: "index_finance_receipts_on_owner_status_date"
    t.index ["uuid"], name: "index_finance_receipts_on_uuid", unique: true
    t.check_constraint "(status::text = ANY (ARRAY['duplicate'::character varying::text, 'possible_duplicate'::character varying::text])) = (duplicate_of_id IS NOT NULL)", name: "finance_receipts_duplicate_status"
    t.check_constraint "(total IS NULL OR total >= 0::numeric AND total < '10000000000000'::bigint::numeric) AND (subtotal IS NULL OR abs(subtotal) < '10000000000000'::bigint::numeric) AND (tax IS NULL OR abs(tax) < '10000000000000'::bigint::numeric) AND (tip IS NULL OR tip >= 0::numeric AND tip < '10000000000000'::bigint::numeric) AND (discount IS NULL OR discount >= 0::numeric AND discount < '10000000000000'::bigint::numeric)", name: "finance_receipts_money"
    t.check_constraint "byte_size IS NULL OR byte_size > 0 AND byte_size <= 10485760", name: "finance_receipts_byte_size"
    t.check_constraint "card_last4 IS NULL OR card_last4::text ~ '^[0-9]{4}$'::text", name: "finance_receipts_card_last4"
    t.check_constraint "currency IS NULL OR currency::text ~ '^[A-Z]{3}$'::text", name: "finance_receipts_currency"
    t.check_constraint "direction::text = ANY (ARRAY['purchase'::character varying::text, 'refund'::character varying::text])", name: "finance_receipts_direction"
    t.check_constraint "duplicate_of_id IS NULL OR duplicate_of_id <> id", name: "finance_receipts_not_own_duplicate"
    t.check_constraint "jsonb_typeof(extraction) = 'object'::text AND jsonb_typeof(issues) = 'array'::text AND jsonb_typeof(line_items) = 'array'::text AND jsonb_typeof(confirmed_fields) = 'array'::text", name: "finance_receipts_json_shapes"
    t.check_constraint "payment_method IS NULL OR (payment_method::text = ANY (ARRAY['card'::character varying::text, 'cash'::character varying::text, 'mobile'::character varying::text, 'other'::character varying::text]))", name: "finance_receipts_payment_method"
    t.check_constraint "purchased_at_time IS NULL OR purchased_at_time::text ~ '^[0-2][0-9]:[0-5][0-9]$'::text", name: "finance_receipts_time"
    t.check_constraint "sha256 IS NULL OR sha256::text ~ '^[0-9a-f]{64}$'::text", name: "finance_receipts_sha256"
    t.check_constraint "source::text = ANY (ARRAY['camera'::character varying::text, 'upload'::character varying::text, 'shortcut'::character varying::text, 'app'::character varying::text, 'email'::character varying::text, 'manual'::character varying::text])", name: "finance_receipts_source"
    t.check_constraint "status::text = ANY (ARRAY['needs_review'::character varying::text, 'possible_duplicate'::character varying::text, 'duplicate'::character varying::text, 'pending_bank_match'::character varying::text, 'cash'::character varying::text, 'matched'::character varying::text, 'dismissed'::character varying::text])", name: "finance_receipts_status"
  end

  create_table "finance_receivable_collection_events", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "invoice_id", null: false
    t.bigint "customer_id", null: false
    t.bigint "prediction_snapshot_id"
    t.string "kind", limit: 40, null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "occurred_at", null: false
    t.date "effective_on", null: false
    t.string "source", limit: 20, default: "user", null: false
    t.string "idempotency_key", limit: 100
    t.integer "schema_version", default: 1, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["invoice_id", "kind"], name: "index_finance_receivable_collection_events_on_invoice_and_kind"
    t.index ["user_id", "idempotency_key"], name: "index_finance_receivable_collection_events_on_owner_idempotency", unique: true, where: "(idempotency_key IS NOT NULL)"
    t.index ["user_id", "invoice_id", "occurred_at"], name: "index_finance_receivable_collection_events_on_owner_invoice"
    t.check_constraint "kind::text = ANY (ARRAY['recommendation_viewed'::character varying::text, 'recommendation_accepted'::character varying::text, 'recommendation_dismissed'::character varying::text, 'recommendation_rated_helpful'::character varying::text, 'recommendation_rated_not_helpful'::character varying::text, 'collection_action_executed'::character varying::text, 'payment_promise_recorded'::character varying::text, 'payment_promise_fulfilled'::character varying::text, 'payment_promise_missed'::character varying::text, 'payment_match_suggested'::character varying::text, 'payment_match_confirmed'::character varying::text, 'payment_match_rejected'::character varying::text, 'partial_payment_recorded'::character varying::text, 'full_payment_recorded'::character varying::text, 'invoice_disputed'::character varying::text, 'invoice_written_off'::character varying::text, 'payment_reversed'::character varying::text, 'outcome_corrected'::character varying::text, 'customer_information_corrected'::character varying::text])", name: "finance_receivable_collection_events_kind"
    t.check_constraint "source::text = ANY (ARRAY['user'::character varying::text, 'system'::character varying::text, 'scheduled_job'::character varying::text])", name: "finance_receivable_collection_events_source"
  end

  create_table "finance_receivable_customers", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 120, null: false
    t.text "note"
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_receivable_customers_on_owner_and_lower_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_receivable_customers_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_receivable_customers_on_uuid", unique: true
  end

  create_table "finance_receivable_invoices", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "customer_id", null: false
    t.string "number", limit: 60
    t.string "currency", limit: 3, null: false
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.date "issued_on", null: false
    t.date "due_on", null: false
    t.string "status", default: "open", null: false
    t.date "paid_on"
    t.date "collection_hold_until"
    t.string "hold_reason", limit: 20
    t.date "written_off_on"
    t.decimal "written_off_amount", precision: 15, scale: 2
    t.string "write_off_reason", limit: 200
    t.text "note"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.date "promised_payment_on"
    t.decimal "promised_payment_amount", precision: 15, scale: 2
    t.date "promise_recorded_on"
    t.index ["customer_id", "user_id"], name: "index_finance_receivable_invoices_on_customer_and_owner"
    t.index ["id", "user_id"], name: "index_finance_receivable_invoices_on_id_and_owner", unique: true
    t.index ["user_id", "status", "due_on"], name: "index_finance_receivable_invoices_on_owner_status_due"
    t.index ["uuid"], name: "index_finance_receivable_invoices_on_uuid", unique: true
    t.check_constraint "(promised_payment_on IS NULL) = (promise_recorded_on IS NULL)", name: "finance_receivable_invoices_promise_presence"
    t.check_constraint "(status::text = 'paid'::text) = (paid_on IS NOT NULL)", name: "finance_receivable_invoices_paid_on"
    t.check_constraint "(status::text = 'written_off'::text) = (written_off_on IS NOT NULL) AND (written_off_on IS NULL) = (written_off_amount IS NULL)", name: "finance_receivable_invoices_write_off"
    t.check_constraint "amount > 0::numeric AND amount < '10000000000000'::bigint::numeric", name: "finance_receivable_invoices_amount"
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_receivable_invoices_currency"
    t.check_constraint "due_on >= issued_on", name: "finance_receivable_invoices_dates"
    t.check_constraint "hold_reason IS NULL OR (hold_reason::text = ANY (ARRAY['dispute'::character varying::text, 'payment_plan'::character varying::text, 'other'::character varying::text]))", name: "finance_receivable_invoices_hold_reason"
    t.check_constraint "promised_payment_amount IS NULL OR promised_payment_amount > 0::numeric AND promised_payment_amount <= amount", name: "finance_receivable_invoices_promise_amount"
    t.check_constraint "status::text = ANY (ARRAY['open'::character varying::text, 'paid'::character varying::text, 'written_off'::character varying::text])", name: "finance_receivable_invoices_status"
    t.check_constraint "written_off_amount IS NULL OR written_off_amount > 0::numeric AND written_off_amount <= amount", name: "finance_receivable_invoices_write_off_amount"
  end

  create_table "finance_receivable_match_candidates", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "transaction_id", null: false
    t.bigint "invoice_id", null: false
    t.jsonb "evidence", default: {}, null: false
    t.decimal "score", precision: 5, scale: 4, null: false
    t.string "status", limit: 20, default: "suggested", null: false
    t.bigint "decided_by_id"
    t.datetime "decided_at"
    t.bigint "resulting_payment_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["invoice_id"], name: "index_finance_receivable_match_candidates_on_invoice"
    t.index ["transaction_id", "invoice_id"], name: "index_finance_receivable_match_candidates_tx_invoice", unique: true
    t.index ["user_id", "status"], name: "index_finance_receivable_match_candidates_on_owner_status"
    t.check_constraint "(status::text = 'confirmed'::text) = (resulting_payment_id IS NOT NULL) OR status::text = 'reversed'::text", name: "finance_receivable_match_candidates_confirmed_has_payment"
    t.check_constraint "score >= 0::numeric AND score <= 1::numeric", name: "finance_receivable_match_candidates_score"
    t.check_constraint "status::text = ANY (ARRAY['suggested'::character varying::text, 'confirmed'::character varying::text, 'rejected'::character varying::text, 'reviewed_later'::character varying::text, 'reversed'::character varying::text])", name: "finance_receivable_match_candidates_status"
  end

  create_table "finance_receivable_payments", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "invoice_id", null: false
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.date "received_on", null: false
    t.string "note", limit: 200
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.bigint "ledger_transaction_id"
    t.string "client_request_id", limit: 64
    t.index ["invoice_id", "user_id", "received_on"], name: "index_finance_receivable_payments_on_invoice_owner_date"
    t.index ["ledger_transaction_id"], name: "index_finance_receivable_payments_on_ledger_transaction_id", unique: true
    t.index ["user_id", "invoice_id", "client_request_id"], name: "index_finance_receivable_payments_on_client_request", unique: true, where: "(client_request_id IS NOT NULL)"
    t.index ["user_id", "received_on"], name: "index_finance_receivable_payments_on_owner_date"
    t.index ["uuid"], name: "index_finance_receivable_payments_on_uuid", unique: true
    t.check_constraint "amount > 0::numeric AND amount < '10000000000000'::bigint::numeric", name: "finance_receivable_payments_amount"
  end

  create_table "finance_receivable_prediction_feedbacks", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "invoice_id", null: false
    t.bigint "prediction_snapshot_id", null: false
    t.string "verdict", limit: 20, null: false
    t.jsonb "reasons", default: [], null: false
    t.text "note"
    t.datetime "created_at", null: false
    t.index ["prediction_snapshot_id"], name: "index_finance_receivable_prediction_feedbacks_on_snapshot"
    t.index ["user_id", "invoice_id", "created_at"], name: "index_finance_receivable_prediction_feedbacks_on_owner_invoice"
    t.check_constraint "jsonb_typeof(reasons) = 'array'::text", name: "finance_receivable_prediction_feedbacks_reasons_shape"
    t.check_constraint "verdict::text = ANY (ARRAY['looks_right'::character varying::text, 'too_high'::character varying::text, 'too_low'::character varying::text])", name: "finance_receivable_prediction_feedbacks_verdict"
  end

  create_table "finance_receivable_prediction_snapshots", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "invoice_id", null: false
    t.bigint "customer_id", null: false
    t.datetime "generated_at", null: false
    t.date "generated_on", null: false
    t.decimal "outstanding_amount", precision: 15, scale: 2, null: false
    t.string "currency", limit: 3, null: false
    t.date "due_on", null: false
    t.string "features_version", limit: 40, null: false
    t.jsonb "features", default: {}, null: false
    t.string "scorer_version", limit: 40, null: false
    t.decimal "probability_30", precision: 5, scale: 4
    t.decimal "probability_60", precision: 5, scale: 4
    t.decimal "probability_90", precision: 5, scale: 4
    t.date "expected_payment_on"
    t.decimal "expected_collection_amount", precision: 15, scale: 2
    t.decimal "estimated_loss_amount", precision: 15, scale: 2
    t.string "risk_level", limit: 10, null: false
    t.string "risk_basis", limit: 20, null: false
    t.string "confidence", limit: 20, null: false
    t.boolean "calibrated", default: false, null: false
    t.jsonb "evidence", default: {}, null: false
    t.datetime "created_at", null: false
    t.index ["id", "user_id"], name: "index_finance_receivable_prediction_snapshots_on_id_and_owner", unique: true
    t.index ["user_id", "generated_at"], name: "index_finance_receivable_snapshots_owner_generated"
    t.index ["user_id", "invoice_id", "generated_on"], name: "index_finance_receivable_snapshots_owner_invoice_day", unique: true
    t.check_constraint "confidence::text = ANY (ARRAY['insufficient_data'::character varying::text, 'low'::character varying::text, 'medium'::character varying::text, 'high'::character varying::text])", name: "finance_receivable_prediction_snapshots_confidence"
    t.check_constraint "currency::text ~ '^[A-Z]{3}$'::text", name: "finance_receivable_prediction_snapshots_currency"
    t.check_constraint "outstanding_amount > 0::numeric AND outstanding_amount < '10000000000000'::bigint::numeric", name: "finance_receivable_prediction_snapshots_amount"
    t.check_constraint "probability_30 IS NULL OR probability_30 >= 0::numeric AND probability_30 <= 1::numeric", name: "finance_receivable_prediction_snapshots_probability_30_range"
    t.check_constraint "probability_60 IS NULL OR probability_60 >= 0::numeric AND probability_60 <= 1::numeric", name: "finance_receivable_prediction_snapshots_probability_60_range"
    t.check_constraint "probability_90 IS NULL OR probability_90 >= 0::numeric AND probability_90 <= 1::numeric", name: "finance_receivable_prediction_snapshots_probability_90_range"
    t.check_constraint "risk_basis::text = ANY (ARRAY['model'::character varying::text, 'aging_only'::character varying::text])", name: "finance_receivable_prediction_snapshots_risk_basis"
    t.check_constraint "risk_level::text = ANY (ARRAY['low'::character varying::text, 'medium'::character varying::text, 'high'::character varying::text])", name: "finance_receivable_prediction_snapshots_risk_level"
  end

  create_table "finance_recurring_match_members", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "recurring_rule_id", null: false
    t.bigint "primary_transaction_id", null: false
    t.bigint "transaction_id", null: false
    t.index ["primary_transaction_id"], name: "idx_on_primary_transaction_id_8d701d4048"
    t.index ["recurring_rule_id"], name: "index_finance_recurring_match_members_on_recurring_rule_id"
    t.index ["transaction_id"], name: "index_finance_recurring_match_members_on_transaction_id", unique: true
  end

  create_table "finance_recurring_rules", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 60, null: false
    t.jsonb "template", default: {}, null: false
    t.string "frequency", null: false
    t.integer "interval", default: 1, null: false
    t.date "start_on", null: false
    t.date "end_on"
    t.date "next_on"
    t.boolean "auto_post", default: false, null: false
    t.boolean "paused", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["id", "user_id"], name: "index_finance_recurring_rules_on_id_and_owner", unique: true
    t.index ["user_id"], name: "index_finance_recurring_rules_on_user_id"
    t.index ["uuid"], name: "index_finance_recurring_rules_on_uuid", unique: true
    t.check_constraint "\"interval\" >= 1 AND \"interval\" <= 365", name: "finance_recurring_interval"
    t.check_constraint "frequency::text = ANY (ARRAY['daily'::character varying::text, 'weekly'::character varying::text, 'monthly'::character varying::text, 'yearly'::character varying::text])", name: "finance_recurring_frequency"
  end

  create_table "finance_report_definitions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", null: false
    t.string "kind", limit: 16, default: "report", null: false
    t.string "status", limit: 16, default: "saved", null: false
    t.string "title", limit: 160, null: false
    t.string "schema_version", limit: 32, null: false
    t.string "template_key", limit: 64
    t.integer "template_version"
    t.string "origin", limit: 16, default: "manual", null: false
    t.jsonb "definition", null: false
    t.integer "lock_version", default: 0, null: false
    t.datetime "last_opened_at"
    t.datetime "deleted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["id", "user_id"], name: "index_finance_report_definitions_on_id_and_owner", unique: true
    t.index ["user_id", "deleted_at", "updated_at"], name: "index_finance_report_definitions_owner_live"
    t.index ["user_id", "uuid"], name: "index_finance_report_definitions_on_user_id_and_uuid", unique: true
    t.check_constraint "kind::text = ANY (ARRAY['report'::character varying::text, 'template'::character varying::text])", name: "finance_report_definitions_kind"
    t.check_constraint "origin::text = ANY (ARRAY['system'::character varying::text, 'manual'::character varying::text, 'ai'::character varying::text, 'learned'::character varying::text])", name: "finance_report_definitions_origin"
    t.check_constraint "pg_column_size(definition) <= 262144", name: "finance_report_definitions_size"
    t.check_constraint "status::text = ANY (ARRAY['draft'::character varying::text, 'saved'::character varying::text])", name: "finance_report_definitions_status"
  end

  create_table "finance_report_exports", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", null: false
    t.bigint "report_definition_id"
    t.bigint "report_snapshot_id"
    t.string "title", limit: 160, null: false
    t.string "format", limit: 8, null: false
    t.string "scope", limit: 8, default: "report", null: false
    t.string "block_key", limit: 64
    t.string "filename", limit: 200, null: false
    t.bigint "byte_size"
    t.string "sha256", limit: 64
    t.string "status", limit: 12, null: false
    t.string "error_code", limit: 40
    t.string "platform", limit: 16, default: "web", null: false
    t.datetime "created_at", null: false
    t.index ["report_definition_id", "user_id"], name: "index_finance_report_exports_definition_owner"
    t.index ["report_snapshot_id", "user_id"], name: "index_finance_report_exports_snapshot_owner"
    t.index ["user_id", "created_at"], name: "index_finance_report_exports_on_user_id_and_created_at"
    t.index ["user_id", "uuid"], name: "index_finance_report_exports_on_user_id_and_uuid", unique: true
    t.check_constraint "byte_size IS NULL OR byte_size >= 0", name: "finance_report_exports_byte_size"
    t.check_constraint "format::text = ANY (ARRAY['pdf'::character varying::text, 'xlsx'::character varying::text, 'csv'::character varying::text, 'png'::character varying::text, 'svg'::character varying::text, 'html'::character varying::text, 'json'::character varying::text, 'docx'::character varying::text, 'pptx'::character varying::text, 'zip'::character varying::text])", name: "finance_report_exports_format"
    t.check_constraint "platform::text = ANY (ARRAY['web'::character varying::text, 'macos'::character varying::text, 'windows'::character varying::text, 'ios'::character varying::text, 'android'::character varying::text])", name: "finance_report_exports_platform"
    t.check_constraint "scope::text = ANY (ARRAY['report'::character varying::text, 'block'::character varying::text])", name: "finance_report_exports_scope"
    t.check_constraint "status::text = ANY (ARRAY['completed'::character varying::text, 'failed'::character varying::text])", name: "finance_report_exports_status"
  end

  create_table "finance_report_signals", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "signal", limit: 32, null: false
    t.boolean "explicit", default: false, null: false
    t.string "template_key", limit: 64
    t.uuid "report_uuid"
    t.string "visualization", limit: 32
    t.string "format", limit: 8
    t.string "request_fingerprint", limit: 64
    t.integer "level"
    t.string "capability", limit: 64
    t.string "platform", limit: 16, default: "web", null: false
    t.datetime "created_at", null: false
    t.index ["user_id", "created_at"], name: "index_finance_report_signals_on_user_id_and_created_at"
    t.index ["user_id", "request_fingerprint"], name: "index_finance_report_signals_owner_fingerprint", where: "(request_fingerprint IS NOT NULL)"
    t.check_constraint "level IS NULL OR level >= 0 AND level <= 3", name: "finance_report_signals_level"
    t.check_constraint "platform::text = ANY (ARRAY['web'::character varying::text, 'macos'::character varying::text, 'windows'::character varying::text, 'ios'::character varying::text, 'android'::character varying::text])", name: "finance_report_signals_platform"
    t.check_constraint "signal::text = ANY (ARRAY['template_selected'::character varying::text, 'report_generated'::character varying::text, 'report_modified'::character varying::text, 'visualization_changed'::character varying::text, 'report_saved'::character varying::text, 'report_exported'::character varying::text, 'report_rejected'::character varying::text, 'feedback_positive'::character varying::text, 'feedback_negative'::character varying::text, 'unsupported_request'::character varying::text])", name: "finance_report_signals_signal"
  end

  create_table "finance_report_snapshots", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", null: false
    t.bigint "report_definition_id"
    t.string "title", limit: 160, null: false
    t.date "period_start"
    t.date "period_end", null: false
    t.string "currency", limit: 3, null: false
    t.string "calculation_version", limit: 40, null: false
    t.string "facts_digest", limit: 64, null: false
    t.jsonb "definition", null: false
    t.jsonb "result", null: false
    t.jsonb "exchange_rates", default: [], null: false
    t.datetime "generated_at", null: false
    t.datetime "created_at", null: false
    t.index ["id", "user_id"], name: "index_finance_report_snapshots_on_id_and_owner", unique: true
    t.index ["report_definition_id", "user_id"], name: "index_finance_report_snapshots_definition_owner"
    t.index ["user_id", "generated_at"], name: "index_finance_report_snapshots_on_user_id_and_generated_at"
    t.index ["user_id", "uuid"], name: "index_finance_report_snapshots_on_user_id_and_uuid", unique: true
    t.check_constraint "period_start IS NULL OR period_start <= period_end", name: "finance_report_snapshots_period"
    t.check_constraint "pg_column_size(result) <= 4194304", name: "finance_report_snapshots_size"
  end

  create_table "finance_settlement_allocations", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "settlement_id", null: false
    t.bigint "transaction_id", null: false
    t.decimal "settled_amount", precision: 28, scale: 4, null: false
    t.decimal "original_amount", precision: 28, scale: 4
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "final"
    t.jsonb "prior_lifecycle"
    t.index ["settlement_id", "transaction_id"], name: "index_finance_settlement_allocations_pair", unique: true
    t.index ["transaction_id"], name: "index_finance_settlement_allocations_on_transaction_id"
    t.check_constraint "settled_amount <> 0::numeric", name: "finance_settlement_allocations_nonzero"
  end

  create_table "finance_settlements", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.bigint "bank_account_id", null: false
    t.bigint "account_currency_ledger_id", null: false
    t.decimal "settled_amount", precision: 28, scale: 4, null: false
    t.string "settled_currency", limit: 3, null: false
    t.date "settlement_date", null: false
    t.decimal "effective_fx_rate", precision: 30, scale: 12
    t.string "rate_from_currency", limit: 3
    t.string "rate_source", default: "none", null: false
    t.decimal "fee_amount", precision: 28, scale: 4
    t.string "status", default: "confirmed", null: false
    t.bigint "reverses_settlement_id"
    t.string "bank_reference", limit: 120
    t.bigint "source_statement_id"
    t.bigint "source_transaction_id"
    t.string "source_document_reference", limit: 200
    t.string "decided_by", default: "user", null: false
    t.string "fingerprint", limit: 64, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_currency_ledger_id"], name: "index_finance_settlements_on_account_currency_ledger_id"
    t.index ["bank_account_id"], name: "index_finance_settlements_on_bank_account_id"
    t.index ["id", "user_id"], name: "index_finance_settlements_on_id_and_owner", unique: true
    t.index ["reverses_settlement_id"], name: "index_finance_settlements_on_reverses_settlement_id", unique: true, where: "(reverses_settlement_id IS NOT NULL)"
    t.index ["source_statement_id"], name: "index_finance_settlements_on_source_statement_id", where: "(source_statement_id IS NOT NULL)"
    t.index ["source_transaction_id"], name: "index_finance_settlements_one_per_source_row", unique: true, where: "((source_transaction_id IS NOT NULL) AND ((status)::text = 'confirmed'::text))"
    t.index ["user_id", "fingerprint"], name: "index_finance_settlements_fingerprint", unique: true
    t.index ["uuid"], name: "index_finance_settlements_on_uuid", unique: true
    t.check_constraint "(rate_source::text = 'none'::text) = (effective_fx_rate IS NULL)", name: "finance_settlements_rate_presence"
    t.check_constraint "decided_by::text = ANY (ARRAY['user'::character varying::text, 'rule'::character varying::text, 'auto'::character varying::text, 'import'::character varying::text])", name: "finance_settlements_decided_by"
    t.check_constraint "effective_fx_rate IS NULL OR effective_fx_rate > 0::numeric AND rate_from_currency IS NOT NULL", name: "finance_settlements_rate_value"
    t.check_constraint "fee_amount IS NULL OR fee_amount >= 0::numeric", name: "finance_settlements_fee"
    t.check_constraint "rate_source::text = ANY (ARRAY['disclosed'::character varying::text, 'derived'::character varying::text, 'none'::character varying::text])", name: "finance_settlements_rate_source"
    t.check_constraint "reverses_settlement_id IS NULL OR reverses_settlement_id <> id", name: "finance_settlements_reverses_other"
    t.check_constraint "settled_amount <> 0::numeric", name: "finance_settlements_nonzero"
    t.check_constraint "status::text = ANY (ARRAY['confirmed'::character varying::text, 'reversed'::character varying::text])", name: "finance_settlements_status"
  end

  create_table "finance_sidebar_orders", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.jsonb "module_keys", default: [], null: false
    t.bigint "revision", default: 1, null: false
    t.datetime "changed_at", null: false
    t.uuid "updated_by_device_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "layout", default: {}, null: false
    t.index ["user_id"], name: "index_finance_sidebar_orders_on_user_id", unique: true
    t.check_constraint "jsonb_typeof(layout) = 'object'::text", name: "finance_sidebar_orders_layout_object"
    t.check_constraint "jsonb_typeof(module_keys) = 'array'::text", name: "finance_sidebar_orders_keys_array"
    t.check_constraint "revision > 0", name: "finance_sidebar_orders_revision"
  end

  create_table "finance_statement_drafts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "filename", null: false
    t.string "sha256", null: false
    t.string "currency", null: false
    t.jsonb "rows", default: [], null: false
    t.jsonb "warnings", default: [], null: false
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.decimal "closing_balance", precision: 15, scale: 2
    t.date "closing_balance_on"
    t.bigint "bank_account_id"
    t.date "balance_observed_on"
    t.jsonb "account_identity", default: {}, null: false
    t.index ["bank_account_id"], name: "index_finance_statement_drafts_on_bank_account_id"
    t.index ["expires_at"], name: "index_finance_statement_drafts_on_expires_at"
    t.index ["user_id"], name: "index_finance_statement_drafts_on_user_id"
  end

  create_table "finance_statements", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "filename", null: false
    t.string "currency", null: false
    t.string "sha256", null: false
    t.integer "transaction_count", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.decimal "closing_balance", precision: 15, scale: 2
    t.date "closing_balance_on"
    t.bigint "bank_account_id"
    t.date "balance_observed_on"
    t.index ["bank_account_id"], name: "index_finance_statements_on_bank_account_id"
    t.index ["id", "user_id"], name: "index_finance_statements_on_id_and_owner", unique: true
    t.index ["user_id", "sha256"], name: "index_finance_statements_on_user_id_and_sha256", unique: true
    t.check_constraint "sha256::text ~ '^[0-9a-f]{64}$'::text", name: "finance_statements_sha256"
    t.check_constraint "transaction_count > 0", name: "finance_statements_rows"
  end

  create_table "finance_tag_rule_suppressions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "tag_rule_id", null: false
    t.bigint "transaction_id", null: false
    t.datetime "created_at", null: false
    t.index ["tag_rule_id", "transaction_id"], name: "index_finance_tag_rule_suppressions_on_rule_transaction", unique: true
    t.index ["transaction_id"], name: "index_finance_tag_rule_suppressions_on_transaction_id"
    t.index ["user_id"], name: "index_finance_tag_rule_suppressions_on_user_id"
  end

  create_table "finance_tag_rules", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "tag_id", null: false
    t.string "merchant_key"
    t.string "category"
    t.bigint "bank_account_id"
    t.bigint "project_id"
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, tag_id, COALESCE(merchant_key, ''::character varying), COALESCE(category, ''::character varying), COALESCE(bank_account_id, (0)::bigint), COALESCE(project_id, (0)::bigint)", name: "index_finance_tag_rules_on_owner_tag_conditions", unique: true
    t.index ["tag_id"], name: "index_finance_tag_rules_on_tag_id"
    t.index ["user_id"], name: "index_finance_tag_rules_on_user_id"
    t.check_constraint "merchant_key IS NOT NULL OR category IS NOT NULL OR bank_account_id IS NOT NULL OR project_id IS NOT NULL", name: "finance_tag_rules_condition_present"
  end

  create_table "finance_tags", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 60, null: false
    t.text "note"
    t.integer "sort_order", default: 0, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_tags_on_user_and_lower_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_tags_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_tags_on_uuid", unique: true
  end

  create_table "finance_transaction_links", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "link_type", null: false
    t.bigint "from_transaction_id", null: false
    t.bigint "to_transaction_id"
    t.decimal "amount", precision: 15, scale: 2
    t.string "status", default: "confirmed", null: false
    t.string "decided_by", default: "user", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "fx_details"
    t.index ["from_transaction_id"], name: "index_finance_transaction_links_on_from_transaction_id"
    t.index ["link_type", "from_transaction_id", "to_transaction_id"], name: "index_finance_links_unique", unique: true
    t.index ["to_transaction_id"], name: "index_finance_transaction_links_on_to_transaction_id"
    t.index ["user_id"], name: "index_finance_transaction_links_on_user_id"
    t.index ["uuid"], name: "index_finance_transaction_links_on_uuid", unique: true
    t.check_constraint "amount IS NULL OR amount >= 0::numeric", name: "finance_links_amount"
    t.check_constraint "decided_by::text = ANY (ARRAY['user'::character varying::text, 'rule'::character varying::text, 'auto'::character varying::text, 'ai'::character varying::text])", name: "finance_links_decided_by"
    t.check_constraint "link_type::text = ANY (ARRAY['transfer'::character varying::text, 'card_payment'::character varying::text, 'refund_of'::character varying::text, 'duplicate_of'::character varying::text, 'pending_to_posted'::character varying::text])", name: "finance_links_type"
    t.check_constraint "status::text = ANY (ARRAY['suggested'::character varying::text, 'confirmed'::character varying::text, 'rejected'::character varying::text])", name: "finance_links_status"
    t.check_constraint "to_transaction_id IS NULL OR to_transaction_id <> from_transaction_id", name: "finance_links_two_entries"
  end

  create_table "finance_transaction_tags", primary_key: ["transaction_id", "tag_id"], force: :cascade do |t|
    t.bigint "transaction_id", null: false
    t.bigint "tag_id", null: false
    t.bigint "user_id", null: false
    t.index ["tag_id"], name: "index_finance_transaction_tags_on_tag_id"
    t.index ["user_id", "tag_id"], name: "index_finance_transaction_tags_on_owner_tag"
  end

  create_table "finance_transactions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "statement_id"
    t.date "booked_on", null: false
    t.string "description", limit: 500, null: false
    t.decimal "amount", precision: 15, scale: 2, null: false
    t.string "category", default: "Uncategorized", null: false
    t.boolean "tax_review", default: false, null: false
    t.boolean "excluded", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "kind", default: "expense", null: false
    t.string "original_description", limit: 500, null: false
    t.bigint "bank_account_id"
    t.string "entry_origin", default: "import", null: false
    t.datetime "deleted_at"
    t.string "category_source", default: "legacy", null: false
    t.integer "category_confidence"
    t.string "category_model"
    t.jsonb "user_locked_fields", default: [], null: false
    t.text "note"
    t.bigint "merchant_id"
    t.bigint "project_id"
    t.string "occurred_at_time", limit: 5
    t.bigint "recurring_rule_id"
    t.date "recurring_on"
    t.bigint "superseded_by_id"
    t.string "source_currency", limit: 3
    t.jsonb "settlement_fx"
    t.jsonb "confirmed_fx"
    t.decimal "original_amount", precision: 28, scale: 4
    t.string "original_currency", limit: 3
    t.string "bank_posting_status", default: "posted", null: false
    t.string "settlement_status", default: "not_required", null: false
    t.string "reconciliation_status", default: "unreconciled", null: false
    t.decimal "settled_amount", precision: 28, scale: 4
    t.string "settled_currency", limit: 3
    t.date "settled_on"
    t.bigint "settled_into_id"
    t.bigint "payment_instrument_id"
    t.bigint "reverses_transaction_id"
    t.index ["bank_account_id", "booked_on", "amount"], name: "index_finance_transactions_on_account_date_amount"
    t.index ["id", "user_id"], name: "index_finance_transactions_on_id_and_owner", unique: true
    t.index ["merchant_id"], name: "index_finance_transactions_on_merchant", where: "(merchant_id IS NOT NULL)"
    t.index ["payment_instrument_id"], name: "index_finance_transactions_on_payment_instrument_id", where: "(payment_instrument_id IS NOT NULL)"
    t.index ["project_id"], name: "index_finance_transactions_on_project", where: "(project_id IS NOT NULL)"
    t.index ["recurring_rule_id", "recurring_on", "bank_account_id"], name: "index_finance_transactions_recurring_once", unique: true, where: "(recurring_rule_id IS NOT NULL)"
    t.index ["reverses_transaction_id"], name: "index_finance_transactions_one_reversal", unique: true, where: "(reverses_transaction_id IS NOT NULL)"
    t.index ["settled_into_id"], name: "index_finance_transactions_on_settled_into_id", where: "(settled_into_id IS NOT NULL)"
    t.index ["statement_id"], name: "index_finance_transactions_on_statement_id"
    t.index ["superseded_by_id"], name: "index_finance_transactions_on_superseded_by", where: "(superseded_by_id IS NOT NULL)"
    t.index ["user_id", "bank_posting_status"], name: "index_finance_transactions_not_posted", where: "((bank_posting_status)::text <> 'posted'::text)"
    t.index ["user_id", "booked_on", "id"], name: "index_finance_transactions_on_live_recent", order: { booked_on: :desc, id: :desc }, where: "(deleted_at IS NULL)"
    t.index ["user_id", "deleted_at"], name: "index_finance_transactions_on_trash", where: "(deleted_at IS NOT NULL)"
    t.index ["user_id", "kind"], name: "index_finance_transactions_on_user_id_and_kind"
    t.index ["uuid"], name: "index_finance_transactions_on_uuid", unique: true
    t.check_constraint "(settled_amount IS NULL) = (settled_currency IS NULL)", name: "finance_transactions_settled_denominated"
    t.check_constraint "amount > '-10000000000000'::bigint::numeric AND amount < '10000000000000'::bigint::numeric", name: "finance_transactions_amount_range"
    t.check_constraint "bank_posting_status::text = ANY (ARRAY['pending'::character varying::text, 'posted'::character varying::text, 'cancelled'::character varying::text, 'reversed'::character varying::text])", name: "finance_transactions_bank_posting_status"
    t.check_constraint "category::text <> ''::text", name: "finance_transactions_category_present"
    t.check_constraint "category_source::text = ANY (ARRAY['user'::character varying::text, 'rule'::character varying::text, 'file'::character varying::text, 'auto'::character varying::text, 'region'::character varying::text, 'ai'::character varying::text, 'legacy'::character varying::text])", name: "finance_transactions_category_source"
    t.check_constraint "entry_origin::text = ANY (ARRAY['import'::character varying::text, 'manual'::character varying::text, 'web_copy'::character varying::text, 'upload'::character varying::text, 'recurring'::character varying::text, 'legacy'::character varying::text, 'receipt'::character varying::text])", name: "finance_transactions_entry_origin"
    t.check_constraint "jsonb_typeof(user_locked_fields) = 'array'::text", name: "finance_transactions_locked_fields_array"
    t.check_constraint "kind::text = ANY (ARRAY['expense'::character varying::text, 'income'::character varying::text, 'refund'::character varying::text, 'transfer'::character varying::text, 'card_payment'::character varying::text, 'opening_balance'::character varying::text, 'adjustment'::character varying::text, 'ignored'::character varying::text])", name: "finance_transactions_kind"
    t.check_constraint "occurred_at_time IS NULL OR occurred_at_time::text ~ '^[0-2][0-9]:[0-5][0-9]$'::text", name: "finance_transactions_time"
    t.check_constraint "original_amount IS NULL OR original_currency IS NOT NULL", name: "finance_transactions_original_denominated"
    t.check_constraint "original_description::text <> ''::text", name: "finance_transactions_original_present"
    t.check_constraint "reconciliation_status::text = ANY (ARRAY['unreconciled'::character varying::text, 'suggested'::character varying::text, 'reconciled'::character varying::text])", name: "finance_transactions_reconciliation_status"
    t.check_constraint "reverses_transaction_id IS NULL OR reverses_transaction_id <> id", name: "finance_transactions_reverses_other"
    t.check_constraint "settled_into_id IS NULL OR settled_into_id <> id", name: "finance_transactions_settled_into_other"
    t.check_constraint "settlement_status::text = ANY (ARRAY['not_required'::character varying::text, 'unsettled'::character varying::text, 'partially_settled'::character varying::text, 'settled'::character varying::text])", name: "finance_transactions_settlement_status"
    t.check_constraint "statement_id IS NOT NULL OR (entry_origin::text = ANY (ARRAY['manual'::character varying::text, 'recurring'::character varying::text, 'receipt'::character varying::text]))", name: "finance_transactions_statement_or_manual"
    t.check_constraint "superseded_by_id IS NULL OR superseded_by_id <> id AND entry_origin::text = 'receipt'::text", name: "finance_transactions_superseded_receipt_only"
  end

  create_table "finance_user_institutions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "uuid", default: -> { "gen_random_uuid()" }, null: false
    t.string "name", limit: 100, null: false
    t.string "country", limit: 2
    t.string "institution_type", limit: 30
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "user_id, lower((name)::text)", name: "index_finance_user_institutions_on_owner_name", unique: true
    t.index ["id", "user_id"], name: "index_finance_user_institutions_on_id_and_owner", unique: true
    t.index ["uuid"], name: "index_finance_user_institutions_on_uuid", unique: true
  end

  create_table "integrations_stripe_installations", force: :cascade do |t|
    t.bigint "team_id", null: false
    t.bigint "oauth_stripe_account_id", null: false
    t.string "name"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["oauth_stripe_account_id"], name: "index_stripe_installations_on_stripe_account_id"
    t.index ["team_id"], name: "index_integrations_stripe_installations_on_team_id"
  end

  create_table "invitations", id: :serial, force: :cascade do |t|
    t.string "email"
    t.string "uuid"
    t.integer "from_membership_id"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.integer "team_id"
    t.bigint "invitation_list_id"
    t.index ["invitation_list_id"], name: "index_invitations_on_invitation_list_id"
    t.index ["team_id"], name: "index_invitations_on_team_id"
  end

  create_table "legacy_authentication_states", primary_key: "user_id", id: :serial, force: :cascade do |t|
    t.integer "consumed_timestep"
    t.boolean "otp_required_for_login"
  end

  create_table "login_events", force: :cascade do |t|
    t.uuid "event_uuid", default: -> { "gen_random_uuid()" }, null: false
    t.integer "user_id"
    t.string "email", limit: 254
    t.datetime "occurred_at", null: false
    t.inet "ip_address"
    t.string "authentication_method", limit: 32, null: false
    t.string "status", limit: 16, null: false
    t.string "failure_reason", limit: 40
    t.string "device_type", limit: 16
    t.string "operating_system", limit: 32
    t.string "browser", limit: 40
    t.string "client_platform", limit: 16, default: "unknown", null: false
    t.bigint "user_session_id"
    t.string "request_id", limit: 64
    t.string "source", limit: 16, default: "live", null: false
    t.string "source_detail", limit: 120
    t.datetime "created_at", null: false
    t.index ["event_uuid"], name: "index_login_events_on_event_uuid", unique: true
    t.index ["ip_address"], name: "index_login_events_on_ip_address"
    t.index ["occurred_at"], name: "index_login_events_on_occurred_at"
    t.index ["request_id"], name: "index_login_events_on_request_id", unique: true, where: "(request_id IS NOT NULL)"
    t.index ["user_id", "occurred_at"], name: "index_login_events_on_user_id_and_occurred_at"
    t.index ["user_session_id"], name: "index_login_events_on_user_session_id", where: "(user_session_id IS NOT NULL)"
    t.check_constraint "client_platform::text = ANY (ARRAY['web'::character varying::text, 'macos'::character varying::text, 'windows'::character varying::text, 'linux'::character varying::text, 'ios'::character varying::text, 'android'::character varying::text, 'unknown'::character varying::text])", name: "login_events_platform"
    t.check_constraint "source::text = ANY (ARRAY['live'::character varying::text, 'recovered'::character varying::text])", name: "login_events_source"
    t.check_constraint "status::text = 'failure'::text OR failure_reason IS NULL", name: "login_events_failure_reason"
    t.check_constraint "status::text = ANY (ARRAY['success'::character varying::text, 'failure'::character varying::text])", name: "login_events_status"
  end

  create_table "login_history_access_events", force: :cascade do |t|
    t.integer "actor_id"
    t.string "actor_email", limit: 254, null: false
    t.string "action", limit: 16, null: false
    t.jsonb "filters", default: {}, null: false
    t.integer "result_count", default: 0, null: false
    t.inet "ip_address"
    t.string "request_id", limit: 64
    t.datetime "created_at", null: false
    t.index ["created_at"], name: "index_login_history_access_events_on_created_at"
    t.check_constraint "action::text = ANY (ARRAY['view'::character varying::text, 'export'::character varying::text])", name: "login_history_access_action"
  end

  create_table "memberships", id: :serial, force: :cascade do |t|
    t.integer "user_id"
    t.integer "team_id"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.bigint "invitation_id"
    t.string "user_first_name"
    t.string "user_last_name"
    t.string "user_profile_photo_id"
    t.string "user_email"
    t.bigint "added_by_id"
    t.bigint "platform_agent_of_id"
    t.jsonb "role_ids", default: []
    t.boolean "platform_agent", default: false
    t.index ["added_by_id"], name: "index_memberships_on_added_by_id"
    t.index ["invitation_id"], name: "index_memberships_on_invitation_id"
    t.index ["platform_agent_of_id"], name: "index_memberships_on_platform_agent_of_id"
    t.index ["team_id"], name: "index_memberships_on_team_id"
    t.index ["user_id"], name: "index_memberships_on_user_id"
  end

  create_table "oauth_access_grants", force: :cascade do |t|
    t.bigint "resource_owner_id", null: false
    t.bigint "application_id", null: false
    t.string "token", null: false
    t.integer "expires_in", null: false
    t.text "redirect_uri", null: false
    t.datetime "created_at", precision: nil, null: false
    t.datetime "revoked_at", precision: nil
    t.string "scopes", default: "", null: false
    t.index ["application_id"], name: "index_oauth_access_grants_on_application_id"
    t.index ["resource_owner_id"], name: "index_oauth_access_grants_on_resource_owner_id"
    t.index ["token"], name: "index_oauth_access_grants_on_token", unique: true
  end

  create_table "oauth_access_tokens", force: :cascade do |t|
    t.bigint "resource_owner_id"
    t.bigint "application_id", null: false
    t.string "token", null: false
    t.string "refresh_token"
    t.integer "expires_in"
    t.datetime "revoked_at", precision: nil
    t.datetime "created_at", precision: nil, null: false
    t.string "scopes"
    t.string "previous_refresh_token", default: "", null: false
    t.string "description"
    t.datetime "last_used_at"
    t.boolean "provisioned", default: false
    t.index ["application_id"], name: "index_oauth_access_tokens_on_application_id"
    t.index ["refresh_token"], name: "index_oauth_access_tokens_on_refresh_token", unique: true
    t.index ["resource_owner_id"], name: "index_oauth_access_tokens_on_resource_owner_id"
    t.index ["token"], name: "index_oauth_access_tokens_on_token", unique: true
  end

  create_table "oauth_applications", force: :cascade do |t|
    t.string "name", null: false
    t.string "uid", null: false
    t.string "secret", null: false
    t.text "redirect_uri"
    t.string "scopes", default: "", null: false
    t.boolean "confidential", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.bigint "team_id"
    t.index ["team_id"], name: "index_oauth_applications_on_team_id"
    t.index ["uid"], name: "index_oauth_applications_on_uid", unique: true
  end

  create_table "oauth_stripe_accounts", force: :cascade do |t|
    t.string "uid"
    t.jsonb "data"
    t.bigint "user_id"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.index ["uid"], name: "index_oauth_stripe_accounts_on_uid", unique: true
    t.index ["user_id"], name: "index_oauth_stripe_accounts_on_user_id"
  end

  create_table "official_account_sync_runs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "source", null: false
    t.string "destination", null: false
    t.string "account_email", null: false
    t.string "mode", null: false
    t.string "status", null: false
    t.bigint "actor_id", null: false
    t.bigint "account_id", null: false
    t.bigint "rollback_actor_id"
    t.string "before_digest"
    t.string "after_digest"
    t.jsonb "summary", default: {}, null: false
    t.text "sealed_data"
    t.datetime "applied_at"
    t.datetime "rolled_back_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "created_at"], name: "index_official_account_sync_runs_on_account_id_and_created_at"
  end

  create_table "private_storage_files", force: :cascade do |t|
    t.string "key", null: false
    t.binary "data", null: false
    t.bigint "byte_size", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["key"], name: "index_private_storage_files_on_key", unique: true
  end

  create_table "scaffolding_absolutely_abstract_creative_concepts", force: :cascade do |t|
    t.bigint "team_id", null: false
    t.string "name"
    t.text "description"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["team_id"], name: "index_absolutely_abstract_creative_concepts_on_team_id"
  end

  create_table "scaffolding_completely_concrete_tangible_things", force: :cascade do |t|
    t.bigint "absolutely_abstract_creative_concept_id", null: false
    t.string "text_field_value"
    t.string "button_value"
    t.string "cloudinary_image_value"
    t.date "date_field_value"
    t.string "email_field_value"
    t.string "password_field_value"
    t.string "phone_field_value"
    t.string "super_select_value"
    t.text "text_area_value"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.integer "sort_order"
    t.datetime "date_and_time_field_value", precision: nil
    t.jsonb "multiple_button_values", default: []
    t.jsonb "multiple_super_select_values", default: []
    t.string "color_picker_value"
    t.boolean "boolean_button_value"
    t.string "option_value"
    t.jsonb "multiple_option_values", default: []
    t.boolean "boolean_checkbox_value"
    t.index ["absolutely_abstract_creative_concept_id"], name: "index_tangible_things_on_creative_concept_id"
  end

  create_table "scaffolding_completely_concrete_tangible_things_assignments", force: :cascade do |t|
    t.bigint "tangible_thing_id"
    t.bigint "membership_id"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.index ["membership_id"], name: "index_tangible_things_assignments_on_membership_id"
    t.index ["tangible_thing_id"], name: "index_tangible_things_assignments_on_tangible_thing_id"
  end

  create_table "tax_workspace_revisions", force: :cascade do |t|
    t.bigint "tax_workspace_id", null: false
    t.bigint "user_id", null: false
    t.integer "revision", null: false
    t.integer "format", default: 1, null: false
    t.string "action", limit: 60, null: false
    t.string "origin", limit: 20, default: "app", null: false
    t.jsonb "document", null: false
    t.string "document_digest", limit: 64, null: false
    t.string "parent_chain_digest", limit: 64
    t.string "chain_digest", limit: 64, null: false
    t.datetime "created_at", null: false
    t.index ["tax_workspace_id", "revision"], name: "index_tax_workspace_revisions_on_workspace_and_revision", unique: true
    t.index ["user_id", "revision"], name: "index_tax_workspace_revisions_on_user_and_revision"
    t.check_constraint "origin::text = ANY (ARRAY['app'::character varying::text, 'migration'::character varying::text, 'restore'::character varying::text])", name: "tax_workspace_revisions_origin"
    t.check_constraint "revision > 0", name: "tax_workspace_revisions_revision_positive"
  end

  create_table "tax_workspaces", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.integer "format", default: 1, null: false
    t.integer "revision", default: 0, null: false
    t.jsonb "document", default: {}, null: false
    t.string "document_digest", limit: 64, null: false
    t.string "chain_digest", limit: 64, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_tax_workspaces_on_user_id", unique: true
    t.check_constraint "revision >= 0", name: "tax_workspaces_revision_non_negative"
  end

  create_table "teams", id: :serial, force: :cascade do |t|
    t.string "name"
    t.string "slug"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.boolean "being_destroyed"
    t.string "time_zone"
    t.string "locale"
  end

  create_table "user_sessions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "kind", limit: 8, null: false
    t.string "token_digest", limit: 64, null: false
    t.string "credential_fingerprint", limit: 64, null: false
    t.datetime "expires_at", null: false
    t.datetime "last_used_at"
    t.datetime "revoked_at"
    t.string "revoke_reason", limit: 32
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "reauth_purpose", limit: 40
    t.datetime "reauth_verified_at"
    t.index ["token_digest"], name: "index_user_sessions_on_token_digest", unique: true
    t.index ["user_id", "revoked_at"], name: "index_user_sessions_on_user_id_and_revoked_at"
    t.check_constraint "(revoked_at IS NULL) = (revoke_reason IS NULL)", name: "user_sessions_revocation"
    t.check_constraint "credential_fingerprint::text ~ '^[0-9a-f]{64}$'::text", name: "user_sessions_fingerprint"
    t.check_constraint "expires_at > created_at", name: "user_sessions_expiry"
    t.check_constraint "kind::text = ANY (ARRAY['app'::character varying::text, 'web'::character varying::text])", name: "user_sessions_kind"
    t.check_constraint "token_digest::text ~ '^[0-9a-f]{64}$'::text", name: "user_sessions_digest"
  end

  create_table "users", id: :serial, force: :cascade do |t|
    t.string "email", default: "", null: false
    t.string "encrypted_password", default: "", null: false
    t.string "reset_password_token"
    t.datetime "reset_password_sent_at", precision: nil
    t.datetime "remember_created_at", precision: nil
    t.integer "sign_in_count", default: 0, null: false
    t.datetime "current_sign_in_at", precision: nil
    t.datetime "last_sign_in_at", precision: nil
    t.inet "current_sign_in_ip"
    t.inet "last_sign_in_ip"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.integer "current_team_id"
    t.string "first_name"
    t.string "last_name"
    t.string "time_zone"
    t.datetime "last_seen_at", precision: nil
    t.string "profile_photo_id"
    t.jsonb "ability_cache"
    t.datetime "last_notification_email_sent_at", precision: nil
    t.boolean "former_user", default: false, null: false
    t.string "locale"
    t.bigint "platform_agent_of_id"
    t.integer "failed_attempts", default: 0, null: false
    t.string "unlock_token"
    t.datetime "locked_at"
    t.string "google_uid"
    t.string "usage_region", limit: 2
    t.boolean "usage_region_pending", default: false, null: false
    t.string "nickname", limit: 40
    t.boolean "supporter_recognition_public", default: false, null: false
    t.string "cloud_database_name", limit: 60
    t.datetime "finance_ai_categorized_at"
    t.uuid "finance_owner_uid", default: -> { "gen_random_uuid()" }, null: false
    t.datetime "finance_categories_seeded_at"
    t.bigint "finance_knowledge_version", default: 0, null: false
    t.datetime "managed_ai_consented_at"
    t.string "ask_billie_financial_access", limit: 10
    t.datetime "ask_billie_financial_access_at"
    t.datetime "password_chosen_at"
    t.index ["email"], name: "index_users_on_email", unique: true
    t.index ["finance_owner_uid"], name: "index_users_on_finance_owner_uid", unique: true
    t.index ["google_uid"], name: "index_users_on_google_uid", unique: true, where: "(google_uid IS NOT NULL)"
    t.index ["platform_agent_of_id"], name: "index_users_on_platform_agent_of_id"
    t.index ["reset_password_token"], name: "index_users_on_reset_password_token", unique: true
    t.index ["unlock_token"], name: "index_users_on_unlock_token", unique: true
    t.check_constraint "ask_billie_financial_access IS NULL OR (ask_billie_financial_access::text = ANY (ARRAY['allowed'::character varying::text, 'denied'::character varying::text]))", name: "users_ask_billie_financial_access_allowed"
    t.check_constraint "usage_region IS NOT NULL OR usage_region_pending OR platform_agent_of_id IS NOT NULL", name: "users_usage_region_required"
    t.check_constraint "usage_region IS NULL OR (usage_region::text = ANY (ARRAY['AE'::character varying::text, 'AR'::character varying::text, 'AT'::character varying::text, 'AU'::character varying::text, 'BD'::character varying::text, 'BE'::character varying::text, 'BG'::character varying::text, 'BR'::character varying::text, 'CA'::character varying::text, 'CH'::character varying::text, 'CL'::character varying::text, 'CN'::character varying::text, 'CO'::character varying::text, 'CY'::character varying::text, 'CZ'::character varying::text, 'DE'::character varying::text, 'DK'::character varying::text, 'EE'::character varying::text, 'EG'::character varying::text, 'ES'::character varying::text, 'FI'::character varying::text, 'FR'::character varying::text, 'GB'::character varying::text, 'GR'::character varying::text, 'HK'::character varying::text, 'HR'::character varying::text, 'HU'::character varying::text, 'ID'::character varying::text, 'IE'::character varying::text, 'IL'::character varying::text, 'IN'::character varying::text, 'IT'::character varying::text, 'JP'::character varying::text, 'KE'::character varying::text, 'KR'::character varying::text, 'KW'::character varying::text, 'LK'::character varying::text, 'LT'::character varying::text, 'LU'::character varying::text, 'LV'::character varying::text, 'MA'::character varying::text, 'MO'::character varying::text, 'MT'::character varying::text, 'MX'::character varying::text, 'MY'::character varying::text, 'NG'::character varying::text, 'NL'::character varying::text, 'NO'::character varying::text, 'NZ'::character varying::text, 'PE'::character varying::text, 'PH'::character varying::text, 'PK'::character varying::text, 'PL'::character varying::text, 'PR'::character varying::text, 'PT'::character varying::text, 'QA'::character varying::text, 'RO'::character varying::text, 'RU'::character varying::text, 'SA'::character varying::text, 'SE'::character varying::text, 'SG'::character varying::text, 'SI'::character varying::text, 'SK'::character varying::text, 'TH'::character varying::text, 'TR'::character varying::text, 'TW'::character varying::text, 'UA'::character varying::text, 'US'::character varying::text, 'VN'::character varying::text, 'ZA'::character varying::text, 'XG'::character varying::text, 'XO'::character varying::text]))", name: "users_usage_region_allowed"
  end

  create_table "webhooks_incoming_bullet_train_webhooks", force: :cascade do |t|
    t.jsonb "data"
    t.datetime "processed_at", precision: nil
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.datetime "verified_at", precision: nil
  end

  create_table "webhooks_incoming_oauth_stripe_account_webhooks", force: :cascade do |t|
    t.jsonb "data"
    t.datetime "processed_at", precision: nil
    t.datetime "verified_at", precision: nil
    t.bigint "oauth_stripe_account_id"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.index ["oauth_stripe_account_id"], name: "index_stripe_webhooks_on_stripe_account_id"
  end

  create_table "webhooks_outgoing_deliveries", force: :cascade do |t|
    t.integer "endpoint_id"
    t.integer "event_id"
    t.text "endpoint_url"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.datetime "delivered_at", precision: nil
    t.index ["endpoint_id", "event_id"], name: "index_webhooks_outgoing_deliveries_on_endpoint_id_and_event_id"
  end

  create_table "webhooks_outgoing_delivery_attempts", force: :cascade do |t|
    t.integer "delivery_id"
    t.integer "response_code"
    t.text "response_body"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.text "response_message"
    t.text "error_message"
    t.integer "attempt_number"
    t.index ["delivery_id"], name: "index_webhooks_outgoing_delivery_attempts_on_delivery_id"
  end

  create_table "webhooks_outgoing_endpoints", force: :cascade do |t|
    t.bigint "team_id"
    t.text "url"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.string "name"
    t.jsonb "event_type_ids", default: []
    t.bigint "scaffolding_absolutely_abstract_creative_concept_id"
    t.integer "api_version", null: false
    t.string "webhook_secret", null: false
    t.datetime "deactivation_limit_reached_at"
    t.datetime "deactivated_at"
    t.integer "consecutive_failed_deliveries", default: 0, null: false
    t.index ["scaffolding_absolutely_abstract_creative_concept_id"], name: "index_endpoints_on_abstract_creative_concept_id"
    t.index ["team_id", "deactivated_at"], name: "idx_on_team_id_deactivated_at_d8a33babf2"
    t.index ["team_id"], name: "index_webhooks_outgoing_endpoints_on_team_id"
  end

  create_table "webhooks_outgoing_events", force: :cascade do |t|
    t.integer "subject_id"
    t.string "subject_type"
    t.jsonb "data"
    t.datetime "created_at", precision: nil, null: false
    t.datetime "updated_at", precision: nil, null: false
    t.bigint "team_id"
    t.string "uuid"
    t.jsonb "payload"
    t.string "event_type_id"
    t.integer "api_version", null: false
    t.index ["team_id"], name: "index_webhooks_outgoing_events_on_team_id"
  end

  add_foreign_key "account_onboarding_invitation_lists", "teams"
  add_foreign_key "active_storage_attachments", "active_storage_blobs", column: "blob_id"
  add_foreign_key "active_storage_variant_records", "active_storage_blobs", column: "blob_id"
  add_foreign_key "ai_connections", "users"
  add_foreign_key "ai_preferences", "users"
  add_foreign_key "ai_subscriptions", "users"
  add_foreign_key "ai_usage_events", "users"
  add_foreign_key "billie_command_executions", "billie_command_requests", column: "command_request_id", on_delete: :cascade
  add_foreign_key "billie_command_executions", "users", on_delete: :cascade
  add_foreign_key "billie_command_preferences", "users", on_delete: :cascade
  add_foreign_key "billie_command_requests", "users", on_delete: :cascade
  add_foreign_key "billie_command_rule_events", "billie_command_rules", column: "rule_id", on_delete: :cascade
  add_foreign_key "billie_command_samples", "users", on_delete: :cascade
  add_foreign_key "billie_command_shadow_results", "billie_command_requests", column: "command_request_id", on_delete: :nullify
  add_foreign_key "billie_command_shadow_results", "billie_command_rules", column: "rule_id", on_delete: :cascade
  add_foreign_key "billie_command_turns", "billie_command_requests", column: "command_request_id", on_delete: :nullify
  add_foreign_key "billie_command_turns", "users", on_delete: :cascade
  add_foreign_key "billie_credit_audit_events", "users", on_delete: :cascade
  add_foreign_key "billie_credit_entries", "billie_credit_entries", column: "reverses_entry_id"
  add_foreign_key "billie_credit_entries", "billie_credit_grants", column: ["grant_id", "wallet_id"], primary_key: ["id", "wallet_id"], name: "fk_billie_credit_entries_grant_in_wallet", on_delete: :cascade
  add_foreign_key "billie_credit_entries", "billie_credit_operations", column: "operation_id", on_delete: :cascade
  add_foreign_key "billie_credit_entries", "billie_credit_reservations", column: "reservation_id", on_delete: :cascade
  add_foreign_key "billie_credit_entries", "billie_credit_wallets", column: "wallet_id", on_delete: :cascade
  add_foreign_key "billie_credit_grants", "billie_credit_wallets", column: "wallet_id", on_delete: :cascade
  add_foreign_key "billie_credit_operations", "billie_credit_wallets", column: "wallet_id", on_delete: :cascade
  add_foreign_key "billie_credit_reservations", "billie_credit_wallets", column: "wallet_id", on_delete: :cascade
  add_foreign_key "billie_credit_reward_claims", "users", on_delete: :cascade
  add_foreign_key "billie_credit_wallets", "users", on_delete: :cascade
  add_foreign_key "community_honors", "users", column: "granted_by_id", on_delete: :nullify
  add_foreign_key "community_honors", "users", column: "revoked_by_id", on_delete: :nullify
  add_foreign_key "community_honors", "users", on_delete: :cascade
  add_foreign_key "community_payment_methods", "users", column: "updated_by_id", on_delete: :nullify
  add_foreign_key "community_support_accesses", "users", column: "granted_by_id", on_delete: :nullify
  add_foreign_key "community_support_accesses", "users", column: "revoked_by_id", on_delete: :nullify
  add_foreign_key "community_support_accesses", "users", on_delete: :cascade
  add_foreign_key "demo_studio_operators", "users", on_delete: :cascade
  add_foreign_key "demo_studio_workspaces", "users", column: "owner_user_id", on_delete: :nullify
  add_foreign_key "demo_studio_workspaces", "users", column: "workspace_user_id", on_delete: :nullify
  add_foreign_key "feedback_learning_signals", "feedback_reports", column: "report_id", on_delete: :cascade
  add_foreign_key "feedback_learning_signals", "users", on_delete: :cascade
  add_foreign_key "feedback_report_events", "feedback_reports", column: "report_id", on_delete: :cascade
  add_foreign_key "feedback_reports", "users", column: "reviewed_by_id", on_delete: :nullify
  add_foreign_key "feedback_reports", "users", on_delete: :cascade
  add_foreign_key "finance_account_currency_ledgers", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_currency_ledgers_account_owner", on_delete: :cascade
  add_foreign_key "finance_account_currency_ledgers", "finance_ledger_accounts", column: ["ledger_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_currency_ledgers_ledger_account_owner"
  add_foreign_key "finance_account_currency_ledgers", "users"
  add_foreign_key "finance_account_display_preferences", "finance_bank_accounts", column: "bank_account_id", on_delete: :cascade
  add_foreign_key "finance_account_display_preferences", "users"
  add_foreign_key "finance_account_period_facts", "users", on_delete: :cascade
  add_foreign_key "finance_assistant_messages", "users", on_delete: :cascade
  add_foreign_key "finance_audit_events", "users"
  add_foreign_key "finance_bank_accounts", "users"
  add_foreign_key "finance_books", "users", on_delete: :cascade
  add_foreign_key "finance_budget_allocations", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_goals", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_notifications", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_notifications", "users", on_delete: :cascade
  add_foreign_key "finance_budget_period_restatements", "finance_budget_periods", column: "budget_period_id", on_delete: :cascade
  add_foreign_key "finance_budget_period_restatements", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_period_restatements", "users", on_delete: :cascade
  add_foreign_key "finance_budget_periods", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_periods", "users", on_delete: :cascade
  add_foreign_key "finance_budget_revisions", "finance_budgets", column: "budget_id", on_delete: :cascade
  add_foreign_key "finance_budget_revisions", "users", column: "changed_by_id", on_delete: :cascade
  add_foreign_key "finance_budget_templates", "users", on_delete: :cascade
  add_foreign_key "finance_budgets", "finance_budgets", column: "parent_budget_id", on_delete: :nullify
  add_foreign_key "finance_budgets", "finance_projects", column: ["project_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_budgets_project_owner", on_delete: :cascade
  add_foreign_key "finance_budgets", "users"
  add_foreign_key "finance_capture_tokens", "users"
  add_foreign_key "finance_categories", "finance_categories", column: ["parent_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_categories_parent_same_user", on_delete: :restrict
  add_foreign_key "finance_categories", "users"
  add_foreign_key "finance_category_proposals", "users", on_delete: :cascade
  add_foreign_key "finance_category_settings", "users"
  add_foreign_key "finance_classification_outcomes", "ai_usage_events", column: "usage_event_id", on_delete: :cascade
  add_foreign_key "finance_classification_outcomes", "finance_transactions", column: "entry_id", on_delete: :cascade
  add_foreign_key "finance_classification_outcomes", "users", on_delete: :cascade
  add_foreign_key "finance_command_executions", "users"
  add_foreign_key "finance_credit_facility_instruments", "finance_credit_facility_profiles", column: ["credit_facility_profile_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_credit_facility_instruments_profile_owner", on_delete: :cascade
  add_foreign_key "finance_credit_facility_instruments", "finance_payment_instruments", column: ["payment_instrument_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_credit_facility_instruments_card_owner", on_delete: :cascade
  add_foreign_key "finance_credit_facility_instruments", "users", on_delete: :cascade
  add_foreign_key "finance_credit_facility_profiles", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_credit_facility_profiles_account_owner", on_delete: :cascade
  add_foreign_key "finance_credit_facility_profiles", "users", on_delete: :cascade
  add_foreign_key "finance_currency_balances", "finance_bank_accounts", column: "bank_account_id", on_delete: :cascade
  add_foreign_key "finance_custom_categories", "users"
  add_foreign_key "finance_financing_scenarios", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_cash_flows", "finance_fixed_assets", column: ["fixed_asset_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_cash_flows_asset_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_cash_flows", "finance_recurring_rules", column: ["recurring_rule_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_cash_flows_rule_owner"
  add_foreign_key "finance_fixed_asset_cash_flows", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_categories", "finance_fixed_asset_categories", column: ["parent_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_categories_parent_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_categories", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_liabilities", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_liabilities_account_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_liabilities", "finance_fixed_assets", column: ["fixed_asset_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_liabilities_asset_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_liabilities", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_preferences", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_transactions", "finance_fixed_assets", column: ["fixed_asset_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_transactions_asset_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_transactions", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_transactions_transaction_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_transactions", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_valuations", "finance_fixed_assets", column: ["fixed_asset_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_asset_valuations_asset_owner", on_delete: :cascade
  add_foreign_key "finance_fixed_asset_valuations", "users", on_delete: :cascade
  add_foreign_key "finance_fixed_assets", "finance_fixed_asset_categories", column: ["custom_category_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_fixed_assets_custom_category_owner"
  add_foreign_key "finance_fixed_assets", "users", on_delete: :cascade
  add_foreign_key "finance_flow_period_facts", "users", on_delete: :cascade
  add_foreign_key "finance_flow_valued_facts", "users", on_delete: :cascade
  add_foreign_key "finance_flow_valued_periods", "users", on_delete: :cascade
  add_foreign_key "finance_forecast_assumptions", "finance_forecast_snapshots", column: ["forecast_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_forecast_assumptions_snapshot_owner", on_delete: :cascade
  add_foreign_key "finance_forecast_assumptions", "finance_transactions", column: ["matched_transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_forecast_assumptions_matched_transaction_owner", on_delete: :nullify
  add_foreign_key "finance_forecast_assumptions", "users", on_delete: :cascade
  add_foreign_key "finance_forecast_feedbacks", "finance_forecast_snapshots", column: ["forecast_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_forecast_feedbacks_snapshot_owner", on_delete: :cascade
  add_foreign_key "finance_forecast_feedbacks", "users", on_delete: :cascade
  add_foreign_key "finance_forecast_outcomes", "finance_forecast_snapshots", column: ["forecast_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_forecast_outcomes_snapshot_owner", on_delete: :cascade
  add_foreign_key "finance_forecast_outcomes", "users", on_delete: :cascade
  add_foreign_key "finance_forecast_snapshots", "users", on_delete: :cascade
  add_foreign_key "finance_insight_events", "finance_insights", column: "insight_id", on_delete: :cascade
  add_foreign_key "finance_insight_events", "users", on_delete: :cascade
  add_foreign_key "finance_insights", "users"
  add_foreign_key "finance_journal_dirty_sources", "finance_books", column: "book_id", on_delete: :cascade
  add_foreign_key "finance_journal_entries", "finance_books", column: "book_id"
  add_foreign_key "finance_journal_entries", "finance_journal_entries", column: ["reverses_entry_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_journal_entries_reverses_owner"
  add_foreign_key "finance_journal_entries", "users"
  add_foreign_key "finance_journal_lines", "finance_account_currency_ledgers", column: ["account_currency_ledger_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_journal_lines_currency_ledger_owner"
  add_foreign_key "finance_journal_lines", "finance_journal_entries", column: ["journal_entry_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_journal_lines_entry_owner", on_delete: :cascade
  add_foreign_key "finance_journal_lines", "finance_ledger_accounts", column: ["ledger_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_journal_lines_ledger_account_owner"
  add_foreign_key "finance_journal_lines", "users"
  add_foreign_key "finance_journal_states", "finance_books", column: "book_id", on_delete: :cascade
  add_foreign_key "finance_knowledge_revisions", "users", on_delete: :cascade
  add_foreign_key "finance_learning_events", "finance_learning_scopes", column: "learning_scope_id", on_delete: :cascade
  add_foreign_key "finance_learning_queues", "users", on_delete: :cascade
  add_foreign_key "finance_learning_runs", "finance_learning_scopes", column: "learning_scope_id", on_delete: :cascade
  add_foreign_key "finance_learning_scopes", "finance_learning_queues", column: "learning_queue_id", on_delete: :cascade
  add_foreign_key "finance_ledger_accounts", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_ledger_accounts_bank_account_owner"
  add_foreign_key "finance_ledger_accounts", "finance_books", column: "book_id"
  add_foreign_key "finance_ledger_accounts", "finance_ledger_accounts", column: "parent_id"
  add_foreign_key "finance_ledger_accounts", "users"
  add_foreign_key "finance_loan_rate_periods", "finance_loan_servicing_profiles", column: "profile_id", on_delete: :cascade
  add_foreign_key "finance_loan_servicing_profiles", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], on_delete: :cascade
  add_foreign_key "finance_loan_terms", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_loan_terms_account_owner", on_delete: :cascade
  add_foreign_key "finance_loan_terms", "users", on_delete: :cascade
  add_foreign_key "finance_local_database_audits", "users", on_delete: :cascade
  add_foreign_key "finance_local_database_reports", "users", on_delete: :cascade
  add_foreign_key "finance_local_devices", "users", on_delete: :cascade
  add_foreign_key "finance_materialization_events", "users", on_delete: :cascade
  add_foreign_key "finance_materialization_states", "users", on_delete: :cascade
  add_foreign_key "finance_merchant_rules", "users"
  add_foreign_key "finance_merchants", "users"
  add_foreign_key "finance_module_preference_mutations", "users", on_delete: :cascade
  add_foreign_key "finance_module_preferences", "users", on_delete: :cascade
  add_foreign_key "finance_organize_runs", "users"
  add_foreign_key "finance_payment_instruments", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_payment_instruments_account_owner", on_delete: :cascade
  add_foreign_key "finance_payment_instruments", "users"
  add_foreign_key "finance_pending_accounting_posts", "finance_books", column: "book_id", on_delete: :cascade
  add_foreign_key "finance_profiles", "users"
  add_foreign_key "finance_projects", "users"
  add_foreign_key "finance_receipt_matches", "finance_receipts", column: ["receipt_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receipt_matches_receipt_id_owner", on_delete: :cascade
  add_foreign_key "finance_receipt_matches", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receipt_matches_transaction_id_owner", on_delete: :cascade
  add_foreign_key "finance_receipt_matches", "users"
  add_foreign_key "finance_receipts", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receipts_bank_account_id_owner"
  add_foreign_key "finance_receipts", "finance_receipts", column: ["duplicate_of_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receipts_duplicate_of_id_owner"
  add_foreign_key "finance_receipts", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receipts_transaction_id_owner"
  add_foreign_key "finance_receipts", "users"
  add_foreign_key "finance_receivable_collection_events", "finance_receivable_customers", column: ["customer_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_collection_events_customer_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_collection_events", "finance_receivable_invoices", column: ["invoice_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_collection_events_invoice_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_collection_events", "finance_receivable_prediction_snapshots", column: ["prediction_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_collection_events_snapshot_owner", on_delete: :nullify
  add_foreign_key "finance_receivable_collection_events", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_customers", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_invoices", "finance_receivable_customers", column: ["customer_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_invoices_customer_id_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_invoices", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_match_candidates", "finance_receivable_invoices", column: ["invoice_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_match_candidates_invoice_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_match_candidates", "finance_receivable_payments", column: "resulting_payment_id", on_delete: :nullify
  add_foreign_key "finance_receivable_match_candidates", "finance_transactions", column: "transaction_id", on_delete: :cascade
  add_foreign_key "finance_receivable_match_candidates", "users", column: "decided_by_id", on_delete: :nullify
  add_foreign_key "finance_receivable_match_candidates", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_payments", "finance_receivable_invoices", column: ["invoice_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_payments_invoice_id_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_payments", "finance_transactions", column: "ledger_transaction_id", on_delete: :nullify
  add_foreign_key "finance_receivable_payments", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_feedbacks", "finance_receivable_invoices", column: ["invoice_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_prediction_feedbacks_invoice_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_feedbacks", "finance_receivable_prediction_snapshots", column: ["prediction_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_prediction_feedbacks_snapshot_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_feedbacks", "users", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_snapshots", "finance_receivable_customers", column: ["customer_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_prediction_snapshots_customer_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_snapshots", "finance_receivable_invoices", column: ["invoice_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_receivable_prediction_snapshots_invoice_owner", on_delete: :cascade
  add_foreign_key "finance_receivable_prediction_snapshots", "users", on_delete: :cascade
  add_foreign_key "finance_recurring_match_members", "finance_recurring_rules", column: ["recurring_rule_id", "user_id"], primary_key: ["id", "user_id"], on_delete: :cascade
  add_foreign_key "finance_recurring_match_members", "finance_transactions", column: ["primary_transaction_id", "user_id"], primary_key: ["id", "user_id"], on_delete: :cascade
  add_foreign_key "finance_recurring_match_members", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], on_delete: :cascade
  add_foreign_key "finance_recurring_rules", "users"
  add_foreign_key "finance_report_definitions", "users", on_delete: :cascade
  add_foreign_key "finance_report_exports", "finance_report_definitions", column: ["report_definition_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_report_exports_definition_owner"
  add_foreign_key "finance_report_exports", "finance_report_snapshots", column: ["report_snapshot_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_report_exports_snapshot_owner"
  add_foreign_key "finance_report_exports", "users", on_delete: :cascade
  add_foreign_key "finance_report_signals", "users", on_delete: :cascade
  add_foreign_key "finance_report_snapshots", "finance_report_definitions", column: ["report_definition_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_report_snapshots_definition_owner"
  add_foreign_key "finance_report_snapshots", "users", on_delete: :cascade
  add_foreign_key "finance_settlement_allocations", "finance_settlements", column: ["settlement_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlement_allocations_settlement_owner", on_delete: :cascade
  add_foreign_key "finance_settlement_allocations", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlement_allocations_transaction_owner", on_delete: :cascade
  add_foreign_key "finance_settlement_allocations", "users"
  add_foreign_key "finance_settlements", "finance_account_currency_ledgers", column: ["account_currency_ledger_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlements_currency_ledger_owner"
  add_foreign_key "finance_settlements", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlements_account_owner"
  add_foreign_key "finance_settlements", "finance_settlements", column: ["reverses_settlement_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlements_reverses_owner"
  add_foreign_key "finance_settlements", "finance_statements", column: "source_statement_id", on_delete: :nullify
  add_foreign_key "finance_settlements", "finance_transactions", column: ["source_transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_settlements_source_row_owner"
  add_foreign_key "finance_settlements", "users"
  add_foreign_key "finance_sidebar_orders", "users", on_delete: :cascade
  add_foreign_key "finance_statement_drafts", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_statement_drafts_bank_account_owner"
  add_foreign_key "finance_statement_drafts", "users"
  add_foreign_key "finance_statements", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_statements_bank_account_owner"
  add_foreign_key "finance_statements", "users"
  add_foreign_key "finance_tag_rule_suppressions", "finance_tag_rules", column: "tag_rule_id", on_delete: :cascade
  add_foreign_key "finance_tag_rule_suppressions", "finance_transactions", column: "transaction_id", on_delete: :cascade
  add_foreign_key "finance_tag_rule_suppressions", "users"
  add_foreign_key "finance_tag_rules", "finance_bank_accounts", column: "bank_account_id", on_delete: :cascade
  add_foreign_key "finance_tag_rules", "finance_projects", column: "project_id", on_delete: :cascade
  add_foreign_key "finance_tag_rules", "finance_tags", column: "tag_id", on_delete: :cascade
  add_foreign_key "finance_tag_rules", "users"
  add_foreign_key "finance_tags", "users"
  add_foreign_key "finance_transaction_links", "finance_transactions", column: ["from_transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transaction_links_from_transaction_owner", on_delete: :cascade
  add_foreign_key "finance_transaction_links", "finance_transactions", column: ["to_transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transaction_links_to_transaction_owner", on_delete: :cascade
  add_foreign_key "finance_transaction_links", "users"
  add_foreign_key "finance_transaction_tags", "finance_tags", column: ["tag_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transaction_tags_tag_owner", on_delete: :cascade
  add_foreign_key "finance_transaction_tags", "finance_transactions", column: ["transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transaction_tags_transaction_owner", on_delete: :cascade
  add_foreign_key "finance_transaction_tags", "users"
  add_foreign_key "finance_transactions", "finance_bank_accounts", column: ["bank_account_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transactions_bank_account_owner"
  add_foreign_key "finance_transactions", "finance_merchants", column: "merchant_id", on_delete: :nullify
  add_foreign_key "finance_transactions", "finance_merchants", column: ["merchant_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transactions_merchant_owner"
  add_foreign_key "finance_transactions", "finance_payment_instruments", column: ["payment_instrument_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_transactions_instrument_owner"
  add_foreign_key "finance_transactions", "finance_projects", column: "project_id", on_delete: :nullify
  add_foreign_key "finance_transactions", "finance_projects", column: ["project_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transactions_project_owner"
  add_foreign_key "finance_transactions", "finance_recurring_rules", column: "recurring_rule_id", on_delete: :nullify
  add_foreign_key "finance_transactions", "finance_recurring_rules", column: ["recurring_rule_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transactions_recurring_rule_owner"
  add_foreign_key "finance_transactions", "finance_statements", column: ["statement_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_transactions_statement_owner"
  add_foreign_key "finance_transactions", "finance_transactions", column: ["reverses_transaction_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_transactions_reverses_owner"
  add_foreign_key "finance_transactions", "finance_transactions", column: ["settled_into_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_transactions_settled_into_owner", on_delete: :nullify
  add_foreign_key "finance_transactions", "finance_transactions", column: ["superseded_by_id", "user_id"], primary_key: ["id", "user_id"], name: "fk_finance_transactions_superseded_by_id_owner"
  add_foreign_key "finance_transactions", "users"
  add_foreign_key "integrations_stripe_installations", "oauth_stripe_accounts"
  add_foreign_key "integrations_stripe_installations", "teams"
  add_foreign_key "invitations", "account_onboarding_invitation_lists", column: "invitation_list_id"
  add_foreign_key "invitations", "teams"
  add_foreign_key "legacy_authentication_states", "users", on_delete: :cascade
  add_foreign_key "login_events", "users", on_delete: :cascade
  add_foreign_key "login_history_access_events", "users", column: "actor_id", on_delete: :nullify
  add_foreign_key "memberships", "invitations"
  add_foreign_key "memberships", "memberships", column: "added_by_id"
  add_foreign_key "memberships", "oauth_applications", column: "platform_agent_of_id"
  add_foreign_key "memberships", "teams"
  add_foreign_key "memberships", "users"
  add_foreign_key "oauth_access_grants", "oauth_applications", column: "application_id"
  add_foreign_key "oauth_access_tokens", "oauth_applications", column: "application_id"
  add_foreign_key "oauth_applications", "teams"
  add_foreign_key "oauth_stripe_accounts", "users"
  add_foreign_key "scaffolding_absolutely_abstract_creative_concepts", "teams"
  add_foreign_key "scaffolding_completely_concrete_tangible_things", "scaffolding_absolutely_abstract_creative_concepts", column: "absolutely_abstract_creative_concept_id"
  add_foreign_key "scaffolding_completely_concrete_tangible_things_assignments", "memberships"
  add_foreign_key "scaffolding_completely_concrete_tangible_things_assignments", "scaffolding_completely_concrete_tangible_things", column: "tangible_thing_id"
  add_foreign_key "tax_workspace_revisions", "tax_workspaces", on_delete: :cascade
  add_foreign_key "tax_workspace_revisions", "users", on_delete: :cascade
  add_foreign_key "tax_workspaces", "users", on_delete: :cascade
  add_foreign_key "user_sessions", "users", on_delete: :cascade
  add_foreign_key "users", "oauth_applications", column: "platform_agent_of_id"
  add_foreign_key "webhooks_outgoing_endpoints", "scaffolding_absolutely_abstract_creative_concepts"
  add_foreign_key "webhooks_outgoing_endpoints", "teams"
  add_foreign_key "webhooks_outgoing_events", "teams"
end
