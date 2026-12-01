# Per-user AI secrets use Active Record encryption. Development/Test can derive disposable keys.
# Hosted finance pages must still work when credential storage has not been provisioned.
Rails.application.config.filter_parameters += [:secret, :api_key, :endpoint]

# The keys are resolved here, at boot, rather than only inside on_load: Bullet Train decides whether
# two-factor sign-in exists (`two_factor_authentication_enabled?`, read by config/initializers/devise.rb
# and by Users::Base when User loads) from config.active_record.encryption.primary_key. Before this, the
# keys reached ActiveRecord::Encryption only, so two-factor sign-in was silently off everywhere and
# otp_secret could not be stored. Where no keys are provisioned, two-factor stays off exactly as before.
billie_encryption_keys = begin
  store = Rails.application.credentials
  development = Rails.env.development? || (Rails.env.production? && ENV["BILLIE_DB_ENV"] == "development")
  isolated = !development || store.content_path.basename.to_s == "development.yml.enc"
  credentials = isolated ? (store.active_record_encryption || {}) : {}
  keys = %i[primary_key deterministic_key key_derivation_salt].index_with do |name|
    prefix = development ? "BILLIE_DEVELOPMENT_AI_CREDENTIALS" : "AI_CREDENTIALS"
    ENV["#{prefix}_#{name.to_s.upcase}"].presence || credentials[name].presence
  end
  Rails.application.config.x.baie_durable_encryption = keys.values.all?(&:present?)
  if Rails.env.local?
    {primary_key: "primary", deterministic_key: "deterministic", key_derivation_salt: "salt"}.each do |name, purpose|
      keys[name] ||= Rails.application.key_generator.generate_key("billieweather/ai-credentials/#{purpose}", 32).unpack1("H*")
    end
  end
  keys
end

Rails.application.config.x.ai_credentials_available = billie_encryption_keys.values.all?(&:present?)
if Rails.application.config.x.ai_credentials_available
  billie_encryption_keys.each { |name, value| Rails.application.config.active_record.encryption[name] = value }
end

ActiveSupport.on_load(:active_record) do
  ActiveRecord::Encryption.configure(**billie_encryption_keys) if Rails.application.config.x.ai_credentials_available
end
