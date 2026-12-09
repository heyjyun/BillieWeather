# frozen_string_literal: true

require "digest"
require "json"

# The schema this build expects, for the local-first standby compatibility check (ops/local-production/lib/billie_prod/
# schema_compat.py). Derived from the migration files in the image, never from a database, so it answers even when the
# database is down and names no data: GET /up/schema returns
#   {"rails": {"count": N, "max": "<latest db/migrate version>", "digest": sha256 of the sorted versions joined by "\n"}}
# The Python side computes the same digest from `git ls-tree` of the commit an image was built from and compares it with
# the migrations a database has applied (public.schema_migrations). Versions only: no table, host or credential.
module BillieSchemaVersion
  ROOT = File.expand_path("..", __dir__)
  FILE = /\A(\d+)_[_a-z0-9]*\.?[_a-z0-9]*\.rb\z/  # Rails: MigrationFilenameRegexp (engine copies are name.engine.rb)
  HEADERS = {"content-type" => "application/json", "cache-control" => "no-store"}.freeze

  module_function

  def versions(root = ROOT)
    Dir.children(File.join(root.to_s, "db", "migrate")).filter_map { |name| name[FILE, 1] }.sort
  rescue SystemCallError
    []
  end

  def summarize(list)
    list = list.map(&:to_s).sort
    {count: list.size, max: list.last, digest: Digest::SHA256.hexdigest(list.join("\n"))}
  end

  def expected(root = ROOT)
    @expected ||= {}
    @expected[root.to_s] ||= summarize(versions(root))
  end

  def payload(root = ROOT) = {rails: expected(root)}

  # Rack endpoint for GET/HEAD /up/schema (exempt from the origin guard like /up, see BillieOriginGuard).
  class Endpoint
    def self.call(env)
      return [405, BillieSchemaVersion::HEADERS.merge("allow" => "GET, HEAD"), []] unless %w[GET HEAD].include?(env["REQUEST_METHOD"])
      info = BillieSchemaVersion.payload
      return [503, BillieSchemaVersion::HEADERS.dup, [{error: "no migrations in this build"}.to_json]] if info[:rails][:count].zero?
      [200, BillieSchemaVersion::HEADERS.dup, [info.to_json]]
    end
  end
end
