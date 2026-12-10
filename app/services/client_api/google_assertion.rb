module ClientApi
  # Verifies the short-lived sign-in assertion the identity service (services/identity-api,
  # identity_api/assertions.py) signs after it has verified a Google identity for an account. The app
  # exchanges it once at POST /api/client/v1/session/google for a normal app session.
  #
  # Compact JWS, alg pinned to EdDSA (Ed25519), verified with OpenSSL against the public key in
  # BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY (SPKI PEM, "-----BEGIN PUBLIC KEY-----"). Rails holds only the
  # public key, so it can verify but never mint an assertion. Each environment has its own key pair and
  # the `env` claim must equal this server's environment, so a Development assertion is refused here in
  # Production (and the other way round). `iss` must be this environment's identity service (expected_issuers).
  class GoogleAssertion
    class Invalid < StandardError
      attr_reader :code

      def initialize(code = "invalid_assertion")
        @code = code
        super
      end
    end

    Claims = Data.define(:user_id, :google_uid, :email, :jti, :exp, :binding)

    AUDIENCE = "billieweather-client-session"
    REAUTH_AUDIENCE = "billieweather-reauth"
    REAUTH_PURPOSES = %w[financial_data_deletion].freeze
    MAX_LIFETIME = 120 # seconds between iat and exp (identity signs 60)
    LEEWAY = 10 # seconds of clock difference between the two services
    MAX_BYTES = 4096

    # Where used `jti`s are remembered. Rails.cache is shared by every instance in production
    # (BILLIE_SHARED_STATE=postgresql or Redis); tests swap in a memory store (test uses :null_store).
    class_attribute :replay_store, default: nil

    def self.store = replay_store || Rails.cache

    def self.public_key
      pem = ENV["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"].to_s.strip.gsub('\n', "\n")
      return nil if pem.empty?
      @public_keys ||= {}
      @public_keys[pem] ||= begin
        key = OpenSSL::PKey.read(pem) # SPKI only; a private key is refused below
        raise ArgumentError, "not an Ed25519 public key" unless pem.start_with?("-----BEGIN PUBLIC KEY-----") && key.oid == "ED25519"
        key
      end
    rescue OpenSSL::PKey::PKeyError, ArgumentError
      Rails.logger.error("client_api google_assertion: BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY is not an Ed25519 SPKI public key")
      nil
    end

    def self.configured? = !public_key.nil?

    # The environment name identity-api signs into `env` (its IDENTITY_ENV).
    def self.expected_environment
      pinned = ENV["BILLIE_DB_ENV"].to_s
      return pinned if %w[production development].include?(pinned)
      return "production" if Rails.env.production?
      Rails.env.test? ? "test" : "development"
    end

    # Who may have signed the assertion: the identity service of THIS environment (its PUBLIC_URL, which it
    # signs into `iss`). BILLIE_IDENTITY_ASSERTION_ISSUERS (comma-separated origins) overrides the default, for a
    # deployment whose identity service has another public origin. An assertion from any other issuer is refused
    # even when the signature verifies, so a key shared by mistake between two deployments is not enough.
    def self.expected_issuers
      listed = ENV["BILLIE_IDENTITY_ASSERTION_ISSUERS"].to_s.split(",").map { |origin| origin.strip.delete_suffix("/") }.reject(&:empty?)
      # Origins are case-insensitive; identity signs its PUBLIC_URL as configured, normally lower case.
      (listed.presence || [IdentitySignUp.public_url]).map(&:downcase)
    end

    BINDINGS = %w[loopback app browser legacy].freeze

    def self.verify!(token, now: Time.current) = new(token, now: now).verify!

    def self.verify_reauthentication!(token, purpose:, now: Time.current)
      raise Invalid unless REAUTH_PURPOSES.include?(purpose)
      new(token, now: now, purpose: purpose).verify!
    end

    def initialize(token, now:, purpose: nil)
      @token = token
      @now = now.to_i
      @purpose = purpose
    end

    # Signature and claims only; returns Claims. Single use is claimed separately (consume!), after the
    # account checks, so that a refusal (locked, two-factor) does not hide the reason behind a replay error.
    def verify!
      key = self.class.public_key or raise Invalid, "google_unavailable"
      raise Invalid unless @token.is_a?(String) && @token.bytesize <= MAX_BYTES
      parts = @token.split(".", -1)
      raise Invalid unless parts.length == 3 && parts.all? { |part| part.match?(/\A[A-Za-z0-9_-]+\z/) }
      header = decode_json(parts[0])
      raise Invalid if header["alg"] != "EdDSA" || header.key?("crit") || !(header["typ"].nil? || header["typ"] == "JWT")
      signature = Base64.urlsafe_decode64(pad(parts[2]))
      raise Invalid unless key.verify(nil, signature, "#{parts[0]}.#{parts[1]}")
      claims = decode_json(parts[1])
      check_claims!(claims)
    rescue ArgumentError, OpenSSL::PKey::PKeyError, JSON::ParserError
      raise Invalid
    end

    # Records the jti; false when it was already used. Atomic in the shared cache (unless_exist).
    def self.consume!(claims)
      # Kept longer than any assertion can live (MAX_LIFETIME + LEEWAY), so a replay always finds it.
      store.write("client_api:google_assertion:jti:#{Digest::SHA256.hexdigest(claims.jti)}", 1, unless_exist: true, expires_in: 5.minutes)
    end

    private

    def check_claims!(claims)
      raise Invalid unless claims.is_a?(Hash)
      iat, exp = claims["iat"], claims["exp"]
      raise Invalid unless iat.is_a?(Integer) && exp.is_a?(Integer) && exp > iat && exp - iat <= MAX_LIFETIME
      raise Invalid unless iat <= @now + LEEWAY
      raise Invalid, "assertion_expired" if exp + LEEWAY < @now
      expected_audience = @purpose ? REAUTH_AUDIENCE : AUDIENCE
      raise Invalid unless claims["aud"] == expected_audience
      raise Invalid if @purpose && claims["purpose"] != @purpose
      raise Invalid unless claims["iss"].is_a?(String) && self.class.expected_issuers.include?(claims["iss"].downcase)
      # How identity bound the Google flow to the device (identity_api/google.py). Absent on assertions signed by
      # an identity build from before the binding; anything else is not something identity signs.
      raise Invalid unless claims["binding"].nil? || BINDINGS.include?(claims["binding"])
      raise Invalid unless claims["env"] == self.class.expected_environment
      sub, uid, email, jti = claims.values_at("sub", "google_uid", "email", "jti")
      raise Invalid unless sub.is_a?(String) && sub.match?(/\A[1-9]\d{0,18}\z/)
      raise Invalid unless uid.is_a?(String) && uid.length.between?(1, 255) && !uid.match?(/\s/)
      raise Invalid unless email.is_a?(String) && email.length <= 254 && email == email.strip.downcase && Devise.email_regexp.match?(email)
      raise Invalid unless jti.is_a?(String) && jti.length.between?(16, 128)
      Claims.new(user_id: sub.to_i, google_uid: uid, email: email, jti: jti, exp: exp, binding: claims["binding"])
    end

    def decode_json(segment)
      value = JSON.parse(Base64.urlsafe_decode64(pad(segment)))
      raise Invalid unless value.is_a?(Hash)
      value
    end

    def pad(segment) = segment + "=" * ((4 - segment.length % 4) % 4)
  end
end
