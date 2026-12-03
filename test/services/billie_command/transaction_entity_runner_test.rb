require "test_helper"

class BillieCommandTransactionEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::TransactionEntityRunner

  test "update and delete previews resolve synthetic transaction references without performing mutations" do
    books = JSON.parse(Runner::ROOT.join("books.json").read).transform_values do |spec|
      user = create(:onboarded_user)
      account = user.finance_bank_accounts.create!(manual: true, name: "Studio", account_type: "checking", currency: "USD")
      ids = spec.to_h do |ref, attrs|
        row = user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: attrs.fetch("amount"),
          booked_on: Date.iso8601(attrs.fetch("date")), description: attrs.fetch("description"), category: Finance::Transaction::UNCATEGORIZED, category_source: "user",
          deleted_at: (Time.utc(2026, 11, 28) if attrs["deleted"]))
        [ref, row.id.to_s]
      end
      context = BillieCommand::ContextBuilder.new(user).build(locale: "en", now: Time.utc(2026, 12, 1, 18))
      Runner::Book.new(user: user, context: context, ids_by_ref: ids)
    end
    report = Runner.run(books: books)
    assert_equal 16, report[:cases]
    assert_empty report[:failures]
    assert_equal report[:cases], report[:correct]
  end
end
