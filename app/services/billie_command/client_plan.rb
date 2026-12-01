module BillieCommand
  # Route "system1_client": the browser's local deterministic parser (@nlae/core, packages/billie-commands)
  # already understood the command without any AI call. Its nlae/1 plan is only a candidate: it is
  # mapped here to a billie-command/1.0 plan and then goes through exactly the same validation,
  # entity resolution, risk policy, confirmation, idempotency and execution as a System 2 plan.
  # Only plans whose status is "ready" and whose action has a mapping are accepted; anything else
  # returns nil and the server interprets the text itself.
  module ClientPlan
    PAGES = {"dashboard" => "overview", "accounts" => "accounts", "import" => "import", "transactions" => "transactions", "categories" => "categories",
             "forecast" => "forecast", "insights" => "insights", "reports" => "reports", "settings" => "settings"}.freeze
    RULE_VERSION = "nlae/1"

    module_function

    # Returns [plan, rule_id] or nil.
    def map(raw, today:)
      return nil unless raw.is_a?(Hash) && raw["protocol"] == "nlae/1" && raw["status"] == "ready"
      action = raw.dig("intent", "actionId")
      args = if raw["arguments"].is_a?(Hash)
        raw["arguments"].transform_values { |arg| arg.is_a?(Hash) ? arg["value"] : nil }
      else
        {}
      end
      intent, parameters = translate(action.to_s, args, today)
      return nil unless intent
      plan = Protocol.sanitize_plan({"kind" => "plan", "steps" => [{"intent" => intent, "parameters" => parameters.compact}]})
      [plan, "nlae:#{action}"]
    rescue Protocol::Invalid
      nil
    end

    def translate(action, args, today)
      period = period(args["period"], today)
      case action
      when "app.navigate" then PAGES[args["page"]] ? ["navigation.open", {"page" => PAGES[args["page"]]}] : nil
      when "finance.spending" then ["spending.query", {"category" => str(args["category"]), "query" => str(args["query"]), "period" => period}]
      when "finance.income" then ["income.query", {"query" => str(args["query"]), "period" => period}]
      when "finance.balance" then ["balance.query", {}]
      when "categories.list" then ["category.query", {}]
      when "transactions.find"
        min = (args["amount"].is_a?(Hash) && %w[gt gte eq].include?(args["amount"]["comparator"])) ? (BigDecimal(args["amount"]["amountMinor"].to_s) / 100).to_s("F") : nil
        ["transaction.query", {"query" => str(args["query"]), "category" => str(args["category"]), "period" => period, "min_amount" => min}]
      when "transactions.categorize" then ["transaction.recategorize", {"query" => str(args["query"]), "category" => str(args["category"]), "period" => period}]
      when "transactions.exclude" then ["transaction.exclude", {"query" => str(args["query"]), "period" => period}]
      when "transactions.include" then ["transaction.include", {"query" => str(args["query"]), "period" => period}]
      when "categories.create" then ["category.create", {"name" => str(args["name"])}]
      when "categories.rename" then ["category.rename", {"from" => str(args["from"]), "to" => str(args["to"])}]
      when "accounts.find", "accounts.liabilities"
        type = str(args["type"])
        ["account.query", {"account_type" => (Registry::ACCOUNT_TYPES.include?(type) ? type : nil)}]
      end
    rescue ArgumentError
      nil
    end

    def str(value) = value.is_a?(String) ? value : nil

    def period(value, today)
      return nil unless value.is_a?(Hash)
      from = value["start"].is_a?(String) ? value["start"] : (today - 3650).iso8601
      to = value["end"].is_a?(String) ? value["end"] : today.iso8601
      "#{from}..#{to}"
    end
  end
end
