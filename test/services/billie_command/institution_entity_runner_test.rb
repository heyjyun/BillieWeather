require "test_helper"

class BillieCommandInstitutionEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::InstitutionEntityRunner
  KNOWN_OPEN = Runner::KNOWN_OPEN

  test "account descriptions name the canonical institution and currency without a provider or a write" do
    report = Runner.run
    assert_equal Runner::ROOT.join("candidate.jsonl").each_line.count, report[:cases]
    assert_operator report[:cases], :>=, 140
    assert_equal %w[currency institution], report[:by_kind].keys.sort
    assert_empty report[:failures] - KNOWN_OPEN, "new description failures"
    assert_equal report[:cases] - report[:failures].size, report[:correct]
  end

  test "the reported incident sentence describes a China Merchants Bank account in CNY with its type left to the person" do
    describer = BillieCommand::Intelligence::AccountDescription.new(book_currency: "USD", locale: "zh-CN", today: "2026-12-01")
    operations, describes = describer.call("我有一个招商银行银行，余额为338950.46人民币")
    assert describes
    account = operations.sole
    assert_equal ["account.create", "招商银行", nil, "CNY", "338950.46"],
      [account["operation"], *%w[institution account_type currency balance].map { |name| account.dig("fields", name, "value") }]
    assert_includes account["unknown"], "account_type"
  end
end
