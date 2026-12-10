# Recent reauthentication for irreversible actions (docs/architecture/account-reauthentication.md).
#
# users.password_chosen_at: when a person last chose or typed this account's password. NULL means "not known":
# accounts created with Google get a random password nobody ever saw, and for rows that existed before this column
# nothing reliable says which kind they are, so there is NO backfill. NULL is the safe value: such an account must
# give a stronger proof (a correct password, or a fresh Google confirmation), never less.
#
# user_sessions.reauth_*: a Google confirmation made for one purpose, on this one session, used once.
#
# Additive and nullable. Rollback: remove the three columns; no data elsewhere depends on them.
class AddPasswordProvenanceAndReauthentication < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :password_chosen_at, :datetime
    add_column :user_sessions, :reauth_purpose, :string, limit: 40
    add_column :user_sessions, :reauth_verified_at, :datetime
  end
end
