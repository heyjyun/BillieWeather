module BillieCommand
  module SystemTwo
    # Layer B: the relevant registered commands for one input, so the prompt carries a few compact
    # definitions instead of the whole registry. Cheap keyword signals pick families; when no family
    # matches, or the input is long/multi-step, the bounded fallback sends every available command
    # (the registry is small: never more than ~22 compact entries). A selector miss can therefore only
    # cost tokens, never exclude a valid command.
    module ToolSelector
      FAMILIES = {
        "transaction" => /花|买|付|支出|收入|收到|工资|记一笔|记账|刀|美元|元|块|\$|€|¥|£|\d|spent|spend|paid|pay|bought|buy|expense|income|salary|received|earned|lunch|dinner|coffee|午饭|晚饭|早餐|打车|咖啡/i,
        "transfer" => /转账|转|transfer|move\s+\$?\d|from .+ to /i,
        "recategorize" => /归类|分类|改成|类别|category|categor|recategor|move .+ to|标记/i,
        "update_delete" => /删除|删掉|删|改|修改|delete|remove|change|edit|update|fix/i,
        "query" => /多少|几|吗|么|\?|？|how much|what|show|list|查|看|统计|总共|compare|比较|多少钱|余额|balance|net worth|净资产|资产|账户|account|card|卡|forecast|预测|短缺|future|未来|budget|预算|recurring|订阅|账单|bill/i,
        "navigation" => /打开|进入|去|跳转|open|go to|navigate|page|页面|设置|settings/i,
        "tax" => /税|稅|报税|報稅|扣除|抵扣|\btax(es)?\b|deduct|irs|1040|401\s?k|freelanc|self-employ/i,
        "fixed_assets" => /房产|房產|房子|车|車|资产|資產|折旧|折舊|账面|贷款|貸款|月供|利率|还款|還款|房贷|房貸|车贷|車貸|利息|估值|卖了|賣了|返済|상환|property|house|condo|apartment|car|vehicle|asset|depreciat|book value|loan|mortgage|repay|interest|escrow|apprais|worth|sold|amortiz/i
      }.freeze
      COMMANDS = {
        "transaction" => %w[transaction.create transaction.batch_create],
        "transfer" => %w[transfer.create],
        "recategorize" => %w[transaction.recategorize transaction.exclude transaction.include category.create category.rename category.query],
        "update_delete" => %w[transaction.update transaction.delete budget.update account.update_balance account.rename account.archive],
        "query" => %w[spending.query income.query transaction.query balance.query net_worth.query account.query fixed_asset.query budget.query forecast.run recurring.query category.query],
        "navigation" => %w[navigation.open],
        "tax" => %w[tax.ask tax.profile.update tax.transactions.review tax.scenario.create navigation.open],
        "fixed_assets" => %w[fixed_asset.query fixed_asset.create fixed_asset.update fixed_asset.valuation.record fixed_asset.valuation.estimate fixed_asset.loan.link fixed_asset.dispose fixed_asset.depreciation.query financing.simulate financing.repayment.record financing.repayment.review]
      }.freeze
      MULTI_STEP = /然后|并且|再|之后|and then|then |, and |；|;/i

      module_function

      # Returns [commands, fallback_used].
      def select(input, available)
        ids = available.map(&:id)
        return [available, true] if input.length > 120 || MULTI_STEP.match?(input)
        families = FAMILIES.select { |_family, pattern| pattern.match?(input) }.keys
        return [available, true] if families.empty?
        chosen = families.flat_map { |family| COMMANDS.fetch(family) }
        chosen |= %w[account.create account.query] if /账户|帐户|account|卡|card/i.match?(input)
        chosen |= %w[budget.create budget.query] if /预算|budget/i.match?(input)
        chosen |= %w[fixed_asset.query navigation.open] if /房产|房子|车|资产|property|house|vehicle|asset/i.match?(input)
        selected = available.select { |command| chosen.include?(command.id) }
        (selected.size < 2) ? [available, true] : [selected, ids.size == selected.size]
      end
    end
  end
end
