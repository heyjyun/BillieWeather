# Encryption keys for per-user AI credentials (Ai::Connection#secret, Active Record encryption).
#
# Production should set AI_CREDENTIALS_PRIMARY_KEY and AI_CREDENTIALS_KEY_DERIVATION_SALT (or
# active_record_encryption in encrypted credentials). Without them the keys are derived from
# secret_key_base, so rotating secret_key_base makes stored AI credentials unreadable; people then
# reconnect (Ai::Connection treats an undecryptable secret as revoked). Values never reach logs.
Rails.application.config.filter_parameters += [:secret, :api_key]

ActiveSupport.on_load(:active_record) do
  credentials = Rails.application.credentials.active_record_encryption || {}
  derive = ->(purpose) { Rails.application.key_generator.generate_key("billieweather/ai-credentials/#{purpose}", 32).unpack1("H*") }
  ActiveRecord::Encryption.configure(
    primary_key: ENV["AI_CREDENTIALS_PRIMARY_KEY"].presence || credentials[:primary_key].presence || derive.call("primary"),
    deterministic_key: ENV["AI_CREDENTIALS_DETERMINISTIC_KEY"].presence || credentials[:deterministic_key].presence || derive.call("deterministic"),
    key_derivation_salt: ENV["AI_CREDENTIALS_KEY_DERIVATION_SALT"].presence || credentials[:key_derivation_salt].presence || derive.call("salt")
  )
end
