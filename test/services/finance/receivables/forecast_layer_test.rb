require "test_helper"

class FinanceReceivablesForecastLayerTest < ActiveSupport::TestCase
  test "expected and scheduled collections are added once to the supplied baseline" do
    today = Date.new(2026, 11, 30)
    forecast = {balance_available: true, method: :linear,
                points: (0..2).map { |day| {date: today + day, balance: BigDecimal(1000 + day * 10)} }}
    analysis = {risk_adjusted_forecast: {points: (0..2).map do |day|
      {date: (today + day).iso8601, expected_cumulative: (day * 50).to_s, scheduled_face_value_cumulative: (day * 70).to_s}
    end}}
    layer = Finance::Receivables::ForecastLayer.call(forecast: forecast, analysis: analysis)
    assert_equal BigDecimal(1000), layer[:points].first[:risk_adjusted]
    assert_equal BigDecimal(1020), layer[:projected_base]
    assert_equal BigDecimal(1120), layer[:projected_risk_adjusted]
    assert_equal BigDecimal(1160), layer[:projected_scheduled]
  end

  test "without a starting balance the layer is unavailable" do
    assert_equal({available: false, reason: "no_balance", points: []},
      Finance::Receivables::ForecastLayer.call(forecast: {points: []}, analysis: {}))
  end
end
