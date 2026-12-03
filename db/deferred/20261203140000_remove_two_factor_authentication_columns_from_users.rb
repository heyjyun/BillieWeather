class RemoveTwoFactorAuthenticationColumnsFromUsers < ActiveRecord::Migration[8.0]
  # 2FA/MFA has been fully removed for ordinary users and administrators (owner policy; see
  # docs/architecture/email-verification.md). Nothing in the codebase reads or writes these
  # devise-two-factor columns anymore (confirmed by repo-wide search before writing this migration);
  # dropping them is destructive to any stray legacy value but not to any live functionality.
  def change
    remove_column :users, :encrypted_otp_secret, :string
    remove_column :users, :encrypted_otp_secret_iv, :string
    remove_column :users, :encrypted_otp_secret_salt, :string
    remove_column :users, :consumed_timestep, :integer
    remove_column :users, :otp_required_for_login, :boolean
    remove_column :users, :otp_backup_codes, :string, array: true
    remove_column :users, :otp_secret, :string
  end
end
