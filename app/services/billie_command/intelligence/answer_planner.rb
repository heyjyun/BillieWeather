module BillieCommand
  module Intelligence
    # NL2Answer for questions about the person's own accounts that System 1's rules do not cover ("我有哪些信用卡？",
    # "How much do I owe on my credit cards?"): a read-only query plan, answered by the registered read handlers
    # (Handlers::AccountQuery / NetWorthQuery / BalanceQuery). Deterministic; used only after the router said
    # ANSWER and System 1 abstained, so these questions never need System 2.
    module AnswerPlanner
      OWE = /欠|负债|負債|债务|債務|\b(?:owe|owed|debt|debts|liabilit(?:y|ies))\b/i
      NET_WORTH = /净资产|淨資產|身家|net\s*worth/i
      LIST = /哪些|哪几|哪幾|什么|什麼|列出|显示|顯示|查看|看看|有几|有幾|\b(?:which|what|list|show|how\s+many)\b/i
      ACCOUNT = /账户|帳戶|账号|卡|存款|accounts?|cards?/i
      TYPES = [[/信用卡|credit\s*cards?/i, "credit_card"], [/储蓄|儲蓄|savings/i, "savings"], [/支票|checking/i, "checking"],
        [/现金|現金|\bcash\b/i, "cash"], [/贷款|貸款|\bloans?\b|mortgage/i, "loan"], [/投资|投資|investment|brokerage/i, "investment"]].freeze

      module_function

      # A billie-command/1.0 read step, or nil.
      def step(question)
        text = question.to_s
        return read("net_worth.query", {}) if NET_WORTH.match?(text)
        type = TYPES.find { |re, _| re.match?(text) }&.last
        return read("account.query", {"account_type" => type}.compact) if OWE.match?(text) && (type.nil? || %w[credit_card loan].include?(type))
        return read("account.query", {"account_type" => type}.compact) if LIST.match?(text) && ACCOUNT.match?(text)
        nil
      end

      def read(intent, parameters) = {"intent" => intent, "parameters" => parameters, "missing_fields" => [], "ambiguities" => []}
    end
  end
end
