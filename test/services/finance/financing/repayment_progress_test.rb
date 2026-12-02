require "test_helper"

class Finance::Financing::RepaymentProgressTest < ActiveSupport::TestCase
  R = Finance::Financing::RepaymentProgress

  test "principal and term ratios" do
    value = R.for(original_principal: 200_000, outstanding_principal: 150_000, origination_on: Date.new(2026, 1, 1),
                  maturity_on: Date.new(2027, 1, 1), on: Date.new(2026, 7, 2)).value
    assert_equal BigDecimal("0.25"), value.principal_repaid_ratio
    assert_equal BigDecimal("50000"), value.principal_repaid
    assert_equal BigDecimal("0.49863"), value.term_elapsed_ratio # 182 / 365 = 0.498630...
    assert_equal :in_term, value.term_status
  end

  test "term ratio clamps before origination and after maturity" do
    args = { original_principal: 100, outstanding_principal: 0, origination_on: Date.new(2026, 1, 1), maturity_on: Date.new(2027, 1, 1) }
    before = R.for(**args, on: Date.new(2025, 1, 1)).value
    assert_equal [ BigDecimal(0), :not_started ], [ before.term_elapsed_ratio, before.term_status ]
    after = R.for(**args, on: Date.new(2030, 1, 1)).value
    assert_equal [ BigDecimal(1), :past_maturity ], [ after.term_elapsed_ratio, after.term_status ]
    assert_equal BigDecimal(1), after.principal_repaid_ratio
  end

  test "outstanding above original is unsupported, never a misleading bar" do
    result = R.for(original_principal: 100, outstanding_principal: 120, on: Date.new(2026, 1, 1))
    assert result.unsupported?
    assert_equal :principal_increased, result.reason
  end

  test "missing or zero original -> nil ratio listed as missing; missing dates -> nil term ratio" do
    result = R.for(original_principal: 0, outstanding_principal: 0, origination_on: Date.new(2026, 1, 1),
                   maturity_on: Date.new(2027, 1, 1), on: Date.new(2026, 1, 1))
    assert result.ok?
    assert_nil result.value.principal_repaid_ratio
    assert_includes result.missing, :original_principal

    partial = R.for(original_principal: 100, outstanding_principal: 40, on: Date.new(2026, 1, 1))
    assert_equal BigDecimal("0.6"), partial.value.principal_repaid_ratio
    assert_nil partial.value.term_elapsed_ratio
    assert_equal [ :origination_on, :maturity_on ], partial.missing

    none = R.for(original_principal: nil, outstanding_principal: 40, on: Date.new(2026, 1, 1))
    assert none.incomplete?
    assert_equal :invalid_term, R.for(original_principal: 1, outstanding_principal: 1, origination_on: Date.new(2026, 1, 1),
                                      maturity_on: Date.new(2026, 1, 1), on: Date.new(2026, 1, 1)).reason
  end
end
