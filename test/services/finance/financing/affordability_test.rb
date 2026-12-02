require "test_helper"

class Finance::Financing::AffordabilityTest < ActiveSupport::TestCase
  A = Finance::Financing::Affordability

  test "ratios, remaining cash and assumptions" do
    value = A.assess(monthly_income: 6000, monthly_obligations: 900, proposed_payment: "1199.10",
                     monthly_essential_expenses: 2000).value
    assert_equal BigDecimal("0.15"), value.debt_service_ratio_before # 900 / 6000
    assert_equal BigDecimal("0.34985"), value.debt_service_ratio_after # 2,099.10 / 6,000
    assert_equal BigDecimal("1900.90"), value.remaining_monthly_cash # 6000 - 900 - 1199.10 - 2000
    assert_equal :low, value.band
    assert_includes value.assumptions, :scenario_not_credit_decision
    assert_not_includes value.assumptions, :essential_expenses_not_provided
  end

  test "bands are informational conventions" do
    assert_equal :moderate, A.assess(monthly_income: 1000, monthly_obligations: 0, proposed_payment: 430).value.band
    assert_equal :high, A.assess(monthly_income: 1000, monthly_obligations: 0, proposed_payment: 431).value.band
    value = A.assess(monthly_income: 1000, monthly_obligations: 100, proposed_payment: 200).value
    assert_includes value.assumptions, :essential_expenses_not_provided
    assert_equal BigDecimal("700"), value.remaining_monthly_cash
  end

  test "missing income is incomplete; zero income unsupported" do
    result = A.assess(monthly_income: nil, monthly_obligations: 100, proposed_payment: 200)
    assert result.incomplete?
    assert_equal [ :monthly_income ], result.missing
    assert_equal :non_positive_income, A.assess(monthly_income: 0, monthly_obligations: 0, proposed_payment: 1).reason
  end
end
