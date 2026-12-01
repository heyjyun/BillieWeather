require "csv"

module DemoStudio
  # Loads one synthetic-library profile (DemoStudio::Library) into a workspace's synthetic user, using the
  # product's own write paths, the way a person's data would arrive:
  #   accounts.csv                  Finance::BankAccount (bank_csv and ledger accounts with their opening
  #                                 balance at the window start; snapshot_only accounts as balance snapshots
  #                                 from assets_and_liabilities.csv)
  #   bank_statements/<acct>/*.csv  regrouped into monthly statements and imported by Finance::StatementImporter
  #                                 (the file carries no category column, so the product's own classifier categorizes)
  #   financial_ledger.csv          Finance::Ledger (foreign-currency accounts; transfers between two of them
  #                                 as real two-leg transfers, a single foreign leg as an adjustment)
  #   receivable_*.csv              customers, invoices, payments, credit notes and write-offs
  #   recurring_bills.csv           Finance::RecurringRule from the next date after as_of
  #   budgets.csv, fixed_assets.csv, asset_valuations.csv
  # Only the history window is written: the last `months` months up to the library's as_of. The
  # evaluation/ files are never imported. ground_truth_v1.json goes only to the workspace's ground_truth
  # column, and expected_results.csv is read only by the Evaluator.
  class LibraryImporter
    Failed = Generator::Failed
    NamedIO = Generator::NamedIO
    HEADER = ["Date", "Description", "Amount", "Currency", "Balance", "Bank", "Account Type", "Account Mask", "Transaction ID"].freeze
    CADENCES = {"monthly" => ["monthly", 1], "quarterly" => ["monthly", 3], "annual" => ["yearly", 1], "biweekly" => ["weekly", 2]}.freeze
    VALUATION_SOURCES = {"appraisal" => "appraisal", "tax" => "tax_assessment", "market" => "market_estimate", "purchase" => "purchase_price"}.freeze

    def initialize(workspace)
      @workspace = workspace
      @library = Library.fetch(workspace.profile_key)
    end

    def call
      user = @workspace.workspace_user or raise Failed, "workspace has no synthetic user"
      raise Failed, "not a synthetic workspace user" unless Workspaces.synthetic?(user)
      raise Failed, "workspace already holds imported data; use Reset to import again" if Workspaces.populated?(user)
      owner = @workspace.owner
      before = owner ? Isolation.fingerprint(owner) : nil
      @as_of = @library.as_of
      @window = Workspaces.history_months(@workspace)
      @start_on = [(@as_of + 1) << @window, @library.history_start].max
      @workspace.update!(status: "generating", as_of: @as_of, error: nil)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      counts = nil
      ActiveRecord::Base.transaction { counts = write(user) }
      seconds = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).round(1)
      truth = @library.empty? ? empty_truth : ground_truth
      consistency = check(user, truth)
      isolation = {"operator_records_unchanged" => owner ? Isolation.fingerprint(owner) == before : nil,
                   "workspace_user" => user.email, "operator_user_id" => owner&.id}
      @workspace.update!(status: "ready", generated_at: Time.current, ground_truth: truth,
        consistency: consistency.merge("isolation" => isolation),
        summary: counts.merge("history_months" => @window, "seconds" => seconds, "start_on" => @start_on.iso8601, "as_of" => @as_of.iso8601,
          "base_currency" => @library.currency, "foreign_currency" => @library.foreign_currencies.join(", ").presence,
          "library" => "#{@library.id} · generator #{@library.generator_version}"))
      @workspace
    rescue => error
      @workspace.update_columns(status: "failed", error: "#{error.class}: #{error.message}".first(2000), updated_at: Time.current) if @workspace.persisted?
      raise
    end

    private

    def in_window?(date) = date.between?(@start_on, @as_of)

    def write(user)
      @user = user
      @tree = Finance::CategoryTree.new(user)
      Finance::Profile.find_or_create_by!(user: user).update!(currency: @library.currency)
      return {"accounts" => 0, "statements" => 0, "transactions" => 0} if @library.empty?
      @specs = @library.csv("accounts.csv").index_by { |row| row.fetch("account_key") }
      @bank_rows = bank_rows
      @ledger_rows = @library.csv("financial_ledger.csv").each { |row| row["date"] = Date.iso8601(row.fetch("booked_on")) }
      @accounts = create_accounts
      statements = import_statements
      ledger = post_ledger
      invoices = create_receivables
      rules = create_recurring_bills
      budgets = create_budgets
      assets = create_fixed_assets
      Finance::BalanceSync.call(user: user)
      {"accounts" => @accounts.size, "statements" => statements, "bank_rows" => @bank_rows.values.sum { |rows| rows.count { |row| in_window?(row["date"]) } },
       "ledger_entries" => ledger, "transactions" => Finance::Transaction.where(user_id: user.id).count,
       "invoices" => invoices, "recurring_bills" => rules, "budgets" => budgets, "fixed_assets" => assets}
    end

    # Every bank CSV row per account, in file order (the order the running Balance column follows).
    def bank_rows
      @library.statement_paths.each_with_object(Hash.new { |hash, key| hash[key] = [] }) do |path, rows|
        key = path.split("/")[1]
        CSV.parse(@library.read(path), headers: true).each do |row|
          rows[key] << row.to_h.merge("date" => Date.iso8601(row.fetch("Date")))
        end
      end
    end

    def liability?(type) = Finance::Domain.liability?(type)

    # The signed balance BillieWeather stores (liabilities negative) from a statement Balance (amount owed).
    def signed(type, value) = liability?(type) ? -BigDecimal(value) : BigDecimal(value)

    def create_accounts
      snapshots = @library.csv("assets_and_liabilities.csv").select { |row| row["item_type"] == "account" && Date.iso8601(row["date"]) <= @as_of }.group_by { |row| row["item_key"] }
      @specs.values.each_with_index.to_h do |spec, index|
        key = spec.fetch("account_key")
        type = spec.fetch("account_type")
        attributes = {custom_name: spec["name"].first(60), name: spec["name"].first(100), account_type: type, currency: spec.fetch("currency"),
                      bank_name: spec["institution"].to_s.first(100).presence, last4: spec["mask"].to_s.match?(/\A\d{4}\z/) ? spec["mask"] : nil,
                      credit_limit: spec["credit_limit"].presence, include_in_net_worth: true, manual: true, sort_order: index + 1,
                      note: "Demo Data Studio library #{@library.id} (#{key}). #{spec["notes"]}".strip.first(500)}
        case spec.fetch("import_path")
        when "bank_csv"
          attributes[:opening_balance] = bank_opening(key, spec)
          attributes[:opening_balance_on] = @start_on - 1
        when "ledger"
          attributes[:opening_balance] = ledger_delta(key) { |date| date < @start_on }
          attributes[:opening_balance_on] = @start_on - 1
        else
          latest = Array(snapshots[key]).max_by { |row| row["date"] }
          value = latest ? signed(type, latest.fetch("balance_native")) : signed(type, spec.fetch("opening_balance"))
          attributes.merge!(opening_balance: value, opening_balance_on: latest ? Date.iso8601(latest["date"]) : Date.iso8601(spec.fetch("opening_balance_on")), balance_snapshot: true)
        end
        [key, @user.finance_bank_accounts.create!(attributes)]
      end
    end

    # Balance just before the window: the first row in the window minus its own amount. If the window
    # holds no rows, use the last row before it, or the account's opening balance.
    def bank_opening(key, spec)
      type = spec.fetch("account_type")
      rows = @bank_rows[key]
      if (first = rows.find { |row| in_window?(row["date"]) })
        signed(type, first.fetch("Balance")) - BigDecimal(first.fetch("Amount"))
      elsif (last = rows.rfind { |row| row["date"] < @start_on })
        signed(type, last.fetch("Balance"))
      else
        signed(type, spec.fetch("opening_balance"))
      end
    end

    # How a ledger row moves each ledger account: {account_key => delta}.
    def ledger_legs(row)
      amount = BigDecimal(row.fetch("amount"))
      case row.fetch("kind")
      when "expense" then {row["account_key"] => -amount}
      when "income", "refund", "adjustment" then {row["account_key"] => amount}
      when "transfer"
        received = row["destination_amount"].present? ? BigDecimal(row["destination_amount"]) : amount
        {row["account_key"] => -amount, row["to_account_key"] => received}
      else raise Failed, "#{@library.id}: unknown ledger kind #{row["kind"]}"
      end.select { |key, _| ledger_account?(key) }
    end

    def ledger_account?(key) = @specs.dig(key, "import_path") == "ledger"

    def ledger_delta(key)
      @ledger_rows.select { |row| yield(row["date"]) }.sum(BigDecimal(0)) { |row| ledger_legs(row)[key] || 0 }
    end

    # One statement per account per calendar month, with the bank's own month-end Balance as the closing balance.
    def import_statements
      @bank_rows.sum do |key, rows|
        account = @accounts.fetch(key)
        rows.select { |row| in_window?(row["date"]) }.group_by { |row| row["date"].beginning_of_month }.count do |month, list|
          csv = CSV.generate do |out|
            out << HEADER
            list.each { |row| out << HEADER.map { |column| row[column] } }
          end
          file = NamedIO.new(csv)
          file.original_filename = "#{key}-#{month.strftime("%Y-%m")}.csv"
          Finance::StatementImporter.new(user: @user, file: file, currency: account.currency, bank_account: account,
            closing_balance: list.last.fetch("Balance"), closing_balance_on: [month.end_of_month, @as_of].min).call
          true
        end
      end
    end

    def leaf(category)
      return nil if category.blank?
      parts = category.split(" > ").map(&:strip)
      [parts.last, parts.first].find { |name| @tree.include?(name) }
    end

    def post_ledger
      ledger = Finance::Ledger.new(@user)
      @ledger_rows.select { |row| in_window?(row["date"]) }.sum do |row|
        legs = ledger_legs(row)
        next 0 if legs.empty?
        base = {booked_on: row["date"].iso8601, description: row["description"].to_s.first(500)}
        if row["kind"] == "transfer" && legs.size == 2
          from, to = @accounts.fetch(row["account_key"]), @accounts.fetch(row["to_account_key"])
          params = base.merge(kind: "transfer", amount: row["amount"], account_id: from.id, to_account_id: to.id)
          params[:destination_amount] = row["destination_amount"] if from.currency != to.currency || row["destination_amount"].present? && row["destination_amount"] != row["amount"]
          ledger.create(params, actor: "user", origin: "manual")
          2
        else
          legs.sum do |key, delta|
            post_single(ledger, row, base, @accounts.fetch(key), delta)
            1
          end
        end
      end
    end

    # An expense, income or refund with its category. A single foreign leg of a transfer, or a row the
    # Ledger refuses as typed (for example a category of another kind), is kept as a balance adjustment,
    # so the account's balance still matches the library exactly.
    def post_single(ledger, row, base, account, delta)
      if %w[expense income refund].include?(row["kind"]) && legs_single?(row)
        params = base.merge(kind: row["kind"], amount: delta.abs.to_s("F"), account_id: account.id, merchant_name: row["merchant_name"].presence)
        params[:category] = leaf(row["category"]) if leaf(row["category"])
        begin
          return ledger.create(params.compact, actor: "user", origin: "manual")
        rescue Finance::Ledger::Invalid
          params.delete(:category)
          begin
            return ledger.create(params.compact, actor: "user", origin: "manual")
          rescue Finance::Ledger::Invalid
            nil
          end
        end
      end
      ledger.create(base.merge(kind: "adjustment", amount: delta.to_s("F"), account_id: account.id), actor: "user", origin: "manual")
    end

    def legs_single?(row) = row["kind"] != "transfer"

    def create_receivables
      events = @library.csv("receivable_payments.csv").group_by { |event| event["invoice_number"] }
      @library.csv("receivable_invoices.csv").count do |row|
        issued = Date.iso8601(row.fetch("issued_on"))
        next false if issued > @as_of
        history = Array(events[row["invoice_number"]]).select { |event| Date.iso8601(event["date"]) <= @as_of }.sort_by { |event| event["date"] }
        settled = history.select { |event| %w[payment partial_payment write_off].include?(event["event_type"]) }.map { |event| Date.iso8601(event["date"]) }.max
        next false if issued < @start_on && row["status_at_as_of"] != "open" && settled && settled < @start_on
        customer = Finance::ReceivableCustomer.named!(@user, row.fetch("customer_name"))
        invoice = Finance::ReceivableInvoice.create!(user: @user, customer: customer, number: row.fetch("invoice_number"), currency: row.fetch("currency"),
          amount: row.fetch("amount"), issued_on: issued, due_on: Date.iso8601(row.fetch("due_on")), note: row["description"].presence)
        history.each do |event|
          case event["event_type"]
          when "credit_note" then invoice.update!(amount: invoice.amount - BigDecimal(event["amount"]), note: [invoice.note, event["note"]].compact.join(" · ").first(1000))
          when "payment", "partial_payment" then invoice.record_payment!(amount: event["amount"], received_on: event["date"])
          when "write_off" then invoice.reload.write_off!(on: event["date"], reason: event["note"])
          end
        end
        if row["status_at_as_of"] == "open" && row["hold_reason"].present? && row["collection_hold_until"].present?
          invoice.update!(hold_reason: row["hold_reason"], collection_hold_until: Date.iso8601(row["collection_hold_until"]))
        end
        true
      end
    end

    # A rule per bill from its next date after as_of, so history is never posted twice. Semimonthly
    # becomes two monthly rules (the next date and half a month later).
    def create_recurring_bills
      @library.csv("recurring_bills.csv").sum do |bill|
        account = @accounts[bill["account_key"]] or next 0
        next_on = Date.iso8601(bill.fetch("next_date"))
        schedules = if bill["cadence"] == "semimonthly"
          second = (next_on.day <= 15) ? next_on.end_of_month : (next_on.next_month.beginning_of_month + 14)
          [["monthly", 1, next_on], ["monthly", 1, second]]
        elsif (frequency = CADENCES[bill["cadence"]])
          [[*frequency, next_on]]
        else
          []
        end
        schedules.count do |frequency, interval, start|
          template = {"kind" => (bill["kind"] == "income") ? "income" : "expense", "amount" => BigDecimal(bill.fetch("amount")).round(2).to_s("F"),
                      "account_id" => account.id, "merchant_name" => bill["name"].to_s.first(100)}
          template["category"] = leaf(bill["category"]) if leaf(bill["category"])
          rule = Finance::RecurringRule.new(user: @user, name: bill.fetch("name").to_s.first(60), frequency: frequency, interval: interval,
            start_on: start, next_on: start, auto_post: false, template: template)
          rule.save!
          true
        end
      end
    end

    def create_budgets
      @library.csv("budgets.csv").count do |row|
        category = leaf(row["category"]) or next false
        Finance::Budget.create!(user: @user, period: row["period"].presence || "month", category: category, amount: row.fetch("amount"),
          alert_percent: Integer(row["alert_percent"].presence || 85))
        true
      end
    end

    def create_fixed_assets
      valuations = @library.csv("asset_valuations.csv").group_by { |row| row["asset_id"] }
      @library.csv("fixed_assets.csv").count do |row|
        next false if Date.iso8601(row.fetch("acquired_on")) > @as_of
        asset = Finance::FixedAsset.create!(user: @user, name: row.fetch("name").first(100), category: row.fetch("category"), usage: row.fetch("usage"),
          currency: row.fetch("currency"), purchase_price: row["purchase_price"].presence, acquisition_costs: row["acquisition_costs"].presence,
          acquired_on: Date.iso8601(row["acquired_on"]), depreciation_method: row["depreciation_method"].presence || "none",
          useful_life_months: row["useful_life_months"].presence&.to_i, residual_value: row["residual_value"].presence,
          ownership_percent: row["ownership_percent"].presence || 100,
          disposed_on: row["disposed_on"].presence && Date.iso8601(row["disposed_on"]), disposal_price: row["disposal_price"].presence)
        Array(valuations[row["asset_id"]]).each do |valuation|
          next if Date.iso8601(valuation["valued_on"]) > @as_of
          source = VALUATION_SOURCES.find { |word, _| valuation["source"].to_s.downcase.include?(word) }&.last || "other"
          Finance::FixedAssetValuation.create!(user: @user, fixed_asset: asset, valued_on: valuation["valued_on"], amount: valuation.fetch("amount"),
            source: source, note: valuation["source"].to_s.first(200).presence)
        end
        if (loan_key = row["linked_loan_account_key"].presence) && (loan = @accounts[loan_key])
          principal = BigDecimal(@specs.dig(loan_key, "opening_balance").to_s).abs
          Finance::FixedAssetLiability.create!(user: @user, fixed_asset: asset, bank_account: loan, original_principal: principal.positive? ? principal : nil)
        end
        true
      end
    end

    # The library's ground truth, plus the history anomalies inside the window (as the bank rows show
    # them), for the Evaluator. Nothing here is written to the ledger.
    def ground_truth
      truth = @library.ground_truth
      expected = @library.csv("evaluation/expected_results.csv").index_by { |row| row["transaction_id"] }
      truth["anomalies"] = @library.csv("evaluation/anomalies.csv").filter_map do |label|
        row = expected[label["transaction_id"]]
        next unless label["period"] == "history" && row && in_window?(Date.iso8601(label.fetch("date")))
        {"kind" => label["kind"], "date" => label["date"], "description" => row["description"], "amount" => BigDecimal(row["amount"]).abs.to_s("F"),
         "account" => label["account_key"], "note" => label["description"]}
      end
      truth["library"] = {"profile_id" => @library.id, "generator_version" => @library.generator_version, "files_checksum" => @library.manifest["files_checksum"],
                          "window_start" => @start_on.iso8601}
      truth
    end

    def empty_truth
      {"dataset" => "demo-studio-ground-truth-v1", "synthetic" => true, "as_of" => @as_of.iso8601, "empty" => true, "invoices" => [], "anomalies" => [],
       "library" => {"profile_id" => @library.id, "generator_version" => @library.generator_version}}
    end

    # Read back from the database: balances equal the library's at as_of, every window row is stored,
    # nothing is dated after as_of, receivables match the library's status, and every row is the workspace user's.
    def check(user, truth)
      checks = []
      accounts = Finance::BankAccount.where(user_id: user.id).to_a
      by_key = accounts.index_by { |account| account.note.to_s[/\(([^)]+)\)/, 1] }
      if (expected = truth["accounts_at_as_of"])
        mismatches = expected.filter_map do |key, value|
          account = by_key[key]
          next "#{key}: missing" unless account
          want = signed(account.account_type, value)
          actual = account.balance(as_of: @as_of)
          "#{account.name}: library #{want.to_s("F")}, ledger #{actual&.to_s("F") || "pending"}" unless actual && (actual - want).abs < BigDecimal("0.01")
        end
        checks << check_row("account_balances_reconcile", mismatches.empty?, mismatches.presence || "#{expected.size} accounts equal the library's balances at #{@as_of.iso8601}")
      end
      expected_rows = (@bank_rows || {}).values.sum { |rows| rows.count { |row| in_window?(row["date"]) } }
      imported = Finance::Transaction.where(user_id: user.id).where.not(statement_id: nil).count
      checks << check_row("bank_rows_imported", imported == expected_rows, "#{expected_rows} bank rows in the window, #{imported} imported")
      future = Finance::Transaction.where(user_id: user.id).where("booked_on > ?", @as_of).count
      future_payments = Finance::ReceivablePayment.where(user_id: user.id).where("received_on > ?", @as_of).count
      checks << check_row("no_ground_truth_leakage", future.zero? && future_payments.zero?, "#{future} ledger rows and #{future_payments} payments dated after as_of")
      wrong = Finance::Statement.where(user_id: user.id).filter_map do |statement|
        stored = Finance::Transaction.where(statement_id: statement.id).count
        "#{statement.filename}: #{statement.transaction_count} declared, #{stored} stored" if stored != statement.transaction_count
      end
      checks << check_row("statements_complete", wrong.empty?, wrong.presence || "#{Finance::Statement.where(user_id: user.id).count} statements, every row stored")
      library = @library.csv("receivable_invoices.csv").index_by { |row| row["invoice_number"] }
      problems = Finance::ReceivableInvoice.where(user_id: user.id).includes(:payments).filter_map do |invoice|
        row = library[invoice.number]
        outstanding = invoice.open? ? invoice.amount - invoice.payments.sum(&:amount) : BigDecimal(0)
        "#{invoice.number}: #{invoice.status} #{outstanding.to_s("F")}, library #{row["status_at_as_of"]} #{row["outstanding_at_as_of"]}" unless
          row && invoice.status == row["status_at_as_of"] && (outstanding - BigDecimal(row["outstanding_at_as_of"])).abs < BigDecimal("0.01")
      end
      open_truth = Array(truth["invoices"]).size
      open = Finance::ReceivableInvoice.where(user_id: user.id, status: "open").count
      problems << "#{open} open invoices, ground truth scores #{open_truth}" if open != open_truth
      checks << check_row("receivables_consistent", problems.empty?, problems.first(10).presence || "#{Finance::ReceivableInvoice.where(user_id: user.id).count} invoices match the library (#{open} open at as_of)")
      foreign = Finance::Transaction.where(bank_account_id: accounts.map(&:id)).where.not(user_id: user.id).count
      checks << check_row("rows_owned_by_workspace", foreign.zero?, "#{foreign} rows on workspace accounts owned by another user")
      {"passed" => checks.all? { |row| row["passed"] }, "checks" => checks, "checked_at" => Time.current.utc.iso8601}
    end

    def check_row(name, passed, detail) = {"name" => name, "passed" => passed, "detail" => detail}
  end
end
