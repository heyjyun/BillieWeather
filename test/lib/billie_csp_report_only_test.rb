require "test_helper"
require Rails.root.join("lib/billie_csp_report_only").to_s

class BillieCspReportOnlyTest < ActiveSupport::TestCase
  PAGE = [200, {"content-type" => "text/html; charset=utf-8"}, ["<html></html>"]].freeze

  def middleware(response = PAGE, log: StringIO.new, **options)
    @log = log
    BillieCspReportOnly.new(->(_env) { [response[0], response[1].dup, response[2]] }, logger: Logger.new(log), **options)
  end

  def post_report(app, body, length: body.bytesize)
    app.call("REQUEST_METHOD" => "POST", "PATH_INFO" => "/csp-reports", "CONTENT_LENGTH" => length.to_s, "rack.input" => StringIO.new(body))
  end

  test "an HTML response gets the report-only header and other responses do not" do
    _, headers, = middleware.call("REQUEST_METHOD" => "GET", "PATH_INFO" => "/")
    assert_match(/\Adefault-src 'self'; script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client; /, headers["content-security-policy-report-only"])
    _, headers, = middleware([200, {"content-type" => "application/json"}, ["{}"]]).call("REQUEST_METHOD" => "GET", "PATH_INFO" => "/")
    assert_nil headers["content-security-policy-report-only"]
  end

  test "a policy the page set itself is kept" do
    own = [200, {"content-type" => "text/html", "content-security-policy-report-only" => "default-src 'none'"}, [""]]
    _, headers, = middleware(own).call("REQUEST_METHOD" => "GET", "PATH_INFO" => "/")
    assert_equal "default-src 'none'", headers["content-security-policy-report-only"]
  end

  test "connect-src follows the Identity service address" do
    url = "https://identity.one.example"
    app = middleware(identity_url: -> { url })
    assert_includes app.policy, "connect-src 'self' https://accounts.google.com/gsi/ https://identity.one.example;"
    url = "https://identity.two.example"
    assert_includes app.policy, "connect-src 'self' https://accounts.google.com/gsi/ https://identity.two.example;"
  end

  test "GET /csp-reports is not the endpoint" do
    status, = middleware.call("REQUEST_METHOD" => "GET", "PATH_INFO" => "/csp-reports")
    assert_equal 200, status
    assert_empty @log.string
  end

  test "both report shapes are logged" do
    app = middleware
    assert_equal 204, post_report(app, {"csp-report" => {"violated-directive" => "style-src", "blocked-uri" => "inline", "document-uri" => "https://a.example/p"}}.to_json).first
    post_report(app, [{"type" => "csp-violation", "body" => {"effectiveDirective" => "img-src", "blockedURL" => "https://i.example/a.png?x=1", "documentURL" => "https://a.example/q", "sourceFile" => "https://a.example/s.js", "lineNumber" => 3}}].to_json)
    lines = @log.string.lines.grep(/csp-report/)
    assert_equal 2, lines.size
    assert_includes lines[0], "directive=style-src blocked=inline page=https://a.example/p source=-:0"
    assert_includes lines[1], "directive=img-src blocked=https://i.example/a.png page=https://a.example/q source=https://a.example/s.js:3"
  end

  test "matching sanitized violations are logged once per minute while distinct pages stay visible" do
    app = middleware
    window = 20
    app.stub(:report_window, -> { window }) do
      report = ->(page) { {"csp-report" => {"effective-directive" => "style-src", "blocked-uri" => "inline", "document-uri" => "https://a.example/#{page}"}}.to_json }

      assert_equal 204, post_report(app, report.call("settings?view=appearance")).first
      assert_equal 204, post_report(app, report.call("settings?view=notifications")).first
      assert_equal 204, post_report(app, report.call("accounts")).first
      assert_equal 2, @log.string.lines.grep(/csp-report/).size

      window += 1
      assert_equal 204, post_report(app, report.call("settings")).first
      assert_equal 3, @log.string.lines.grep(/csp-report/).size
    end
  end

  test "distinct page violations share the existing per-minute logging limit" do
    app = middleware
    app.stub(:report_window, 20) do
      (1..BillieCspReportOnly::LIMIT + 1).each do |page|
        report = {"csp-report" => {"effective-directive" => "style-src", "document-uri" => "https://a.example/pages/#{page}"}}
        assert_equal 204, post_report(app, report.to_json).first
      end
      assert_equal BillieCspReportOnly::LIMIT, @log.string.lines.grep(/csp-report/).size
    end
  end

  test "hostile bodies are answered 204 and cannot forge or flood the log" do
    app = middleware
    assert_equal 204, post_report(app, "not json").first
    assert_equal 204, post_report(app, "{}").first
    assert_equal 204, post_report(app, "[1, null, \"x\"]").first
    assert_equal 204, post_report(app, "x" * (BillieCspReportOnly::MAX_BODY + 1)).first
    assert_equal 204, post_report(app, {"csp-report" => {"blocked-uri" => "y" * 20_000}}.to_json, length: 10).first
    assert_empty @log.string.lines.grep(/csp-report\] directive/)

    post_report(app, {"csp-report" => {"effective-directive" => "script-src\n[csp-report] forged", "blocked-uri" => "z" * 500}}.to_json)
    lines = @log.string.lines.grep(/csp-report/)
    assert_equal 1, lines.size
    assert_operator lines.first.length, :<, 600
    assert_no_match(/^\[csp-report\] forged/, @log.string)
    post_report(app, {"csp-report" => {"effective-directive" => "script-src\u202Edetceted", "blocked-uri" => "inline"}}.to_json)
    assert_no_match(/\u202E/, @log.string, "bidi controls cannot reorder what a reader of the log sees")

    many = Array.new(5) { {"type" => "csp-violation", "body" => {"effectiveDirective" => "script-src"}} }.to_json
    40.times { post_report(app, many) }
    assert_operator @log.string.lines.grep(/csp-report/).size, :<=, 2 * BillieCspReportOnly::LIMIT, "at most LIMIT lines per minute (the run may cross one minute boundary)"
  end
end
