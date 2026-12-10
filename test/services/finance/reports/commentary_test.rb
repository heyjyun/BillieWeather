require "test_helper"
require_relative "../../../support/billie_method_stub"

# Report commentary receives the result from the client: malformed shapes are refused cleanly (never a TypeError)
# and what is sent to the model is bounded. AI is MOCKED.
class Finance::Reports::CommentaryTest < ActiveSupport::TestCase
  include BillieMethodStub

  FakeResponse = Struct.new(:text) { def completed? = true }
  FakeExecution = Struct.new(:response)
  DIGEST = "c" * 64

  setup { @user = create(:onboarded_user) }

  def commentary(result)
    sent = []
    gateway = Object.new
    gateway.define_singleton_method(:complete) do |user:, request:|
      sent << request
      FakeExecution.new(FakeResponse.new("MOCKED: spending was steady."))
    end
    content = stub_method(Ai::Router, :available?, true) do
      Finance::Reports::Commentary.new(user: @user, result: result, title: "Dining", gateway: gateway).call
    end
    [content, sent.first && JSON.parse(sent.first.messages.first[:content])]
  end

  test "malformed blocks, datasets, rows and columns are skipped instead of raising" do
    ["a string", [1, 2], 42, nil].each do |bad|
      content, payload = commentary({"factsDigest" => DIGEST, "blocks" => bad})
      assert_equal "MOCKED: spending was steady.", content["text"]
      assert_equal({}, payload["figures"])
    end
    content, payload = commentary({"factsDigest" => DIGEST, "blocks" => {
      "b1" => {"datasets" => "nope"}, "b2" => {"datasets" => {"main" => "nope", "ok" => {"totals" => {"net" => "-20.00"}, "rows" => "x", "columns" => {"a" => 1}}}},
      "b3" => [1, 2]
    }})
    assert content
    assert_equal({"b1" => {}, "b2" => {"ok" => {"totals" => {"net" => "-20.00"}, "columns" => [], "rows" => [], "complete" => nil}}, "b3" => {}}, payload["figures"])
  end

  test "an oversized result is truncated deterministically and marked, within the byte cap" do
    rows = Array.new(6) { |i| {"label" => "row #{i} " + ("x" * 500), "amount" => i} }
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => (1..6).to_h { |d| ["d#{d}", {"totals" => {"net" => "1.00"}, "rows" => rows}] }}] }
    _, first = commentary({"factsDigest" => DIGEST, "blocks" => blocks})
    _, second = commentary({"factsDigest" => DIGEST, "blocks" => blocks})
    assert_equal first, second, "the same input truncates the same way"
    assert first["truncated"]
    assert_operator first.to_json.bytesize, :<=, Finance::Reports::Commentary::MAX_PAYLOAD_BYTES
    assert_equal 6, first.dig("figures", "b1", "d1", "rows").size, "rows are dropped from the end first"
    assert_empty first.dig("figures", "b20", "d6", "rows")
    assert_equal 120, first.dig("figures", "b1", "d1", "rows", 0, "label").length
  end

  test "a result whose totals alone exceed the cap is refused as invalid" do
    totals = (1..24).to_h { |i| ["t#{i}", (1..24).to_h { |j| ["k#{j}", "9" * 120] }] }
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => {"main" => {"totals" => totals}}}] }
    error = assert_raises(Finance::Reports::Commentary::Unavailable) { commentary({"factsDigest" => DIGEST, "blocks" => blocks}) }
    assert_equal "invalid", error.message
  end

  test "a small result is sent whole, without the truncated flag" do
    _, payload = commentary({"factsDigest" => DIGEST, "currency" => "USD", "blocks" => {"b1" => {"totals" => {"net" => "5.00"}, "rows" => [{"label" => "A"}]}}})
    refute payload.key?("truncated")
    assert_equal [{"label" => "A"}], payload.dig("figures", "b1", "main", "rows")
  end
end
