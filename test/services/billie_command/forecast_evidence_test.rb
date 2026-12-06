require "test_helper"
require_relative "../../support/billie_method_stub"

class BillieCommand::ForecastEvidenceTest < ActiveSupport::TestCase
  include BillieMethodStub

  test "the card qualifies partial forecasts and preserves observed shortfalls" do
    date = Date.new(2026, 12, 7)
    result = {currency: "USD", balance_available: true, balance_complete: true, method: :linear,
              points: [{date: date, balance: 5}], evidence_warnings: []}
    service = Object.new
    service.define_singleton_method(:to_h) { |sync_balance:|
      raise if sync_balance
      result
    }
    handler = BillieCommand::Handlers::ForecastRun.new(user: nil, context: nil, resolver: nil, urls: ->(*) { "/" })
    step = Struct.new(:params).new({"days" => 30})
    stub_method(Finance::CashFlowForecast, :new, service) do
      assert_equal false, handler.run(step).card[:shortfall]
      result[:balance_complete] = false
      result[:evidence_warnings] = ["Partial opening balance"]
      refute handler.run(step).card.key?(:shortfall)
      assert_equal result[:evidence_warnings], handler.run(step).card[:evidence_warnings]
      result[:points].first[:balance] = -1
      assert_equal true, handler.run(step).card[:shortfall]
      assert_equal date.iso8601, handler.run(step).card[:shortfall_on]
    end
  end
end
