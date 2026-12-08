# The BillieWeather users signed in on this browser (Multi-Account 1.0, docs/architecture/multi-account.md §2).
#
# Each entry is one person's own website UserSession: their user id and that session's secret. The list lives in
# an encrypted, HttpOnly cookie of its own, so it survives the Rails session being reset on a switch, and the page
# JavaScript never sees a secret. The server stores only digests (UserSession), so a revoked, expired or
# password-changed session stays dead whatever the cookie says. No password, email or name is kept here.
#
# The active account is still the Warden entry in the Rails session cookie; it is also in this list (first).
class DeviceAccounts
  COOKIE = "_billie_accounts"
  # On HTTPS the list uses the __Host- prefix: the browser then refuses a copy planted by a sibling subdomain.
  SECURE_COOKIE = "__Host-billie_accounts"
  # A browser-session cookie holding the list's nonce. When the browser has been closed it is gone, and every entry
  # that was not signed in with "Remember me" is signed out and dropped, exactly like the Rails session itself.
  LIVE_COOKIE = "_billie_accounts_live"
  VERSION = 1
  MAX_LIMIT = 10
  SECRET_LENGTH = 40..100

  # One listed account as shown in the account menu. `session` is the live UserSession, or nil when the account
  # needs to sign in again.
  Entry = Struct.new(:user, :secret, :session, keyword_init: true) do
    def usable? = !session.nil?
    def user_id = user.id
  end

  class << self
    def limit
      value = Integer(ENV.fetch("BILLIE_MULTI_ACCOUNT_LIMIT", MAX_LIMIT), exception: false) || MAX_LIMIT
      value.clamp(1, MAX_LIMIT)
    end

    # Only real people are listed: not the platform's AI agents, the one-browser demo accounts or Demo Data
    # Studio's synthetic workspace users (Demo Studio has its own return ticket for those).
    def listable?(user)
      user.is_a?(User) && user.persisted? && user.platform_agent_of_id.nil? && !user.demo? &&
        !DemoStudio::Workspaces.synthetic?(user)
    end

    def for(request) = new(request.cookie_jar, ssl: request.ssl?)

    # The website session secret held by a Warden session entry, or nil.
    def warden_secret(session, scope = :user)
      value = session["warden.user.#{scope}.key"]
      value[2] if value.is_a?(Array) && value[2].is_a?(String)
    end

    # An opaque tag for the session a page was rendered under. Pages send it back (X-Billie-Account); after a
    # switch it no longer matches. Not a credential: it cannot be turned back into the secret.
    def tag_for(secret)
      return "" unless secret.is_a?(String)
      OpenSSL::HMAC.hexdigest("SHA256", Rails.application.key_generator.generate_key("billie-account-tag", 32), secret)[0, 24]
    end
  end

  def initialize(cookie_jar, ssl:)
    @jar = cookie_jar
    @ssl = ssl
  end

  def cookie_name = @ssl ? SECURE_COOKIE : COOKIE

  # [{"u" => id, "s" => secret, "r" => remembered}, ...] in most-recently-used order, malformed items dropped.
  # After the browser was closed (no live marker, or a list from another browser), entries without "Remember me"
  # are signed out here and dropped.
  def raw
    @raw ||= begin
      data = @jar.encrypted[cookie_name]
      valid = data.is_a?(Hash) && data["v"] == VERSION
      list = Array(valid ? data["a"] : nil).filter_map do |item|
        next unless item.is_a?(Hash) && item["u"].is_a?(Integer) && item["s"].is_a?(String) && SECRET_LENGTH.cover?(item["s"].length)
        {"u" => item["u"], "s" => item["s"], "r" => item["r"] == true}
      end.uniq { |item| item["u"] }.first(MAX_LIMIT)
      @nonce = data["n"] if valid && data["n"].is_a?(String)
      live = @nonce && @jar.encrypted[LIVE_COOKIE].is_a?(String) &&
        ActiveSupport::SecurityUtils.secure_compare(@jar.encrypted[LIVE_COOKIE], @nonce)
      if list.any? && !live
        expired, list = list.partition { |item| !item["r"] }
        expired.each { |item| UserSession.revoke_secret(item["s"], kind: "web", reason: "signed_out") }
        @raw = list
        write(list)
      end
      list
    end
  end

  def any? = raw.any?
  def size = raw.size
  def full? = size >= self.class.limit
  def listed?(user_id) = raw.any? { |item| item["u"] == user_id }
  def secret_for(user_id) = raw.find { |item| item["u"] == user_id }&.dig("s")

  # Puts this account first with this session secret. Signing in again as an account already listed replaces its
  # older session (revoked as "replaced"), so the same person never appears twice. Over the limit, the least
  # recently used other accounts are signed out of this browser.
  #
  # remembered: the sign-in ticked "Remember me" (or came back through it). Only such entries outlive the browser.
  # Moving an already listed session to the front (a switch) keeps its earlier choice.
  def remember(user, secret, remembered: nil)
    return unless self.class.listable?(user) && secret.is_a?(String)
    previous = raw.find { |item| item["u"] == user.id }
    UserSession.revoke_secret(previous["s"], kind: "web", reason: "replaced") if previous && previous["s"] != secret
    remembered = (previous && previous["s"] == secret) ? previous["r"] : false if remembered.nil?
    list = [{"u" => user.id, "s" => secret, "r" => remembered}] + raw.reject { |item| item["u"] == user.id }
    list.drop(self.class.limit).each { |item| UserSession.revoke_secret(item["s"], kind: "web", reason: "replaced") }
    write(list.first(self.class.limit))
  end

  # Removes an account from this browser. With revoke: true its session here ends too (sign out); its other
  # devices, the account and its data are untouched.
  def forget(user_id, revoke: true)
    item = raw.find { |entry| entry["u"] == user_id }
    return false unless item
    UserSession.revoke_secret(item["s"], kind: "web", reason: "signed_out") if revoke
    write(raw - [item])
    true
  end

  # Drops whichever entry holds this secret (after Devise has signed that session out).
  def forget_secret(secret)
    return unless secret.is_a?(String) && raw.any? { |item| item["s"] == secret }
    write(raw.reject { |item| item["s"] == secret })
  end

  # "Sign out of all accounts": ends this browser's session of every listed account. Returns how many.
  def sign_out_all!
    count = raw.sum { |item| UserSession.revoke_secret(item["s"], kind: "web", reason: "signed_out") }
    clear!
    count
  end

  def clear!
    @raw = []
    @jar.delete(cookie_name, path: "/")
    @jar.delete(LIVE_COOKIE, path: "/")
  end

  def remembered?(user_id) = raw.find { |item| item["u"] == user_id }&.dig("r") == true

  # Entries with their users and live sessions, two queries, without touching last_used_at: showing the menu
  # must not keep a remembered session from ending when idle. Users that no longer exist are dropped.
  def entries
    @entries ||= begin
      digests = raw.map { |item| UserSession.digest(item["s"]) }
      users = User.where(id: raw.map { |item| item["u"] })
      sessions = UserSession.active.where(kind: "web", token_digest: digests)
      BillieQueryPipeline.warm(users, sessions) # both in one round trip; the two lines below then read the query cache
      users = users.index_by(&:id)
      sessions = sessions.index_by(&:token_digest)
      raw.filter_map do |item|
        user = users[item["u"]]
        next unless user && self.class.listable?(user)
        record = sessions[UserSession.digest(item["s"])]
        live = record && record.user_id == user.id && user.active_for_authentication? &&
          ActiveSupport::SecurityUtils.secure_compare(record.credential_fingerprint, UserSession.fingerprint(user))
        Entry.new(user: user, secret: item["s"], session: (record if live))
      end
    end
  end

  def entry_for(user_id) = entries.find { |entry| entry.user_id == user_id }

  private

  # The list persists (30 days, the longest session) only while it holds a remembered entry; otherwise it ends
  # with the browser, like the Rails session. The live marker always ends with the browser.
  def write(list)
    @raw = list
    @entries = nil
    return clear! if list.empty?
    @nonce ||= SecureRandom.urlsafe_base64(18)
    options = {httponly: true, same_site: :lax, secure: @ssl, path: "/"}
    persistent = (list.any? { |item| item["r"] }) ? {expires: UserSession::LIFETIME.from_now} : {}
    @jar.encrypted[cookie_name] = options.merge(persistent).merge(value: {"v" => VERSION, "n" => @nonce, "a" => list})
    @jar.encrypted[LIVE_COOKIE] = options.merge(value: @nonce)
  end
end
