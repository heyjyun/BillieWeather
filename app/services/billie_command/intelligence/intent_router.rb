module BillieCommand
  module Intelligence
    # The unified Intent Router (BAIE System 1, deterministic layer): the Ruby port of
    # packages/billie-commands/src/intelligence/intentRouter.ts, pinned by the same fixtures. Every request
    # is classified before any parser or model runs:
    #   ANSWER         read-only: run directly, no confirmation
    #   ACTION         a change: editable preview → confirmation → validated execution
    #   HYBRID         a question and a change in separate sentences: answer now, preview the change
    #   CLARIFICATION  materially ambiguous: ask one focused question
    # Explicit wording beats context; the entry point's purpose decides only when the text gives no signal.
    class IntentRouter
      Clause = Data.define(:text, :kind)
      Route = Data.define(:kind, :operation, :confidence, :reasons, :clauses) do
        def action? = %w[ACTION HYBRID].include?(kind)
        def questions = clauses.select { |c| c.kind == "question" }.map(&:text)
        def changes = clauses.reject { |c| c.kind == "question" }.map(&:text)
      end

      UNCERTAINTY = /(?:不知道|不清楚|不确定|不確定|说不清|說不清|搞不清)[^，,。.;；!?？！]{0,12}|(?:don'?t|do\s+not|not\s+sure|no\s+idea)\s+(?:know\s+)?[^,.;!?]{0,30}/i
      QUESTION = /[?？]|吗|嗎|多少|几[个張张笔次天月年]?|幾|什么|什麼|哪些|哪个|哪個|哪里|如何|怎么样|怎麼樣|是否|有没有|有沒有|是不是|会不会|會不會|\b(?:how\s+(?:much|many)|what|which|when|where|why|show(?:\s+me)?|list|do\s+i|did\s+i|am\s+i|are\s+there|is\s+there|is\s+my|are\s+my|can\s+i\s+afford)\b|查询|查詢|查看|查一下|看看|显示|顯示|列出|统计|統計|对比|對比|比较|比較/i
      ACTION = /添加|新增|新建|创建|創建|建立|开设|開設|加一个|加一個|加个|帮我[加建记設设改删]|幫我[加建記設改刪]|记一笔|記一筆|记账|記帳|设为|設為|设置|設置|调整|調整|减少|減少|降低|增加|提高|删除|刪除|删掉|刪掉|改成|改为|改為|归类|歸類|重命名|归档|歸檔|\b(?:add|create|open\s+a|set\s+up|record|log|reduce|increase|lower|raise|cut|set|change|update|delete|remove|rename|archive|move|categori[sz]e)\b/i
      POSSESSION = /(?:我|我们|我們)?(?:还|還)?有\s*(?:[一两二三四五六七八九几兩幾\d]\s*[个張张個只份])?[^，,。.;；]{0,10}(?:卡|账户|帳戶|帐户|存折|贷款|貸款|房贷|房貸)|\b(?:i|we)\s+(?:also\s+)?(?:have|hold|own|got)\s+(?:a|an|one|two|three|\d+|my)?\b[^,.;]{0,40}\b(?:account|card|loan|mortgage)s?\b|\bmy\b[^,.;]{0,30}\b(?:account|card)\b[^,.;]{0,20}\b(?:balance|limit)\b|(?:余额|餘額|额度|額度|balance|credit\s+limit)\s*(?:是|为|為|有|:|：|is|of)\s*[$¥￥]?\s*\d/i
      ACCOUNT_WORD = /信用卡|储蓄卡|儲蓄卡|借记卡|借記卡|账户|帳戶|存折|贷款|貸款|credit\s*card|savings|checking|account|loan/i
      SPLIT = /(?<=[。？?！!；;\n])|(?<=[.])\s+/
      ENTRIES = %w[accounts command_bar ask_billie].freeze

      def self.clauses(input)
        AccountDescription.normalize(input).split(SPLIT).map(&:strip).reject(&:empty?).map { |text| Clause.new(text: text, kind: classify(text)) }
      end

      def self.classify(clause)
        text = clause.gsub(UNCERTAINTY, " ")
        return "action" if ACTION.match?(text) && !text.match?(/\A\s*(?:how|what|which|多少|什么)/i)
        return "question" if QUESTION.match?(text)
        return "description" if POSSESSION.match?(text)
        "other"
      end

      def initialize(entry:, book_currency:, locale:, today:, type_names: {})
        @entry = ENTRIES.include?(entry.to_s) ? entry.to_s : "command_bar"
        @describer = AccountDescription.new(book_currency: book_currency, locale: locale, today: today, type_names: type_names)
      end

      attr_reader :describer

      def call(input)
        clauses = self.class.clauses(input)
        kinds = clauses.map(&:kind).to_set
        operations, described = @describer.call(input)
        describes = described && (kinds.include?("description") || (@entry == "accounts" && !kinds.include?("question")))
        reasons = []
        reasons << "account_description" if describes
        reasons << "imperative" if kinds.include?("action")
        reasons << "explicit_question" if kinds.include?("question")
        wants_answer = kinds.include?("question")
        wants_change = kinds.include?("action") || describes

        if wants_answer && wants_change
          separate = clauses.any? { |c| c.kind == "question" } && clauses.any? { |c| %w[action description].include?(c.kind) }
          return route("HYBRID", describes ? "account.create_batch" : nil, 0.85, reasons + ["separate_clauses"], clauses) if separate
          return route("ANSWER", nil, 0.8, reasons, clauses)
        end
        return route("ANSWER", nil, 0.9, reasons, clauses) if wants_answer
        if describes
          stated_amount = operations.any? { |op| op["fields"].values.any? { |f| f["state"] == "stated" && f["value"].to_s.match?(/\A\d/) } }
          confident = @entry == "accounts" || stated_amount || operations.size > 1
          return route("CLARIFICATION", "account.create_batch", 0.5, reasons + ["bare_description"], clauses) unless confident
          return route("ACTION", "account.create_batch", (@entry == "accounts") ? 0.95 : 0.85, reasons + ["entry:#{@entry}"], clauses)
        end
        return route("ACTION", nil, 0.7, reasons, clauses) if kinds.include?("action")
        return route("CLARIFICATION", nil, 0.4, %w[no_signal account_word], clauses) if @entry == "accounts" && ACCOUNT_WORD.match?(input.to_s)
        route("ANSWER", nil, 0.3, ["no_signal"], clauses)
      end

      private

      def route(kind, operation, confidence, reasons, clauses) = Route.new(kind: kind, operation: operation, confidence: confidence, reasons: reasons, clauses: clauses)
    end
  end
end
