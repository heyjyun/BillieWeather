module BillieCommand
  # The allowlisted Command Registry (protocol billie-command/1.0). The only operations System 1, System 2
  # and any client can name. Everything the trusted side needs to decide about a command (parameters,
  # risk, confirmation, undo, handler) comes from here, never from a plan.
  #
  # Parameter types (all values travel as JSON strings, numbers as decimal strings):
  #   decimal   positive money amount, at most 2 decimals ("6.50")
  #   currency  ISO 4217 code
  #   date      ISO date, or today / yesterday / day_before_yesterday (resolved in the person's time zone)
  #   period    a preset (PERIODS) or "YYYY-MM-DD..YYYY-MM-DD"; resolved on the server, never by the model
  #   enum      one of `values`
  #   text      free text (<= max)
  #   account   an account reference: an opaque ref from the prompt context ("acct_3") or a name/alias
  #   category  a category name (the person's own tree) or a hint the resolver maps
  #   page      a navigation destination (PAGES)
  #   integer   whole number within min..max
  #   items     batch rows: an array of transaction.create parameter objects
  #   budget_lines plan lines of budget.plan_create: [{label, amount|percent, kind, category, source, provider, retrieved_at, note}];
  #             bounded strings only, every value re-validated by Finance::BudgetDrafts
  #   record_id an id chosen by the person in a clarification; handlers look it up within their own records only
  #
  # Risk: read (runs directly), low, medium, high. Confirmation is derived from risk by RiskPolicy and can
  # only be raised by an entry (never lowered).
  module Registry
    SCHEMA_VERSION = "1.0"
    PROTOCOL = "billie-command/1.0"

    PERIODS = %w[today yesterday this_week last_week this_month last_month last_3_months last_6_months last_30_days last_90_days this_year last_year year_to_date all_time].freeze
    PAGES = {
      "overview" => "finance_dashboard", "transactions" => "finance_transactions", "accounts" => "finance_accounts",
      "fixed_assets" => "finance_fixed_assets", "categories" => "finance_categories", "budgets" => "finance_budgets",
      "recurring" => "finance_recurring_rules", "reports" => "finance_ledger_report", "forecast" => "finance_forecast",
      "import" => "finance_statements", "receipts" => "finance_receipts", "data_management" => "finance_data_management",
      "insights" => "finance_insights", "settings" => "finance_settings", "tax" => "finance_tax_overview"
    }.freeze
    # Modules (packages/shared-types/schema/module-catalog.json) a page belongs to, for availability checks.
    PAGE_MODULES = {"overview" => "overview", "transactions" => "transactions", "accounts" => "accounts", "fixed_assets" => "fixed_assets",
                    "categories" => "categories", "budgets" => "budgets", "recurring" => "recurring", "reports" => "reports", "forecast" => "forecast",
                    "import" => "financial_data_hub", "receipts" => "financial_data_hub", "data_management" => "data_management", "insights" => "ai_assistant", "tax" => "tax_overview"}.freeze
    REPORTS_TABS = %w[library builder my].freeze
    TRANSACTION_TYPES = %w[expense income].freeze
    GROUP_BY = %w[none month category].freeze
    ACCOUNT_TYPES = %w[checking savings credit_card cash loan investment payment_app other].freeze

    Param = Data.define(:name, :type, :required, :values, :max, :min, :description) do
      def initialize(name:, type:, required: false, values: nil, max: nil, min: nil, description: nil) = super
    end

    Command = Data.define(:id, :type, :description, :params, :risk, :confirmation, :undo, :handler, :module_id, :clients, :examples, :i18n_key) do
      def initialize(id:, type:, description:, params:, risk:, handler:, confirmation: nil, undo: "none", module_id: nil, clients: %w[web], examples: [], i18n_key: nil)
        super(id:, type:, description:, params: params.freeze, risk:, confirmation:, undo:, handler:, module_id:, clients: clients.freeze, examples: examples.freeze,
              i18n_key: i18n_key || "billie_command.commands.#{id.tr(".", "_")}")
      end

      def param(name) = params.find { |param| param.name == name.to_s }
      def required = params.select(&:required).map(&:name)
      def read? = risk == "read"
      def mutation? = !read?
    end

    P = Param
    ITEM_PARAMS = [
      P.new(name: "transaction_type", type: "enum", values: TRANSACTION_TYPES, description: "expense (default) or income"),
      P.new(name: "amount", type: "decimal", required: true, description: "positive amount, as written by the person"),
      P.new(name: "currency", type: "currency", description: "ISO code only when the person named or implied one (刀/美元 = USD, 元/块/人民币 = CNY)"),
      P.new(name: "merchant", type: "text", max: 80),
      P.new(name: "description", type: "text", max: 160),
      P.new(name: "category_hint", type: "category", max: 60),
      P.new(name: "date", type: "date"),
      P.new(name: "account", type: "account", max: 80, description: "account the person named; omit when not named"),
      P.new(name: "note", type: "text", max: 200)
    ].freeze

    COMMANDS = [
      # Transactions
      Command.new(id: "transaction.create", type: "action", risk: "low", undo: "reversible", handler: "TransactionCreate", module_id: "transactions",
        description: "Record one expense or income the person made.", params: ITEM_PARAMS,
        examples: ["今天星巴克花了6.5美元，用Chase信用卡", "午饭25刀", "Add a $25 lunch expense", "今天收到工资5000美元"]),
      Command.new(id: "transaction.batch_create", type: "action", risk: "medium", undo: "reversible", handler: "TransactionBatchCreate", module_id: "transactions",
        description: "Record several expenses/incomes typed in one command (one item per transaction, never merged).",
        params: [P.new(name: "items", type: "items", required: true, max: 20), P.new(name: "account", type: "account", max: 80), P.new(name: "date", type: "date")],
        examples: ["早餐8刀，午饭15刀，打车22刀"]),
      Command.new(id: "transaction.query", type: "query", risk: "read", handler: "TransactionQuery", module_id: "transactions",
        description: "List or count transactions matching a merchant/description text, category, period or amount.",
        params: [P.new(name: "query", type: "text", max: 80), P.new(name: "category", type: "category", max: 60), P.new(name: "period", type: "period"),
          P.new(name: "min_amount", type: "decimal")],
        examples: ["show starbucks last month", "查找超过100元的交易"]),
      Command.new(id: "transaction.recategorize", type: "action", risk: "medium", undo: "reversible", handler: "Recategorize", module_id: "transactions",
        description: "Move the transactions matching a merchant/description (and optional period) to a category.",
        params: [P.new(name: "query", type: "text", required: true, max: 80), P.new(name: "category", type: "category", required: true, max: 60), P.new(name: "period", type: "period")],
        examples: ["把昨天的Uber归类为交通", "Move yesterday's Uber transaction to Transportation"]),
      Command.new(id: "transaction.update", type: "action", risk: "medium", undo: "reversible", handler: "TransactionUpdate", module_id: "transactions",
        description: "Change the amount, date, category or note of ONE existing transaction identified by merchant/description and date.",
        params: [P.new(name: "query", type: "text", required: true, max: 80), P.new(name: "date", type: "date"), P.new(name: "period", type: "period"),
          P.new(name: "transaction_id", type: "record_id", description: "only from the person's answer to a question; never guess"),
          P.new(name: "new_amount", type: "decimal"), P.new(name: "new_date", type: "date"), P.new(name: "new_category", type: "category", max: 60), P.new(name: "new_note", type: "text", max: 200)],
        examples: ["把昨天星巴克那笔改成7美元"]),
      Command.new(id: "transaction.delete", type: "action", risk: "high", undo: "reversible", handler: "TransactionDelete", module_id: "transactions",
        description: "Delete ONE existing transaction (moves it to the trash).",
        params: [P.new(name: "query", type: "text", required: true, max: 80), P.new(name: "date", type: "date"), P.new(name: "period", type: "period"), P.new(name: "amount", type: "decimal"),
          P.new(name: "transaction_id", type: "record_id", description: "only from the person's answer to a question; never guess")],
        examples: ["删除昨天的Uber那笔"]),
      # Transfers (internal records only: no money moves)
      Command.new(id: "transfer.create", type: "action", risk: "medium", undo: "reversible", handler: "TransferCreate", module_id: "transactions",
        description: "Record an internal transfer between two of the person's accounts (a bookkeeping record; no money is moved).",
        params: [P.new(name: "amount", type: "decimal", required: true), P.new(name: "currency", type: "currency"), P.new(name: "from_account", type: "account", required: true, max: 80),
          P.new(name: "to_account", type: "account", required: true, max: 80), P.new(name: "date", type: "date"), P.new(name: "note", type: "text", max: 200)],
        examples: ["从BOFA转500美元到Chase"]),
      # Accounts and assets
      Command.new(id: "account.query", type: "query", risk: "read", handler: "AccountQuery", module_id: "accounts",
        description: "List the person's accounts and balances, optionally only one type (e.g. credit_card).",
        params: [P.new(name: "account_type", type: "enum", values: ACCOUNT_TYPES)], examples: ["Show my credit card balances"]),
      Command.new(id: "balance.query", type: "query", risk: "read", handler: "BalanceQuery", module_id: "accounts",
        description: "Available funds (cash balance) right now, or the balance of one named account.",
        params: [P.new(name: "account", type: "account", max: 80)], examples: ["我现在有多少钱"]),
      Command.new(id: "net_worth.query", type: "query", risk: "read", handler: "NetWorthQuery", module_id: "accounts",
        description: "Net worth: assets minus liabilities of accounts counted in net worth, plus fixed assets.", params: [], examples: ["我现在有多少净资产？"]),
      Command.new(id: "fixed_asset.query", type: "query", risk: "read", handler: "FixedAssetQuery", module_id: "fixed_assets",
        description: "Summary of the person's fixed assets (property, vehicles…): count, value, linked loans.", params: [], examples: ["我的房产值多少"]),
      # Analysis
      Command.new(id: "spending.query", type: "query", risk: "read", handler: "SpendingQuery", module_id: "overview",
        description: "Total spending (optionally one category or merchant text) in a period, optionally broken down by month or category.",
        params: [P.new(name: "category", type: "category", max: 60), P.new(name: "query", type: "text", max: 80), P.new(name: "period", type: "period"),
          P.new(name: "group_by", type: "enum", values: GROUP_BY)],
        examples: ["上个月餐饮花了多少钱？", "Compare my spending over the last three months."]),
      Command.new(id: "income.query", type: "query", risk: "read", handler: "IncomeQuery", module_id: "overview",
        description: "Total income in a period, optionally by month.",
        params: [P.new(name: "query", type: "text", max: 80), P.new(name: "period", type: "period"), P.new(name: "group_by", type: "enum", values: GROUP_BY)],
        examples: ["今年总收入"]),
      Command.new(id: "budget.query", type: "query", risk: "read", handler: "BudgetQuery", module_id: "budgets",
        description: "Budgets and how much of each is used in its current period.", params: [P.new(name: "category", type: "category", max: 60)]),
      Command.new(id: "budget.create", type: "action", risk: "medium", undo: "reversible", handler: "BudgetSet", module_id: "budgets",
        description: "Create a monthly or yearly spending budget, overall (no category) or for one category.",
        params: [P.new(name: "amount", type: "decimal", required: true), P.new(name: "category", type: "category", max: 60),
          P.new(name: "project", type: "record_id"), P.new(name: "budget_period", type: "enum", values: %w[month year])],
        examples: ["下个月餐饮预算设为500美元"]),
      Command.new(id: "budget.delete", type: "action", risk: "high", undo: "reversible", handler: "BudgetDelete", module_id: "budgets",
        description: "Delete one budget (overall or one category; optionally its month/year period). Spending history is not affected.",
        params: [P.new(name: "category", type: "category", max: 60), P.new(name: "budget_period", type: "enum", values: %w[month year])],
        examples: ["删除餐饮预算", "Remove my dining budget"]),
      Command.new(id: "budget.update", type: "action", risk: "medium", undo: "reversible", handler: "BudgetSet", module_id: "budgets",
        description: "Change the amount of an existing budget (overall or one category): a new amount, or a percentage change.",
        params: [P.new(name: "amount", type: "decimal"), P.new(name: "category", type: "category", max: 60),
          P.new(name: "budget_period", type: "enum", values: %w[month year]),
          P.new(name: "project", type: "record_id"), P.new(name: "change_percent", type: "integer", min: 1, max: 500, description: "relative change, with change_direction; computed on the server"),
          P.new(name: "change_direction", type: "enum", values: %w[decrease increase]),
          P.new(name: "base", type: "enum", values: %w[budget last_month_spending], description: "what the percentage applies to; last_month_spending only from a preceding spending answer")]),
      Command.new(id: "budget.allocate", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Set the planned amount of one named envelope in a budget. Ask the user to choose a budget when unspecified.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "label", type: "text", required: true, max: 100), P.new(name: "amount", type: "decimal", required: true),
          P.new(name: "category", type: "category", max: 60, description: "the category this line tracks, when it is a category line"),
          P.new(name: "kind", type: "enum", values: Finance::BudgetMethods::ZERO_BASED_KINDS, description: "zero-based line kind"),
          P.new(name: "method", type: "enum", values: %w[category envelope zero_based], description: "only from the person's answer when a spending-limit budget gets its first line")]),
      Command.new(id: "budget.transfer", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Move a planned amount between two existing envelopes of one budget. No bank transaction is created.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "from_label", type: "text", required: true, max: 100),
          P.new(name: "to_label", type: "text", required: true, max: 100), P.new(name: "amount", type: "decimal", required: true)]),
      Command.new(id: "budget.set_goal", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Set the target amount and optional target date of a budget goal.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "target_amount", type: "decimal", required: true), P.new(name: "target_date", type: "date")]),
      Command.new(id: "budget.plan_create", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlanCreate", module_id: "budgets",
        description: "Save a whole budget plan from the conversation as a DRAFT (method, period, amount, lines, goal). Nothing is monitored until the person activates it.",
        params: [P.new(name: "name", type: "text", max: 100), P.new(name: "purpose", type: "text", max: 60),
          P.new(name: "method", type: "enum", values: Finance::Domain::BUDGET_METHODS), P.new(name: "budget_period", type: "enum", values: Finance::Domain::BUDGET_PERIODS),
          P.new(name: "currency", type: "text", max: 3), P.new(name: "amount", type: "decimal"), P.new(name: "alert_percent", type: "integer", min: 1, max: 100),
          P.new(name: "category", type: "category", max: 60), P.new(name: "project", type: "record_id"),
          P.new(name: "lines", type: "budget_lines", max: 50, description: "the plan's lines; an unknown amount stays empty, never guessed"),
          P.new(name: "goal_target_amount", type: "decimal"), P.new(name: "goal_target_date", type: "date"),
          P.new(name: "goal_frequency", type: "enum", values: Finance::BudgetMethods::GOAL_FREQUENCIES),
          P.new(name: "income_stability", type: "enum", values: Finance::BudgetDrafts::STABILITY), P.new(name: "expected_income", type: "decimal"),
          P.new(name: "confirmed_funds", type: "decimal"), P.new(name: "assumptions", type: "text", max: 300, description: "stated assumptions, separated by semicolons")],
        examples: ["帮我做一个3000美元的日本旅行预算，先存成草稿", "Plan a $500 monthly grocery budget with envelopes"]),
      Command.new(id: "budget.plan_create_and_activate", type: "action", risk: "high", undo: "reversible", handler: "BudgetPlanCreate", module_id: "budgets",
        description: "Create a whole budget plan from the conversation and activate it now. Only when the person asks to activate; otherwise use budget.plan_create.",
        params: [P.new(name: "name", type: "text", max: 100), P.new(name: "purpose", type: "text", max: 60),
          P.new(name: "method", type: "enum", values: Finance::Domain::BUDGET_METHODS), P.new(name: "budget_period", type: "enum", values: Finance::Domain::BUDGET_PERIODS),
          P.new(name: "currency", type: "text", max: 3), P.new(name: "amount", type: "decimal"), P.new(name: "alert_percent", type: "integer", min: 1, max: 100),
          P.new(name: "category", type: "category", max: 60), P.new(name: "project", type: "record_id"),
          P.new(name: "lines", type: "budget_lines", max: 50, description: "the plan's lines; an unknown amount stays empty, never guessed"),
          P.new(name: "goal_target_amount", type: "decimal"), P.new(name: "goal_target_date", type: "date"),
          P.new(name: "goal_frequency", type: "enum", values: Finance::BudgetMethods::GOAL_FREQUENCIES),
          P.new(name: "income_stability", type: "enum", values: Finance::BudgetDrafts::STABILITY), P.new(name: "expected_income", type: "decimal"),
          P.new(name: "confirmed_funds", type: "decimal"), P.new(name: "assumptions", type: "text", max: 300, description: "stated assumptions, separated by semicolons")]),
      Command.new(id: "budget.draft_activate", type: "action", risk: "high", undo: "none", handler: "BudgetDraft", module_id: "budgets",
        description: "Activate one saved budget draft (it starts being monitored). Ask which draft when several exist.",
        params: [P.new(name: "draft_id", type: "record_id"), P.new(name: "name", type: "text", max: 100)]),
      Command.new(id: "budget.draft_discard", type: "action", risk: "high", undo: "reversible", handler: "BudgetDraft", module_id: "budgets",
        description: "Discard one saved budget draft. Active budgets are not affected.",
        params: [P.new(name: "draft_id", type: "record_id"), P.new(name: "name", type: "text", max: 100)]),
      Command.new(id: "budget.dashboard", type: "query", risk: "read", handler: "BudgetDashboard", module_id: "budgets",
        description: "The method-specific dashboard of one budget: its lines, envelopes or shares with planned and actual amounts.",
        params: [P.new(name: "budget_id", type: "record_id")]),
      Command.new(id: "budget.remove_allocation", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Remove one named line or envelope from a budget plan.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "label", type: "text", required: true, max: 100)]),
      Command.new(id: "budget.change_method", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Change how a budget is planned (its budgeting method). Its period, scope and history are kept.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "method", type: "enum", values: Finance::Domain::BUDGET_METHODS, required: true)]),
      Command.new(id: "budget.apply_percentage_preset", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Apply the 50/30/20 split (needs, wants, savings) to a percentage budget.",
        params: [P.new(name: "budget_id", type: "record_id")]),
      Command.new(id: "budget.set_funding_basis", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Choose what a percentage budget's shares apply to: its own amount, the period's income, or expected revenue.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "basis", type: "enum", values: Finance::BudgetMethods::PERCENTAGE_BASES, required: true)]),
      Command.new(id: "budget.record_contribution", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Record money put toward a budget goal. No bank transaction is created.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "amount", type: "decimal", required: true), P.new(name: "date", type: "date")]),
      Command.new(id: "budget.set_components", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Set which methods a hybrid budget combines (e.g. envelope + goal).",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "components", type: "text", required: true, max: 120)]),
      Command.new(id: "budget.set_limit", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Set the spending cap of a hybrid budget that includes a simple limit: per day, per week or per period.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "amount", type: "decimal", required: true), P.new(name: "window", type: "enum", values: Finance::BudgetMethods::LIMIT_WINDOWS, required: true)]),
      Command.new(id: "budget.set_envelope_rollover", type: "action", risk: "medium", undo: "reversible", handler: "BudgetPlan", module_id: "budgets",
        description: "Set the amount carried into one envelope from the previous period: unused money, or overspending carried forward.",
        params: [P.new(name: "budget_id", type: "record_id"), P.new(name: "label", type: "text", required: true, max: 100), P.new(name: "amount", type: "decimal", required: true),
          P.new(name: "direction", type: "enum", values: %w[unused overspent])]),
      Command.new(id: "forecast.run", type: "query", risk: "read", handler: "ForecastRun", module_id: "forecast",
        description: "Cash-flow forecast for the next N days (7–365): projected balance and whether it goes below zero.",
        params: [P.new(name: "days", type: "integer", min: 7, max: 365)], examples: ["未来90天会不会出现现金短缺？"]),
      # Application
      Command.new(id: "navigation.open", type: "navigation", risk: "read", handler: "NavigationOpen",
        description: "Open a page of the app. On the Reports page, tab optionally opens a specific Reports tab, and request opens the Report Builder running that Build-with-AI request immediately (tab defaults to builder when request is given).",
        params: [P.new(name: "page", type: "page", required: true, values: PAGES.keys),
          P.new(name: "tab", type: "enum", values: REPORTS_TABS, description: "Reports page tab; ignored for other pages"),
          P.new(name: "request", type: "text", max: 200, description: "a report request to build immediately; only used when page is reports")],
        examples: ["打开固定资产管理"]),
      Command.new(id: "category.query", type: "query", risk: "read", handler: "CategoryQuery", module_id: "categories",
        description: "List the person's categories.", params: []),
      Command.new(id: "category.create", type: "action", risk: "low", undo: "reversible", handler: "CategoryCreate", module_id: "categories",
        description: "Create a new spending category.", params: [P.new(name: "name", type: "text", required: true, max: 40)], examples: ["新建类别 宠物"]),
      Command.new(id: "category.rename", type: "action", risk: "medium", undo: "reversible", handler: "CategoryRename", module_id: "categories",
        description: "Rename a category everywhere it is used.",
        params: [P.new(name: "from", type: "category", required: true, max: 60), P.new(name: "to", type: "text", required: true, max: 40)]),
      Command.new(id: "category.move", type: "action", risk: "medium", undo: "reversible", handler: "CategoryMove", module_id: "categories",
        description: "Move a category (and its subcategories) under another category, or to the top level when new_parent is omitted.",
        params: [P.new(name: "category", type: "category", required: true, max: 60), P.new(name: "new_parent", type: "category", max: 60,
          description: "the category it moves under; omit to move it to the top level")],
        examples: ["把Coffee & Tea移到Food & Dining下面", "Move Coffee & Tea under Food & Dining"]),
      Command.new(id: "transaction.exclude", type: "action", risk: "medium", undo: "reversible", handler: "TransactionExclude", module_id: "transactions",
        description: "Stop counting matching transactions in totals (they are kept).",
        params: [P.new(name: "query", type: "text", required: true, max: 80), P.new(name: "period", type: "period")]),
      Command.new(id: "transaction.include", type: "action", risk: "medium", undo: "reversible", handler: "TransactionInclude", module_id: "transactions",
        description: "Count previously excluded matching transactions again.",
        params: [P.new(name: "query", type: "text", required: true, max: 80), P.new(name: "period", type: "period")]),
      # Tags (Finance::Tag, shared between transactions and accounts). A command never silently
      # creates a tag: create_tag must be "yes" only when the person explicitly asked for a new tag.
      # tag.apply is a one-off edit of the transactions matching right now, same as
      # transaction.recategorize — UNLESS `always` is "yes", which also creates a persistent
      # Finance::TagRule (never inferred from a bare preference statement; see tag_apply.rb's header
      # comment for exactly what "always" does and does not do).
      Command.new(id: "tag.create", type: "action", risk: "low", undo: "reversible", handler: "TagCreate", module_id: "transactions",
        description: "Create a new tag (shared between transactions and accounts).",
        params: [P.new(name: "name", type: "text", required: true, max: 60)], examples: ["新建标签 MBA", "Create a tag called MBA"]),
      Command.new(id: "tag.apply", type: "action", risk: "medium", undo: "reversible", handler: "TagApply", module_id: "transactions",
        description: "Add a tag to the transactions matching a merchant/description text (and optional period). Only a bounded, concrete request " \
          "(a tag, a match, and when relevant a period) qualifies; a bare preference statement about future transactions is not this command. " \
          "Set `always` to yes only when the person explicitly asked for this to also apply automatically to future matching transactions, not " \
          "just now — never infer it from phrasing alone.",
        params: [P.new(name: "tag", type: "text", required: true, max: 60), P.new(name: "query", type: "text", required: true, max: 80),
          P.new(name: "period", type: "period"),
          P.new(name: "create_tag", type: "enum", values: %w[yes no], description: "yes only when the person explicitly asked to create this tag"),
          P.new(name: "always", type: "enum", values: %w[yes no],
            description: "yes only when the person explicitly asked for this to become a standing rule for future matching transactions too")],
        examples: ["把Study标签加到这个月所有星巴克的交易上", "Add the Study tag to all my Starbucks transactions this month",
          "以后星巴克的交易都加上Study标签", "Always tag my Starbucks transactions as Study from now on"]),
      Command.new(id: "account.create", type: "action", risk: "low", undo: "reversible", handler: "AccountCreate", module_id: "accounts",
        description: "Add a manual account (bank, card, cash, loan...).",
        params: [P.new(name: "name", type: "text", required: true, max: 60), P.new(name: "account_type", type: "enum", values: ACCOUNT_TYPES),
          P.new(name: "institution", type: "text", max: 60), P.new(name: "currency", type: "currency"), P.new(name: "balance", type: "decimal")]),
      # NL2Action account creation (docs/architecture/nl-intelligence-engine.md): the billie-actions/1 operations of a
      # described set of accounts, flattened (Intelligence::ActionLanguage.flatten). A credit line shared by several
      # cards is ONE liability; the cards ride on it. Edited in the preview, then executed through Finance::AccountCapture.
      Command.new(id: "account.create_batch", type: "action", risk: "medium", undo: "reversible", handler: "AccountCreateBatch", module_id: "accounts",
        description: "Create the accounts the person described (deposit accounts, a credit line shared by several cards as ONE liability). Unknown values stay unknown.",
        params: [P.new(name: "operations", type: "operations", required: true, max: Intelligence::ActionLanguage::MAX_OPERATIONS),
          P.new(name: "batch_key", type: "text", max: 36, description: "set by the server; never by a model")],
        examples: ["招商银行有一个储蓄卡余额是338950.46，一个人民币信用卡和一个美元信用卡共享一个额度"]),
      Command.new(id: "account.update_balance", type: "action", risk: "medium", undo: "reversible", handler: "AccountUpdateBalance", module_id: "accounts",
        description: "Record the current balance the person sees for one account.",
        params: [P.new(name: "account", type: "account", required: true, max: 80), P.new(name: "balance", type: "decimal", required: true), P.new(name: "date", type: "date")]),
      Command.new(id: "account.rename", type: "action", risk: "medium", undo: "reversible", handler: "AccountRename", module_id: "accounts",
        description: "Rename one account.", params: [P.new(name: "account", type: "account", required: true, max: 80), P.new(name: "name", type: "text", required: true, max: 60)]),
      Command.new(id: "account.archive", type: "action", risk: "medium", undo: "reversible", handler: "AccountArchive", module_id: "accounts",
        description: "Archive one account (its history is kept).", params: [P.new(name: "account", type: "account", required: true, max: 80)]),
      Command.new(id: "recurring.query", type: "query", risk: "read", handler: "RecurringQuery", module_id: "recurring",
        description: "List recurring bills and incomes with their next dates.", params: []),
      # Tax Department (docs/architecture/tax-department.md, "Billie in Tax"): answers from the deterministic estimate;
      # changes to the Tax workspace (never to ledger records or categories), each undoable.
      Command.new(id: "tax.ask", type: "query", risk: "read", handler: "TaxAsk", module_id: "tax_overview",
        description: "Answer a question about the person's own taxes from BillieWeather's deterministic estimate: estimated tax, payments and amount to set aside, how it was calculated, estimated-payment deadlines, missing information, deductions to consider, readiness. Never tax advice.",
        params: [P.new(name: "question", type: "text", required: true, max: 500, description: "the person's question, as written"),
          P.new(name: "tax_year", type: "integer", min: 2000, max: 2100, description: "only when the person named a year")],
        examples: ["今年我要交多少税？", "How much should I set aside for taxes each month?", "What tax information am I missing?"]),
      Command.new(id: "tax.profile.update", type: "action", risk: "medium", undo: "reversible", handler: "TaxProfileUpdate", module_id: "tax_profile",
        description: "Update the person's Tax Profile from facts they state about their own tax situation (residence, marriage, dependents, employment, self-employment, business, rental, investments). Never guesses facts that are not stated.",
        params: [P.new(name: "statement", type: "text", required: true, max: 500, description: "the person's own words describing their situation"),
          P.new(name: "tax_year", type: "integer", min: 2000, max: 2100)],
        examples: ["我结婚了，有一个孩子", "I started freelancing this year", "I live in the US and rent out an apartment"]),
      Command.new(id: "tax.transactions.review", type: "action", risk: "medium", undo: "reversible", handler: "TaxTransactionsReview", module_id: "tax_preparation",
        description: "Confirm the suggested tax treatment of this year's transactions that still need a tax review (tax treatment only; categories and amounts are untouched).",
        params: [P.new(name: "tax_year", type: "integer", min: 2000, max: 2100)],
        examples: ["帮我审核交易的税务分类", "Review my transactions for tax"]),
      Command.new(id: "tax.scenario.create", type: "action", risk: "low", undo: "reversible", handler: "TaxScenarioCreate", module_id: "tax_planning",
        description: "Create a Tax Planning what-if scenario and show its estimated tax effect.",
        params: [P.new(name: "scenario_type", type: "enum", required: true, values: Tax::Planning::SCENARIO_TYPES.keys),
          P.new(name: "amount", type: "decimal", required: true), P.new(name: "name", type: "text", max: 80), P.new(name: "tax_year", type: "integer", min: 2000, max: 2100)],
        examples: ["如果我为生意买一台3000美元的电脑，税会怎样？", "What if I contribute $6,000 to my 401k?"]),
      Command.new(id: "recurring.create", type: "action", risk: "low", undo: "reversible", handler: "RecurringCreate", module_id: "recurring",
        description: "Create a new recurring bill, income or transfer (a schedule plus a template; nothing is posted yet).",
        params: [P.new(name: "kind", type: "enum", required: true, values: %w[expense income transfer]), P.new(name: "amount", type: "decimal", required: true),
          P.new(name: "merchant", type: "text", max: 80), P.new(name: "name", type: "text", max: 60), P.new(name: "category_hint", type: "category", max: 60),
          P.new(name: "account", type: "account", max: 80, description: "expense/income only"), P.new(name: "from_account", type: "account", max: 80, description: "transfer only"),
          P.new(name: "to_account", type: "account", max: 80, description: "transfer only"),
          P.new(name: "frequency", type: "enum", values: Finance::Domain::FREQUENCIES, description: "defaults to monthly"),
          P.new(name: "interval", type: "integer", min: 1, max: 365, description: "defaults to 1"), P.new(name: "start_on", type: "date"), P.new(name: "end_on", type: "date")],
        examples: ["每个月1号房租2000美元从Chase支付", "Add a recurring $15.99 Netflix subscription every month", "每两周发一次工资5000美元"]),
      Command.new(id: "recurring.update", type: "action", risk: "medium", undo: "reversible", handler: "RecurringUpdate", module_id: "recurring",
        description: "Change the amount, category, frequency, interval, end date or name of ONE existing recurring rule identified by name/merchant text.",
        params: [P.new(name: "rule", type: "text", max: 80, description: "name or merchant text identifying the rule; omit to list candidates"),
          P.new(name: "new_amount", type: "decimal"), P.new(name: "new_category", type: "category", max: 60),
          P.new(name: "new_frequency", type: "enum", values: Finance::Domain::FREQUENCIES), P.new(name: "new_interval", type: "integer", min: 1, max: 365),
          P.new(name: "new_end_on", type: "date"), P.new(name: "new_name", type: "text", max: 60)],
        examples: ["把房租改成2200美元", "Change my Netflix subscription to $17.99"]),
      Command.new(id: "recurring.pause", type: "action", risk: "low", undo: "reversible", handler: "RecurringPause", module_id: "recurring",
        description: "Pause a recurring rule (no entries are posted while paused) identified by name/merchant text.",
        params: [P.new(name: "rule", type: "text", max: 80, description: "name or merchant text identifying the rule; omit to list candidates")],
        examples: ["暂停我的健身房会员", "Pause my gym membership"]),
      Command.new(id: "recurring.resume", type: "action", risk: "low", undo: "reversible", handler: "RecurringPause", module_id: "recurring",
        description: "Resume a paused recurring rule identified by name/merchant text.",
        params: [P.new(name: "rule", type: "text", max: 80, description: "name or merchant text identifying the rule; omit to list candidates")],
        examples: ["恢复我的健身房会员", "Resume my gym membership"]),
      Command.new(id: "recurring.skip", type: "action", risk: "medium", undo: "reversible", handler: "RecurringSkip", module_id: "recurring",
        description: "Skip the next due occurrence of a recurring rule (advances to the following date; nothing is posted) identified by name/merchant text.",
        params: [P.new(name: "rule", type: "text", max: 80, description: "name or merchant text identifying the rule; omit to list candidates")],
        examples: ["跳过这次的房租", "Skip my next Netflix charge"]),
      Command.new(id: "recurring.confirm", type: "action", risk: "low", undo: "none", handler: "RecurringConfirm", module_id: "recurring",
        description: "Post the next due occurrence of a recurring rule right now (confirm receipt of income, or mark an expense/transfer as paid) identified by name/merchant text.",
        params: [P.new(name: "rule", type: "text", max: 80, description: "name or merchant text identifying the rule; omit to list candidates")],
        examples: ["确认收到工资了", "Mark my rent as paid"]),
      # Fixed Assets and the Financing Engine (owned by that module: app/services/billie_command/fixed_asset_commands.rb).
      *FixedAssetCommands.build(Command, Param)
    ].freeze

    BY_ID = COMMANDS.index_by(&:id).freeze
    IDS = BY_ID.keys.freeze

    module_function

    def fetch(id) = BY_ID[id.to_s]
    def known?(id) = BY_ID.key?(id.to_s)

    # Commands whose module is switched on for this person (hidden modules are still commandable: a
    # sidebar choice is a display preference; modules that are not available on the web are not).
    def available_for(_user)
      COMMANDS.select { |command| command.module_id.nil? || Finance::ModuleCatalog.enabled?(command.module_id) }
    end

    # Compact, model-facing definition (Layer B of the prompt).
    def compact(command)
      {
        id: command.id, type: command.type, description: command.description,
        params: command.params.map { |param| {name: param.name, type: param.type, required: param.required, values: param.values}.compact.reject { |k, v| k == :required && !v } }
      }
    end

    # The documented registry, for docs/tests and the admin page.
    def manifest
      {protocol: PROTOCOL, schema_version: SCHEMA_VERSION, commands: COMMANDS.map do |command|
        compact(command).merge(risk: command.risk, confirmation: Execution::RiskPolicy.confirmation_for(command), undo: command.undo, clients: command.clients, examples: command.examples)
      end}
    end
  end
end
