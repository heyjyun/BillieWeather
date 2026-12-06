require "test_helper"

class Finance::AssistantMessageArtifactTest < ActiveSupport::TestCase
  ROW = {"month" => "2026-11-01", "income" => "987654321987654321.123456", "expenses" => "-0.000010"}.freeze

  test "authorized history serializes only the canonical monthly values without rounding or copying the stored layout" do
    stored = artifact([ROW.merge("memo" => "private-row-marker")])
    stored["monthly_summary"]["source"] = "private-summary-marker"
    stored["layout"] = {"ref" => "private-layout-marker"}
    msg = history_message(stored)
    wire = msg.history_json(financial_access: true).as_json
    assert_equal({"currency" => "USD", "monthly" => [ROW]}, wire.fetch("monthly_summary"))
    assert_equal %w[answer monthly_summary], wire.fetch("layout").fetch("blocks").pluck("ref")
    refute wire.key?("response_artifact")
    refute_match(/private-(row|summary|layout)-marker/, JSON.generate(wire))
    assert_nil msg.as_json[:monthly_summary], "the generic serializer cannot disclose the stored comparison"
  end

  test "invalid or unsupported stored artifacts degrade to the legacy narrative" do
    assert_equal 12, history_message(artifact(Array.new(12, ROW))).history_json(financial_access: true).dig(:monthly_summary, "monthly").size
    [nil, [], artifact([]), artifact(Array.new(13, ROW)), artifact([ROW, nil]),
      artifact([ROW.merge("month" => "2026-13")]), artifact([ROW.merge("income" => "1.0000001")]),
      artifact([ROW.merge("expenses" => "1234567890123456789")]), artifact([ROW], currency: "usd"),
      artifact([ROW]).merge("version" => "billie-response/2")].each do |stored|
      assert_narrative_only history_message(stored).history_json(financial_access: true)
    end
  end

  test "financial access, the historical financial context and the assistant role are all required" do
    stored = artifact([ROW])
    assert_narrative_only history_message(stored).history_json(financial_access: false)
    assert_narrative_only history_message(stored, financial_context: false).history_json(financial_access: true)
    assert_narrative_only history_message(stored, role: "user").history_json(financial_access: true)
  end

  private

  def artifact(rows, currency: "USD")
    {"version" => "billie-response/1", "monthly_summary" => {"currency" => currency, "monthly" => rows}}
  end

  def history_message(stored, role: "assistant", financial_context: true)
    Finance::AssistantMessage.new(role: role, content: "Historical narrative", created_at: Time.utc(2026, 12, 1),
      financial_context: financial_context, response_artifact: stored)
  end

  def assert_narrative_only(wire)
    assert_equal "Historical narrative", wire.fetch(:content)
    refute wire.key?(:monthly_summary)
    refute wire.key?(:response_artifact)
    refute_includes Array(wire.dig(:layout, :blocks)).pluck(:type), "monthly_comparison"
  end
end
