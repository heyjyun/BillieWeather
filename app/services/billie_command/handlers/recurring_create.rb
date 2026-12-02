module BillieCommand
  module Handlers
    # recurring.create: a new Finance::RecurringRule (周期记账) — any of the three kinds (expense,
    # income, transfer) equally. Runs the same Finance::Domain.entry_problems check the Recurring &
    # Bills page itself runs (Finance::RecurringRulesController#valid_template?) so a rule proposed
    # here can never be saved in a state that fails later when Finance::RecurringPoster posts it.
    # Cross-currency transfer rules are refused outright here, same as transfer.create — Ledger
    # never receives a destination_amount/fee for a recurring template today.
    class RecurringCreate < Base
      def prepare(step, lock: false)
        params = step.params
        kind = params["kind"].to_s
        return Outcome.new(clarifications: [clarification("kind", "kind_missing", options: kind_options)]) unless %w[expense income transfer].include?(kind)
        return Outcome.new(clarifications: [clarification("amount", "amount_missing")]) if params["amount"].blank?
        amount = money(params["amount"])

        account, to_account, account_clarifications = resolve_accounts(kind, params)
        return Outcome.new(clarifications: account_clarifications) if account_clarifications.any?
        if kind == "transfer" && account.currency != to_account.currency
          raise Refused, "transfer_cross_currency"
        end

        category = nil
        if params["category_hint"].present?
          category = resolver.category(params["category_hint"], allow_categorizer: true, amount: amount)
          return Outcome.new(clarifications: [clarification("category_hint", "category_unknown", options: resolver.category_options)]) unless category
        end

        frequency = params["frequency"].presence || "monthly"
        unless Finance::Domain::FREQUENCIES.include?(frequency)
          return Outcome.new(clarifications: [clarification("frequency", "frequency_invalid", options: Finance::Domain::FREQUENCIES.map { |f| {value: f, label: f} })])
        end
        interval = (params["interval"].presence || 1).to_i
        return Outcome.new(clarifications: [clarification("interval", "interval_invalid")]) unless (1..365).cover?(interval)
        start_on = params["start_on"] || today
        end_on = params["end_on"]

        category_kind = category.present? ? Finance::CategoryTree.new(user).kind_of(category) : nil
        codes = Finance::Domain.entry_problems(kind: kind, amount: amount.to_s, occurred_on: start_on, account_id: account.id,
          to_account_id: (kind == "transfer") ? to_account.id : nil, category_kind: category_kind)
        return Outcome.new(clarifications: [clarification("amount", codes.first)]) if codes.any?

        name = params["name"].presence || default_name(kind, category, params["merchant"])
        template = {kind: kind, amount: amount.to_s, account_id: account.id, to_account_id: to_account&.id,
                    category: category, merchant_name: params["merchant"].presence}.compact

        card = {type: "create", entity: "recurring_rule", label: name, currency: account.currency,
                fields: [
                  {field: "kind", value: kind},
                  {field: "amount", value: amount},
                  {field: "account", value: account_label(account)},
                  (kind == "transfer") ? {field: "to_account", value: account_label(to_account)} : nil,
                  category ? {field: "category", value: category_label(category)} : nil,
                  {field: "frequency", value: (interval > 1) ? "#{frequency} x#{interval}" : frequency},
                  {field: "start_on", value: start_on.to_s}
                ].compact}
        Outcome.new(card: card,
          operations: [{op: "create", target: {kind: "recurring_rule", id: "new", label: name},
                        after: template.merge(frequency: frequency, interval: interval, start_on: start_on.to_s)}],
          versions: {"recurring_rule:new" => Digest::SHA256.hexdigest([kind, amount.to_s, account.id, to_account&.id, category, frequency, interval, start_on.to_s].join("|"))},
          data: {name: name, frequency: frequency, interval: interval, start_on: start_on, end_on: end_on, template: template})
      end

      def execute(prepared)
        data = prepared.data
        rule = user.finance_recurring_rules.create!(name: data[:name], frequency: data[:frequency], interval: data[:interval],
          start_on: data[:start_on], end_on: data[:end_on], auto_post: false, template: data[:template].stringify_keys)
        rule.reload # attribute precision (e.g. jsonb/timestamp round-trip) must match what undo's fresh lookup will see
        audit("create", rule, {}, rule.template.merge("frequency" => data[:frequency], "interval" => data[:interval], "start_on" => data[:start_on].to_s))
        Outcome.new(card: prepared.card.merge(saved: true, url: url(:finance_recurring_rules)),
          undo: {"rule_id" => rule.id, "created" => true, "version" => version_of(rule)})
      rescue ActiveRecord::RecordInvalid
        raise Refused, "recurring_rule_invalid"
      end

      def undo(payload)
        rule = user.finance_recurring_rules.find_by(id: payload["rule_id"])
        raise Conflict if rule.nil? || version_of(rule) != payload["version"]
        audit("delete", rule, rule.template, {})
        rule.destroy!
        {type: "undone", count: 1}
      end

      private

      def kind_options
        %w[expense income transfer].map { |k| {value: k, label: k} }
      end

      def resolve_accounts(kind, params)
        if kind == "transfer"
          from_resolution = resolver.account(params["from_account"], purpose: :transfer_from)
          to_resolution = resolver.account(params["to_account"], purpose: :transfer_to)
          clarifications = []
          clarifications << account_clarification("from_account", from_resolution) unless from_resolution.found?
          clarifications << account_clarification("to_account", to_resolution) unless to_resolution.found?
          return [nil, nil, clarifications] if clarifications.any?
          if from_resolution.value.id == to_resolution.value.id
            return [nil, nil, [clarification("to_account", "same_account")]]
          end
          [from_resolution.value, to_resolution.value, []]
        else
          purpose = (kind == "income") ? :income : :spending
          resolution = resolver.account(params["account"], purpose: purpose)
          return [nil, nil, [account_clarification("account", resolution)]] unless resolution.found?
          [resolution.value, nil, []]
        end
      end

      def account_clarification(field, resolution)
        clarification(field, {ambiguous: "account_ambiguous", incompatible: "account_incompatible"}.fetch(resolution.status, "account_missing"), options: resolution.options)
      end

      def default_name(kind, category, merchant)
        merchant.presence || (category && category_label(category)) || I18n.t("billie_command.defaults.#{kind}", default: kind.capitalize)
      end

      def audit(action, rule, before, after)
        Finance::AuditEvent.record!(user: user, action: action, subject: rule, summary: rule.name, changes: {"before" => before, "after" => after})
      end
    end
  end
end
