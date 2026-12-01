# Website sign-up through the shared Identity service (services/identity-api) with one-click email
# verification. Rails never creates an ordinary account from the public form: the browser registers
# with Identity, Identity emails a single-use link to /users/verify-email, and the registering page
# signs in through Devise once the link has been used. See docs/architecture/email-verification.md.
module IdentitySignUp
  PRODUCTION_IDENTITY_URL = "https://id.billieweather.com"
  DEVELOPMENT_IDENTITY_URL = "http://localhost:8100"

  # Production shows the page only on the official site with published, approved policies (the same
  # digest Identity requires as accepted_policy_version). Development always uses Identity unless
  # BILLIE_WEB_SIGN_UP=devise asks for the plain Devise form. Tests (and local end-to-end runs against
  # a disposable test server) opt in with BILLIE_WEB_SIGN_UP=identity.
  def self.available?(rails_env = Rails.env)
    case rails_env.to_s
    when "production"
      ENV["BILLIE_DB_ENV"] == "production" && ENV["BASE_URL"] == "https://billieweather.com" &&
        WebPolicy.version.to_s.match?(/\A[0-9a-f]{64}\z/)
    when "development"
      ENV["BILLIE_WEB_SIGN_UP"] != "devise"
    else
      ENV["BILLIE_WEB_SIGN_UP"] == "identity"
    end
  end

  # Origin the browser calls. BILLIE_IDENTITY_PUBLIC_URL overrides it (https only in production).
  def self.public_url(rails_env = Rails.env)
    production = rails_env.to_s == "production"
    configured = ENV["BILLIE_IDENTITY_PUBLIC_URL"].to_s.strip.delete_suffix("/")
    pattern = production ? %r{\Ahttps://[a-z0-9.-]+(:\d+)?\z}i : %r{\Ahttps?://[a-z0-9.-]+(:\d+)?\z}i
    return configured if configured.match?(pattern)
    production ? PRODUCTION_IDENTITY_URL : DEVELOPMENT_IDENTITY_URL
  end
end
