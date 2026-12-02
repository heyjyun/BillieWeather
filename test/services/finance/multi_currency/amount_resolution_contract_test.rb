require "test_helper"

# Replays the shared amount-resolution cases (also replayed by packages/finance-core/test/amounts.test.ts), so
# the Ruby Resolver and the TypeScript port cannot drift (docs/architecture/multi-currency-ledger.md §4).
class AmountResolutionContractTest < ActiveSupport::TestCase
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/amount-resolution.json")
  CASES = JSON.parse(File.read(FIXTURE)).fetch("cases")

  test "the fixture covers the contract" do
    assert_operator CASES.size, :>=, 20
    assert_equal CASES.size, CASES.map { |c| c["name"] }.uniq.size
    assert CASES.any? { |c| c["error"] == "mixed_settlement" }
  end

  CASES.each do |example|
    test "resolves #{example.fetch("name")}" do
      if example.key?("error")
        error = assert_raises(ArgumentError) { Finance::Amounts::Resolver.resolve(example.fetch("facts")) }
        assert_equal example["error"], error.message
      else
        actual = JSON.parse(JSON.generate(Finance::Amounts::Resolver.resolve(example.fetch("facts"))))
        assert_equal example.fetch("expected"), actual
      end
    end
  end
end
