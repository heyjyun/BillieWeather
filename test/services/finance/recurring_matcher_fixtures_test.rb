require "test_helper"

# Shared parity cases with recurring/matching.ts (clients/universal/test/recurring/matchingFixtures.test.ts):
# both sides replay packages/finance-core/fixtures/recurring-matching-cases.json and must agree. The
# scoring and event-history fixtures cover the same contracts on both platforms.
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
  test "replays the same evidence and corrections as the device" do
    data = fixture("recurring-match-evidence.json")
    user = create(:user)
    rule = Finance::RecurringRule.create!(user: user, name: "Internet", frequency: "monthly", interval: 1,
      start_on: user.finance_today, template: {"kind" => "expense", "amount" => "60"})
    matcher = Finance::RecurringMatcher.new(user)
    data.fetch("events").each do |event|
      source = event.fetch("source")
      after = {"source" => source, "matched_transaction_id" => event.fetch("transaction"), "merchant_key" => data.fetch("merchant"),
               "recurring_rule_id" => (%w[auto user_confirmed].include?(source) ? rule.id : nil)}
      Finance::AuditEvent.record!(user: user, action: "update", subject: rule, summary: rule.name, changes: {"after" => after})
      assert_equal event.fetch("trusted"), matcher.send(:learned_evidence_count, rule, data.fetch("merchant"))
      assert_equal event.fetch("rejected"), matcher.send(:rejected_transaction_ids, rule)
    end
  end
end
