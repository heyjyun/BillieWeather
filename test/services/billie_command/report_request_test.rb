require "test_helper"

# Explicit report-generation requests open the Report Builder (navigation.open reports/builder/request)
# deterministically, before the intent router and System One's spending/income/navigation rules, and never
# reach System 2. Corpus shared with clients/universal/test/commands/reportRequest.test.ts.
class BillieCommandReportRequestTest < ActiveSupport::TestCase
  CORPUS = JSON.parse(File.read(Rails.root.join("test/fixtures/files/billie_command/report_requests.json")))

  setup do
    @user = create(:onboarded_user, email: "report-request-#{SecureRandom.uuid}@example.test", usage_region: "US")
  end

  test "matches every report request in the shared corpus, verbatim" do
    CORPUS.fetch("report").each { |text| assert_equal text, BillieCommand::ReportRequest.match(text), text }
  end

  test "leaves ordinary queries, plain navigation, negations and entries alone" do
    CORPUS.fetch("other").each { |text| assert_nil BillieCommand::ReportRequest.match(text), text }
    assert_nil BillieCommand::ReportRequest.match("remake the report")
    assert_nil BillieCommand::ReportRequest.match("make a report #{"x" * 200}")
  end

  test "the gateway opens the Report Builder with the request, locally, in every language" do
    ["make a spending report for last month", "生成今年收入报表", "幫我做一份上個月的支出報告", "支出のレポートを作成して",
      "지난달 지출 보고서 만들어줘", "crear un informe de gastos del mes pasado"].each do |text|
      _, event = interpret(text)
      card = event[:payload][:cards].sole
      assert_equal "navigation", card[:type], "#{text}: #{event.inspect}"
      assert_equal "/finance_ledger_report#builder?request=#{CGI.escape(text)}", card[:url], text
      record = BillieCommand::CommandRequest.order(:created_at).last
      assert_equal ["system1_server", BillieCommand::ReportRequest::RULE_ID], [record.route, record.rule_id], text
    end
  end

  test "ordinary spending and income questions and plain navigation keep their own routes" do
    _, event = interpret("how much did I spend last month", locale: "en")
    refute_equal BillieCommand::ReportRequest::RULE_ID, BillieCommand::CommandRequest.order(:created_at).last.rule_id, event.inspect
    _, event = interpret("open reports", locale: "en")
    record = BillieCommand::CommandRequest.order(:created_at).last
    refute_equal BillieCommand::ReportRequest::RULE_ID, record.rule_id
    assert_equal "system1_server", record.route
    refute_includes event.to_s, "request="
  end

  private

  def interpret(input, locale: "zh-CN")
    client = BillieCommand::Gateway.new(user: @user, urls: ->(name, **) { "/#{name}" },
      interpreter: ->(*) { flunk "expected a deterministic route, not System 2" })
    client.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale})
    [client, client.events.log.last]
  end
end
