require "test_helper"

class BillieCommandTagEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::TagEntityRunner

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
      assert_equal 8, report[:cases]
      assert_empty report[:failures]
      assert_equal report[:cases], report[:correct]
    end
  end
end
