# Settings › Features & Sidebar › AI Connections: an account-scoped switch for custom AI connections
# (own API keys, local models, agent gateways). Additive only.
#
# NULL means "never chosen". Ai::Preference#custom_connections_enabled? then derives the value from
# what the account already had: on for an account with a connection that was not revoked, off
# otherwise. So existing users keep their working connections and new users start with the switch off,
# without rewriting any row. The revision makes a stale write from another device fail instead of
# silently overwriting a newer choice. `response_locale` (NULL = follow the interface language) is the
# AI response language from Settings › Language.
class AddCustomConnectionsSwitchToAiPreferences < ActiveRecord::Migration[8.0]
  def change
    add_column :ai_preferences, :custom_connections_enabled, :boolean
    add_column :ai_preferences, :custom_connections_revision, :bigint, default: 0, null: false
    add_column :ai_preferences, :custom_connections_changed_at, :datetime
    add_column :ai_preferences, :response_locale, :string, limit: 10
  end
end
