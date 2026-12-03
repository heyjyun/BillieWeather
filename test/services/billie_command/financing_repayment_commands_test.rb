require "test_helper"

# financing.repayment.record / financing.repayment.review through the whole Billie Command pipeline: the card shows the
# Financing Engine's split (the AI never supplies an interest figure the person did not state), unknown interest asks,
# confirmation records principal transfer + interest expense, undo reverses it, review reads recorded data only.
# No AI provider is called.
class BillieCommandFinancingRepaymentCommandsTest < ActiveSupport::TestCase
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @today = @user.finance_today
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 5000, opening_balance_on: @today - 60)
    @loan = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic car loan", account_type: "loan", currency: "USD",
      opening_balance: -12_000, opening_balance_on: @today - 60)
    @terms = Finance::LoanTerms.create!(user: @user, bank_account: @loan, contractual_rate: 6, payment_frequency: "monthly",
      scheduled_payment: "300", status: "active")
  end

  def propose(params)
    g = BillieCommand::Gateway.new(user: @user, urls: URLS)
    g.propose([{"intent" => "financing.repayment.record", "parameters" => params}], label: "repayment", current_page: "fixed_assets")
    g.events.log.last
  end

  def confirm(event)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"], acknowledged: true)
    c.events.log.last
  end

  def owed = -Finance::BankAccount.balances_for(@user)[@loan.id].to_d

  test "both commands are registered, offered to System 2 for loan words and in the generated capabilities" do
    %w[financing.repayment.record financing.repayment.review].each { |id| assert BillieCommand::Registry.known?(id), id }
    selected, = BillieCommand::SystemTwo::ToolSelector.select("我这个月还了房贷1500", BillieCommand::Registry.available_for(@user))
    assert_includes selected.map(&:id), "financing.repayment.record"
    assert BillieCommand::Intelligence::Capabilities.fresh?, "run bin/rails billie_command:capabilities"
  end

  test "records a payment with the engine's estimated interest, then undo reverses it" do
    event = propose({"loan" => @loan.id.to_s, "amount" => "300"})
    assert_equal "command.confirmation_required", event[:event], event.inspect
    rows = event[:payload]["cards"].first.then { |card| card["changes"] || card[:changes] }
    assert(rows.any? { |row| (row["after"] || row[:after]).to_s.include?("60.00") }, rows.inspect)
    done = confirm(event)
    assert_equal "command.completed", done[:event], done.inspect
    assert_equal BigDecimal(11_760), owed
    after = Finance::AuditEvent.find_by!(user_id: @user.id, subject_type: "LoanRepayment").changes_data["after"]
    assert_equal %w[240.0 60.0 schedule], after.values_at("principal", "interest", "basis")

    u = BillieCommand::Gateway.new(user: @user, urls: URLS)
    u.undo(done[:payload][:undo][:token])
    assert_equal "command.undone", u.events.log.last[:event]
    assert_equal BigDecimal(12_000), owed
  end

  test "a stated interest wins; unknown interest is asked for, never assumed" do
    event = propose({"loan" => @loan.id.to_s, "amount" => "300", "interest" => "55.5"})
    confirm(event)
    assert_equal BigDecimal("11755.50"), owed
    assert_equal "stated", Finance::AuditEvent.find_by!(user_id: @user.id, subject_type: "LoanRepayment").changes_data["after"]["basis"]

    @terms.update!(contractual_rate: nil)
    asked = propose({"loan" => @loan.id.to_s, "amount" => "300"})
    assert_equal "command.clarification_required", asked[:event], asked.inspect
    assert_equal "interest", Array(asked[:payload][:fields] || asked[:payload]["fields"]).first.then { |field| (field[:field] || field["field"]).to_s }
    assert_equal BigDecimal("11755.50"), owed
  end

  test "another person's loan is not reachable" do
    other = create(:onboarded_user)
    g = BillieCommand::Gateway.new(user: other, urls: URLS)
    g.propose([{"intent" => "financing.repayment.record", "parameters" => {"loan" => @loan.id.to_s, "amount" => "300"}}], label: "x", current_page: "fixed_assets")
    refute_equal "command.confirmation_required", g.events.log.last[:event]
    assert_equal BigDecimal(12_000), owed
  end

  test "review lists recorded interest this year and payments still counted as all principal" do
    Finance::Financing::RepaymentRecorder.new(@user).record(loan_account_id: @loan.id, from_account_id: @checking.id, booked_on: @today,
      payment: "300", interest: "60", client_key: "r-1")
    Finance::Ledger.new(@user).create({kind: "transfer", account_id: @checking.id, to_account_id: @loan.id, amount: "300", booked_on: (@today - 3).iso8601}, loan_payment: "restore")
    g = BillieCommand::Gateway.new(user: @user, urls: URLS)
    g.propose([{"intent" => "financing.repayment.review", "parameters" => {}}], label: "review", current_page: "fixed_assets")
    event = g.events.log.last
    assert_equal "command.completed", event[:event], event.inspect
    card = event[:payload]["cards"]&.first || event[:payload][:cards].first
    items = card["items"] || card[:items]
    assert_equal "60.00", (items.first["amount"] || items.first[:amount]).to_s
    assert_equal "needs_review", (card["status"] || card[:status])
  end
end
