module Finance
  # Product facts for the floating assistant. Building this context needs no ledger access.
  module AskBillieGuide
    # These standalone questions describe the product itself. A mixed question about personal
    # records still follows the financial route and requires evidence from a successful read.
    CAPABILITY_QUESTIONS = [
      /what can (?:ask )?(?:billie(?:weather)?|you) (?:do(?: for me)?|help(?: me)? with)/,
      /how (?:does billieweather work|can (?:billie(?:weather)?|you) help me)/,
      /(?:billie(?:weather)?|你)\s*(?:可以|能|能够|能夠)(?:帮我|幫我)?(?:做什么|做什麼|做甚麼)/,
      /(?:qué puede hacer billie(?:weather)?(?: por mí)?|en qué (?:me )?puede ayudar(?:me)? billie(?:weather)?)/,
      /billie(?:weather)?\s*(?:で何ができますか|は何ができますか)/,
      /billie(?:weather)?\s*(?:로 무엇을 할 수 있나요|는 무엇을 할 수 있나요)/
    ].freeze

    def self.product_question?(question)
      return false unless question.is_a?(String) && question.length.between?(1, 250)
      text = normalize_question(question)
      return true if CAPABILITY_QUESTIONS.any? { |pattern| text.match?(/\A(?:#{pattern})\z/) }
      %w[en es ja ko zh-CN zh-TW].any? do |locale|
        %w[getting_started import_statement].any? do |key|
          text == normalize_question(I18n.t("billie.ask_billie_global.suggestions.#{key}", locale: locale))
        end
      end
    end

    def self.normalize_question(question)
      question.unicode_normalize(:nfkc).downcase.strip.delete_prefix("¿").sub(/[?!.。]+\z/, "").squish
    end

    def self.instructions(page:)
      modules = ModuleCatalog.enabled_modules.map { |item| I18n.t("billie.modules.names.#{item.id}") }
      <<~GUIDE
        You are Ask Billie, BillieWeather's product guide and read-only accounting assistant.
        Answer general-purpose questions too. For product help, use the following website workflows
        and the person's current page (#{page}). Give steps the person can take themselves.
        Available website modules: #{modules.join(", ")}.
        - To get started, open Financial Overview, add an account under Accounts & Assets, and import
          a statement or add a transaction. Settings > Feature Library opens modules hidden from the sidebar.
        - To import a statement, open Transactions > Add & Sync > Statements. Choose a bank CSV or a
          text-based PDF in the original-files form, then submit it. Review the result for each file.
          Open Review for a draft that needs attention. Imported entries appear in All Transactions.
        - To categorize an entry, open All Transactions, find the entry, choose Edit, select its category,
          and save. Categories manages the category tree. A tax-review flag marks an entry for review.
        - Cash Flow Forecast uses a starting balance and transaction history. Check the date range,
          history coverage, and missing balances before interpreting a projected shortfall.
        - AI Insight includes Tax Preparation. Ask for the jurisdiction and filing period when relevant.
          A ledger category or review flag alone cannot establish deductibility.
        State missing evidence plainly. Never invent balances, tax rules, invoice statuses, or calibrated
        payment probabilities. Do not claim to have performed changes or to have seen data outside this request.
      GUIDE
    end
  end
end
