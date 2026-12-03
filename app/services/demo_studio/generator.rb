require "csv"

module DemoStudio
  # Writes a Simulator plan's history (everything on or before as_of) into a workspace's synthetic user,
  # through the product's own write paths, so the data is shaped exactly like a person's:
  #   accounts            Finance::BankAccount (assets, liabilities, a foreign-currency account)
  #   bank statements     one synthetic CSV per account per month, imported by Finance::StatementImporter
  #   transfers           Finance::Ledger (card payments, loan payments, savings)
  #   receivables         customers, invoices, payments and write-offs (Finance::ReceivableInvoice)
  #   payables / bills    Finance::RecurringRule per recurring bill (next date after as_of)
  #   budgets, fixed assets (with the loan as linked liability)
  #   receipts            synthetic receipt text through Finance::ReceiptIngestion (parser + reconciler)
  # The future (ground truth) is stored only on the workspace row. Every write is scoped to the
  # workspace user; the operator's own records are fingerprinted before and after (Isolation).
  class Generator
    class Failed < StandardError; end

    NamedIO = Class.new(StringIO) { attr_accessor :original_filename }

    def initialize(workspace)
      @workspace = workspace
    end

    def call
      user = @workspace.workspace_user or raise Failed, "workspace has no synthetic user"
      raise Failed, "not a synthetic workspace user" unless Workspaces.synthetic?(user)
      raise Failed, "workspace already holds generated data; use Reset to generate again" if Workspaces.populated?(user)
      owner = @workspace.owner
      before = owner ? Isolation.fingerprint(owner) : nil
      as_of = user.finance_today
      plan = Simulator.new(profile_key: @workspace.profile_key, seed: @workspace.seed, months: @workspace.months, as_of: as_of,
        base_currency: @workspace.base_currency, currencies: @workspace.currencies).call
      @workspace.update!(status: "generating", as_of: as_of, error: nil)
      counts = nil
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      ActiveRecord::Base.transaction do
        counts = write(user, plan)
      end
      seconds = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).round(1)
      consistency = Consistency.new(user: user, plan: plan).call
      isolation = {"operator_records_unchanged" => owner ? Isolation.fingerprint(owner) == before : nil,
                   "workspace_user" => user.email, "operator_user_id" => owner&.id}
      @workspace.update!(status: "ready", generated_at: Time.current, ground_truth: plan.truth,
        consistency: consistency.merge("isolation" => isolation),
        summary: counts.merge("seconds" => seconds, "start_on" => plan.start_on.iso8601, "as_of" => as_of.iso8601,
          "base_currency" => plan.base_currency, "foreign_currency" => plan.foreign_currency))
      @workspace
    rescue => error
      @workspace.update_columns(status: "failed", error: "#{error.class}: #{error.message}".first(2000), updated_at: Time.current) if @workspace.persisted?
      raise
    end

    private

    def write(user, plan)
      profile = Finance::Profile.find_or_create_by!(user: user)
      definition = Profiles.fetch(plan.profile_key)
      profile.update!(currency: plan.base_currency, tax_profile: definition[:tax_profile])
      accounts = create_accounts(user, plan)
      statements = import_statements(user, plan, accounts)
      manual = manual_entries(user, plan, accounts)
      transfers = post_transfers(user, plan, accounts)
      invoices = create_receivables(user, plan, accounts)
      rules = create_recurring_bills(user, plan, accounts, definition)
      budgets = definition[:budgets].count { |budget| Finance::Budget.create!(user: user, period: "month", category: budget[:category], amount: budget[:amount], alert_percent: 85) }
      assets = create_fixed_assets(user, plan, accounts, definition)
      receipts = ingest_receipts(user, plan, accounts)
      Finance::BalanceSync.call(user: user)
      {"accounts" => accounts.size, "statements" => statements, "foreign_manual_entries" => manual, "transactions" => Finance::Transaction.where(user_id: user.id).count,
       "transfers" => transfers, "invoices" => invoices, "recurring_bills" => rules, "budgets" => budgets, "fixed_assets" => assets,
       "receipts" => receipts, "anomalies_injected" => plan.anomalies.size}
    end

    def create_accounts(user, plan)
      plan.accounts.each_with_index.to_h do |spec, index|
        account = user.finance_bank_accounts.create!(custom_name: spec[:name], name: spec[:name], account_type: spec[:type], currency: spec[:currency],
          opening_balance: spec[:opening], opening_balance_on: plan.start_on - 1, credit_limit: spec[:credit_limit], due_day: spec[:due_day],
          include_in_net_worth: true, manual: true, sort_order: index + 1, note: "Demo Data Studio synthetic account")
        [spec[:key], account]
      end
    end

    # One CSV per account per calendar month, imported by the real importer (categories from the file),
    # with the month-end closing balance a bank prints (for cards: the amount owed). The importer only
    # accepts statements in the profile currency, as for a person, so foreign-currency accounts are
    # recorded through the Ledger as manual entries instead (manual_entries).
    def import_statements(user, plan, accounts)
      rows = plan.rows.select { |row| row[:kind] == "entry" && accounts.fetch(row[:account]).currency == plan.base_currency }
      running = running_balances(plan)
      rows.group_by { |row| [row[:account], row[:date].beginning_of_month] }.sort_by { |(key, month), _| [month, key] }.count do |(key, month), list|
        account = accounts.fetch(key)
        csv = CSV.generate do |out|
          out << %w[Date Description Amount Category]
          list.sort_by { |row| [row[:date], row[:description]] }.each { |row| out << [row[:date].iso8601, row[:description], row[:amount].to_s("F"), row[:category]] }
        end
        file = NamedIO.new(csv)
        file.original_filename = "#{account.name.parameterize}-#{month.strftime("%Y-%m")}.csv"
        closing_on = [month.end_of_month, plan.as_of].min
        closing = running.call(key, closing_on)
        closing = -closing if account.liability?
        Finance::StatementImporter.new(user: user, file: file, currency: account.currency, bank_account: account,
          closing_balance: closing.to_s("F"), closing_balance_on: closing_on).call
        true
      end
    end

    def manual_entries(user, plan, accounts)
      ledger = Finance::Ledger.new(user)
      plan.rows.select { |row| row[:kind] == "entry" && accounts.fetch(row[:account]).currency != plan.base_currency }.count do |row|
        ledger.create({kind: row[:amount].negative? ? "expense" : "income", amount: row[:amount].abs.to_s("F"), booked_on: row[:date].iso8601,
          account_id: accounts.fetch(row[:account]).id, category: row[:category], merchant_name: row[:description], description: row[:description]},
          actor: "user", origin: "manual")
        true
      end
    end

    # Balance of an account at the end of a date, from the plan (opening + entries + transfers).
    def running_balances(plan)
      opening = plan.accounts.to_h { |account| [account[:key], account[:opening]] }
      deltas = Hash.new { |hash, key| hash[key] = Hash.new(BigDecimal(0)) }
      plan.rows.each do |row|
        if row[:kind] == "transfer"
          deltas[row[:from]][row[:date]] -= row[:amount]
          deltas[row[:to]][row[:date]] += row[:amount]
        else
          deltas[row[:account]][row[:date]] += row[:amount]
        end
      end
      ->(key, on) { opening.fetch(key) + deltas[key].sum { |date, amount| (date <= on) ? amount : 0 } }
    end

    def post_transfers(user, plan, accounts)
      ledger = Finance::Ledger.new(user)
      plan.rows.select { |row| row[:kind] == "transfer" }.count do |row|
        ledger.create({kind: "transfer", amount: row[:amount].to_s("F"), booked_on: row[:date].iso8601,
          account_id: accounts.fetch(row[:from]).id, to_account_id: accounts.fetch(row[:to]).id, description: row[:description]},
          # Synthetic loans post their interest onto the loan account itself (PersonalSeed "Mortgage Interest"), so the
          # full payment reduces a balance that already includes it: an explicit "gross" loan payment (Ledger invariant).
          actor: "user", origin: "manual", loan_payment: "gross")
        true
      end
    end

    def create_receivables(user, plan, accounts)
      plan.invoices.select { |invoice| invoice[:issued_on] <= plan.as_of }.count do |spec|
        customer = Finance::ReceivableCustomer.named!(user, spec[:customer])
        invoice = Finance::ReceivableInvoice.create!(user: user, customer: customer, number: spec[:number], currency: spec[:currency],
          amount: spec[:amount], issued_on: spec[:issued_on], due_on: spec[:due_on])
        spec[:payments].select { |payment| payment[:on] <= plan.as_of }.each do |payment|
          invoice.record_payment!(amount: payment[:amount], received_on: payment[:on])
        end
        invoice.reload.write_off!(on: spec[:write_off_on], reason: "Customer stopped responding (synthetic)") if spec[:write_off_on] && spec[:write_off_on] <= plan.as_of && invoice.reload.open?
        true
      end
    end

    # Recurring bills are the payables side: each becomes a schedule whose next date is after as_of, so
    # history is not posted twice; RecurringPoster posts later dates as the real calendar reaches them.
    def create_recurring_bills(user, plan, accounts, definition)
      definition[:bills].uniq { |bill| [bill[:name], bill[:day]] }.count do |bill|
        account = accounts.fetch(bill[:account])
        start = Date.new(plan.start_on.year, plan.start_on.month, [bill[:day], plan.start_on.end_of_month.day].min)
        start = start.next_month if start < plan.start_on
        rule = Finance::RecurringRule.new(user: user, name: bill[:name].first(60), frequency: "monthly", interval: 1, start_on: start, auto_post: false,
          template: {"kind" => "expense", "amount" => BigDecimal(bill[:amount].to_s).round(2).to_s("F"), "account_id" => account.id,
                     "category" => bill[:category], "merchant_name" => bill[:name]})
        rule.next_on = rule.upcoming(1, from: plan.as_of + 1).first || start
        rule.save!
        true
      end
    end

    def create_fixed_assets(user, plan, accounts, definition)
      definition[:fixed_assets].count do |spec|
        asset = Finance::FixedAsset.create!(user: user, name: spec[:name], category: spec[:category], usage: spec[:usage] || "personal",
          currency: plan.base_currency, acquired_on: plan.as_of << spec[:months_ago], purchase_price: spec[:price],
          depreciation_method: "straight_line", useful_life_months: spec[:life_months], residual_value: (spec[:price] * 0.1).round)
        if spec[:liability] && (loan = accounts[spec[:liability]])
          Finance::FixedAssetLiability.create!(user: user, fixed_asset: asset, bank_account: loan, original_principal: -plan.accounts.find { |account| account[:key] == spec[:liability] }[:opening])
        end
        true
      end
    end

    def ingest_receipts(user, plan, accounts)
      plan.receipts.each_with_index.count do |row, index|
        account = accounts.fetch(row[:account])
        total = -row[:amount]
        tax = (total * BigDecimal("0.0725") / BigDecimal("1.0725")).round(2)
        text = [row[:description].upcase, "Receipt ##{(plan.seed % 9000) + 1000}-#{index + 1}", "Date: #{row[:date].iso8601} 18:#{format("%02d", (index * 7) % 60)}",
          "Items #{(total - tax).to_s("F")}", "SUBTOTAL #{(total - tax).to_s("F")}", "TAX #{tax.to_s("F")}", "TOTAL #{total.to_s("F")}",
          "CARD **** #{format("%04d", 1000 + (plan.seed + account.id) % 9000)}"].join("\n")
        Finance::ReceiptIngestion.call(user: user, source: "app", text: text, engine: "demo_studio_synthetic",
          client_request_id: "demo-studio-#{@workspace.id}-#{index}", bank_account_id: account.id)
        true
      rescue Finance::Ledger::Invalid
        false
      end
    end
  end
end
