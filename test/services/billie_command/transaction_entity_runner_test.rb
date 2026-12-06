require "test_helper"

class BillieCommandTransactionEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::TransactionEntityRunner
  # Open: Chinese merchant text without word breaks ("滴滴打车" for 滴滴出行) needs segmentation.
  KNOWN_OPEN = %w[dv_tx_027].freeze

  test "update and delete previews resolve synthetic transaction references without performing mutations" do
    books = JSON.parse(Runner::ROOT.join("books.json").read).transform_values do |spec|
      user = create(:onboarded_user)
      account = user.finance_bank_accounts.create!(manual: true, name: "Studio", account_type: "checking", currency: "USD")
      ids = spec.to_h do |ref, attrs|
        merchant = attrs["merchant"] && Finance::Merchant.find_or_create_by!(user: user, name: attrs["merchant"])
        row = user.finance_transactions.create!(merchant: merchant, bank_account: account, entry_origin: "manual", kind: "expense", amount: attrs.fetch("amount"),
          booked_on: Date.iso8601(attrs.fetch("date")), description: attrs.fetch("description"), category: Finance::Transaction::UNCATEGORIZED, category_source: "user",
          deleted_at: (Time.utc(2026, 11, 28) if attrs["deleted"]))
        [ref, row.id.to_s]
      end
      context = BillieCommand::ContextBuilder.new(user).build(locale: "en", now: Time.utc(2026, 12, 1, 18))
      Runner::Book.new(user: user, context: context, ids_by_ref: ids)
    end
    report = Runner.run(books: books)
    assert_equal Runner::ROOT.join("candidate.jsonl").each_line.count, report[:cases]
    assert_operator report[:cases], :>=, 28
    # Mentions a careful person resolves but the transaction search cannot yet. Any other miss is a regression.
    assert_empty report[:failures] - KNOWN_OPEN, "new transaction entity failures"
    assert_equal report[:cases] - report[:failures].size, report[:correct]
  end
end
