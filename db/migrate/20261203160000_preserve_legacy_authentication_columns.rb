class PreserveLegacyAuthenticationColumns < ActiveRecord::Migration[8.1]
  # Preserve existing values and the schema required by earlier serving revisions. Scratch
  # databases that already ran the deferred cleanup regain the original nullable column types.
  def up
    add_column :users, :encrypted_otp_secret, :string, if_not_exists: true
    add_column :users, :encrypted_otp_secret_iv, :string, if_not_exists: true
    add_column :users, :encrypted_otp_secret_salt, :string, if_not_exists: true
    add_column :users, :consumed_timestep, :integer, if_not_exists: true
    add_column :users, :otp_required_for_login, :boolean, if_not_exists: true
    add_column :users, :otp_backup_codes, :string, array: true, if_not_exists: true
    add_column :users, :otp_secret, :string, if_not_exists: true
  end

  def down
    # A rollback must preserve any existing authentication data.
  end
end
