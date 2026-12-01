require "test_helper"

class LoginEvents::UserAgentTest < ActiveSupport::TestCase
  def parse(agent, path: "/users/sign_in") = LoginEvents::UserAgent.parse(agent, path: path).to_h.values

  test "website browsers and devices" do
    assert_equal ["desktop", "Windows", "Microsoft Edge", "web"],
      parse("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0 Safari/537.36 Edg/158.0")
    assert_equal ["mobile", "Android", "Chrome", "web"],
      parse("Mozilla/5.0 (Linux; Android 16; Pixel 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0 Mobile Safari/537.36")
    assert_equal ["tablet", "iOS", "Safari", "web"],
      parse("Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1")
    assert_equal ["desktop", "Linux", "Firefox", "web"], parse("Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0")
    assert_equal [nil, nil, nil, "web"], parse("")
  end

  test "requests to the app API are the app, on the operating system its web view reports" do
    assert_equal ["desktop", "macOS", "BillieWeather app", "macos"],
      parse("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", path: "/api/client/v1/session")
    assert_equal ["desktop", "Windows", "BillieWeather app", "windows"],
      parse("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0 Safari/537.36 Edg/158.0", path: "/api/client/v1/session")
    assert_equal ["other", nil, "BillieWeather app", "unknown"], parse("billie-acceptance/1", path: "/api/client/v1/session")
  end

  test "app requests without a usable User-Agent take the app's own platform label; websites never do" do
    hinted = ->(agent, hint, path: "/api/client/v1/session") { LoginEvents::UserAgent.parse(agent, path: path, platform_hint: hint).to_h.values }
    assert_equal ["desktop", "macOS", "BillieWeather app", "macos"], hinted.call("", "macos")
    assert_equal ["desktop", "Windows", "BillieWeather app", "windows"], hinted.call(nil, "Windows")
    assert_equal ["desktop", "macOS", "BillieWeather app", "macos"], hinted.call("reqwest/0.12", "macos")
    assert_equal ["desktop", "Windows", "BillieWeather app", "windows"],
      hinted.call("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0", "macos"),
      "an operating system named in the User-Agent wins over the label"
    assert_equal ["other", nil, "BillieWeather app", "unknown"], hinted.call("billie-acceptance/1", "unknown")
    assert_equal ["other", nil, "BillieWeather app", "unknown"], hinted.call("billie-acceptance/1", "<script>"), "only allowlisted labels"
    assert_equal [nil, nil, nil, "web"], hinted.call("", "macos", path: "/users/sign_in"), "the website ignores the header"
  end

  test "link-local front-end addresses are never stored as a client IP" do
    assert_nil LoginEvents::Recorder.ip("169.254.169.126")
    assert_nil LoginEvents::Recorder.ip("fe80::1")
    assert_equal "2601:240:cf00:405c::1", LoginEvents::Recorder.ip("2601:240:cf00:405c::1")
    assert_equal "203.0.113.4", LoginEvents::Recorder.ip("203.0.113.4")
    assert_nil LoginEvents::Recorder.ip("not-an-ip")
  end
end
