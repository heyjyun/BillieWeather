require "digest"
require "rack/utils"

# Content-versioned URLs for the hand-written files in public/ (billie.css, billie.js, ...), which
# are not fingerprinted by Propshaft. `BilliePublicAssets.path("/billie.css")` returns
# "/billie.css?v=<16 hex of the file's SHA-256>".
#
# Why: the Cloudflare Worker (ops/cloudflare/worker.mjs) forces `private, no-store` on everything
# that is not a fingerprinted /assets/ file, so every page view re-downloaded ~12 stylesheets and
# scripts from Cloud Run (2026-12-06 measurement: 549 billie.css requests for 99 /app views).
#
# A versioned URL is only cacheable when the version names the bytes this process serves. During a
# rollout, HTML from a new revision can reach an old one; that old revision answers `no-store`
# (Middleware), so the edge never stores old bytes under a new version.
module BilliePublicAssets
  VERSIONABLE = /\A\/[A-Za-z0-9_.-]+\.(?:css|js|mjs)\z/
  VERSION = /\A[0-9a-f]{16}\z/
  IMMUTABLE = "public, max-age=31536000, immutable"

  @digests = {}
  @mutex = Mutex.new

  class << self
    attr_writer :root

    def root = @root ||= Rails.root.join("public")

    # The versioned URL for a public file, or the path unchanged when it is not a known public file.
    def path(path)
      version = digest(path)
      version ? "#{path}?v=#{version}" : path
    end

    # 16 hex characters of the file's SHA-256, recomputed when the file changes (development edits).
    def digest(path)
      return unless path.is_a?(String) && VERSIONABLE.match?(path)
      file = root.join(path.delete_prefix("/"))
      stat = File.stat(file)
      return unless stat.file?
      key = [stat.mtime.to_r, stat.size]
      cached = @digests[path]
      return cached.last if cached&.first == key
      value = Digest::SHA256.file(file).hexdigest[0, 16]
      @mutex.synchronize { @digests[path] = [key, value] }
      value
    rescue Errno::ENOENT, Errno::ENOTDIR
      nil
    end

    def reset! = @mutex.synchronize { @digests = {} }
  end

  # Sets Cache-Control on GET/HEAD requests for a versioned public file: immutable when `v` is this
  # file's current digest, `no-store` when it is not (stale or unknown version). Other requests,
  # including the same file without `v`, are left exactly as before.
  class Middleware
    def initialize(app) = @app = app

    # The path and version are read before the app runs: Warden's failure handling rewrites
    # env["PATH_INFO"] (to /unauthenticated) on its way to the 401, which made such answers keep their
    # own `no-cache` instead of `no-store` (seen at the edge 2026-12-06 for /app.js?v=<hex>).
    def call(env)
      version = versioned_request(env)
      path = env["PATH_INFO"].to_s.dup
      status, headers, body = @app.call(env)
      return [status, headers, body] unless version
      headers["cache-control"] = (status == 200 && version == BilliePublicAssets.digest(path)) ? IMMUTABLE : "no-store"
      [status, headers, body]
    end

    private

    def versioned_request(env)
      return unless %w[GET HEAD].include?(env["REQUEST_METHOD"]) && VERSIONABLE.match?(env["PATH_INFO"].to_s)
      query = Rack::Utils.parse_query(env["QUERY_STRING"].to_s)
      version = query["v"]
      version if query.keys == ["v"] && version.is_a?(String) && VERSION.match?(version)
    end
  end
end
