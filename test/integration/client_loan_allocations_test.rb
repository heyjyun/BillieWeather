require "test_helper"

class ClientLoanAllocationsTest < ActionDispatch::IntegrationTest
  PATH = "/api/client/v1/finance/loan-allocations"

  setup do
    @user = create(:onboarded_user)
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
    @cash, @loan = %w[checking loan].map do |type|
      Finance::BankAccount.create!(user: @user, manual: true, name: type, account_type: type, currency: "USD", opening_balance: (type == "loan" ? -5000 : 5000), opening_balance_on: "2026-01-01")
    end
    recorder = Finance::Financing::RepaymentRecorder.new(@user)
    @pending = %w[2026-12-01 2026-12-02].map do |day|
      recorder.defer(loan_account_id: @loan.id, from_account_id: @cash.id, booked_on: day, payment: "100", client_key: day).event
    end
    get PATH, headers: @auth, as: :json
    assert_response :success
    assert_equal @user.finance_owner_uid, response.parsed_body.fetch("owner_id")
    @cards = response.parsed_body.fetch("pending")
    assert_equal @pending.map(&:id), @cards.pluck("event_id")
  end

  def command(card)
    {event_id: card["event_id"], revision: card["revision"], interest: "12.00", fees: "1.00", confirmed: true, client_key: "03a276bf-3ae3-4482-a971-41204ec532c1"}
  end

  def write(params)
    post PATH, params: params, headers: @auth, as: :json
  end

  test "verified split preserves bank cash and applies principal exactly once across lost responses" do
    cmd = command(@cards.first)
    write(cmd)
    assert_response :success
    assert_equal false, response.parsed_body.fetch("replayed")
    assert_equal(-200, @user.finance_transactions.live.where(bank_account: @cash).sum(:amount))
    assert_equal 87, @user.finance_transactions.live.where(bank_account: @loan).sum(:amount)
    assert_no_difference "Finance::Transaction.count" do
      write(cmd.merge(interest: "12"))
      assert_response :success
      assert_equal true, response.parsed_body.fetch("replayed")
      write(cmd.merge(interest: "14.00"))
      assert_response :conflict
      write(command(@cards.second))
      assert_response :conflict
    end
  end

  test "changed, invalid, and other-owner payments are never allocated" do
    cmd = command(@cards.first)
    write(cmd.merge(confirmed: false))
    assert_response :unprocessable_entity
    write(cmd.merge(interest: "1.001"))
    assert_response :unprocessable_entity
    Finance::Transaction.find(@pending.first.undo_data.fetch("entry_ids").first).touch
    write(cmd)
    assert_response :conflict
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(create(:onboarded_user)).first}"}
    get PATH, headers: @auth, as: :json
    assert_empty response.parsed_body.fetch("pending")
    write(cmd)
    assert_response :not_found
    get PATH, as: :json
    assert_response :unauthorized
  end
end
