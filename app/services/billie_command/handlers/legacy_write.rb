module BillieCommand
  module Handlers
    # Commands that already have a trusted website implementation (Finance::SmartCommand::WriteHandlers,
    # shared with the typed command bar and Ask Billie proposals). They are reused, not reimplemented:
    # prepare/execute/undo delegate with the same arguments those handlers take.
    class LegacyWrite < Base
      def self.legacy_action = raise(NotImplementedError)

      def prepare(step, lock: false)
        @questions = []
        args = legacy_args(step)
        return Outcome.new(clarifications: @questions) if @questions.any?
        prepared = if self.class.legacy_action == "transactions.categorize"
          writes.prepare(self.class.legacy_action, args, lock: lock, protect_manual_category: agent?)
        else
          writes.prepare(self.class.legacy_action, args, lock: lock)
        end
        if prepared[:operations].empty?
          code = prepared.dig(:summary, :code) || "no_effect"
          raise Refused, code
        end
        Outcome.new(card: card(args, prepared), operations: prepared[:operations], versions: {"operations" => Digest::SHA256.hexdigest(prepared[:operations].to_json)},
          data: {args: args, prepared: prepared})
      end

      def execute(prepared)
        outcome = writes.execute(self.class.legacy_action, prepared.data[:prepared], prepared.data[:args])
        Outcome.new(card: prepared.card.merge(saved: true), undo: outcome[:undo] && {"legacy" => outcome[:undo]})
      end

      def undo(payload)
        writes.undo(self.class.legacy_action, payload["legacy"])
        {type: "undone", count: 1}
      rescue Finance::SmartCommand::Rejection
        raise Conflict
      end

      private

      def writes
        @writes ||= if self.class.legacy_action.start_with?("accounts.")
          Finance::SmartCommand::AccountHandlers.new(user: user, money: ->(amount) { money(amount) })
        else
          Finance::SmartCommand::WriteHandlers.new(user: user, category_label: ->(name) { category_label(name) })
        end
      end

      def money_value(amount, currency) = {"amountMinor" => (amount * 100).to_i, "currency" => currency, "comparator" => "eq"}

      def account_arg(step, field = "account")
        resolution = resolver.account(step.params[field])
        return resolution.value if resolution.found?
        (@questions ||= []) << clarification(field, {ambiguous: "account_ambiguous", incompatible: "account_incompatible"}.fetch(resolution.status, "account_missing"), options: resolution.options)
        nil
      end

      def generic_card(entity, prepared, extra = {})
        {type: "change", entity: entity, count: prepared[:operations].size,
         changes: prepared[:operations].first(20).map { |op| {field: op[:op].to_s, label: op.dig(:target, :label), before: op[:before].is_a?(Hash) ? op[:before].values.first.to_s : op[:before], after: op[:after].is_a?(Hash) ? op[:after].values.first.to_s : op[:after]} }}.merge(extra)
      end

      def legacy_period(period)
        return nil unless period
        {"start" => period[0]&.iso8601, "end" => period[1]&.iso8601}.compact
      end
    end
  end
end
