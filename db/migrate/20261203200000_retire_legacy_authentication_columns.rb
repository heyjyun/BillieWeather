class RetireLegacyAuthenticationColumns < ActiveRecord::Migration[8.1]
  CREDENTIALS = %i[encrypted_otp_secret encrypted_otp_secret_iv encrypted_otp_secret_salt otp_backup_codes otp_secret].freeze

  def up
    execute "SET LOCAL lock_timeout = '5s'"
    execute "LOCK TABLE users IN ACCESS EXCLUSIVE MODE"
    if select_value("SELECT EXISTS (SELECT 1 FROM users WHERE #{CREDENTIALS.map { |column| "#{column} IS NOT NULL" }.join(" OR ")})")
      raise ActiveRecord::MigrationError, "Legacy credentials are populated; stop for secure data review"
    end

    create_table :legacy_authentication_states, id: false do |t|
      t.integer :user_id, primary_key: true
      t.integer :consumed_timestep
      t.boolean :otp_required_for_login
    end
    add_foreign_key :legacy_authentication_states, :users, on_delete: :cascade
    execute <<~SQL
      INSERT INTO legacy_authentication_states (user_id, consumed_timestep, otp_required_for_login)
      SELECT id, consumed_timestep, otp_required_for_login FROM users
      WHERE consumed_timestep IS NOT NULL OR otp_required_for_login IS NOT NULL
    SQL
    remove_columns :users, *CREDENTIALS, :consumed_timestep, :otp_required_for_login
  end

  def down
    execute "SET LOCAL lock_timeout = '5s'"
    execute "LOCK TABLE users IN ACCESS EXCLUSIVE MODE"
    CREDENTIALS.each do |column|
      add_column :users, column, :string, array: column == :otp_backup_codes
    end
    add_column :users, :consumed_timestep, :integer
    add_column :users, :otp_required_for_login, :boolean
    execute <<~SQL
      UPDATE users SET consumed_timestep = state.consumed_timestep,
                       otp_required_for_login = state.otp_required_for_login
      FROM legacy_authentication_states state WHERE users.id = state.user_id
    SQL
    drop_table :legacy_authentication_states
  end
end
