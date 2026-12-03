require "test_helper"

class TransactionSelectionTest < ActiveSupport::TestCase
  Step = Data.define(:params)

  test "an explicit transaction selection stays bound to its record for updates and deletions" do
    user = create(:onboarded_user)
    own = transaction_for(user)
    foreign = transaction_for(create(:onboarded_user))
    context = BillieCommand::ContextBuilder.new(user).build(locale: "en")
    resolver = BillieCommand::Execution::EntityResolver.new(user, context)
    handlers = [BillieCommand::Handlers::TransactionUpdate, BillieCommand::Handlers::TransactionDelete]
    handlers.each do |klass|
      handler = klass.new(user: user, context: context, resolver: resolver, urls: nil)
      params = {"query" => "Transit fare", "new_note" => "Reviewed"}
      [foreign.id.to_s, "invalid"].each do |selection|
        outcome = handler.prepare(Step.new(params.merge("transaction_id" => selection)))
        assert_equal ["transaction_not_found"], outcome.clarifications.pluck(:code)
        assert_empty outcome.operations
      end
      [params, params.merge("transaction_id" => own.id.to_s)].each do |selection|
        outcome = handler.prepare(Step.new(selection))
        assert_equal own.id.to_s, outcome.operations.sole.dig(:target, :id)
      end
    end
  end

  private

  def transaction_for(user)
    account = user.finance_bank_accounts.create!(manual: true, name: "Cash", account_type: "checking", currency: "USD")
    user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: "-3.50",
      booked_on: user.finance_today, description: "Transit fare", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
  end
end
