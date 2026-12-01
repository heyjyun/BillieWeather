# Login History (docs/operations/LOGIN_HISTORY.md): one row per sign-in attempt, never overwritten by a later one.
#
# login_events: successful and failed sign-ins on every path (website password, two-factor, Google, remember-me,
#   app password and app Google). Recorded live by LoginEvents::Recorder, or recovered from the session table and
#   Production request logs by LoginEvents::Recovery (source "recovered"; nothing is estimated or invented: a field
#   the evidence does not hold stays NULL). No password, token, cookie or session secret is ever stored; the session
#   is referenced by its user_sessions.id only (not unique: re-authenticating the same person keeps the browser's
#   session, and each such sign-in is its own event). request_id is unique, so a retried write cannot duplicate an
#   event; Recovery skips session rows that already have one. Rows go with the account (ON DELETE CASCADE); rows for an address
#   that matches no account keep user_id NULL. Retention: LoginEvents::Retention (five years by owner decision).
#
# login_history_access_events: every view and CSV export of the Login History page, who did it and with which filters.
class CreateLoginEvents < ActiveRecord::Migration[8.1]
  def change
    create_table :login_events do |t|
      t.uuid :event_uuid, null: false, default: -> { "gen_random_uuid()" }
      t.integer :user_id
      t.string :email, limit: 254
      t.datetime :occurred_at, null: false
      t.inet :ip_address
      t.string :authentication_method, null: false, limit: 32
      t.string :status, null: false, limit: 16
      t.string :failure_reason, limit: 40
      t.string :device_type, limit: 16
      t.string :operating_system, limit: 32
      t.string :browser, limit: 40
      t.string :client_platform, null: false, default: "unknown", limit: 16
      t.bigint :user_session_id
      t.string :request_id, limit: 64
      t.string :source, null: false, default: "live", limit: 16
      t.string :source_detail, limit: 120
      t.datetime :created_at, null: false
    end
    add_index :login_events, :event_uuid, unique: true
    add_index :login_events, :occurred_at
    add_index :login_events, [:user_id, :occurred_at]
    add_index :login_events, :ip_address
    add_index :login_events, :request_id, unique: true, where: "request_id IS NOT NULL"
    add_index :login_events, :user_session_id, where: "user_session_id IS NOT NULL"
    add_foreign_key :login_events, :users, on_delete: :cascade
    add_check_constraint :login_events, "status IN ('success', 'failure')", name: "login_events_status"
    add_check_constraint :login_events, "source IN ('live', 'recovered')", name: "login_events_source"
    add_check_constraint :login_events, "status = 'failure' OR failure_reason IS NULL", name: "login_events_failure_reason"
    add_check_constraint :login_events,
      "client_platform IN ('web', 'macos', 'windows', 'linux', 'ios', 'android', 'unknown')", name: "login_events_platform"

    create_table :login_history_access_events do |t|
      t.integer :actor_id
      t.string :actor_email, null: false, limit: 254
      t.string :action, null: false, limit: 16
      t.jsonb :filters, null: false, default: {}
      t.integer :result_count, null: false, default: 0
      t.inet :ip_address
      t.string :request_id, limit: 64
      t.datetime :created_at, null: false
    end
    add_index :login_history_access_events, :created_at
    add_foreign_key :login_history_access_events, :users, column: :actor_id, on_delete: :nullify
    add_check_constraint :login_history_access_events, "action IN ('view', 'export')", name: "login_history_access_action"
  end
end
