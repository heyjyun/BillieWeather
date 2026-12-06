require "test_helper"

class BillieCommandTagEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::TagEntityRunner
  # Open failures, by case id: none (the one punctuation-insensitive tag case collided with the sealed held-out split and was removed).
  KNOWN_OPEN = %w[].freeze

  test "candidate tag lookups distinguish the owner's tags from partial, missing and foreign-only names" do
    books = JSON.parse(Runner::ROOT.join("books.json").read).transform_values do |spec|
      user = create(:onboarded_user, email: "tag-eval-#{SecureRandom.uuid}@example.com", usage_region: "US")
      ids = spec.fetch("tags").to_h do |ref, name|
        [ref, Finance::Tag.create!(user: user, name: name).id.to_s]
      end
      statement = user.finance_statements.create!(filename: "tag-evaluation.csv", currency: "USD",
        sha256: SecureRandom.hex(32), transaction_count: 1)
      user.finance_transactions.create!(statement: statement, booked_on: Date.new(2026, 10, 17), description: spec.fetch("merchant"),
        amount: "-6.25", category: Finance::Transaction::UNCATEGORIZED)
      Runner::Book.new(user: user, context: BillieCommand::ContextBuilder.new(user).build(locale: "en"), ids_by_ref: ids)
    end

    assert_no_difference(["Finance::Tag.count", "Finance::TransactionTag.count", "Finance::TagRule.count"]) do
      report = Runner.run(books: books)
      assert_equal "candidate", report[:split]
      assert_equal Runner::ROOT.join("candidate.jsonl").each_line.count, report[:cases]
      assert_operator report[:cases], :>=, 15
      assert_empty report[:failures] - KNOWN_OPEN, "new tag entity failures"
      assert_equal report[:cases] - report[:failures].size, report[:correct]
    end
  end
end
