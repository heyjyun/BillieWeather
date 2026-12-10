# Owner-run revocation of every stored platform OAuth credential (PWA-184, owner decision O1). Behind
# `bin/rails billie:platform_oauth:revoke` (lib/tasks/platform_oauth.rake).
#
# The platform API is switched off (BILLIE_PLATFORM_OAUTH, config/initializers/doorkeeper.rb), which makes stored
# tokens inert but leaves them live in the database: switching the API back on would make them work again. This
# marks them revoked, so that they stay dead whatever the switch says.
#
#   - The default is a report: counts per application, nothing is changed.
#   - CONFIRM=revoke sets `revoked_at` on every access token and access grant that is not already revoked, in
#     one transaction. Rows are kept. Running it again changes nothing.
#   - BILLIE_RELEASE_APPROVAL, when given, is recorded as the audit label in the output and the log. It is a label,
#     not a gate (owner policy, docs/operations/AUTHORIZED_OPERATIONS.md); CONFIRM=revoke is what leaves the dry run.
#   - Token, grant and application secret values are never read into the output.
#
# It deliberately does not delete anything. `oauth_applications` is referenced by `users.platform_agent_of_id`
# and `memberships.platform_agent_of_id` (foreign keys without ON DELETE), and destroying an application
# destroys its agent user, which is a member and an administrator of a team. Removing those people-shaped rows
# is a separate decision; the report lists them so it can be made with the numbers in hand.
class PlatformOauthRevocation
  Refused = Class.new(StandardError)

  CONFIRMATION = "revoke".freeze

  def initialize(now: Time.current)
    @now = now
  end

  # Counts only. `live` is what would authenticate today if the platform API were switched on.
  def report
    tokens = tally(Doorkeeper.config.access_token_model)
    grants = tally(Doorkeeper.config.access_grant_model)
    agents = User.where.not(platform_agent_of_id: nil).group(:platform_agent_of_id).count
    memberships = Membership.where.not(platform_agent_of_id: nil).group(:platform_agent_of_id).count
    applications = Doorkeeper.config.application_model.order(:id).pluck(:id, :team_id, :name, :created_at).map do |id, team_id, name, created_at|
      {id: id, team_id: team_id, name: name.to_s, created_at: created_at&.utc&.iso8601,
       tokens: tokens.fetch(id, empty_tally), grants: grants.fetch(id, empty_tally),
       agent_users: agents.fetch(id, 0), agent_memberships: memberships.fetch(id, 0)}
    end
    {applications: applications, tokens: total(tokens), grants: total(grants),
     agent_users: agents.values.sum, agent_memberships: memberships.values.sum}
  end

  # Returns {tokens_revoked:, grants_revoked:, audit_label:, at:}. Raises Refused, having changed nothing, unless
  # the confirmation is exactly CONFIRMATION.
  def revoke!(confirm:, audit_label: nil)
    raise Refused, "CONFIRM=#{CONFIRMATION} is required to revoke; nothing was changed" unless confirm.to_s.strip == CONFIRMATION
    label = audit_label.to_s.strip

    result = ActiveRecord::Base.transaction do
      {tokens_revoked: unrevoked(Doorkeeper.config.access_token_model).update_all(revoked_at: @now),
       grants_revoked: unrevoked(Doorkeeper.config.access_grant_model).update_all(revoked_at: @now)}
    end
    result = result.merge(audit_label: label.presence, at: @now.utc.iso8601)
    Rails.logger.warn("[platform_oauth] revoked tokens=#{result[:tokens_revoked]} grants=#{result[:grants_revoked]} " \
      "audit_label=#{label.presence.inspect}")
    result
  end

  # The rake task's body: `env` is ENV, `out` receives the lines. Returns true unless it refused.
  def self.run(env: ENV, out: $stdout, now: Time.current)
    service = new(now: now)
    confirm = env["CONFIRM"].to_s.strip
    print_report(service.report, out)
    if confirm.empty?
      out.puts "DRY RUN: nothing was changed. To revoke every token and grant that is not revoked yet, run again with CONFIRM=#{CONFIRMATION}."
      return true
    end
    result = service.revoke!(confirm: confirm, audit_label: env["BILLIE_RELEASE_APPROVAL"])
    out.puts "REVOKED: access tokens #{result[:tokens_revoked]}, access grants #{result[:grants_revoked]}" \
      "#{" (audit label #{result[:audit_label]})" if result[:audit_label]} at #{result[:at]}. Rows are kept; nothing was deleted."
    print_report(service.report, out, heading: "After")
    true
  rescue Refused => e
    out.puts "REFUSED: #{e.message}"
    false
  end

  def self.print_report(report, out, heading: "Platform OAuth credentials")
    out.puts "#{heading}: #{report[:applications].size} application(s); access tokens #{counts(report[:tokens])}; " \
      "access grants #{counts(report[:grants])}; API agent users #{report[:agent_users]}, agent memberships #{report[:agent_memberships]}"
    report[:applications].each do |application|
      out.puts "  application #{application[:id]} (team #{application[:team_id] || "none"}, #{application[:name].inspect}, " \
        "created #{application[:created_at]}): tokens #{counts(application[:tokens])}; grants #{counts(application[:grants])}; " \
        "agent users #{application[:agent_users]}, agent memberships #{application[:agent_memberships]}"
    end
  end

  def self.counts(tally)
    "live #{tally[:live]}, expired #{tally[:expired]}, revoked #{tally[:revoked]}"
  end

  private

  def empty_tally = {live: 0, expired: 0, revoked: 0}

  # Not revoked yet (a revocation dated in the future has not happened): what revoke! touches. Expired rows are
  # included, so that a later change of expiry rules cannot revive them.
  def unrevoked(model)
    model.where("revoked_at IS NULL OR revoked_at > ?", @now)
  end

  # {application_id => {live:, expired:, revoked:}}. A grant always has expires_in; a token made on the "API"
  # page has none and never expires.
  def tally(model)
    state = Arel.sql(model.sanitize_sql_array([<<~SQL.squish, @now, @now]))
      CASE WHEN revoked_at IS NOT NULL AND revoked_at <= ? THEN 'revoked'
           WHEN expires_in IS NOT NULL AND created_at + expires_in * INTERVAL '1 second' <= ? THEN 'expired'
           ELSE 'live' END
    SQL
    model.group(:application_id, state).count.each_with_object({}) do |((application_id, name), count), result|
      (result[application_id] ||= empty_tally)[name.to_sym] = count
    end
  end

  def total(tallies)
    tallies.values.each_with_object(empty_tally) { |tally, sum| tally.each { |name, count| sum[name] += count } }
  end
end
