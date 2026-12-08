require "test_helper"

class AccountContextTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(Rails.root.join("packages/finance-core/fixtures/account-context-cases.json").read)

  FIXTURE.fetch("cases").each do |c|
    test c["name"] do
      account = c["account"] && c["accounts"][c["account"]]
      context = Finance::AccountContext.build(accounts: c["accounts"], account: account, paired: c["paired"])
      assert_equal c["expected"], context.to_h
    end
  end

  FIXTURE.fetch("payment_app_mentions").each do |m|
    test "payment app mention #{m["payment_apps"].join(",")} / #{m["folded"]}" do
      context = Finance::AccountContext.build(accounts: m["payment_apps"].map { |name| {"name" => name, "account_type" => "payment_app"} })
      assert_equal m["mentioned"], context.payment_app_mentioned?(m["folded"])
    end
  end

  test "for_user reads the person's own accounts" do
    user = create(:onboarded_user)
    loan = Finance::BankAccount.create!(user: user, manual: true, name: "Home loan", account_type: "loan", account_subtype: "mortgage")
    Finance::BankAccount.create!(user: user, manual: true, name: "Wallet", account_type: "cash")
    context = Finance::AccountContext.for_user(user, account: loan)
    assert context.loan_account?
    assert context.has_cash_account?
    assert_equal [{"name" => "Home loan", "subtype" => "mortgage", "has_terms" => false}], context.loans
  end
end
