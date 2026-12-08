require "test_helper"

# Finance::StatementDocument (schema "billie-statement/1"): value object, strict validation, reconciliation checks and
# the read-only adapter. Not wired into any flow; see docs/campaigns/task-01/CANONICAL-STATEMENT-FORMAT.md.
class Finance::StatementDocumentTest < ActiveSupport::TestCase
  SHA = ("ab" * 32).freeze
  KEY = ("cd" * 32).freeze

  def row(date, amount, description = "ZXQ SHOP", balance: nil, extra: {}, extracted: {})
    normalized = {"transaction_date" => date, "amount" => amount}
    normalized["balance"] = balance if balance
    {"extracted" => {"description" => description}.merge(extracted), "normalized" => normalized}.merge(extra)
  end

  def document(currency: "USD", statement: {}, rows: [])
    Finance::StatementDocument.from_h("schema" => "billie-statement/1",
      "statement" => {"currency" => currency}.merge(statement), "rows" => rows)
  end

  def codes(doc) = doc.errors.map(&:code)

  def finding_codes(doc) = doc.checks.map(&:code)

  # --- shape ------------------------------------------------------------------------------------------------------

  test "a full document validates and round trips through JSON with stable key order" do
    input = {
      schema: "billie-statement/1",
      statement: {
        currency: "USD", institution: {name: "Zxq Bank"},
        account: {key: KEY, key_scheme: "sha256-v1", last4: "1234", kind: "cash", type: "checking"},
        period: {start: "2026-10-01", end: "2026-10-31"},
        opening_balance: {amount: "100.00", on: "2026-09-30"}, closing_balance: {amount: "70.00", on: "2026-10-31"},
        row_order: "oldest_first", declared_row_count: 2,
        source: {file_sha256: SHA, file_name: "october.csv", format: "csv", parser: {id: "rails-csv", version: "1"}, channel: "website_upload"},
        reconciliation: {status: "reconciled", difference: "0.00", checked_by: "x"}
      },
      rows: [
        {evidence: {source_ref: {row: 2}, raw: {"Date" => "2026-10-03", "Amount" => "-50.00"}, text: "2026-10-03 ZXQ"},
         extracted: {transaction_date: "2026-10-03", description: "ZXQ COFFEE #4", amount: "-50.00", balance: "50.00", bank_reference: "R1", confidence: {amount: 1, transaction_date: 0.95}, issues: []},
         normalized: {transaction_date: "2026-10-03", description: "zxq coffee", merchant: "ZXQ Coffee", amount: "-50.00", direction: "debit", balance: "50.00", pending: false},
         interpretation: {category: "Dining", kind: "expense", category_source: "auto", confidence: 0.8, model: {id: "baie-s0", version: "2026.12"}, lexicon_version: "2026.12.10"},
         corrections: {category: {value: "Coffee", by: "user", at: "2026-10-05T10:00:00Z"}},
         extensions: {vendor: {a: 1}}},
        row("2026-10-09", "-30.00", balance: "20.00")
      ],
      extensions: {"acme" => {"x" => 1}}
    }
    # balance printed on row 2 is deliberately inconsistent only for the checks test below, not here
    input[:rows][1]["normalized"]["balance"] = "20.00"
    input[:statement][:closing_balance][:amount] = "20.00"
    doc = Finance::StatementDocument.from_h(input)
    assert doc.valid?, doc.errors.inspect
    assert_equal [], doc.checks.reject { |f| f.severity == :info }
    again = Finance::StatementDocument.from_json(doc.to_json)
    assert_equal doc, again
    assert_equal doc.to_json, again.to_json
    assert_equal %w[schema statement rows extensions], doc.to_h.keys
    assert_equal %w[currency institution account period opening_balance closing_balance row_order declared_row_count source reconciliation], doc.to_h["statement"].keys
    assert_equal %w[evidence extracted normalized interpretation corrections extensions], doc.to_h["rows"][0].keys
    assert_equal({"acme" => {"x" => 1}}, doc.extensions)
    assert_equal({"vendor" => {"a" => 1}}, doc.rows[0].extensions)
  end

  test "the document and its layers are immutable; to_h is a copy" do
    doc = document(rows: [row("2026-10-03", "-1.00")])
    assert doc.frozen?
    assert doc.rows.frozen?
    assert doc.rows[0].normalized.frozen?
    assert_raises(FrozenError) { doc.rows[0].normalized["amount"] = "0.00" }
    copy = doc.to_h
    copy["rows"][0]["normalized"]["amount"] = "9.99"
    assert_equal "-1.00", doc.rows[0].normalized["amount"]
  end

  test "five layers stay separate and the effective value follows the precedence corrections, normalized, extracted" do
    doc = document(rows: [{"extracted" => {"description" => "ZXQ  RAW", "amount" => "-5.00"},
                           "normalized" => {"description" => "zxq raw", "amount" => "-5.00", "transaction_date" => "2026-10-03"},
                           "interpretation" => {"category" => "Shopping", "kind" => "expense"},
                           "corrections" => {"category" => {"value" => "Gifts", "by" => "user"}, "description" => {"value" => "Present", "by" => "user"}}}])
    assert doc.valid?, doc.errors.inspect
    row = doc.rows[0]
    assert_equal "Present", row.effective("description")
    assert_equal "ZXQ  RAW", row.extracted["description"], "the extracted value is untouched"
    assert_equal "zxq raw", row.normalized["description"]
    assert_equal "Gifts", row.effective("category")
    assert_equal "Shopping", row.interpretation["category"]
    assert_equal "expense", row.effective("kind")
    assert_equal "-5.00", row.effective("amount")
    assert_equal "2026-10-03", row.effective("transaction_date")
  end

  # --- validation -------------------------------------------------------------------------------------------------

  test "unknown fields are rejected at every level but allowed under extensions" do
    doc = Finance::StatementDocument.from_h("schema" => "billie-statement/1", "bogus" => 1,
      "statement" => {"currency" => "USD", "bogus" => 1}, "rows" => [{"normalized" => {"amount" => "1.00", "bogus" => 1}, "bogus" => 1}])
    paths = doc.errors.select { |e| e.code == "unknown_field" }.map(&:path)
    assert_equal %w[bogus statement.bogus rows.0.bogus rows.0.normalized.bogus].sort, paths.sort
    assert document(rows: [{"normalized" => {"amount" => "1.00"}, "extensions" => {"anything" => [1, 2]}}]).valid?
  end

  test "schema version and structure errors" do
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/2", "statement" => {"currency" => "USD"}, "rows" => [])), "schema_unsupported"
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/1", "rows" => [])), "statement_missing"
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/1", "statement" => {"currency" => "USD"})), "rows_missing"
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/1", "statement" => {"currency" => "USD"}, "rows" => {})), "rows_invalid"
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/1", "statement" => {"currency" => "USD"}, "rows" => [], "extensions" => [])), "extensions_invalid"
    assert_includes codes(document(rows: [{"extracted" => {}}])), "normalized_missing"
    assert_raises(ArgumentError) { Finance::StatementDocument.from_h([]) }
    assert_raises(ArgumentError) { Finance::StatementDocument.from_json("{") }
  end

  test "money is an exact decimal string; floats, integers and wrong precision are errors" do
    assert_includes codes(document(rows: [row("2026-10-03", -12.5)])), "amount_not_string"
    assert_includes codes(document(rows: [row("2026-10-03", 12)])), "amount_not_string"
    assert_includes codes(document(rows: [row("2026-10-03", "1e3")])), "amount_invalid"
    assert_includes codes(document(rows: [row("2026-10-03", "+1.00")])), "amount_invalid"
    assert_includes codes(document(rows: [row("2026-10-03", "12.5")])), "amount_scale"
    assert_includes codes(document(rows: [row("2026-10-03", "12.505")])), "amount_scale"
    assert_includes codes(document(rows: [row("2026-10-03", "-0.00")])), "amount_scale"
    assert_includes codes(document(rows: [row("2026-10-03", "10000000000000.00")])), "amount_range"
    assert_empty codes(document(rows: [row("2026-10-03", "-12.50")]))
  end

  test "precision is checked per currency: 0, 2 and 3 decimals" do
    assert_equal 0, Finance::StatementDocument.exponent("JPY")
    assert_equal 3, Finance::StatementDocument.exponent("KWD")
    assert_empty codes(document(currency: "JPY", rows: [row("2026-10-03", "-1500")]))
    assert_includes codes(document(currency: "JPY", rows: [row("2026-10-03", "-1500.00")])), "amount_scale"
    assert_empty codes(document(currency: "KWD", rows: [row("2026-10-03", "-1.234")]))
    assert_includes codes(document(currency: "KWD", rows: [row("2026-10-03", "-1.23")])), "amount_scale"
    assert_includes codes(document(currency: "USD", rows: [row("2026-10-03", "-1.234")])), "amount_scale"
  end

  test "currency must be known; rows may not carry another currency" do
    assert_includes codes(document(currency: "ZZZ")), "currency_unknown"
    assert_includes codes(Finance::StatementDocument.from_h("schema" => "billie-statement/1", "statement" => {}, "rows" => [])), "currency_missing"
    doc = document(rows: [{"normalized" => {"amount" => "1.00", "currency" => "EUR"}}])
    assert_includes codes(doc), "row_currency_mismatch"
  end

  test "dates, direction, account, source, balances and corrections are validated" do
    assert_includes codes(document(rows: [row("2026-02-30", "1.00")])), "date_invalid"
    assert_includes codes(document(rows: [row("10/03/2026", "1.00")])), "date_invalid"
    assert_includes codes(document(rows: [{"normalized" => {"amount" => "-1.00", "direction" => "credit"}}])), "direction_conflict"
    assert_includes codes(document(rows: [{"normalized" => {"amount" => "1.00", "direction" => "sideways"}}])), "direction_invalid"
    assert_includes codes(document(statement: {"period" => {"start" => "2026-11-01", "end" => "2026-10-01"}})), "period_inverted"
    assert_includes codes(document(statement: {"account" => {"key" => "plain|1234|cash", "key_scheme" => "sha256-v1"}})), "account_key_invalid"
    assert_includes codes(document(statement: {"account" => {"key" => KEY, "key_scheme" => "plain-v1"}})), "account_key_scheme_invalid"
    assert_includes codes(document(statement: {"account" => {"last4" => "123456789"}})), "last4_invalid"
    assert_includes codes(document(statement: {"account" => {"kind" => "credit_card"}})), "account_kind_invalid"
    assert_includes codes(document(statement: {"source" => {"file_sha256" => "nope"}})), "file_sha256_invalid"
    assert_includes codes(document(statement: {"source" => {"file_sha256" => SHA, "channel" => "carrier_pigeon"}})), "channel_invalid"
    assert_includes codes(document(statement: {"source" => {"file_sha256" => SHA, "parser" => {"id" => "x"}}})), "parser_incomplete"
    assert_includes codes(document(statement: {"opening_balance" => {"amount" => "1.5"}})), "amount_scale"
    assert_includes codes(document(statement: {"closing_balance" => {"on" => "2026-10-31"}})), "amount_missing"
    assert_includes codes(document(statement: {"declared_row_count" => -1})), "declared_row_count_invalid"
    assert_includes codes(document(statement: {"reconciliation" => {"status" => "great"}})), "reconciliation_status_invalid"
    bad = {"normalized" => {"amount" => "1.00"}, "interpretation" => {"kind" => "bogus", "confidence" => 3}, "corrections" => {"amount" => {"value" => "1.5", "by" => "robot"}, "kind" => {"value" => "bogus", "by" => "user"}, "bogus" => {}}}
    result = codes(document(rows: [bad]))
    %w[kind_invalid confidence_invalid amount_scale correction_by_invalid unknown_field].each { |code| assert_includes result, code }
  end

  test "errors carry the path of the offending value" do
    doc = document(rows: [row("2026-10-03", "1.00"), row("2026-10-04", "1.5")])
    error = doc.errors.find { |e| e.code == "amount_scale" }
    assert_equal "rows.1.normalized.amount", error.path
  end

  # --- checks -----------------------------------------------------------------------------------------------------

  test "balance equation holds, fails, and is not checkable without both balances" do
    ok = document(statement: {"opening_balance" => {"amount" => "100.00"}, "closing_balance" => {"amount" => "62.50"}},
      rows: [row("2026-10-03", "-50.00"), row("2026-10-04", "12.50")])
    assert_empty ok.checks
    assert_equal "reconciled", ok.reconciliation_status
    bad = document(statement: {"opening_balance" => {"amount" => "100.00"}, "closing_balance" => {"amount" => "60.00"}},
      rows: [row("2026-10-03", "-50.00"), row("2026-10-04", "12.50")])
    finding = bad.checks.find { |f| f.code == "balance_equation_mismatch" }
    assert_equal ["62.50", "60.00", "-2.50"], [finding.expected, finding.actual, finding.detail["difference"]]
    assert_equal :error, finding.severity
    assert_equal "difference", bad.reconciliation_status
    none = document(rows: [row("2026-10-03", "-50.00")])
    assert_equal ["balance_equation_not_checkable"], finding_codes(none)
    assert_equal %w[opening_missing closing_missing], none.checks.first.detail["reasons"]
    assert_equal "not_checkable", none.reconciliation_status
    unread = document(statement: {"opening_balance" => {"amount" => "1.00"}, "closing_balance" => {"amount" => "1.00"}},
      rows: [{"normalized" => {"amount" => nil, "transaction_date" => "2026-10-03"}}])
    assert_equal %w[amount_missing balance_equation_not_checkable], finding_codes(unread).sort
  end

  test "exact arithmetic: ten additions of 0.1 are not a rounding finding" do
    rows = Array.new(10) { |i| row("2026-10-#{format("%02d", i + 1)}", "0.10", "ZXQ #{i}") }
    doc = document(statement: {"opening_balance" => {"amount" => "0.00"}, "closing_balance" => {"amount" => "1.00"}}, rows: rows)
    assert_empty doc.checks
  end

  test "a zero-decimal currency document reconciles in whole units" do
    doc = document(currency: "JPY", statement: {"opening_balance" => {"amount" => "10000"}, "closing_balance" => {"amount" => "8500"}},
      rows: [row("2026-10-03", "-1200", balance: "8800"), row("2026-10-04", "-300", balance: "8500")])
    assert doc.valid?, doc.errors.inspect
    assert_empty doc.checks
    off = document(currency: "JPY", statement: {"opening_balance" => {"amount" => "10000"}, "closing_balance" => {"amount" => "8501"}},
      rows: [row("2026-10-03", "-1200"), row("2026-10-04", "-300")])
    finding = off.checks.find { |f| f.code == "balance_equation_mismatch" }
    assert_equal ["8500", "8501", "1"], [finding.expected, finding.actual, finding.detail["difference"]]
  end

  test "a three-decimal currency document keeps the third decimal" do
    doc = document(currency: "KWD", statement: {"opening_balance" => {"amount" => "10.000"}, "closing_balance" => {"amount" => "8.766"}},
      rows: [row("2026-10-03", "-1.234", balance: "8.766")])
    assert doc.valid?, doc.errors.inspect
    assert_empty doc.checks
    off = document(currency: "KWD", statement: {"opening_balance" => {"amount" => "10.000"}, "closing_balance" => {"amount" => "8.767"}},
      rows: [row("2026-10-03", "-1.234")])
    assert_equal ["8.766", "8.767", "0.001"], off.checks.then { |c| f = c.find { |x| x.code == "balance_equation_mismatch" }; [f.expected, f.actual, f.detail["difference"]] }
  end

  test "running balance continuity: the first break is reported with row index, expected and actual" do
    doc = document(statement: {"opening_balance" => {"amount" => "100.00"}},
      rows: [row("2026-10-03", "-10.00", balance: "90.00"), row("2026-10-04", "-5.00", balance: "85.00"),
             row("2026-10-05", "-1.00", balance: "80.00"), row("2026-10-06", "-1.00", balance: "79.00")])
    breaks = doc.checks.select { |f| f.code == "running_balance_break" }
    assert_equal [2], breaks.map(&:row)
    assert_equal ["84.00", "80.00"], [breaks.first.expected, breaks.first.actual]
    # a row without a printed balance carries the computed balance forward
    gap = document(statement: {"opening_balance" => {"amount" => "100.00"}},
      rows: [row("2026-10-03", "-10.00"), row("2026-10-04", "-5.00", balance: "85.00")])
    assert_empty gap.checks.select { |f| f.code == "running_balance_break" }
    # the first row is also checked against the opening balance
    first = document(statement: {"opening_balance" => {"amount" => "100.00"}}, rows: [row("2026-10-03", "-10.00", balance: "91.00")])
    assert_equal [0], first.checks.select { |f| f.code == "running_balance_break" }.map(&:row)
  end

  test "newest-first documents are checked in chronological order, with the original row index" do
    doc = document(statement: {"row_order" => "newest_first", "opening_balance" => {"amount" => "100.00"}, "closing_balance" => {"amount" => "85.00"}},
      rows: [row("2026-10-04", "-5.00", balance: "85.00"), row("2026-10-03", "-10.00", balance: "90.00")])
    assert_empty doc.checks
    wrong = document(statement: {"row_order" => "newest_first", "opening_balance" => {"amount" => "100.00"}},
      rows: [row("2026-10-04", "-5.00", balance: "86.00"), row("2026-10-03", "-10.00", balance: "90.00")])
    assert_equal [0], wrong.checks.select { |f| f.code == "running_balance_break" }.map(&:row)
  end

  test "an owed-positive card balance is reconciled in the same sign frame as the rows" do
    doc = document(statement: {"opening_balance" => {"amount" => "100.00", "sign_frame" => "owed_positive"},
                               "closing_balance" => {"amount" => "130.00", "sign_frame" => "owed_positive"}},
      rows: [row("2026-10-03", "-30.00")])
    assert_empty doc.checks
    assert_equal BigDecimal("-130"), doc.balance_in_account_sign("closing_balance")
  end

  test "declared row count, duplicate keys, repeated bank references, period" do
    doc = document(statement: {"declared_row_count" => 5, "period" => {"start" => "2026-10-01", "end" => "2026-10-31"}},
      rows: [row("2026-10-03", "-3.50", "ZXQ COFFEE", extracted: {"bank_reference" => "R1"}),
             row("2026-10-03", "-3.50", "zxq  coffee", extracted: {"bank_reference" => "R1"}),
             row("2026-11-02", "-3.50", "ZXQ COFFEE")])
    found = doc.checks.group_by(&:code)
    assert_equal [5, 3], [found["row_count_mismatch"].first.expected, found["row_count_mismatch"].first.actual]
    assert_equal [1], found["duplicate_key"].map(&:row)
    assert_equal :info, found["duplicate_key"].first.severity
    assert_equal [1], found["repeated_bank_reference"].map(&:row)
    assert_equal [2], found["date_outside_period"].map(&:row)
    stale = document(rows: [{"extracted" => {"description" => "A"}, "normalized" => {"transaction_date" => "2026-10-03", "amount" => "1.00", "duplicate_key" => "wrong"}}])
    assert_includes finding_codes(stale), "duplicate_key_mismatch"
  end

  test "a user correction of the amount is what the checks use" do
    doc = document(statement: {"opening_balance" => {"amount" => "0.00"}, "closing_balance" => {"amount" => "20.00"}},
      rows: [{"normalized" => {"transaction_date" => "2026-10-03", "amount" => "10.00"}, "corrections" => {"amount" => {"value" => "20.00", "by" => "user"}}}])
    assert_empty doc.checks
  end

  test "checks never raise on malformed documents" do
    doc = Finance::StatementDocument.from_h("schema" => 1, "statement" => "x", "rows" => [1, nil, {"normalized" => "y", "extracted" => []}], "extensions" => 3)
    assert_not doc.valid?
    assert_kind_of Array, doc.checks
    assert_kind_of Hash, doc.to_h
    assert_not Finance::StatementDocument.from_h({}).valid?
  end

  test "continuity between consecutive statements of one account" do
    account = {"key" => KEY, "key_scheme" => "sha256-v1"}
    make = lambda do |start, finish, opening, closing|
      document(statement: {"account" => account, "period" => {"start" => start, "end" => finish},
                           "opening_balance" => {"amount" => opening}, "closing_balance" => {"amount" => closing}})
    end
    october = make.("2026-10-01", "2026-10-31", "100.00", "80.00")
    november = make.("2026-11-01", "2026-11-30", "80.00", "50.00")
    assert_empty Finance::StatementDocument.continuity([november, october])
    gap = make.("2026-11-05", "2026-11-30", "81.00", "50.00")
    result = Finance::StatementDocument.continuity([october, gap]).map(&:code)
    assert_equal %w[period_gap balance_discontinuity], result
    overlap = make.("2026-10-20", "2026-11-20", "80.00", "50.00")
    assert_equal ["period_overlap"], Finance::StatementDocument.continuity([october, overlap]).map(&:code)
    other_currency = document(currency: "EUR", statement: {"account" => account, "period" => {"start" => "2026-11-05", "end" => "2026-11-30"}})
    assert_empty Finance::StatementDocument.continuity([october, other_currency])
  end

  # --- adapter over a real import ----------------------------------------------------------------------------------

  def import(name, csv, account: nil)
    file = Rack::Test::UploadedFile.new(StringIO.new(csv), "text/csv", original_filename: name)
    Finance::StatementImporter.new(user: @user, file: file, currency: "USD", bank_account: account).call
  end

  def sql_writes
    writes = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
      sql = payload[:sql].to_s
      writes << sql unless payload[:name] == "SCHEMA" || sql.match?(/\A\s*(SELECT|WITH|SHOW|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i)
    end
    yield
    writes
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end

  test "the adapter exports an imported statement read-only and does not invent missing fields" do
    @user = create(:onboarded_user, usage_region: "US")
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", account_type: "credit_card")
    statement = import("october.csv", "Date,Description,Amount\n2026-10-03,ZXQ GROCERY #12,-120.00\n2026-10-09,ZXQ WIDGETCO,-80.00\n2026-10-15,ZXQ WIDGETCO RETURN,30.00\n", account: account)
    transaction = statement.transactions.find_by!(original_description: "ZXQ WIDGETCO")
    transaction.update_columns(description: "Widgets for the office", user_locked_fields: %w[description category], category: "Office")
    statement.update_columns(closing_balance: BigDecimal("170.00"), closing_balance_on: Date.new(2026, 10, 31))

    document = nil
    state_before = [Finance::Statement.count, Finance::Transaction.count, statement.reload.attributes, transaction.reload.attributes]
    writes = sql_writes { document = Finance::StatementDocument.from_statement(statement) }
    assert_empty writes, "building a document performs no write"
    assert_equal state_before, [Finance::Statement.count, Finance::Transaction.count, statement.reload.attributes, transaction.reload.attributes]
    writes = sql_writes { document.checks; document.errors; document.to_json }
    assert_empty writes

    assert document.valid?, document.errors.inspect
    assert_equal "billie-statement/1", document.schema
    assert_equal 3, document.rows.length
    stmt = document.to_h["statement"]
    assert_equal "USD", stmt["currency"]
    assert_equal statement.sha256, stmt["source"]["file_sha256"]
    assert_equal ["october.csv", "csv", "website_upload"], stmt.dig("source").values_at("file_name", "format", "channel")
    assert_equal({"amount" => "170.00", "on" => "2026-10-31", "sign_frame" => "owed_positive"}, stmt["closing_balance"])
    assert_not stmt.key?("opening_balance"), "the server stores no opening balance"
    assert_not stmt.key?("period"), "the server stores no period"
    assert_not stmt["source"].key?("parser")
    assert_equal "credit_card", stmt.dig("account", "type")
    %w[source_ref raw].each { |key| assert_not_includes document.rows[0].evidence.keys, key }
    assert_empty document.rows[0].evidence
    assert_not document.rows[0].extracted.key?("bank_reference")
    assert_not document.rows[0].normalized.key?("balance")
    assert_not document.rows[0].extracted.key?("confidence")
    assert_equal ["balance_equation_not_checkable"], document.checks.map(&:code)

    edited = document.rows.find { |r| r.extracted["description"] == "ZXQ WIDGETCO" }
    assert_equal "-80.00", edited.normalized["amount"]
    assert_equal "Widgets for the office", edited.effective("description")
    assert_not edited.normalized.key?("description"), "an edited value lives in corrections, not normalized"
    assert_equal "Office", edited.effective("category")
    assert_equal({"value" => "Widgets for the office", "by" => "user"}, edited.corrections["description"])
    assert_equal %w[description category], edited.extensions.dig("rails", "locked_fields")
    untouched = document.rows.find { |r| r.extracted["description"] == "ZXQ GROCERY #12" }
    assert_empty untouched.corrections
    assert_equal "-120.00", untouched.effective("amount")
    assert_equal statement.id, document.extensions.dig("rails", "statement_id")
    assert_equal Finance::StatementDocument.from_json(document.to_json), document
  end

  test "the adapter exposes a precision the ledger cannot hold instead of hiding it" do
    @user = create(:onboarded_user, usage_region: "US")
    statement = import("a.csv", "Date,Description,Amount\n2026-10-03,ZXQ SHOP,-1.00\n")
    statement.transactions.update_all(amount: BigDecimal("-1.00"))
    statement.update_columns(currency: "USD")
    doc = Finance::StatementDocument.from_statement(statement)
    assert doc.valid?
    jpy_like = Finance::StatementDocument.from_h(doc.to_h.deep_merge("statement" => {"currency" => "JPY"}))
    assert_includes jpy_like.error_codes, "amount_scale", "a 2-decimal ledger amount is not a canonical JPY amount"
  end
end
