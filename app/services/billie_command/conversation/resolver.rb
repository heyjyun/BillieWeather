require "bigdecimal"

module BillieCommand
  module Conversation
    # Turns a follow-up into an executable plan using what the conversation already established, so the person never
    # repeats themselves (docs/architecture/nl-intelligence-engine.md §Conversation). System 1, deterministic: it reads
    # the structured discourse state (Store) and the same parsers as a fresh request (SystemOne::Extractor features,
    # Intelligence::AccountDescription labels and amounts, ActionLanguage edits). Every result is an ordinary
    # billie-command/1.0 plan that goes through validation, preview and confirmation; nothing runs from here.
    #
    #   1. a preview is awaiting confirmation: "可用额度改成10万" / "不要美元卡" / "再加一张工商银行储蓄卡" edit or extend it
    #   2. the previous turn asked "add these accounts, or look up existing ones?": "添加" / "show" answers it
    #   3. a previous answer has an amount: "下个月预算就按这个数的90%" / "set my budget to that" acts on it
    #   4. a previous answer was a read: "交通呢？" / "what about last month?" asks the same with one slot changed
    class Resolver
      Result = Data.define(:plan, :supersedes, :rule)
      L = Intelligence::ActionLanguage

      ADD = /再|还有|還有|另外|也有|也加|加一|多一|\b(?:add|also|another|plus)\b/i
      REMOVE = /不要|去掉|删掉|刪掉|删除|移除|拿掉|\b(?:remove|drop|without|exclude|delete)\b/i
      CHANGE = /改成|改为|改為|设为|設為|应该是|應該是|变成|變成|更正为|其实是|其實是|\b(?:change|set|update|make|should\s+be|is\s+actually|actually)\b/i
      CREATE = /\A\s*(?:是的?|好的?|对|對|嗯|yes|ok|sure)?[，,\s]*(?:添加|新增|创建|創建|新建|建立|加上|加进去|都加|保存|\badd\b|\bcreate\b|\bsave\b|new\s+accounts?)/i
      QUERY = /查看|看看|已有|现有|現有|列出|\b(?:show|existing|look\s+up|list)\b/i
      BUDGET = /预算|預算|budget/i
      REFERENCE = /这个|這個|这笔|這筆|这么多|這麼多|那个|那個|那么多|同样|一样|此数|这数|\b(?:that|this|it|same)\b/i
      RATIO_OF = /(?:的|\bof\b)\s*(\d{1,3})\s*(?:%|％)|(\d{1,3})\s*(?:%|％)\s*of/i
      LESS = /(?:少|减少|減少|降低|下调|less|lower|reduce|cut)\D{0,6}(\d{1,3})\s*(?:%|％)|(\d{1,3})\s*(?:%|％)\s*(?:less|lower)/i
      MORE = /(?:多|增加|提高|上调|more|higher|raise|increase)\D{0,6}(\d{1,3})\s*(?:%|％)|(\d{1,3})\s*(?:%|％)\s*(?:more|higher)/i
      ELLIPSIS = /呢\s*[？?]?\s*\z|\A\s*(?:what|how)\s+about\b|\A\s*and\b|那\s*\S{1,8}\s*[？?]\s*\z/i
      ELLIPSIS_INTENTS = %w[spending.query income.query transaction.query budget.query].freeze
      FIELD_WORDS = [[/可用额度|可用額度|可用|available/i, "available_credit"], [/总额度|總額度|信用额度|额度|額度|credit\s+limit|limit/i, "credit_limit"],
        [/欠款|欠|owed?|outstanding/i, "outstanding_balance"], [/余额|餘額|balance/i, "balance"]].freeze

      def initialize(user:, context:, store:, describer:)
        @user = user
        @context = context
        @store = store
        @describer = describer
      end

      def resolve(text)
        return nil unless @store.active? && @store.turns.any?
        pending_edit(text) || clarification_answer(text) || answer_reference(text) || ellipsis(text)
      end

      private

      # ------------------------------------------------------------------ 1. editing the pending preview

      def pending_edit(text)
        pending, execution = @store.pending
        return nil unless execution && pending["intent"] == "account.create_batch"
        steps = execution.plan["steps"].deep_dup
        index = steps.index { |step| step["intent"] == "account.create_batch" } or return nil
        operations = L.expand(steps[index].dig("parameters", "operations"))
        edited = if ADD.match?(text) && (added = @describer.call(text).first).any?
          append(operations, added)
        elsif REMOVE.match?(text)
          remove(operations, text)
        elsif CHANGE.match?(text) || text.match?(/(?:是|is)\s*[$¥￥]?\s*\d/)
          change(operations, text)
        end
        return nil if edited.nil? || edited == operations
        steps[index] = steps[index].merge("parameters" => steps[index]["parameters"].merge("operations" => L.flatten(edited)))
        Result.new(plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => steps}), supersedes: execution, rule: "conversation:pending_edit")
      rescue L::Invalid
        nil
      end

      # New operations get refs after the existing ones; their own references move with them.
      def append(operations, added)
        offset = operations.map { |op| op["ref"].delete("op").to_i }.max.to_i
        remap = added.to_h { |op| [op["ref"], "op#{op["ref"].delete("op").to_i + offset}"] }
        operations + added.map do |op|
          op.merge("ref" => remap[op["ref"]], "depends_on" => op["depends_on"].map { |r| remap[r] },
            "relationships" => op["relationships"].map { |rel| rel.merge("target" => remap[rel["target"]]) })
        end
      end

      def remove(operations, text)
        currency = Intelligence::AccountDescription::CURRENCY_WORDS.find { |re, _| re.match?(text) }&.last
        targets = operations.select do |op|
          next false unless op["selected"]
          if currency && op["entity"] == "payment_instrument" then op.dig("fields", "currency", "value") == currency
          elsif text.match?(/储蓄|儲蓄|savings/i) then op["entity"] == "account" && op.dig("fields", "account_type", "value") == "savings"
          elsif text.match?(/信用卡|credit/i) && !currency then op["entity"] == "credit_facility"
          else false
          end
        end
        return nil unless targets.size == 1
        L.set_selected(operations, targets.first["ref"], false)
      end

      def change(operations, text)
        field = FIELD_WORDS.find { |re, _| re.match?(text) }&.last
        currency = Intelligence::AccountDescription::CURRENCY_WORDS.find { |re, _| re.match?(text) }&.last if text.match?(/币种|幣別|货币|貨幣|currency/i)
        if currency
          target = only(operations.select { |op| op["entity"] != "payment_instrument" && op["selected"] }, text)
          return target && L.edit_field(operations, target["ref"], "currency", currency)
        end
        amount = amount_in(text)
        return nil unless field && amount
        candidates = operations.select { |op| op["selected"] && op["fields"].key?(field) && op["fields"][field]["editable"] != false }
        target = only(candidates, text)
        target && L.edit_field(operations, target["ref"], field, amount)
      end

      # The one operation a sentence can mean: the only candidate, or the one its account words name.
      def only(candidates, text)
        return candidates.first if candidates.one?
        named = candidates.select do |op|
          (text.match?(/储蓄|儲蓄|savings/i) && op.dig("fields", "account_type", "value") == "savings") ||
            (text.match?(/信用卡|credit/i) && op["entity"] == "credit_facility")
        end
        named.one? ? named.first : nil
      end

      def amount_in(text)
        normalized = Intelligence::AccountDescription.normalize(text)
        match = normalized.match(/(\d+(?:\.\d{1,2})?)\s*(万|萬|k|K)?/) or return nil
        minor = L.to_minor(match[1]) or return nil
        minor *= 10_000 if %w[万 萬].include?(match[2])
        minor *= 1000 if %w[k K].include?(match[2])
        L.from_minor(minor)
      end

      # ------------------------------------------------------------------ 2. answering the open clarification

      def clarification_answer(text)
        previous = @store.previous
        return nil unless previous&.kind == "CLARIFICATION" && previous.facts.dig("clarification", "question") == "intent_create_or_query"
        operations = previous.facts.dig("clarification", "operations")
        if CREATE.match?(text) && operations.present?
          step = {"intent" => "account.create_batch", "parameters" => {"operations" => operations, "batch_key" => SecureRandom.uuid}, "missing_fields" => [], "ambiguities" => []}
          return Result.new(plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]}), supersedes: nil, rule: "conversation:clarification_create")
        end
        if QUERY.match?(text)
          type = L.expand(operations).find { |op| op["entity"] != "payment_instrument" }&.dig("fields", "account_type", "value") if operations.present?
          step = {"intent" => "account.query", "parameters" => {"account_type" => type}.compact, "missing_fields" => [], "ambiguities" => []}
          return Result.new(plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]}), supersedes: nil, rule: "conversation:clarification_query")
        end
        nil
      rescue L::Invalid
        nil
      end

      # ------------------------------------------------------------------ 3. acting on a previous answer

      def answer_reference(text)
        return nil unless BUDGET.match?(text) && (REFERENCE.match?(text) || RATIO_OF.match?(text) || LESS.match?(text) || MORE.match?(text))
        answer = @store.last_answer or return nil
        return nil unless answer["metric"] == "spending" && (base = BigDecimal(answer["amount"].to_s, exception: false))
        factor = if (m = text.match(RATIO_OF)) then BigDecimal((m[1] || m[2]).to_s) / 100
        elsif (m = text.match(LESS)) then (100 - (m[1] || m[2]).to_i).to_d / 100
        elsif (m = text.match(MORE)) then (100 + (m[1] || m[2]).to_i).to_d / 100
        else BigDecimal(1)
        end
        return nil unless factor.positive?
        amount = (base * factor).round(2, BigDecimal::ROUND_HALF_UP)
        return nil unless amount.positive?
        hint = SystemOne::Extractor.new(categories: @context.categories).call(text).category_hint
        category = hint || answer["category"]
        step = {"intent" => "budget.create", "parameters" => {"amount" => amount.to_s("F"), "category" => category}.compact, "missing_fields" => [], "ambiguities" => []}
        Result.new(plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]}), supersedes: nil, rule: "conversation:answer_reference")
      end

      # ------------------------------------------------------------------ 4. ellipsis on a previous read

      def ellipsis(text)
        return nil unless ELLIPSIS.match?(text) || text.strip.length <= 6
        return nil if Intelligence::IntentRouter::ACTION.match?(text)
        steps = @store.last_read_steps or return nil
        step = steps.find { |s| ELLIPSIS_INTENTS.include?(s["intent"]) } or return nil
        features = SystemOne::Extractor.new(categories: @context.categories).call(text)
        category = features.category_hint || @context.categories.find { |name| text.downcase.include?(name.to_s.downcase) && name.to_s.length >= 2 }
        period = features.period
        return nil unless category || period
        parameters = step["parameters"].merge({"category" => category, "period" => period}.compact)
        Result.new(plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step.merge("parameters" => parameters)]}), supersedes: nil, rule: "conversation:ellipsis")
      end
    end
  end
end
