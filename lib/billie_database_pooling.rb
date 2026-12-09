# frozen_string_literal: true

# Decides whether the database connection goes through a transaction-mode pooler (PgBouncer), where
# Active Record must not use named prepared statements or session advisory locks. A pure function of
# the connection URL and the environment; config/database.yml calls it.
#
# BILLIE_DB_POOLED=1/true/yes/on  force pooled settings (any pooler: custom host, local PgBouncer, proxy)
# BILLIE_DB_POOLED=0/false/no/off  force Rails defaults, even for a "-pooler." host
# unset or empty                   not pooled for BILLIE_DB_PROVIDER=local-production, else detect Neon's "-pooler." host name in the URL
# Any other value raises at boot, so a typo cannot silently keep prepared statements behind a pooler.
module BillieDatabasePooling
  VARIABLE = "BILLIE_DB_POOLED"
  TRUE_VALUES = %w[1 true yes on].freeze
  FALSE_VALUES = %w[0 false no off].freeze
  NEON_POOLER = "-pooler."

  def self.pooled?(url, env = ENV)
    value = env[VARIABLE].to_s.strip.downcase
    return true if TRUE_VALUES.include?(value)
    return false if FALSE_VALUES.include?(value)
    raise "#{VARIABLE} must be 1, true, 0 or false (or unset), got #{env[VARIABLE].inspect}" unless value.empty?
    # The local Production cluster is reached directly (socket or 127.0.0.1): prepared statements and
    # advisory locks stay on unless a pooler is forced above.
    return false if env["BILLIE_DB_PROVIDER"] == "local-production"

    url.to_s.include?(NEON_POOLER)
  end
end
