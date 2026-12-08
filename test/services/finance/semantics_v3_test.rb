require "test_helper"

class SemanticsV3Test < ActiveSupport::TestCase
  test "every flag defaults to off in the data file" do
    assert_operator Finance::SemanticsV3::FLAGS.size, :>, 5
    Finance::SemanticsV3::FLAGS.each do |name, value|
      assert_equal false, value, name
      assert_equal false, Finance::SemanticsV3.enabled?(name), name
    end
  end

  test "the flag file is the one the TypeScript port reads" do
    ts = Rails.root.join("packages/finance-core/src/semanticsV3.ts").read
    assert_includes ts, "../schema/semantics-v3.json"
  end

  test "an explicit override wins, the Development environment override comes next, an unknown flag is refused" do
    assert Finance::SemanticsV3.enabled?("semv3_loan_labels", {"semv3_loan_labels" => true})
    assert_not Finance::SemanticsV3.enabled?("semv3_loan_labels", {semv3_review_queue: true})
    assert_raises(ArgumentError) { Finance::SemanticsV3.enabled?("nope") }
    ENV["BILLIE_SEMV3_LOAN_LABELS"] = "1"
    assert Finance::SemanticsV3.enabled?("semv3_loan_labels")
    assert_not Finance::SemanticsV3.enabled?("semv3_loan_labels", {"semv3_loan_labels" => false})
  ensure
    ENV.delete("BILLIE_SEMV3_LOAN_LABELS")
  end

  test "loan proceeds wording matches whole words or CJK substrings" do
    assert Finance::SemanticsV3.loan_proceeds?("personal loan disbursement")
    assert Finance::SemanticsV3.loan_proceeds?("贷款发放 工商银行")
    assert_not Finance::SemanticsV3.loan_proceeds?("loan disbursements")
    assert_not Finance::SemanticsV3.loan_proceeds?("")
  end
end
