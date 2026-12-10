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
    rows = Array.new(6) { |i| {"category" => "row #{i} " + ("x" * 500), "amount" => i} }
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => (1..6).to_h { |d| ["d#{d}", {"totals" => {"net" => "1.00"}, "rows" => rows}] }}] }
    _, first = commentary({"factsDigest" => DIGEST, "blocks" => blocks})
    _, second = commentary({"factsDigest" => DIGEST, "blocks" => blocks})
    assert_equal first, second, "the same input truncates the same way"
    assert first["truncated"]
    assert_operator first.to_json.bytesize, :<=, Finance::Reports::Commentary::MAX_PAYLOAD_BYTES
    assert_equal 6, first.dig("figures", "b1", "d1", "rows").size, "rows are dropped from the end first"
    assert_empty first.dig("figures", "b20", "d6", "rows")
    assert_equal 120, first.dig("figures", "b1", "d1", "rows", 0, "category").length
  end

  test "truncating a large result serialises the payload a bounded number of times, not once per row (VL2-6)" do
    row = (1..24).to_h { |i| ["category__c#{i}", "x" * 120] } # wide rows of safe labels: every dropped row is big
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => (1..6).to_h { |d| ["d#{d}", {"totals" => {"n" => 1}, "rows" => Array.new(6) { row }}] }}] }
    encodes = 0
    original = ActiveSupport::JSON.method(:encode)
    counting = ->(value, *args, **kwargs) {
      encodes += 1 if value.is_a?(Hash) && value.key?(:figures)
      original.call(value, *args, **kwargs)
    }
    payload = nil
    stub_method(ActiveSupport::JSON, :encode, counting) { _, payload = commentary({"factsDigest" => DIGEST, "blocks" => blocks}) }
    assert payload["truncated"]
    assert_operator payload.to_json.bytesize, :<=, Finance::Reports::Commentary::MAX_PAYLOAD_BYTES
    assert_operator encodes, :<=, 3, "the whole payload was serialised #{encodes} times for 720 rows"
    assert payload.dig("figures", "b1", "d1", "rows").any?, "rows are still dropped from the end first"
  end

  test "a result whose totals alone exceed the cap is refused as invalid" do
    totals = (1..24).to_h { |i| ["t#{i}", (1..24).to_h { |j| ["k#{j}", "9" * 120] }] }
    blocks = (1..20).to_h { |b| ["b#{b}", {"datasets" => {"main" => {"totals" => totals}}}] }
    error = assert_raises(Finance::Reports::Commentary::Unavailable) { commentary({"factsDigest" => DIGEST, "blocks" => blocks}) }
    assert_equal "invalid", error.message
  end

  test "a small result is sent whole, without the truncated flag" do
    _, payload = commentary({"factsDigest" => DIGEST, "currency" => "USD", "blocks" => {"b1" => {"totals" => {"net" => "5.00"}, "rows" => [{"category" => "A", "amount" => 5}]}}})
    refute payload.key?("truncated")
    assert_equal [{"category" => "A", "amount" => 5}], payload.dig("figures", "b1", "main", "rows")
  end

  # --- privacy filter: decided on the server by allowlist, not by the names a client chose (WS09) ----------------

  def column(key, kind, ref = key) = {"key" => key, "kind" => kind, "ref" => ref}

  SECRETS = ["Starbucks Reserve Roastery", "Dr. Alice Example", "Chase Sapphire", "ACME Payroll", "alice@example.test", "4111111111111111", "INV-2026-000123"].freeze

  test "an entry-level or identifying dataset under an unknown name sends totals only" do
    datasets = {
      "largest_purchases" => {"columns" => [column("date", "dimension"), column("description", "dimension"), column("amount", "metric", "total_spending")],
                              "rows" => [["2026-11-03", "Starbucks Reserve Roastery", -18.4], ["2026-11-04", "Dr. Alice Example", -220]], "totals" => {"amount" => -238.4}},
      "top_payees" => {"columns" => [column("payee", "dimension", "merchant"), column("total_spending", "metric")], "rows" => [["Starbucks Reserve Roastery", 18.4]], "totals" => {"total_spending" => 18.4}},
      "wallets" => {"columns" => [column("name", "dimension", "account"), column("balance", "metric")], "rows" => [["Chase Sapphire", 1200]], "totals" => {"assets" => 1200}},
      "relabelled" => {"columns" => [column("category", "dimension", "merchant"), column("total", "metric")], "rows" => [["ACME Payroll", 5000]], "totals" => {"total" => 5000}},
      "unknown_dimension" => {"columns" => [column("who", "dimension", "who"), column("total", "metric")], "rows" => [["Dr. Alice Example", 1]], "totals" => {"total" => 1}},
      "wide_rows" => {"columns" => [column("category", "dimension")], "rows" => [["Dining", "Starbucks Reserve Roastery"]], "totals" => {}},
      "loose_hashes" => {"rows" => [{"who" => "Dr. Alice Example", "note" => "ACME Payroll", "category" => "Dining", "amount" => 12}], "totals" => {"owner" => "Dr. Alice Example", "net" => "12.00"}}
    }
    _, payload = commentary({"factsDigest" => DIGEST, "blocks" => {"b1" => {"datasets" => datasets}}})
    sent = payload.to_json
    SECRETS.each { |secret| refute_includes sent, secret }
    figures = payload.dig("figures", "b1")
    refute figures.key?("top_payees"), "a payee dataset is withheld whatever it is called"
    %w[largest_purchases wallets relabelled unknown_dimension wide_rows].each do |name|
      next unless figures.key?(name)
      assert_equal [[], true], figures[name].values_at("rows", "rows_withheld"), name
    end
    assert_equal({"amount" => -238.4}, figures.dig("largest_purchases", "totals"), "the totals still drive the commentary")
    assert_equal [{"category" => "Dining", "amount" => 12}], figures.dig("loose_hashes", "rows")
    assert_equal({"net" => "12.00", "owner" => nil}, figures.dig("loose_hashes", "totals"))
  end

  test "aggregate datasets keep their category and period labels and numbers" do
    datasets = {
      "by_category" => {"columns" => [column("category", "dimension"), column("category__key", "dimension", "category"), column("total_spending", "metric"), column("total_spending__change_pct", "metric")],
                        "rows" => [["Dining", "dining", 412.5, "12.5%"], ["Groceries", "groceries", 380, nil]], "totals" => {"total_spending" => 792.5}, "complete" => true},
      "monthly" => {"columns" => [column("date", "dimension"), column("total_income", "metric"), column("surplus", "metric")], "rows" => [["2026-10", 5000, 900], ["2026-11", 5000, "1100.00"]], "totals" => {}}
    }
    _, payload = commentary({"factsDigest" => DIGEST, "period" => {"from" => "2026-10-01", "to" => "2026-11-30"}, "currency" => "USD", "blocks" => {"b1" => {"datasets" => datasets}}})
    figures = payload.dig("figures", "b1")
    assert_equal [["Dining", nil, 412.5, "12.5%"], ["Groceries", nil, 380, nil]], figures.dig("by_category", "rows")
    assert_equal [["2026-10", 5000, 900], ["2026-11", 5000, "1100.00"]], figures.dig("monthly", "rows")
    assert_equal true, figures.dig("by_category", "complete")
    assert_equal [{"from" => "2026-10-01", "to" => "2026-11-30"}, "USD"], payload.values_at("period", "currency")
  end

  test "a label that looks like an identifier is dropped even in a safe column, and so is such a title" do
    datasets = {"by_category" => {"columns" => [column("category", "dimension"), column("total", "metric")],
                                  "rows" => [["Card 4111111111111111", 5], ["alice@example.test", 6], ["Dining", 7]], "totals" => {"total" => 18}}}
    sent = []
    gateway = Object.new
    gateway.define_singleton_method(:complete) { |user:, request:| sent << request and FakeExecution.new(FakeResponse.new("MOCKED")) }
    stub_method(Ai::Router, :available?, true) do
      Finance::Reports::Commentary.new(user: @user, result: {"factsDigest" => DIGEST, "blocks" => {"b1" => {"datasets" => datasets}}}, title: "Statement 4111111111111111", gateway: gateway).call
    end
    payload = JSON.parse(sent.first.messages.first[:content])
    assert_equal [[nil, 5], [nil, 6], ["Dining", 7]], payload.dig("figures", "b1", "by_category", "rows")
    assert_nil payload["report"]
    refute_includes payload.to_json, "4111111111111111"
  end
end
