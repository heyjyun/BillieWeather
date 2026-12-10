require "test_helper"
require_relative "../support/billie_method_stub"

# VL2-b adversarial: row 26. Commentary payload cap with deep/multibyte/invalid-UTF-8/max-size input. MOCKED AI.
class Vl2bCommentaryPayloadTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub

  setup do
    @user = create(:onboarded_user)
    sign_in @user
    get "/app/reports"
    @sent = []
    sent = @sent
    @complete = ->(**kw) { sent << kw[:request].messages.first[:content]; Struct.new(:response).new(Struct.new(:text) { def completed? = true }.new("MOCKED")) }
  end

  def post_raw(raw)
    stub_method(Ai::Router, :available?, true) do
      stub_method(Ai::Gateway, :complete, @complete) do
        post "/app/reports/commentary", params: raw, headers: {"CONTENT_TYPE" => "application/json"}
      end
    end
  end

  def nest(depth) = depth.zero? ? "😀" * 130 : {"k" => nest(depth - 1), "l" => [nest(depth - 1)]}

  test "deep and multibyte values are bounded to 16 KB" do
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => (1..6).to_h { |d| ["d#{d}", {"totals" => nest(4), "rows" => Array.new(7) { nest(2) }, "columns" => ["😀" * 500]}] }}] }
    raw = {definition: {title: "😀" * 10_000}, locale: "😀" * 100, result: {factsDigest: "a" * 64, currency: "😀" * 1000, blocks: blocks}}.to_json
    puts "raw bytes=#{raw.bytesize}"
    post_raw(raw)
    assert_response :success
    puts "reason=#{response.parsed_body["reason"].inspect} sent=#{@sent.map(&:bytesize).inspect}"
    @sent.each { |s| assert_operator s.bytesize, :<=, 16.kilobytes }
  end

  test "near-4MB body built to make the truncation loop re-serialize many times" do
    row = (1..24).to_h { |i| ["c#{i}", "x" * 120] } # ~3.4 KB per row after bounding
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => (1..6).to_h { |d| ["d#{d}", {"totals" => {"n" => 1}, "rows" => Array.new(6) { row }}] }}] }
    raw = {definition: {title: "t"}, locale: "en", result: {factsDigest: "a" * 64, blocks: blocks}}.to_json
    small = {definition: {title: "t"}, locale: "en", result: {factsDigest: "a" * 64, blocks: {"b" => {"totals" => {"n" => 1}}}}}.to_json
    t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    post_raw(small)
    puts "small request elapsed=#{(Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0).round(2)}s"
    @sent.clear
    t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    post_raw(raw)
    elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC) - t
    puts "raw bytes=#{raw.bytesize} status=#{response.status} elapsed=#{elapsed.round(2)}s sent=#{@sent.map(&:bytesize).inspect}"
    assert_response :success
    assert_operator elapsed, :<, 2.0, "truncation is quadratic: #{elapsed.round(2)}s for one request (rate limit 30/min/user)"
  end

  test "lone surrogate / invalid UTF-8 in a figure is not a 500" do
    raw = '{"definition":{"title":"t"},"locale":"en","result":{"factsDigest":"' + "a" * 64 + '","blocks":{"b":{"totals":{"x":"\ud800"}}}}}'
    post_raw(raw)
    assert_operator response.status, :<, 500, "status #{response.status}"
    raw2 = ('{"definition":{"title":"t"},"locale":"en","result":{"factsDigest":"' + "a" * 64 + '","blocks":{"b":{"totals":{"x":"').b + "\xff\xfe".b + '"}}}}}'.b
    post_raw(raw2)
    assert_operator response.status, :<, 500, "status #{response.status}"
  end

  test "nesting beyond the JSON parser limit is not a 500" do
    raw = '{"definition":{"title":"t"},"locale":"en","result":{"factsDigest":"' + "a" * 64 + '","blocks":{"b":{"totals":' + "[" * 5000 + "]" * 5000 + "}}}}"
    post_raw(raw)
    assert_operator response.status, :<, 500, "status #{response.status}"
  end
end
