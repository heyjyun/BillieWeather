# Sends the informational security emails. Every path is fire-and-forget: a delivery failure is logged (class name
# only, never the message, which may hold provider details) and the sign-in or account change goes on.
module AccountSecurityNotice
  KINDS = %i[two_factor_enabled two_factor_disabled recovery_codes_regenerated google_linked new_sign_in].freeze
  KNOWN_COOKIE = :bw_known_accounts
  KNOWN_LIMIT = 10

  module_function

  def deliver(user, kind, **details)
    raise ArgumentError, "unknown security notice" unless KINDS.include?(kind)
    return if user.email.blank? || user.email_is_oauth_placeholder?

    AccountSecurityMailer.with(user: user, **details).public_send(kind).deliver_later
  rescue => error
    Rails.logger.warn("Account security notice #{kind} was not sent (#{error.class}).")
  end

  # Alerts when an existing account signs in from a browser that has not signed in to it before. The browser
  # remembers accounts in a signed cookie holding only a keyed digest of each account id; no IP is stored or sent.
  def sign_in(user, rack_request, quiet:)
    request = ActionDispatch::Request.new(rack_request.env)
    jar = request.cookie_jar
    marker = OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base, "known-account:#{user.id}")[0, 24]
    known = Array(jar.signed[KNOWN_COOKIE]).grep(String)
    jar.signed.permanent[KNOWN_COOKIE] = {value: (known - [marker] + [marker]).last(KNOWN_LIMIT), httponly: true,
                                          secure: request.ssl?, same_site: :lax}
    # The sign-in that completes a password reset already sent "password changed".
    return if quiet || known.include?(marker) || request.path_parameters[:controller].to_s == "passwords"

    deliver(user, :new_sign_in, **sign_in_details(request))
  rescue => error
    Rails.logger.warn("Account security sign-in check skipped (#{error.class}).")
  end

  # Approximate, non-identifying details only: browser, operating system and (behind Cloudflare) the country.
  def sign_in_details(request)
    agent = request.user_agent.to_s
    browser = case agent
    when /Edg\//i then "Microsoft Edge"
    when /OPR\/|Opera/i then "Opera"
    when /Firefox\//i then "Firefox"
    when /Chrome\/|CriOS/i then "Chrome"
    when /Safari\//i then "Safari"
    end
    platform = case agent
    when /iPhone|iPad|iPod/i then "iOS"
    when /Android/i then "Android"
    when /Mac OS X|Macintosh/i then "macOS"
    when /Windows/i then "Windows"
    when /CrOS/i then "ChromeOS"
    when /Linux/i then "Linux"
    end
    country = request.headers["CF-IPCountry"].to_s.upcase
    country = nil unless country.match?(/\A[A-Z]{2}\z/) && !%w[XX T1].include?(country)
    {browser: browser, platform: platform, country: country, at: Time.current.iso8601}
  end
end
