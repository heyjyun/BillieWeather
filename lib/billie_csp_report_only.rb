# frozen_string_literal: true

require "json"
require "set"

# The strict website policy, sent as Content-Security-Policy-Report-Only on every HTML page (PWA-059), and the
# endpoint that receives the browsers' violation reports.
#
# Why report-only: the enforced policy (config/initializers/content_security_policy.rb) holds only the directives
# that cannot break a page. The rest cannot be enforced yet: Bullet Train's layouts and theme carry inline
# scripts without nonces, pages and scripts set inline styles, and a form that ends in a redirect to another
# host (Google sign-in, Stripe) is blocked by form-action in Chromium unless that host is listed. A browser
# applies this header without blocking anything and reports what it would have blocked, so the list of real
# violations can be read from the log before a directive moves to the enforced policy.
#
# Reports: POST /csp-reports (no route; answered here). One log line per report, "[csp-report] ...", holding the
# directive, the blocked origin or keyword, the page path and the source file and line. Query strings and
# fragments are dropped (they can carry reset and invitation tokens), every field is length-limited and
# printable, the body is capped, and at most LIMIT distinct lines are written per minute per process. Always 204.
class BillieCspReportOnly
  HEADER = "content-security-policy-report-only"
  REPORT_PATH = "/csp-reports"
  MAX_BODY = 16 * 1024
  LIMIT = 60
  GOOGLE = "https://accounts.google.com"

  def initialize(app, logger: nil, identity_url: nil)
    @app = app
    @logger = logger
    @identity_url = identity_url
    @mutex = Mutex.new
    @window = 0
    @seen = Set.new
  end

  def call(env)
    return receive(env) if env["PATH_INFO"] == REPORT_PATH && env["REQUEST_METHOD"] == "POST"

    status, headers, body = @app.call(env)
    headers[HEADER] = policy if html?(headers) && !headers.key?(HEADER)
    [status, headers, body]
  end

  # Google Identity Services needs exactly the four accounts.google.com/gsi/ sources below (Google's documented
  # list). connect-src also names the Identity service, which the sign-up and email verification pages call.
  def policy
    identity = @identity_url.respond_to?(:call) ? @identity_url.call.to_s : @identity_url.to_s
    @policies ||= {}
    @policies[identity] ||= {
      "default-src" => %w['self'],
      "script-src" => ["'self'", "#{GOOGLE}/gsi/client"],
      "style-src" => ["'self'", "#{GOOGLE}/gsi/style"],
      "img-src" => %w['self' data: blob:],
      "font-src" => %w['self' data:],
      "connect-src" => ["'self'", "#{GOOGLE}/gsi/", identity.presence].compact,
      "frame-src" => ["'self'", "#{GOOGLE}/gsi/"],
      "worker-src" => %w['self' blob:],
      "manifest-src" => %w['self'],
      "object-src" => %w['none'],
      "base-uri" => %w['self'],
      "frame-ancestors" => %w['self'],
      "form-action" => ["'self'", GOOGLE],
      "report-uri" => [REPORT_PATH]
    }.map { |directive, sources| "#{directive} #{sources.join(" ")}" }.join("; ").freeze
  end

  private

  def html?(headers)
    (headers["content-type"] || headers["Content-Type"]).to_s.start_with?("text/html")
  end

  def receive(env)
    declared = env["CONTENT_LENGTH"].to_i
    raw = (declared <= MAX_BODY) ? env["rack.input"]&.read(MAX_BODY + 1).to_s : ""
    reports(raw).first(5).each { |report| log(report) } if raw.bytesize <= MAX_BODY
    [204, {"cache-control" => "no-store"}, []]
  rescue => e
    log_once("unreadable (#{e.class})")
    [204, {"cache-control" => "no-store"}, []]
  end

  # Both shapes browsers send: {"csp-report": {...}} (report-uri) and [{"type": "csp-violation", "body": {...}}].
  def reports(raw)
    parsed = JSON.parse(raw)
    entries = parsed.is_a?(Array) ? parsed : [parsed]
    entries.grep(Hash).filter_map { |entry| entry["csp-report"] || entry["body"] }.grep(Hash)
  rescue JSON::ParserError
    []
  end

  def log(report)
    line = (report["line-number"] || report["lineNumber"]).to_i.clamp(0, 2_147_483_647)
    log_once("directive=#{text(report["effective-directive"] || report["effectiveDirective"] || report["violated-directive"])} " \
      "blocked=#{location(report["blocked-uri"] || report["blockedURL"])} " \
      "page=#{location(report["document-uri"] || report["documentURL"])} " \
      "source=#{location(report["source-file"] || report["sourceFile"])}:#{line}")
  end

  def log_once(message)
    log = @mutex.synchronize do
      window = report_window
      if window != @window
        @window = window
        @seen.clear
      end
      @seen.size < LIMIT && @seen.add?(message)
    end
    logger&.warn("[csp-report] #{message}") if log
  end

  def report_window = Process.clock_gettime(Process::CLOCK_MONOTONIC).to_i / 60

  # A URL without its query string and fragment, or a keyword such as "inline" or "eval".
  def location(value)
    text(value.to_s.split(/[?#]/, 2).first)
  end

  def text(value)
    value.to_s.scrub("?").gsub(/[^[:print:]]|\s|\p{Cf}/, "?")[0, 160].presence || "-" # \p{Cf}: bidi and other format controls
  end

  def logger
    @logger || (defined?(Rails) ? Rails.logger : nil)
  end
end
