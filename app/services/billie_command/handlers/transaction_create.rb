module BillieCommand
  module Handlers
    # transaction.create / transaction.batch_create through Finance::Ledger#create (manual entries,
    # audited, inside the person's row lock). Undo moves the created entries to the trash with
    # Ledger#delete, only if nobody edited them since.
    class TransactionCreate < Base
      def prepare(step, lock: false)
        drafts, clarifications = drafts_for([step.params], step.params)
        return Outcome.new(clarifications: clarifications) if clarifications.any?
        card = expense_card(drafts.first)
        Outcome.new(card: card, operations: drafts.map { |draft| operation(draft) }, data: {drafts: drafts.map { |draft| serialize(draft) }})
      end

      def execute(prepared)
        entries = prepared.data[:drafts].map { |draft| create(draft) }
        cards = entries.map { |entry| saved_card(entry) }
        Outcome.new(card: (cards.one? ? cards.first : batch_card(cards)), undo: {"entry_ids" => entries.map(&:id), "versions" => entries.to_h { |e| [e.id.to_s, version_of(e)] }},
          data: {transaction_ids: entries.map(&:id)})
      end

      def undo(payload)
        entries = Finance::Transaction.live.where(user_id: user.id, id: payload["entry_ids"]).to_a
        raise Conflict if entries.size != payload["entry_ids"].size
        raise Conflict if entries.any? { |entry| payload.dig("versions", entry.id.to_s) != version_of(entry) }
        entries.each { |entry| ledger.delete(entry, actor: "user") }
        {type: "undone", count: entries.size}
      end

      private

      # One draft per item. Shared account/date apply when an item has none.
      def drafts_for(items, shared)
        clarifications = []
        drafts = items.each_with_index.map do |item, index|
          prefix = items.many? ? "items.#{index}." : ""
          type = item["transaction_type"] || "expense"
          date = item["date"] || shared["date"] || today
          currency = item["currency"]
          account_ref = item["account"] || shared["account"]
          resolution = account_ref ? resolver.account(account_ref, currency: currency) : nil
          account = if resolution&.found?
            resolution.value
          else
            (account_ref ? nil : resolver.only_account)
          end
          if account.nil?
            field = item["account"] ? "#{prefix}account" : "account"
            code = (resolution&.status == :ambiguous) ? "account_ambiguous" : "account_missing"
            options = resolution&.options.presence || resolver.accounts.map { |a| resolver.account_option(a) }
            clarifications << clarification(field, code, options: options) unless clarifications.any? { |c| c[:field] == field }
          end
          if account && currency && account.currency.present? && account.currency != currency
            clarifications << clarification("#{prefix}account", "currency_mismatch", options: resolver.accounts.select { |a| a.currency == currency }.map { |a| resolver.account_option(a) },
              value: currency)
          end
          currency ||= account&.currency
          if currency.nil? && account.nil?
            currency = base_currency
          end
          description = [item["merchant"], item["description"]].compact.first || item["category_hint"] || item["note"] || I18n.t("billie_command.defaults.#{type}", default: type.capitalize)
          category = resolver.category(item["category_hint"], allow_categorizer: true, amount: item["amount"]) if item["category_hint"]
          category ||= resolver.suggested_category(description, (type == "income") ? item["amount"] : -item["amount"])
          {kind: type, amount: item["amount"], currency: currency, account: account, date: date, merchant: item["merchant"], description: description,
           category: category, note: item["note"], assumed_account: account_ref.nil? && account.present?}
        end
        [drafts, clarifications]
      end

      def serialize(draft)
        {"kind" => draft[:kind], "amount" => money(draft[:amount]), "account_id" => draft[:account]&.id, "booked_on" => draft[:date].iso8601,
         "merchant_name" => draft[:merchant], "description" => draft[:description], "category" => draft[:category], "note" => draft[:note]}.compact
      end

      def create(draft)
        ledger.create(draft.symbolize_keys, actor: "user", origin: "manual")
      rescue Finance::Ledger::Invalid => error
        ledger_refusal(error)
      end

      def operation(draft)
        {op: "create", target: {kind: "transaction", id: "new", label: draft[:description]},
         after: {kind: draft[:kind], amount: money(draft[:amount]), currency: draft[:currency], account_id: draft[:account]&.id, date: draft[:date].iso8601, category: draft[:category]}}
      end

      def expense_card(draft)
        {type: "transaction", transaction_type: draft[:kind], merchant: draft[:merchant], description: draft[:description], amount: money(draft[:amount]), currency: draft[:currency],
         category: draft[:category], category_label: category_label(draft[:category]), account: draft[:account] && account_label(draft[:account]),
         account_id: draft[:account]&.id&.to_s, date: draft[:date].iso8601, assumed_account: draft[:assumed_account]}.compact
      end

      def saved_card(entry)
        {type: "transaction", saved: true, transaction_id: entry.id.to_s, transaction_type: entry.kind, merchant: entry.merchant&.name, description: entry.description,
         amount: money(entry.amount.abs), currency: entry.denominated_currency, category: entry.category, category_label: category_label(entry.category),
         account: entry.bank_account && account_label(entry.bank_account), date: entry.booked_on.iso8601,
         url: url(:finance_transactions, q: entry.description.to_s.first(40))}.compact
      end

      def batch_card(cards)
        totals = cards.group_by { |card| card[:currency] }.map do |currency, rows|
          {currency: currency, amount: money(rows.sum { |row| BigDecimal(row[:amount]) * ((row[:transaction_type] == "income") ? 1 : -1) }.abs)}
        end
        {type: "batch", count: cards.size, items: cards, totals: totals}
      end
    end
  end
end
