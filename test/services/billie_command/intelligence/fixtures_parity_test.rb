require "test_helper"

# The Rails Intent Router and account-description extractor against the SAME cases the TypeScript ones
# run (packages/billie-commands/fixtures/nl-intelligence-cases.json), so the website's command bar, the
# Accounts assistant and the desktop client classify and extract identically.
module BillieCommand
  module Intelligence
    class FixturesParityTest < ActiveSupport::TestCase
      FIXTURES = JSON.parse(Rails.root.join("packages/billie-commands/fixtures/nl-intelligence-cases.json").read)
      CONTEXT = FIXTURES["context"]

      FIXTURES["cases"].each do |c|
        test "#{c["id"]} → #{c["kind"]}" do
          router = IntentRouter.new(entry: c["entry"], book_currency: CONTEXT["bookCurrency"], locale: CONTEXT["locale"], today: CONTEXT["today"])
          route = router.call(c["input"])
          assert_equal c["kind"], route.kind, c["input"]
          c["operation"].nil? ? assert_nil(route.operation) : assert_equal(c["operation"], route.operation)
          next unless c["ops"]
          operations, = router.describer.call(c["input"])
          assert_equal c["ops"].map { |o| o["operation"] }, operations.map { |o| o["operation"] }
          c["ops"].each_with_index do |expected, i|
            op = operations[i]
            assert_equal expected["entity"], op["entity"]
            expected["fields"].each { |name, value| assert_equal [name, value], [name, op.dig("fields", name, "value")] }
            expected.fetch("states", {}).each { |name, state| assert_equal [name, state], [name, op.dig("fields", name, "state")] }
            assert_equal expected["dependsOn"], op["depends_on"] if expected["dependsOn"]
          end
          c.fetch("unknown_includes", {}).each do |ref, names|
            assert_empty names - operations.find { |o| o["ref"] == ref }["unknown"]
          end
        end
      end

      test "capabilities.json (read by every TypeScript surface and future backends) is generated from the Rails registry and fresh" do
        assert Capabilities.fresh?, "packages/billie-commands/schema/capabilities.json is stale: run `bin/rails billie_command:capabilities`"
        caps = JSON.parse(Rails.root.join(Capabilities::PATH).read)
        assert_equal Registry::IDS.sort, caps["operations"].map { |op| op["id"] }.sort
        assert caps["operations"].select { |op| op["kind"] == "write" }.none? { |op| op["confirmation"] == "none" }, "every change needs confirmation"
        refute_includes caps["operations"].map { |op| op["id"] }, "installment.create", "no installment engine: never offered"
        assert_equal [], caps["modules"].find { |m| m["id"] == "installments" }["executable_writes"]
      end

      test "edits, selection and validation are deterministic" do
        router = IntentRouter.new(entry: "accounts", book_currency: "USD", locale: "en", today: "2026-12-02")
        operations, = router.describer.call(FIXTURES["cases"].first["input"])
        edited = ActionLanguage.apply_edits(operations, [{"ref" => "op2", "field" => "available_credit", "value" => "100000"}])
        assert_equal "70000.00", edited[1].dig("fields", "utilized_credit", "value")
        assert_equal "edited", edited[1].dig("fields", "available_credit", "state")
        off = ActionLanguage.apply_edits(operations, [{"ref" => "op2", "selected" => false}])
        assert_equal [true, false, false, false], off.map { |o| o["selected"] }
        broken = operations.map { |o| (o["ref"] == "op2") ? o.merge("selected" => false) : o }
        assert_includes ActionLanguage.issues(broken).map { |i| i[:code] }, "dependency_not_selected"
        over = ActionLanguage.apply_edits(operations, [{"ref" => "op2", "field" => "available_credit", "value" => "200000"}])
        assert_includes ActionLanguage.issues(over).map { |i| i[:code] }, "available_exceeds_limit"
        assert_raises(ActionLanguage::Invalid) { ActionLanguage.apply_edits(operations, [{"ref" => "op2", "field" => "utilized_credit_x", "value" => "1"}]) }
        shape = ->(ops) { ops.map { |o| [o["ref"], o["entity"], o["selected"], o["depends_on"], o["unknown"], o["relationships"], o["fields"].transform_values { |f| [f["value"], f["state"]] }] } }
        assert_equal shape.call(operations), shape.call(ActionLanguage.expand(ActionLanguage.flatten(operations))), "the wire projection loses nothing"
      end

      test "credit debt keeps its stated currency and only combines amounts in that currency" do
        router = IntentRouter.new(entry: "accounts", book_currency: "USD", locale: "en", today: "2026-12-02")
        ops, = router.describer.call("I have a Chase credit card with €500 outstanding")
        assert_equal ["EUR", "500.00"], ActionLanguage.capture_rows(ops).sole.values_at("currency", "amount")
        ops, = router.describer.call("I have a Chase credit card with a credit limit of $900 and €500 outstanding")
        assert_equal ["USD", "900.00", ""], ActionLanguage.capture_rows(ops).sole.values_at("currency", "credit_limit", "amount")
      end

      test "capture rows fold both cards into the one credit line" do
        router = IntentRouter.new(entry: "accounts", book_currency: "USD", locale: "en", today: "2026-12-02")
        operations, = router.describer.call(FIXTURES["cases"].first["input"])
        rows = ActionLanguage.capture_rows(ActionLanguage.expand(ActionLanguage.flatten(operations)))
        assert_equal 2, rows.size
        assert_equal({"name" => "China Merchants Bank Savings", "type" => "savings", "currency" => "CNY", "institution" => "China Merchants Bank", "last4" => "", "amount" => "338950.46", "date" => "2026-12-02"}, rows[0].except("origins"))
        assert_equal ["suggested", "text"], rows[0].fetch("origins").values_at("name", "amount")
        assert_equal "", rows[1]["amount"]
        assert_equal "170000.00", rows[1]["credit_limit"]
        assert_equal "99251.30", rows[1]["available_credit"]
        assert_equal [{"currency" => "CNY", "label" => "CNY Credit card"}, {"currency" => "USD", "label" => "USD Credit card", "settles_into" => "CNY", "settlement_mode" => "partial"}], rows[1]["cards"]
      end
    end
  end
end
