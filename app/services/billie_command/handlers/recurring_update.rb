module BillieCommand
  module Handlers
    # recurring.update: amount, category, frequency, interval, end date or name on an existing rule
    # ("rule" resolves it by name/merchant text, see SingleRecurringRule). Account and kind are not
    # changeable this way — changing either is close enough to a different rule that create+end is
    # the safer path; the Recurring & Bills page itself still offers the full edit form.
    class RecurringUpdate < Base
      include SingleRecurringRule

      def prepare(step, lock: false)
        rule, question = find_one(step)
        return Outcome.new(clarifications: [question]) if question
        rule.lock! if lock
        params = step.params
        template = rule.template.is_a?(Hash) ? rule.template : {}
        changes = {}

        changes[:amount] = money(params["new_amount"]) if params["new_amount"]
        if params["new_category"]
          category = resolver.category(params["new_category"])
          return Outcome.new(clarifications: [clarification("new_category", "category_unknown", options: resolver.category_options)]) unless category
          changes[:category] = category
        end
        if params["new_frequency"]
          return Outcome.new(clarifications: [clarification("new_frequency", "frequency_invalid")]) unless Finance::Domain::FREQUENCIES.include?(params["new_frequency"])
          changes[:frequency] = params["new_frequency"]
        end
        if params["new_interval"]
          interval = params["new_interval"].to_i
          return Outcome.new(clarifications: [clarification("new_interval", "interval_invalid")]) unless (1..365).cover?(interval)
          changes[:interval] = interval
        end
        changes[:end_on] = params["new_end_on"] if params.key?("new_end_on")
        changes[:name] = params["new_name"] if params["new_name"].present?
        return Outcome.new(clarifications: [clarification("new_amount", "nothing_to_change")]) if changes.empty?

        before = {
          amount: template["amount"].present? ? money(BigDecimal(template["amount"].to_s)) : nil,
          category: template["category"], frequency: rule.frequency, interval: rule.interval,
          end_on: rule.end_on&.to_s, name: rule.name
        }
        rows = changes.map { |field, value| {field: field.to_s, before: before[field], after: value} }

        Outcome.new(card: {type: "change", entity: "recurring_rule", label: rule.name, changes: rows},
          operations: [{op: "update", target: {kind: "recurring_rule", id: rule.id.to_s, label: rule.name}, before: before.slice(*changes.keys), after: changes}],
          versions: {"recurring_rule:#{rule.id}" => version_of(rule)},
          data: {rule_id: rule.id, changes: changes, before: before.slice(*changes.keys)})
      end

      def execute(prepared)
        rule = user.finance_recurring_rules.find(prepared.data[:rule_id])
        apply(rule, prepared.data[:changes])
        audit("update", rule, stringify(prepared.data[:before]), stringify(prepared.data[:changes]))
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_recurring_rules)),
          undo: {"rule_id" => rule.id, "before" => stringify(prepared.data[:before]), "version" => version_of(rule)})
      rescue ActiveRecord::RecordInvalid
        raise Refused, "recurring_rule_invalid"
      end

      def undo(payload)
        rule = user.finance_recurring_rules.find_by(id: payload["rule_id"])
        raise Conflict if rule.nil? || version_of(rule) != payload["version"]
        before = payload["before"]
        audit("update", rule, stringify(current_values(rule, before.keys)), before)
        apply(rule, before.symbolize_keys)
        {type: "undone", count: 1}
      end

      private

      def apply(rule, changes)
        attrs = {}
        template_changes = {}
        template_changes["amount"] = changes[:amount].to_s if changes.key?(:amount)
        template_changes["category"] = changes[:category] if changes.key?(:category)
        attrs[:frequency] = changes[:frequency] if changes.key?(:frequency)
        attrs[:interval] = changes[:interval] if changes.key?(:interval)
        attrs[:end_on] = changes[:end_on] if changes.key?(:end_on)
        attrs[:name] = changes[:name] if changes.key?(:name)
        attrs[:template] = rule.template.merge(template_changes) if template_changes.any?
        rule.update!(attrs)
      end

      def current_values(rule, keys)
        template = rule.template.is_a?(Hash) ? rule.template : {}
        {amount: template["amount"], category: template["category"], frequency: rule.frequency,
         interval: rule.interval, end_on: rule.end_on&.to_s, name: rule.name}.slice(*keys.map(&:to_sym))
      end

      def stringify(hash) = hash.transform_keys(&:to_s).transform_values { |v| v.is_a?(BigDecimal) ? v.to_s : v }

      def audit(action, rule, before, after)
        Finance::AuditEvent.record!(user: user, action: action, subject: rule, summary: rule.name, changes: {"before" => before, "after" => after})
      end
    end
  end
end
