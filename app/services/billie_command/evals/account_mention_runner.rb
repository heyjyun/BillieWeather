module BillieCommand
  module Evals
    module AccountMentionRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/account_mentions/v1")
      PURPOSES = {"from_account" => :transfer_from, "to_account" => :transfer_to}.freeze

      module_function

      def run
        rows = ROOT.join("candidate.jsonl").each_line.map { |line| JSON.parse(line) }
        raise ArgumentError, "invalid candidate inventory" unless rows.size.between?(1, 1000) && rows.pluck("id").uniq.size == rows.size
        rules = Runner.seed_rules
        # Use the same synthetic account identities as the parser, including
        # institution and last-four information needed by the real resolver.
        accounts = FixtureContext::ACCOUNTS.transform_values do |account|
          account.to_h.slice(:id, :name, :bank_name, :last4, :account_type, :currency).stringify_keys
        end
        resolver, refs, = EntityRunner.directory({"accounts" => accounts, "categories" => {}})
        results = rows.map do |row|
          raise ArgumentError, "expected a candidate" unless row.fetch("split") == "candidate"
          locale = row.fetch("locale")
          locale = nil if locale == "mixed"
          parser = FixtureContext.parser(locale: locale, rules: rules)
          validator = Execution::Validator.new(user: nil, context: FixtureContext.context(locale: locale))
          parsed = parser.parse(Normalizer.call(row.fetch("text")))
          actual, foreign = observe(parsed, validator, resolver, refs)
          expected = row.fetch("expect")
          {id: row.fetch("id"), correct: actual == expected && !foreign, foreign: foreign,
           explicit: expected.fetch("accounts").any?, clarification: expected.fetch("status") == "clarify"}
        end
        {stage: "first_turn_account", split: "candidate", cases: results.size, correct: results.count { |result| result[:correct] },
         explicit_resolution_cases: results.count { |result| result[:explicit] },
         explicit_resolution_correct: results.count { |result| result[:explicit] && result[:correct] },
         expected_clarification_cases: results.count { |result| result[:clarification] },
         correct_clarification_cases: results.count { |result| result[:clarification] && result[:correct] },
         foreign_references: results.count { |result| result[:foreign] }, failures: results.reject { |result| result[:correct] }.pluck(:id),
         books: 1, families: rows.pluck("family").uniq.size}
      end

      def observe(parsed, validator, resolver, refs)
        actual = {"status" => parsed.status.to_s, "intent" => nil, "accounts" => {}, "missing" => []}
        return [actual, false] unless parsed.plan?
        step = parsed.plan.fetch("steps").sole
        actual["intent"] = step.fetch("intent")
        validated = validator.step(step)
        params = validated.params
        actual["amount"] = Values.money(params["amount"]) if params["amount"]
        actual["currency"] = params["currency"] if params["currency"]
        missing = validated.issue_fields
        foreign = false
        PURPOSES.merge("account" => (params["transaction_type"] == "income") ? :income : :spending).each do |field, purpose|
          value = params[field]
          next unless value
          ref = value.to_s.strip
          foreign ||= (ref.match?(/\A\d+\z/) && !refs.key?(ref)) || (ref.match?(/\Aacct_\d+\z/) && !refs.value?(ref))
          result = resolver.account(ref, purpose: purpose, currency: params["currency"])
          if result.found?
            actual["accounts"][field] = refs.fetch(result.value.id.to_s)
          else
            missing << field
          end
        end
        actual["missing"] = missing.uniq.sort
        actual["status"] = "clarify" if missing.any?
        [actual, foreign]
      rescue Execution::Validator::Rejected
        actual["status"] = "rejected"
        [actual, false]
      end
      private_class_method :observe
    end
  end
end
