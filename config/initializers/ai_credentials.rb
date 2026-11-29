# Per-user AI secrets use Active Record encryption. Development/Test can derive disposable keys.
# Hosted finance pages must still work when credential storage has not been provisioned.
Rails.application.config.filter_parameters += [:secret, :api_key]

ActiveSupport.on_load(:active_record) do
  credentials = Rails.application.credentials.active_record_encryption || {}
  keys = %i[primary_key deterministic_key key_derivation_salt].index_with do |name|
    ENV["AI_CREDENTIALS_#{name.to_s.upcase}"].presence || credentials[name].presence
  end
  if Rails.env.local?
    {primary_key: "primary", deterministic_key: "deterministic", key_derivation_salt: "salt"}.each do |name, purpose|
      keys[name] ||= Rails.application.key_generator.generate_key("billieweather/ai-credentials/#{purpose}", 32).unpack1("H*")
    end
  end
  Rails.application.config.x.ai_credentials_available = keys.values.all?(&:present?)
  ActiveRecord::Encryption.configure(**keys) if Rails.application.config.x.ai_credentials_available
end
