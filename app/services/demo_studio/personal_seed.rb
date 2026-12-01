module DemoStudio
  # Sample data in one administrator's own Personal Workspace (owner instruction 2026-12-01: signing in as
  # admin@billieweather.com shows a populated Financial Overview without switching to D1–D7).
  #
  # It reuses the Demo Data Studio pipeline instead of a new one: DemoStudio::Simulator draws a deterministic
  # persona history up to the target's own finance today, and the Generator's steps write it through the
  # product's write paths (Finance::StatementImporter, Finance::Ledger, ReceivableInvoice#record_payment!,
  # RecurringRule, Budget, FixedAsset + Liability, ReceiptIngestion), plus asset valuations and cash flows,
  # loan repayment schedules and a rules-only AI Insight (no paid AI call).
  #
  # Safety:
  # - The target must be exactly the named account: stored id AND stored email must both match, and the
  #   email must be TARGET_EMAIL. Synthetic workspace users and Demo Studio rows are never touched.
  # - Exact marker: the whole run is one REPEATABLE READ transaction. Every public table with a user_id is
  #   read for the target before and after the writes; the difference is exactly what this run created
  #   (a concurrent request cannot appear in the snapshot). Those ids are stored as a manifest in one
  #   finance_audit_events row (subject_type "SampleData", subject_id MARKER), a table already in the schema,
  #   so no migration is needed. If any pre-existing row of the target was changed or deleted, the run
  #   rolls back. Accounts and receipts also carry a visible "Sample data" note / request id.
  # - Idempotent: a target that already holds a manifest is left alone (status "already_seeded").
  # - Reversible: #remove! deletes exactly the manifest ids (still owned by the target) and the manifest,
  #   and refuses, changing nothing, if any row outside the manifest references a manifest row.
  class PersonalSeed
    class Refused < StandardError; end

    TARGET_EMAIL = "admin@billieweather.com"
    MARKER = "billie-sample-data:personal-v1"
    SUBJECT_TYPE = "SampleData"
    NOTE = "Sample data (#{MARKER}). Synthetic, for demonstration; removable with demo_studio:personal_seed:remove."
    SEED = 20_261_201
    MONTHS = 12
    BASE_CURRENCY = "USD"
    FOREIGN_CURRENCY = "EUR"
    # Derived columns the product's own write paths recompute (Finance::BalanceSync runs on every finance
    # page load too). Pre-existing rows may change only here; anything else rolls the run back.
    DERIVED_COLUMNS = {"finance_profiles" => %w[current_balance balance_source balance_as_of updated_at],
                       "users" => %w[finance_categories_seeded_at]}.freeze

    # The persona: a salaried household with a consulting side business. Same format as DemoStudio::Profiles
    # (Simulator parameters, not data). Every name is invented. "GBP" is a second foreign currency.
    PROFILE = {
      label: "Household with consulting income", tax_profile: "personal", base_currency: BASE_CURRENCY, foreign_default: FOREIGN_CURRENCY,
      accounts: [
        {key: "checking", name: "Everyday Checking", type: "checking", currency: :base, opening: 5200},
        {key: "savings", name: "High-Yield Savings", type: "savings", currency: :base, opening: 18_500},
        {key: "card", name: "Sapphire Rewards Card", type: "credit_card", currency: :base, opening: -1180, credit_limit: 12_000, due_day: 25},
        {key: "card2", name: "Everyday Cash Back Card", type: "credit_card", currency: :base, opening: -3850, credit_limit: 6000, due_day: 15},
        {key: "mortgage", name: "Home Mortgage", type: "loan", currency: :base, opening: -292_400},
        {key: "auto", name: "Auto Loan", type: "loan", currency: :base, opening: -21_300},
        {key: "brokerage", name: "Brokerage Account", type: "investment", currency: :base, opening: 41_500},
        {key: "retirement", name: "401(k) Retirement", type: "investment", currency: :base, opening: 84_000},
        {key: "euro", name: "Euro Business Account", type: "checking", currency: :foreign, opening: 4100},
        {key: "sterling", name: "Sterling Savings", type: "savings", currency: "GBP", opening: 2600}
      ],
      income: [
        {name: "Northwind Analytics Payroll", account: "checking", category: "Salary", amount: 2950, days: [1, 15], jitter: 0},
        {name: "Brokerage Dividend", account: "brokerage", category: "Investment income", amount: 120, days: [28], jitter: 0.2, every: 3},
        {name: "401(k) Fund Dividend", account: "retirement", category: "Investment income", amount: 210, days: [28], jitter: 0.2, every: 3}
      ],
      bills: [
        {name: "Maple Court HOA", account: "checking", category: "Property tax & HOA", amount: 320, day: 1},
        {name: "Mortgage Interest", account: "mortgage", category: "Interest charges", amount: 1185, day: 1, jitter: 0.01},
        {name: "Little Oaks Daycare", account: "checking", category: "Childcare", amount: 1150, day: 5},
        {name: "Riverside Power & Water", account: "checking", category: "Electricity", amount: 142, day: 6, jitter: 0.18},
        {name: "Lumen Fiber Internet", account: "checking", category: "Internet & TV", amount: 69.99, day: 9},
        {name: "Auto Loan Interest", account: "auto", category: "Interest charges", amount: 72, day: 10, jitter: 0.03},
        {name: "Summit Mutual Insurance", account: "checking", category: "Insurance", amount: 238, day: 12},
        {name: "Card Interest Charge", account: "card2", category: "Interest charges", amount: 58, day: 14, jitter: 0.1},
        {name: "Peak Fitness Club", account: "card", category: "Fitness", amount: 49, day: 3},
        {name: "Pixelforge Software", account: "card", category: "Software & services", amount: 29.99, day: 4},
        {name: "Cloudstream Video", account: "card", category: "Streaming & subscriptions", amount: 15.99, day: 7},
        {name: "Orbit Mobile", account: "card", category: "Mobile phone", amount: 85, day: 18},
        {name: "Hetzner Cloud", account: "euro", category: "Software & services", amount: 39.9, day: 3}
      ],
      spending: [
        {merchant: "Green Basket Market", account: "card", category: "Groceries", per_month: 7, mean: 108, spread: 0.35},
        {merchant: "Corner Noodle House", account: "card", category: "Restaurants", per_month: 3, mean: 46, spread: 0.4},
        {merchant: "Inkwell Coffee", account: "card", category: "Coffee & tea", per_month: 6, mean: 6.4, spread: 0.3},
        {merchant: "Northside Hardware", account: "card", category: "Home maintenance", per_month: 1, mean: 85, spread: 0.7},
        {merchant: "Paper & Pixel Supply", account: "card", category: "Office supplies", per_month: 1, mean: 64, spread: 0.5},
        {merchant: "Harbor Fuel Stop", account: "card2", category: "Fuel", per_month: 3, mean: 55, spread: 0.25},
        {merchant: "QuickBite Delivery", account: "card2", category: "Takeout & delivery", per_month: 3, mean: 34, spread: 0.3},
        {merchant: "Pine & Thread Outfitters", account: "card2", category: "Clothing & shoes", per_month: 1, mean: 92, spread: 0.6},
        {merchant: "Sunrise Pharmacy", account: "checking", category: "Pharmacy", per_month: 1, mean: 31, spread: 0.5},
        {merchant: "Café Einstein Berlin", account: "euro", category: "Coffee & tea", per_month: 2, mean: 7.5, spread: 0.3},
        {merchant: "BVG Berlin Transit", account: "euro", category: "Public transit", per_month: 1, mean: 28, spread: 0.2}
      ],
      transfers: [
        {from: "checking", to: "mortgage", amount: 2150, day: 1},
        {from: "checking", to: "auto", amount: 465, day: 10},
        {from: "checking", to: "card2", pay_fraction: 0.18, day: 14},
        {from: "checking", to: "retirement", amount: 750, day: 15},
        {from: "checking", to: "savings", amount: 1000, day: 16},
        {from: "checking", to: "brokerage", amount: 400, day: 17},
        {from: "checking", to: "card", pay_balance: true, day: 24}
      ],
      customers: [
        {name: "Harborview Dental Group", behavior: "prompt", per_month: 1, mean: 2400, terms: 30, currency: :base, account: "checking"},
        {name: "Lumen Architecture Studio", behavior: "late", per_month: 0.8, mean: 3200, terms: 30, currency: :base, account: "checking"},
        {name: "Kestrel Logistics GmbH", behavior: "very_late", per_month: 0.5, mean: 2900, terms: 45, currency: :foreign, account: "euro"},
        {name: "Quillstone Startups", behavior: "defaulter", per_month: 0.35, mean: 1800, terms: 30, currency: :base, account: "checking"}
      ],
      # Dated relative to as_of. Offset 0 puts card spending on the current day, so This month is never empty.
      shocks: [
        {offset: -75, name: "Skyline Airways", account: "card", category: "Flights", amount: 1380},
        {offset: -38, name: "Atlas Auto Repair", account: "card", category: "Vehicle maintenance", amount: 1240, anomaly: "spike"},
        {offset: 0, name: "Green Basket Market", account: "card", category: "Groceries", amount: 84.37},
        {offset: 0, name: "Inkwell Coffee", account: "card", category: "Coffee & tea", amount: 5.8},
        {offset: 30, name: "Annual Property Tax", account: "checking", category: "Property tax & HOA", amount: 7400}
      ],
      spending_growth: 0.01,
      anomalies: %w[duplicate_charge new_merchant],
      fixed_assets: [
        {key: "home", name: "Maple Court Residence", category: "real_estate", price: 410_000, months_ago: 52, depreciation: "none",
         location: "Maple Court (sample)", liability: "mortgage", original_principal: 328_000,
         valuations: [{months_ago: 52, source: "purchase_price", amount: 410_000}, {months_ago: 26, source: "appraisal", amount: 438_000},
           {days_ago: 20, source: "market_estimate", amount: 465_000}],
         cash_flows: [{kind: "property_tax", amount: 7400, frequency: "annually"}, {kind: "insurance", amount: 2100, frequency: "annually"},
           {kind: "maintenance", amount: 650, frequency: "quarterly"}, {kind: "debt_service", amount: 2150, frequency: "monthly", rule: "mortgage"}]},
        {key: "car", name: "Family SUV", category: "vehicle", price: 38_500, months_ago: 26, depreciation: "straight_line", life_months: 96,
         liability: "auto", original_principal: 32_000,
         valuations: [{days_ago: 30, source: "market_estimate", amount: 29_800}],
         cash_flows: [{kind: "debt_service", amount: 465, frequency: "monthly", rule: "auto"}]},
        {key: "workstation", name: "Home Office Workstation", category: "equipment", price: 3600, months_ago: 14, depreciation: "straight_line",
         life_months: 48, usage: "income_producing", valuations: [], cash_flows: []}
      ],
      # Loan repayment schedules: Recurring & Bills transfer rules (upcoming, not auto-posted).
      repayments: [
        {key: "mortgage", name: "Mortgage payment", from: "checking", to: "mortgage", amount: 2150, day: 1},
        {key: "auto", name: "Auto loan payment", from: "checking", to: "auto", amount: 465, day: 10}
      ],
      # The first (no category) is the ledger-wide monthly limit the Overview's budget card shows.
      budgets: [{category: nil, amount: 7800}, {category: "Food & dining", amount: 1150}, {category: "Shopping", amount: 260}, {category: "Transport", amount: 300},
        {category: "Utilities", amount: 290}, {category: "Health", amount: 160}, {category: "Entertainment", amount: 60},
        {category: "Family & pets", amount: 1200}]
    }.freeze

    # The persona above through the unchanged simulator (it reads the profile only from @profile).
    class PersonaSimulator < Simulator
      def initialize(as_of:)
        super(profile_key: Profiles.keys.first, seed: SEED, months: MONTHS, as_of: as_of, base_currency: BASE_CURRENCY, currencies: [FOREIGN_CURRENCY])
        @key = "personal_sample"
        @profile = PROFILE
      end
    end

    # The Generator's write steps aimed at the target's own records (Generator#call only accepts a
    # synthetic workspace user). The target's profile and settings are left as they are.
    class Writer < Generator
      def initialize(user:, plan:)
        super(nil)
        @user = user
        @plan = plan
      end

      def write_all
        user, plan = @user, @plan
        accounts = create_accounts(user, plan)
        counts = {"accounts" => accounts.size}
        counts["statements"] = import_statements(user, plan, accounts)
        counts["foreign_manual_entries"] = manual_entries(user, plan, accounts)
        counts["transfers"] = post_transfers(user, plan, accounts)
        counts["invoices"] = create_receivables(user, plan, accounts)
        counts["recurring_bills"] = create_recurring_bills(user, plan, accounts, PROFILE)
        rules = create_repayments(user, plan, accounts)
        counts["repayment_schedules"] = rules.size
        counts["budgets"] = PROFILE[:budgets].count { |budget| Finance::Budget.create!(user: user, period: "month", category: budget[:category], amount: budget[:amount], alert_percent: 85) }
        counts["fixed_assets"] = create_fixed_assets(user, plan, accounts, rules)
        counts["receipts"] = ingest_receipts(user, plan, accounts)
        Finance::BalanceSync.call(user: user)
        counts["insight"] = Finance::InsightGenerator.new(user: user, provider: "rules", kind: "general").call ? 1 : 0
        counts
      end

      private

      def create_accounts(user, plan)
        start = user.finance_bank_accounts.maximum(:sort_order).to_i
        plan.accounts.each_with_index.to_h do |spec, index|
          account = user.finance_bank_accounts.create!(custom_name: spec[:name], name: spec[:name], account_type: spec[:type], currency: spec[:currency],
            opening_balance: spec[:opening], opening_balance_on: plan.start_on - 1, credit_limit: spec[:credit_limit], due_day: spec[:due_day],
            include_in_net_worth: true, manual: true, sort_order: start + index + 1, note: NOTE)
          [spec[:key], account]
        end
      end

      def create_repayments(user, plan, accounts)
        PROFILE[:repayments].to_h do |spec|
          start = Date.new(plan.start_on.year, plan.start_on.month, [spec[:day], plan.start_on.end_of_month.day].min)
          start = start.next_month if start < plan.start_on
          rule = Finance::RecurringRule.new(user: user, name: spec[:name], frequency: "monthly", interval: 1, start_on: start, auto_post: false,
            template: {"kind" => "transfer", "amount" => BigDecimal(spec[:amount].to_s).to_s("F"), "account_id" => accounts.fetch(spec[:from]).id,
                       "to_account_id" => accounts.fetch(spec[:to]).id, "description" => spec[:name]})
          rule.next_on = rule.upcoming(1, from: plan.as_of + 1).first || start
          rule.save!
          [spec[:key], rule]
        end
      end

      def create_fixed_assets(user, plan, accounts, rules)
        PROFILE[:fixed_assets].count do |spec|
          asset = Finance::FixedAsset.create!(user: user, name: spec[:name], category: spec[:category], usage: spec[:usage] || "personal",
            currency: plan.base_currency, acquired_on: plan.as_of << spec[:months_ago], purchase_price: spec[:price], location: spec[:location],
            depreciation_method: spec[:depreciation], useful_life_months: spec[:life_months],
            residual_value: (spec[:depreciation] == "none") ? nil : (spec[:price] * 0.1).round, note: NOTE)
          if spec[:liability]
            Finance::FixedAssetLiability.create!(user: user, fixed_asset: asset, bank_account: accounts.fetch(spec[:liability]), original_principal: spec[:original_principal])
          end
          spec[:valuations].each do |valuation|
            on = valuation[:days_ago] ? plan.as_of - valuation[:days_ago] : plan.as_of << valuation[:months_ago]
            Finance::FixedAssetValuation.create!(user: user, fixed_asset: asset, valued_on: on, amount: valuation[:amount], source: valuation[:source])
          end
          spec[:cash_flows].each do |flow|
            rule = rules[flow[:rule]] if flow[:rule]
            Finance::FixedAssetCashFlow.create!(user: user, fixed_asset: asset, kind: flow[:kind], amount: flow[:amount], frequency: flow[:frequency],
              starts_on: asset.acquired_on, next_due_on: rule&.next_on, recurring_rule: rule)
          end
          true
        end
      end

      def ingest_receipts(user, plan, accounts)
        plan.receipts.each_with_index.count do |row, index|
          account = accounts.fetch(row[:account])
          total = -row[:amount]
          tax = (total * BigDecimal("0.0725") / BigDecimal("1.0725")).round(2)
          text = [row[:description].upcase, "Receipt ##{4100 + index}", "Date: #{row[:date].iso8601} 18:#{format("%02d", (index * 7) % 60)}",
            "Items #{(total - tax).to_s("F")}", "SUBTOTAL #{(total - tax).to_s("F")}", "TAX #{tax.to_s("F")}", "TOTAL #{total.to_s("F")}",
            "CARD **** #{format("%04d", 4000 + index * 37)}"].join("\n")
          Finance::ReceiptIngestion.call(user: user, source: "app", text: text, engine: "demo_studio_synthetic",
            client_request_id: "#{MARKER}-receipt-#{index}", bank_account_id: account.id)
          true
        rescue Finance::Ledger::Invalid
          false
        end
      end
    end

    # The one account this may write to: stored id AND stored email must match, and be TARGET_EMAIL.
    def self.target!(id:, email:)
      raise Refused, "EMAIL must be #{TARGET_EMAIL}" unless email.to_s == TARGET_EMAIL
      user = User.find_by(id: Integer(id.to_s, 10)) or raise Refused, "no user #{id}"
      raise Refused, "user #{user.id} is not #{TARGET_EMAIL}" unless user.email.to_s.downcase == TARGET_EMAIL
      raise Refused, "a synthetic workspace user is never a target" if Workspaces.synthetic?(user)
      user
    rescue ArgumentError
      raise Refused, "USER_ID must be a number"
    end

    attr_reader :user, :as_of

    def initialize(user:, as_of: nil)
      raise Refused, "target is not #{TARGET_EMAIL}" unless user.is_a?(User) && user.email.to_s.downcase == TARGET_EMAIL && !Workspaces.synthetic?(user)
      @user = user
      @as_of = as_of || user.finance_today
    end

    def plan = @plan ||= PersonaSimulator.new(as_of: @as_of).call

    def manifests = Finance::AuditEvent.where(user_id: @user.id, subject_type: SUBJECT_TYPE, subject_id: MARKER)

    def seeded? = manifests.exists?

    # Read-only: what a run would do. Writes nothing.
    def preview
      history = plan.rows
      {"target" => target_facts, "already_seeded" => seeded?, "as_of" => @as_of.iso8601, "start_on" => plan.start_on.iso8601,
       "existing_rows" => existing_counts, "planned" => {
         "accounts" => plan.accounts.size, "currencies" => plan.accounts.map { |account| account[:currency] }.uniq,
         "entries" => history.count { |row| row[:kind] == "entry" }, "transfers" => history.count { |row| row[:kind] == "transfer" },
         "entries_on_as_of" => history.count { |row| row[:kind] == "entry" && row[:date] == @as_of },
         "invoices" => plan.invoices.count { |invoice| invoice[:issued_on] <= @as_of }, "receipts" => plan.receipts.size,
         "recurring_bills" => PROFILE[:bills].size, "repayment_schedules" => PROFILE[:repayments].size, "budgets" => PROFILE[:budgets].size,
         "fixed_assets" => PROFILE[:fixed_assets].size, "anomalies" => plan.anomalies.size,
         "balances_at_as_of" => plan.truth.fetch("accounts_at_as_of").transform_keys { |key| plan.accounts.find { |account| account[:key] == key }[:name] }
       }}
    end

    # Writes the sample data once. Returns a report; status "already_seeded" means nothing was written.
    def call
      return {"status" => "already_seeded", "manifest_ids" => manifests.pluck(:id)} if seeded?
      profile = Finance::Profile.find_by(user_id: @user.id)
      raise Refused, "the target's base currency is #{profile&.currency.inspect}, the sample data is #{BASE_CURRENCY}" unless profile.nil? || profile.currency == BASE_CURRENCY
      started = Time.current
      report = nil
      in_snapshot_transaction do
        lock!
        raise Refused, "already seeded (concurrent run)" if seeded?
        tables = user_tables
        before = digests(tables)
        profile_before = Finance::Profile.where(user_id: @user.id).pick(:current_balance, :balance_source, :balance_as_of)
        counts = Writer.new(user: @user, plan: plan).write_all
        after = digests(tables)
        created, changed, deleted = diff(before, after)
        raise Refused, "pre-existing rows would change: #{changed.transform_values(&:size)}" if changed.any?
        raise Refused, "pre-existing rows would be deleted: #{deleted.transform_values(&:size)}" if deleted.any?
        consistency = Consistency.new(user: @user, plan: plan).call
        raise Refused, "consistency failed: #{consistency["checks"].reject { |check| check["passed"] }}" unless consistency["passed"]
        manifest = {"marker" => MARKER, "version" => 1, "seed" => SEED, "months" => MONTHS, "as_of" => @as_of.iso8601,
                    "start_on" => plan.start_on.iso8601, "target" => target_facts, "started_at" => started.utc.iso8601,
                    "counts" => counts, "created" => created.transform_values(&:sort),
                    "profile_derived_before" => profile_before&.map { |value| value&.to_s }} # [current_balance, balance_source, balance_as_of]
        event = Finance::AuditEvent.record!(user: @user, actor: "system", action: "import", subject: [SUBJECT_TYPE, MARKER], changes: manifest,
          summary: "Sample data #{MARKER}: #{created.values.sum(&:size)} records (remove with demo_studio:personal_seed:remove)")
        report = {"status" => "seeded", "manifest_id" => event.id, "as_of" => @as_of.iso8601, "counts" => counts,
                  "created_per_table" => created.transform_values(&:size).sort.to_h, "consistency" => consistency}
      end
      Finance::DataDeletion.clear_cached_forecasts(@user.id)
      report
    end

    # Deletes exactly what the manifests list (rows still owned by the target) and the manifests. Refuses,
    # changing nothing, when a row outside the manifests references a manifest row. dry_run rolls back.
    def remove!(dry_run: false)
      events = manifests.order(:id).to_a
      return {"status" => "nothing_to_remove"} if events.empty?
      report = nil
      in_snapshot_transaction do
        lock!
        listed = Hash.new { |hash, key| hash[key] = [] }
        events.each { |event| event.changes_data.fetch("created").each { |table, ids| listed[table].concat(ids) } }
        tables = user_tables
        unknown = listed.keys - tables
        raise Refused, "manifest names tables that are not user tables: #{unknown}" if unknown.any?
        present = listed.to_h { |table, ids| [table, existing_ids(table, ids)] }
        present[Finance::AuditEvent.table_name] = (present[Finance::AuditEvent.table_name] || []) | events.map { |event| event.id.to_s }
        blockers = reference_blockers(present)
        raise Refused, "rows outside the sample data reference it: #{blockers}" if blockers.any?
        deleted = delete_in_order(present)
        report = {"status" => dry_run ? "dry_run" : "removed", "manifest_ids" => events.map(&:id), "deleted_per_table" => deleted.sort.to_h,
                  "listed_but_already_gone" => listed.to_h { |table, ids| [table, ids.size - present[table].size] }.select { |_, n| n.positive? }}
        raise ActiveRecord::Rollback if dry_run
      end
      unless dry_run
        Finance::BalanceSync.call(user: @user)
        report["profile_derived_after"] = Finance::Profile.where(user_id: @user.id).pick(:current_balance, :balance_source, :balance_as_of)&.map { |value| value&.to_s }
        report["profile_derived_before_seed"] = events.first.changes_data["profile_derived_before"]
        Finance::DataDeletion.clear_cached_forecasts(@user.id)
      end
      report
    end

    # Rows per user table for the target (names and numbers only).
    def existing_counts
      user_tables.to_h { |table| [table, connection.select_value("SELECT count(*) FROM #{connection.quote_table_name(table)} WHERE user_id = #{uid}").to_i] }
        .select { |_, count| count.positive? }
    end

    private

    def connection = ActiveRecord::Base.connection

    def uid = Integer(@user.id)

    def target_facts = {"id" => @user.id, "email" => @user.email, "finance_owner_uid" => @user.finance_owner_uid}

    # One snapshot for the whole run (REPEATABLE READ) when this is the outermost transaction; inside an
    # enclosing transaction (tests) the caller's isolation applies.
    def in_snapshot_transaction(&block)
      if connection.transaction_open?
        ActiveRecord::Base.transaction(requires_new: true, &block)
      else
        ActiveRecord::Base.transaction(isolation: :repeatable_read, &block)
      end
    end

    def lock! = connection.execute("SELECT pg_advisory_xact_lock(#{(Zlib.crc32(MARKER) << 20) + uid})")

    # Public tables with a user_id and an id column (every finance table the write paths use).
    def user_tables
      @user_tables ||= connection.select_values(<<~SQL)
        SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'user_id'
          AND EXISTS (SELECT 1 FROM information_schema.columns i WHERE i.table_schema = 'public' AND i.table_name = c.table_name AND i.column_name = 'id')
        ORDER BY 1
      SQL
    end

    def digests(tables)
      derived = ->(table) { DERIVED_COLUMNS.fetch(table, []).map { |column| " - #{connection.quote(column)}" }.join }
      rows = tables.to_h do |table|
        quoted = connection.quote_table_name(table)
        [table, connection.select_rows("SELECT id::text, md5((to_jsonb(r)#{derived.call(table)})::text) FROM #{quoted} r WHERE user_id = #{uid}").to_h]
      end
      # The target's own account row (no user_id column): it must not change either.
      rows.merge("users" => connection.select_rows("SELECT id::text, md5((to_jsonb(r)#{derived.call("users")})::text) FROM users r WHERE id = #{uid}").to_h)
    end

    def diff(before, after)
      created, changed, deleted = {}, {}, {}
      after.each do |table, rows|
        old = before.fetch(table)
        added = rows.keys - old.keys
        created[table] = added if added.any?
        modified = old.keys.select { |id| rows.key?(id) && rows[id] != old[id] }
        changed[table] = modified if modified.any?
        gone = old.keys - rows.keys
        deleted[table] = gone if gone.any?
      end
      [created, changed, deleted]
    end

    def id_list(table, ids)
      integer = connection.columns(table).find { |column| column.name == "id" }&.type == :integer
      ids.map { |id| integer ? Integer(id, 10).to_s : connection.quote(id) }.join(",")
    end

    def existing_ids(table, ids)
      return [] if ids.empty?
      ids.each_slice(1000).flat_map do |slice|
        connection.select_values("SELECT id::text FROM #{connection.quote_table_name(table)} WHERE user_id = #{uid} AND id IN (#{id_list(table, slice)})")
      end
    end

    # Foreign keys into the tables being deleted from, as [child table, child column, parent table]: the
    # child column that references the parent's id (single-column keys and composite (id, user_id) keys).
    def foreign_keys(tables)
      names = tables.map { |table| connection.quote(table) }.join(",")
      connection.select_rows(<<~SQL).uniq
        SELECT cl.relname, ca.attname, pl.relname
        FROM pg_constraint c
        JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
        JOIN pg_class pl ON pl.oid = c.confrelid
        CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(child_attnum, parent_attnum)
        JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = k.child_attnum
        JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = k.parent_attnum
        WHERE c.contype = 'f' AND pa.attname = 'id' AND pl.relname IN (#{names})
      SQL
    end

    # Rows not being deleted that point at rows being deleted (a cascade or SET NULL would change them).
    def reference_blockers(present)
      targets = present.select { |_, ids| ids.any? }
      return {} if targets.empty?
      foreign_keys(targets.keys).each_with_object({}) do |(child, column, parent), blockers|
        ids = targets.fetch(parent)
        has_id = connection.column_exists?(child, :id)
        own = has_id ? Array(present[child]) : []
        count = ids.each_slice(1000).sum do |slice|
          sql = "SELECT count(*) FROM #{connection.quote_table_name(child)} WHERE #{connection.quote_column_name(column)} IN (#{id_list(parent, slice)})"
          sql << " AND id NOT IN (#{id_list(child, own)})" if own.any?
          connection.select_value(sql).to_i
        end
        blockers["#{child}.#{column}"] = count if count.positive?
      end
    end

    # Children before parents (foreign keys between the tables being deleted from); self-references are
    # resolved within one DELETE statement.
    def delete_in_order(present)
      remaining = present.select { |_, ids| ids.any? }.keys
      edges = foreign_keys(remaining).filter_map { |child, _, parent| [child, parent] if child != parent && remaining.include?(child) }
      deleted = {}
      until remaining.empty?
        ready = remaining.reject { |table| edges.any? { |child, parent| parent == table && remaining.include?(child) } }
        raise Refused, "foreign-key cycle between #{remaining}" if ready.empty?
        ready.each do |table|
          deleted[table] = present.fetch(table).each_slice(1000).sum do |slice|
            connection.exec_delete("DELETE FROM #{connection.quote_table_name(table)} WHERE user_id = #{uid} AND id IN (#{id_list(table, slice)})")
          end
        end
        remaining -= ready
      end
      deleted
    end
  end
end
