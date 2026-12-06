module BillieCommand
  module SystemOne
    # System 1 on the server: the Intelligent Router's local layers (Phase 6.7). In order:
    #   1. deterministic features (Extractor) + guards: a negated or hypothetical *action* never becomes a plan,
    #      and is answered locally ("no_action") without calling any AI provider;
    #   2. trusted deterministic rules (RuleEngine over RuleRegistry.active), with personal aliases;
    #   3. validated semantic matching for read-only intents (SemanticMatcher);
    #   otherwise it abstains and the router may use System 2.
    # Its plans are the same billie-command/1.0 shape as System 2's and go through the same pipeline. A rule
    # match whose required fields are missing still becomes a plan: the pipeline asks for the field instead of
    # calling System 2.
    class Parser
      Result = Data.define(:status, :plan, :layer, :rule_key, :rule_version, :confidence, :features, :reason) do
        def plan? = status == :plan
        def no_action? = status == :no_action
      end

      GENERIC_ACCOUNT_WORDS = %w[checking savings credit card debit account bank cash wallet visa mastercard amex loan the and my main joint personal business 信用卡 储蓄卡 账户 银行].freeze
      MULTI_STEP = /然后|然後|并且|並且|接着|接著|之后再|and then|, then|; then|\bthen\b/i
      ACTION_VERBS = %i[expense income transfer recategorize delete update].freeze

      def self.semantic_matcher
        @semantic_matcher ||= begin
          exemplars = Hash.new { |h, k| h[k] = [] }
          Learning::RuleRegistry.seed_definitions.each do |definition|
            exemplars[definition["intent"]].concat(definition["examples"]) if Registry.fetch(definition["intent"])&.read? && definition["intent"] != "navigation.open"
          end
          Registry::COMMANDS.select { |c| c.read? && c.id != "navigation.open" }.each { |c| exemplars[c.id].concat(c.examples) }
          SemanticMatcher.new(exemplars.transform_values(&:uniq))
        end
      end

      def initialize(user:, context:, personalization: Personalization.new(user), rules: nil, semantic_fallback: true)
        @user = user
        @context = context
        @personalization = personalization
        @rules = rules
        @semantic_fallback = semantic_fallback
      end

      def parse(text)
        scoped_extractor = extractor
        features = scoped_extractor.call(text)
        action_like = features.amounts.any? || ACTION_VERBS.any? { |verb| features.verb?(verb) }
        if action_like && (features.negation || features.hypothetical)
          return result(:no_action, features, reason: features.negation ? "negated" : "hypothetical",
            plan: {"kind" => "unsupported", "steps" => [], "reason" => (features.negation ? "negated" : "hypothetical")})
        end
        return result(:abstain, features, reason: "multi_step") if text.match?(MULTI_STEP)
        return result(:abstain, features, reason: "correction") if features.correction
        loaded = @rules || Learning::RuleRegistry.active
        engine = RuleEngine.new(loaded.map { |r| {definition: r.definition, version: r.version} }, today: @context.today, locale: @context.locale)
        if (match = engine.match(features))
          parameters = personalize(match.intent, match.parameters, features)
          # An explicitly named but unresolved account must not fall through to an
          # ordinary default/only-account shortcut in the transaction handler.
          missing = []
          if match.intent == "transaction.batch_create"
            missing = bind_batch_accounts(parameters, features, scoped_extractor)
            return result(:abstain, features, reason: "unbound_batch_account") unless missing && missing.size <= 10
          elsif match.intent == "transfer.create"
            %w[from_account to_account].each do |field|
              next unless parameters[field]
              ref = scoped_extractor.transfer_reference(parameters[field])
              if ref
                parameters[field] = ref
              else
                parameters.delete(field)
                missing << field
              end
            end
          elsif %w[transaction.create balance.query].include?(match.intent) && !parameters.key?("account") && unresolved_account?(features)
            missing << "account"
          end
          step = {"intent" => match.intent, "parameters" => parameters, "missing_fields" => missing, "ambiguities" => []}
          return result(:plan, features, plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]}), layer: "rule",
            rule_key: match.rule_key, rule_version: match.version, confidence: 1.0)
        end
        if @semantic_fallback && !action_like && (hit = self.class.semantic_matcher.match(text))
          parameters = {"period" => RuleEngine::Slots.new(features, today: @context.today).value("period")}.compact
          parameters = {} unless %w[spending.query income.query transaction.query].include?(hit.intent)
          missing = []
          if hit.intent == "balance.query"
            parameters["account"] = features.accounts.first.to_s if features.accounts.one?
            missing << "account" if parameters["account"].nil? && unresolved_account?(features)
          end
          step = {"intent" => hit.intent, "parameters" => parameters, "missing_fields" => missing, "ambiguities" => []}
          return result(:plan, features, plan: Protocol.sanitize_plan({"kind" => "plan", "steps" => [step]}), layer: "semantic",
            rule_key: "semantic:#{hit.intent}", rule_version: SemanticMatcher::THRESHOLD.to_s, confidence: hit.score)
        end
        result(:abstain, features, reason: "no_rule")
      end

      private

      def unresolved_account?(features)
        features.unavailable_alias || features.accounts.many? || Execution::EntityResolver::ACCOUNT_ENDING.match?(features.lowered)
      end

      def bind_batch_accounts(parameters, features, scoped_extractor)
        return [] if features.accounts.empty? && !unresolved_account?(features)
        items = parameters["items"]
        return unless items.is_a?(Array)
        index = 0
        missing = []
        features.segments.each do |segment|
          part = scoped_extractor.call(segment)
          if part.amounts.empty?
            return nil if part.accounts.any? || unresolved_account?(part)
            next
          end
          return nil unless part.amounts.one? && items[index]
          if part.accounts.one?
            items[index]["account"] = part.accounts.first.to_s
          elsif unresolved_account?(part)
            missing << "items.#{index}.account"
          end
          index += 1
        end
        missing if index == items.size
      end

      def extractor
        accounts = @context.account_refs.values.map do |account|
          raw = [account.display_name, account.custom_name, account.name, account.bank_name].compact.uniq
          tokens = raw.flat_map { |n| n.unicode_normalize(:nfkc).downcase.split(/[^\p{L}\p{N}]+/) }.uniq
            .select { |t| t.length >= 3 && !GENERIC_ACCOUNT_WORDS.include?(t) && !t.match?(/\A\d+\z/) }
          {id: account.id, raw_names: raw, names: raw.map { |n| n.unicode_normalize(:nfkc).downcase.gsub(/[^\p{L}\p{N}]+/, "") }, tokens: tokens, last4: account.last4.to_s}
        end
        Extractor.new(accounts: accounts, aliases: @personalization.account_aliases, categories: @context.categories)
      end

      # Confirmed personal preferences fill what the person did not say (and are recorded as used).
      def personalize(intent, parameters, features)
        out = parameters.dup
        field = if out.key?("category_hint") || intent == "transaction.create"
          "category_hint"
        elsif intent.end_with?(".query") && Registry.fetch(intent)&.param("category")
          "category"
        end
        return out unless field
        aliases = @personalization.category_aliases
        words = aliases.keys.select { |key| Lexicon.word_in?(features.lowered, key) }
        # A longer phrase includes its own shorter alias. Independent conflicting
        # phrases do not supply a single category for this operation.
        phrases = words.reject { |word| words.any? { |other| other != word && Lexicon.word_in?(other, word) } }
        return out unless phrases.any? && phrases.map { |word| aliases[word] }.uniq.one?
        word = phrases.max_by { |phrase| [phrase.length, phrase] }
        out[field] = aliases.fetch(word)
        @personalization.touch_used!("category_alias", word)
        out
      end

      def result(status, features, plan: nil, layer: nil, rule_key: nil, rule_version: nil, confidence: nil, reason: nil)
        Result.new(status: status, plan: plan, layer: layer, rule_key: rule_key, rule_version: rule_version&.to_s, confidence: confidence, features: features, reason: reason)
      end
    end
  end
end
