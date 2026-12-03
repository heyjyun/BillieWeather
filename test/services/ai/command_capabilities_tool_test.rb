require "test_helper"

# Ask Billie (S2/S3 agent) reads the same capability contract and Intent Router as Billie Command through a
# deterministic tool: it can say what is executable, and route an account description to account.create_batch with
# the same structured operations — without executing anything or calling a provider.
class AiCommandCapabilitiesToolTest < ActiveSupport::TestCase
  REGRESSION = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，有些美元它自动结算成人民币，信用卡里面是共享一个账户，我只能看到每月账单和可用额度，实际欠款不知道咋说，因为每个月有分期付款，总额度是170,000，可用额度是99251.3。"

  setup { @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)") }

  test "the tool is defined for agents and lists only executable operations" do
    assert_includes Ai::FinancialReads.definitions.map { |d| d[:name] }, "billie_command_capabilities"
    result = Ai::FinancialReads.new(@user).call("billie_command_capabilities", {})
    assert_equal Finance::ModuleCatalog::IDS, result.dig(:data, :modules).pluck(:id)
    assert_equal Finance::ModuleCatalog::SCHEMA.fetch("version"), result.dig(:data, :module_catalog_version)
    ids = result[:data][:executable].map { |op| op["id"] }
    assert_includes ids, "account.create_batch"
    refute_includes ids, "installment.create"
    assert_includes result[:data][:not_executable_modules], "installments"
    assert result[:data][:executable].select { |op| op["kind"] == "write" }.none? { |op| op["confirmation"] == "none" }
  end

  test "an account description is routed to the same structured proposal Billie Command makes; nothing is written" do
    result = Ai::FinancialReads.new(@user).call("billie_command_capabilities", {"text" => REGRESSION})
    assert_equal({kind: "ACTION", operation: "account.create_batch"}, result[:data][:route].slice(:kind, :operation))
    proposed = result[:data][:proposed]
    assert_equal %w[account credit_facility payment_instrument payment_instrument], proposed.map { |op| op[:entity] }
    assert_equal({value: nil, state: "unknown"}, proposed[1][:fields]["outstanding_balance"])
    assert_equal "70748.70", proposed[1][:fields]["utilized_credit"][:value]
    assert_equal 0, @user.finance_bank_accounts.count
  end

  test "an explicit question is an ANSWER; malformed input is refused" do
    result = Ai::FinancialReads.new(@user).call("billie_command_capabilities", {"text" => "我有哪些信用卡？"})
    assert_equal "ANSWER", result[:data][:route][:kind]
    assert_nil result[:data][:proposed]
    assert_equal({error: "invalid_arguments"}, Ai::FinancialReads.new(@user).call("billie_command_capabilities", {"text" => "x" * 501}))
    assert_equal({error: "invalid_arguments"}, Ai::FinancialReads.new(@user).call("billie_command_capabilities", {"other" => "x"}))
  end
end
