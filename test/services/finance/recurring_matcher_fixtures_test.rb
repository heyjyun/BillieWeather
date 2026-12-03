require "test_helper"

# Shared parity cases with recurring/matching.ts (clients/universal/test/recurring/matchingFixtures.test.ts):
# both sides replay packages/finance-core/fixtures/recurring-matching-cases.json and must agree. The
# deterministic scoring core only (BAIE learned-evidence boost and rejected-transaction memory have no
# TS equivalent yet; see matching.ts's own file header) — recurring_matcher_test.rb covers those separately.
class Finance::RecurringMatcherFixturesTest < ActiveSupport::TestCase
  FIXTURES = Rails.root.join("packages/finance-core/fixtures")

  def fixture(path) = JSON.parse(File.read(FIXTURES.join(path)))

  test "Finance::RecurringMatcher#evaluate parity (recurring-matching-cases.json)" do
    fixture("recurring-matching-cases.json")["cases"].each do |c|
      # A fresh user/accounts per case: cases share this one test method (so the fixture file's order
      # and names stay readable in failures), but each case's candidate pool must be its own — reusing
      # a user across cases would let an earlier case's leftover unlinked transaction contaminate a
      # later one's pool.
      user = create(:user)
      Finance::Profile.create!(user: user, current_balance: "1000")
      accounts = {
        1 => Finance::BankAccount.create!(user: user, manual: true, name: "Checking", account_type: "checking", currency: "USD"),
        2 => Finance::BankAccount.create!(user: user, manual: true, name: "Secondary", account_type: "checking", currency: "USD"),
      }

      t = c["template"]
      template = {"kind" => t["kind"], "account_id" => accounts.fetch(t["accountId"]).id.to_s, "amount_kind" => t["amountKind"] || "fixed"}
      template["amount"] = (t["amountCents"] / 100.0).to_s if t["amountCents"]
      template["estimated_min"] = (t["estimatedMinCents"] / 100.0).to_s if t["estimatedMinCents"]
      template["estimated_max"] = (t["estimatedMaxCents"] / 100.0).to_s if t["estimatedMaxCents"]
      rule = Finance::RecurringRule.create!(user: user, name: "Fixture", frequency: "monthly", interval: 1,
        start_on: Date.parse(c["date"]), template: template)

      by_fixture_id = {}
      Array(c["pool"]).each do |p|
        tx = Finance::Transaction.create!(user: user, bank_account: accounts.fetch(p["accountId"]), booked_on: Date.parse(p["occurredOn"]),
          description: "Fixture tx #{p["id"]}", amount: (p["amountCents"] / 100.0).to_s, category: Finance::Transaction::UNCATEGORIZED,
          kind: p["kind"], entry_origin: "manual")
        by_fixture_id[p["id"]] = tx
      end

      evaluation = Finance::RecurringMatcher.new(user).evaluate(rule, Date.parse(c["date"]))
      assert_equal c["expectedOutcome"], evaluation.outcome.to_s, "case: #{c["name"]}"
      if c["expectedTransactionId"]
        assert_equal by_fixture_id.fetch(c["expectedTransactionId"]).id, evaluation.link_transaction.id, "case: #{c["name"]}"
      end
      if c["expectedPartialWith"]
        best = evaluation.candidates.max_by(&:confidence)
        by_id = by_fixture_id.transform_values(&:id).invert
        actual = ([by_id.fetch(best.transaction.id)] + Array(best.partial_with).map { |id| by_id.fetch(id) }).sort
        assert_equal c["expectedPartialWith"].sort, actual, "case: #{c["name"]}"
      end
    end
  end
end
