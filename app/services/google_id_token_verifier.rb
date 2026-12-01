require "net/http"

# Verifies a Google ID token (the `credential` from Google Identity Services One Tap / FedCM) without
# trusting anything the browser sends besides the signed JWT itself.
#
# - RS256 only, signed by a key from Google's JWKS (kid must match).
# - The JWKS is cached in process memory for the response's Cache-Control max-age (bounded), and is
#   re-fetched at most once per verification when the token names an unknown kid (key rotation).
#   Forced re-fetches are throttled so unknown kids cannot turn this endpoint into a fetch amplifier.
# - iss is accounts.google.com or https://accounts.google.com; aud is exactly GOOGLE_CLIENT_ID;
#   exp/iat are checked with a small leeway; email_verified must be true; the nonce must match the
#   one issued with the sign-in page.
class GoogleIdTokenVerifier
  class InvalidToken < StandardError; end

  JWKS_URI = URI("https://www.googleapis.com/oauth2/v3/certs").freeze
  ISSUERS = %w[accounts.google.com https://accounts.google.com].freeze
  LEEWAY_SECONDS = 60
  MAX_TOKEN_BYTES = 8192
  DEFAULT_JWKS_TTL = 1.hour
  MIN_JWKS_TTL = 1.minute
  MAX_JWKS_TTL = 1.day
  MIN_FORCED_REFRESH_INTERVAL = 30.seconds

  @mutex = Mutex.new
  @keys = nil
  @keys_expire_at = nil
  @last_forced_refresh_at = nil

  class << self
    # Returns the verified claims Hash. Raises InvalidToken for anything else.
    def verify!(token, client_id:, nonce:)
      client_id = client_id.to_s.strip
      raise InvalidToken, "not configured" if client_id.empty?
      raise InvalidToken, "missing token" unless token.is_a?(String) && token.bytesize.between?(1, MAX_TOKEN_BYTES)
      raise InvalidToken, "missing nonce" unless nonce.is_a?(String) && nonce.length >= 16

      header = decode_header(token)
      raise InvalidToken, "unexpected algorithm" unless header["alg"] == "RS256"
      kid = header["kid"]
      raise InvalidToken, "missing kid" unless kid.is_a?(String) && kid.length.between?(1, 256)

      key = signing_key(kid)
      raise InvalidToken, "unknown kid" unless key

      claims, = JWT.decode(token, key, true,
        algorithms: ["RS256"],
        iss: ISSUERS, verify_iss: true,
        aud: client_id, verify_aud: true,
        verify_iat: true, verify_expiration: true, verify_not_before: true,
        required_claims: %w[iss aud sub exp iat],
        leeway: LEEWAY_SECONDS)

      # A token minted for several audiences is not ours alone; Google's One Tap tokens have a single aud.
      raise InvalidToken, "audience" unless claims["aud"] == client_id
      raise InvalidToken, "issued in the future" if claims["iat"].to_i > Time.current.to_i + LEEWAY_SECONDS
      raise InvalidToken, "email not verified" unless claims["email_verified"].in?([true, "true"])
      raise InvalidToken, "nonce" unless claims["nonce"].is_a?(String) && ActiveSupport::SecurityUtils.secure_compare(claims["nonce"], nonce)
      sub = claims["sub"]
      raise InvalidToken, "subject" unless sub.is_a?(String) && sub.length.between?(1, 255) && !sub.match?(/\s/)
      raise InvalidToken, "email" unless claims["email"].is_a?(String) && claims["email"].present?

      claims
    rescue JWT::DecodeError, OpenSSL::PKey::PKeyError, ArgumentError, TypeError => error
      raise InvalidToken, error.class.name
    end

    # The same minimal shape GoogleSignIn reads from the OmniAuth google_oauth2 callback. Built only
    # from verified claims; names, pictures and any request parameters are deliberately left out.
    def auth_hash(claims)
      email = claims.fetch("email")
      {"provider" => "google_oauth2", "uid" => claims.fetch("sub"),
       "info" => {"email" => email},
       "extra" => {"id_info" => {"sub" => claims.fetch("sub"), "email" => email,
                                 "email_verified" => claims.fetch("email_verified")}}}
    end

    # Test seam and the only network call: returns [body, cache_control_header].
    def fetch_jwks
      response = Net::HTTP.start(JWKS_URI.host, JWKS_URI.port, use_ssl: true, open_timeout: 3, read_timeout: 3) do |http|
        http.request(Net::HTTP::Get.new(JWKS_URI))
      end
      raise InvalidToken, "jwks unavailable" unless response.is_a?(Net::HTTPSuccess)
      [response.body, response["Cache-Control"]]
    rescue SocketError, SystemCallError, Timeout::Error, OpenSSL::SSL::SSLError, Net::HTTPBadResponse, IOError
      raise InvalidToken, "jwks unavailable"
    end

    def reset_cache!
      @mutex.synchronize do
        @keys = nil
        @keys_expire_at = nil
        @last_forced_refresh_at = nil
      end
    end

    private

    def decode_header(token)
      _payload, header = JWT.decode(token, nil, false)
      raise InvalidToken, "header" unless header.is_a?(Hash)
      header
    end

    def signing_key(kid)
      @mutex.synchronize do
        fresh = @keys.nil? || @keys_expire_at.nil? || Time.current >= @keys_expire_at
        refresh_keys! if fresh
        key = @keys[kid]
        return key if key
        return nil if fresh

        # Unknown kid: Google may have rotated keys before our cache expired. Re-fetch once.
        return nil if @last_forced_refresh_at && Time.current - @last_forced_refresh_at < MIN_FORCED_REFRESH_INTERVAL
        @last_forced_refresh_at = Time.current
        refresh_keys!
        @keys[kid]
      end
    end

    def refresh_keys!
      body, cache_control = fetch_jwks
      document = JSON.parse(body.to_s)
      raise InvalidToken, "jwks" unless document.is_a?(Hash) && document["keys"].is_a?(Array)
      keys = document["keys"].each_with_object({}) do |jwk, result|
        next unless jwk.is_a?(Hash) && jwk["kty"] == "RSA" && jwk["kid"].is_a?(String)
        next if jwk["use"].present? && jwk["use"] != "sig"
        next if jwk["alg"].present? && jwk["alg"] != "RS256"
        result[jwk["kid"]] = JWT::JWK.import(jwk.slice("kty", "kid", "n", "e")).verify_key
      end
      @keys = keys
      @keys_expire_at = Time.current + jwks_ttl(cache_control)
    rescue JSON::ParserError, JWT::JWKError, OpenSSL::PKey::PKeyError, ArgumentError
      raise InvalidToken, "jwks"
    end

    def jwks_ttl(cache_control)
      max_age = cache_control.to_s[/(?:\A|[\s,])max-age=(\d+)/, 1]
      ttl = max_age ? max_age.to_i.seconds : DEFAULT_JWKS_TTL
      ttl.clamp(MIN_JWKS_TTL, MAX_JWKS_TTL)
    end
  end
end
