require "bigdecimal"

module Finance
  module SmartCommand
    # Account commands for the shared command engine (Accounts & Assets contextual AI, the command bar's
    # trusted side, and Ask Billie's tools). Same contract as ReadHandlers / WriteHandlers: reads never
    # write; `prepare` never writes and, with `lock: true`, locks what it would change; `execute` runs
    # inside the executor's transaction; `undo` restores exactly the previous values, once, and refuses
    # (undo_conflict) when anything it touched changed since.
    #
    # Amounts the person types are what they see: a balance for an asset, the amount owed for a
    # liability. The ledger stores liabilities negative; the conversion happens only here and in
    # Ledger#adjust_balance. Unknown balances stay unknown (nil), never 0. Nothing here converts
    # currencies: totals are per currency, and the page's consolidated summary uses Fx::Portfolio.
    class AccountHandlers
      READS = %w[accounts.find accounts.liabilities accounts.stale accounts.duplicates].freeze
      WRITES = %w[accounts.create accounts.update_balance accounts.rename accounts.set_type accounts.archive].freeze
      ACTIONS = (READS + WRITES).freeze
      # Same thresholds as the Accounts & Assets table (clients/universal/src/accounts/model.ts STALE_DAYS).
      STALE_DAYS = {"manual" => 30, "statement" => 45}.freeze
      MAX_LISTED = 50

      def initialize(user:, money:)
        @user = user
        @money = money
      end

      def self.read?(action_id) = READS.include?(action_id)

      # ---------- reads ----------

      def prepare_read(action_id, _args)
        [{op: "read", target: {kind: "view", id: action_id.split(".").last, label: action_id.split(".").last}}]
      end

      def execute_read(action_id, args)
        case action_id
        when "accounts.find" then find(args)
        when "accounts.liabilities" then liabilities(args)
        when "accounts.stale" then stale
        when "accounts.duplicates" then duplicates
        end
      end

      # ---------- writes ----------

      def prepare(action_id, args, lock: false)
        case action_id
        when "accounts.create" then prepare_create(args)
        when "accounts.update_balance" then prepare_balance(args, lock)
        when "accounts.rename" then prepare_rename(args, lock)
        when "accounts.set_type" then prepare_type(args, lock)
        when "accounts.archive" then prepare_archive(args, lock)
        end
      end

      def execute(action_id, prepared, _args)
        case action_id
        when "accounts.create" then execute_create(prepared)
        when "accounts.update_balance" then execute_balance(prepared)
        when "accounts.rename" then execute_rename(prepared)
        when "accounts.set_type" then execute_type(prepared)
        when "accounts.archive" then execute_archive(prepared)
        end
      end

      def undo(action_id, payload)
        case action_id
        when "accounts.create" then undo_create(payload)
        when "accounts.update_balance" then undo_balance(payload)
        when "accounts.rename", "accounts.set_type", "accounts.archive" then undo_fields(payload)
        end
      end

      private

      def message(code, text, vars = {})
        {code: code, message: text, vars: vars}
      end

      def conflict!
        raise Rejection.new("undo_conflict", "This changed again since, so nothing was undone.")
      end

      def accounts
        @user.finance_bank_accounts
      end

      def account!(id, lock)
        scope = accounts
        scope = scope.lock if lock
        scope.find_by(id: id) || raise(Rejection.new("invalid_arguments", "account does not exist"))
      end

      def today = @user.finance_today

      def profile_currency
        @profile_currency ||= Profile.find_by(user_id: @user.id)&.currency || "USD"
      end

      def currency_of(account) = account.currency.presence || profile_currency

      # Ledger-signed balance (nil when unknown) for each account, from the same source as the page.
      def balances
        @balances ||= begin
          profile = Profile.find_by(user_id: @user.id) || Profile.new(currency: profile_currency)
          list = accounts.ordered.to_a
          # One pass over the ledger for every currency group (AccountFacts), not one per group.
          facts = AccountFacts.new(user: @user, today: today, profile_currency: profile.currency)
          list.group_by { |a| currency_of(a) }.flat_map do |code, group|
            OverviewData.new(user: @user, profile: profile, accounts: group, account: nil, currency: code, today: today, period: nil, facts: facts).balances
          end.to_h { |row| [row[:account].id, row[:amount]] }
        end
      end

      # What the person sees: owed (positive) for a liability, the balance otherwise; nil when unknown.
      def shown(account)
        amount = balances[account.id]
        return nil if amount.nil?
        account.liability? ? -amount : amount
      end

      def decimal(value) = value && format("%.2f", value.to_d.round(2))

      def describe(account)
        {id: account.id.to_s, name: account.display_name, institution: account.bank_name.presence, last4: account.last4.presence,
         type: account.display_type, liability: account.liability?, currency: currency_of(account), balance: decimal(shown(account)),
         archived: account.archived?}
      end

      # Per-currency totals. Ledger-signed by default, so a mixed list nets what is owed against what is held
      # (PWA-026: summing `shown` added card debt to cash). `owed: true` totals the amount owed, for a list of
      # liabilities only. Mirrored by readAccounts in clients/universal/src/accounts/localBackend.ts.
      def totals(list, owed: false)
        list.group_by { |a| currency_of(a) }.sort_by { |code, _| (code == profile_currency) ? "" : code }.map do |code, group|
          known = group.filter_map { |a| owed ? shown(a) : balances[a.id] }
          {currency: code, amount: (decimal(known.sum) if known.any?), unknown: group.size - known.size, count: group.size}
        end
      end

      def find(args)
        list = accounts.ordered.reject(&:archived?)
        list = list.select { |a| currency_of(a) == args["currency"] } if args["currency"].present?
        list = list.select { |a| a.display_type == args["type"] || BankAccount::SUBTYPES[a.display_type] == args["type"] } if args["type"].present?
        list = list.select { |a| group_of(a) == args["group"] } if args["group"].present?
        rows = list.first(MAX_LISTED).map { |a| describe(a) }
        summary = list.empty? ? message("accounts_none", "No accounts match.") : message("accounts_found", "{count} account(s).", count: list.size)
        {summary: summary, data: {kind: "accounts", accounts: rows, totals: totals(list), truncated: list.size > MAX_LISTED}}
      end

      def group_of(account)
        Domain::ACCOUNT_GROUPS.find { |_group, types| types.include?(account.display_type) }&.first || "other"
      end

      def liabilities(args)
        list = accounts.ordered.reject(&:archived?).select(&:liability?)
        list = list.select { |a| a.display_type == args["type"] || BankAccount::SUBTYPES[a.display_type] == args["type"] } if args["type"].present?
        rows = list.map { |a| describe(a) }
        sums = totals(list, owed: true)
        summary = if list.empty?
          message("liabilities_none", "No liability accounts.")
        else
          message("liabilities_total", "You owe {amounts} across {count} account(s).", count: list.size,
            amounts: sums.map { |t| t[:amount] ? "#{t[:currency]} #{t[:amount]}" : "#{t[:currency]} —" }.join(" + "))
        end
        {summary: summary, data: {kind: "accounts", accounts: rows, totals: sums, liabilities: true}}
      end

      # Active accounts whose balance has not been confirmed within STALE_DAYS (or never).
      def stale
        rows = AccountTableData.new(user: @user, profile: Profile.find_by(user_id: @user.id) || Profile.new(currency: profile_currency), today: today).rows
        list = rows.reject { |r| r[:archived] }.filter_map do |row|
          reason = if row[:balance].nil? then "unknown"
          elsif row[:confirmedOn].nil? || row[:confirmedBy].nil? then "undated"
          elsif (today - Date.iso8601(row[:confirmedOn])).to_i > STALE_DAYS.fetch(row[:confirmedBy]) then "stale"
          end
          next unless reason
          {id: row[:id], name: row[:name], institution: row[:institution], last4: row[:last4], type: row[:type], currency: row[:currency],
           confirmedOn: row[:confirmedOn], reason: reason, days: row[:confirmedOn] && (today - Date.iso8601(row[:confirmedOn])).to_i}
        end
        summary = list.empty? ? message("stale_none", "Every account was updated recently.") : message("stale_found", "{count} account(s) need an update.", count: list.size)
        {summary: summary, data: {kind: "stale", accounts: list.first(MAX_LISTED)}}
      end

      def normalized(text) = text.to_s.downcase.gsub(/[^\p{L}\p{N}]+/, "")

      # Candidate duplicates: the same name, or the same institution and last four digits and type.
      # Only flags; merging is not available (it would move transactions and statements).
      def duplicates
        list = accounts.ordered.reject(&:archived?)
        groups = []
        list.group_by { |a| normalized(a.display_name) }.each_value { |same| groups << {reason: "same_name", ids: same.map(&:id)} if same.size > 1 }
        list.select { |a| a.last4.present? && a.bank_name.present? }.group_by { |a| [normalized(a.bank_name), a.last4, BankAccount::SUBTYPES[a.display_type] || a.display_type] }
          .each_value { |same| groups << {reason: "same_number", ids: same.map(&:id)} if same.size > 1 }
        seen = Set.new
        groups = groups.reject { |g| seen.include?(g[:ids].sort).tap { seen << g[:ids].sort } }
        by_id = list.index_by(&:id)
        data = groups.map { |g| {reason: g[:reason], accounts: g[:ids].map { |id| describe(by_id.fetch(id)) }} }
        summary = data.empty? ? message("duplicates_none", "No duplicate accounts found.") : message("duplicates_found", "{count} possible duplicate group(s).", count: data.size)
        {summary: summary, data: {kind: "duplicates", groups: data}}
      end

      # ---------- create ----------

      def prepare_create(args)
        row = {"name" => args["name"].to_s.strip, "type" => args["type"].to_s, "currency" => (args.dig("balance", "currency").presence || args["currency"].presence || profile_currency).to_s,
               "institution" => args["institution"].to_s.strip, "last4" => args["last4"].to_s.strip,
               "amount" => (args["balance"] ? (BigDecimal(args["balance"]["amountMinor"]) / 100).to_s("F") : ""), "date" => (args["balance"] ? today.iso8601 : "")}
        row["name"] = [row["institution"].presence, I18n.t("billie.ledger.account_types.#{row["type"]}", default: row["type"])].compact.join(" ").first(60) if row["name"].empty?
        attributes = AccountCapture.new(@user, profile_currency).attributes_for(row)
        account = accounts.new(attributes.merge(manual: true))
        problem = AccountCapture.new(@user, profile_currency).duplicate?(account) ? message("account_exists", "{name} already exists.", name: account.name) : nil
        problem ||= message("invalid", "That value can't be used here.") unless account.valid?
        return {operations: [], summary: problem} if problem
        {operations: [{op: "create", target: {kind: "account", id: account.name, label: account.name},
                       after: {type: account.display_type, currency: account.currency, institution: account.bank_name, last4: account.last4, balance: row["amount"].presence}}],
         payload: {attributes: attributes}}
      rescue AccountCapture::Invalid
        {operations: [], summary: message("invalid", "That value can't be used here.")}
      end

      def execute_create(prepared)
        sort = accounts.maximum(:sort_order).to_i + 1
        account = accounts.create!(prepared[:payload][:attributes].merge(manual: true, sort_order: sort))
        AuditEvent.record!(user: @user, action: "create", subject: account, summary: account.display_name, changes: {source: "command"})
        {summary: message("account_created", "Created {name}.", name: account.display_name), undo: {"id" => account.id, "fingerprint" => fingerprint(account)}}
      end

      def undo_create(payload)
        account = accounts.lock.find_by(id: payload.fetch("id"))
        conflict! unless account && fingerprint(account) == payload.fetch("fingerprint")
        conflict! if in_use?(account.id)
        AuditEvent.record!(user: @user, action: "delete", subject: account, summary: account.display_name, changes: {undo: "accounts.create"})
        account.destroy!
      end

      def in_use?(id)
        @user.finance_transactions.where(bank_account_id: id).exists? || @user.finance_statements.where(bank_account_id: id).exists? ||
          @user.finance_statement_drafts.where(bank_account_id: id).exists? || @user.finance_receipts.where(bank_account_id: id).exists? ||
          @user.finance_recurring_rules.where("template->>'account_id' = :id OR template->>'to_account_id' = :id", id: id.to_s).exists?
      end

      def fingerprint(account)
        Digest::SHA256.hexdigest(account.reload.attributes.except("updated_at").sort.to_json)
      end

      # ---------- balance ----------

      def prepare_balance(args, lock)
        account = account!(args["account"], lock)
        return {operations: [], summary: message("account_archived", "{name} is archived.", name: account.display_name)} if account.archived?
        money = args["balance"]
        currency = currency_of(account)
        if money["currency"].present? && money["currency"] != currency
          return {operations: [], summary: message("currency_mismatch", "{name} is kept in {currency}.", name: account.display_name, currency: currency)}
        end
        on = args["date"].present? ? PlanValidator.date(args["date"]) : today
        return {operations: [], summary: message("date_invalid", "That date can't be used.")} if on.nil? || on > today
        entered = BigDecimal(money["amountMinor"]) / 100
        target = account.liability? ? -entered : entered
        current = account.balance_pending? ? nil : account.balance(as_of: on)
        return {operations: [], summary: message("no_effect", "Nothing would change.")} if current && current == target
        before = current && (account.liability? ? -current : current)
        {operations: [{op: "update", target: {kind: "account", id: account.id.to_s, label: account.display_name},
                       before: {balance: decimal(before), currency: currency}, after: {balance: decimal(entered), currency: currency, date: on.iso8601}}],
         payload: {account: account, target: target, on: on, before: before, entered: entered}}
      end

      def execute_balance(prepared)
        account, target, on = prepared[:payload].values_at(:account, :target, :on)
        snapshot = account.attributes.slice("opening_balance", "opening_balance_on", "balance_pending", "balance_snapshot")
          .transform_values { |v|
            if v.is_a?(BigDecimal)
              v.to_s("F")
            else
              (v.respond_to?(:iso8601) ? v.iso8601 : v)
            end
        }
        result = Ledger.new(@user).adjust_balance(account, target.to_s("F"), on: on, note: nil)
        undo = if result.is_a?(Transaction)
          {"kind" => "entry", "account" => account.id, "entry" => result.id}
        else
          {"kind" => "opening", "account" => account.id, "before" => snapshot, "after" => fields_of(account.reload)}
        end
        Profile.where(user_id: @user.id).touch_all
        {summary: message("balance_updated", "{name}: balance set to {amount}.", name: account.display_name, amount: "#{currency_of(account)} #{decimal(prepared[:payload][:entered])}"), undo: undo}
      rescue Ledger::Invalid => error
        raise Rejection.new("no_effect", "Nothing would change.", summary_code: Array(error.respond_to?(:codes) ? error.codes : error.message).first.to_s)
      end

      def fields_of(account)
        account.attributes.slice("opening_balance", "opening_balance_on", "balance_pending", "balance_snapshot")
          .transform_values { |v|
            if v.is_a?(BigDecimal)
              v.to_s("F")
            else
              (v.respond_to?(:iso8601) ? v.iso8601 : v)
            end
        }
      end

      def undo_balance(payload)
        account = accounts.lock.find_by(id: payload.fetch("account"))
        conflict! unless account
        if payload["kind"] == "entry"
          entry = @user.finance_transactions.live.lock.find_by(id: payload.fetch("entry"), bank_account_id: account.id, kind: "adjustment")
          conflict! unless entry
          Ledger.new(@user).delete(entry)
        else
          conflict! unless fields_of(account) == payload.fetch("after")
          before = payload.fetch("before")
          account.update!(opening_balance: before["opening_balance"], opening_balance_on: before["opening_balance_on"],
            balance_pending: before["balance_pending"], balance_snapshot: before["balance_snapshot"])
          AuditEvent.record!(user: @user, action: "update", subject: account, summary: account.display_name, changes: {undo: "accounts.update_balance"})
        end
        Profile.where(user_id: @user.id).touch_all
      end

      # ---------- rename, type, archive: field changes with exact undo ----------

      def field_change(account, attribute, before, after, extra = {})
        {operations: [{op: "update", target: {kind: "account", id: account.id.to_s, label: account.display_name}, before: {attribute => before}, after: {attribute => after}}],
         payload: {account: account, attribute: attribute, before: before, after: after}.merge(extra)}
      end

      def prepare_rename(args, lock)
        account = account!(args["account"], lock)
        name = args["name"].to_s.strip
        return {operations: [], summary: message("same_name", "That is already its name.")} if name == account.display_name
        taken = accounts.where.not(id: account.id).where("LOWER(COALESCE(NULLIF(custom_name,''), name)) = LOWER(?)", name).exists?
        return {operations: [], summary: message("account_exists", "{name} already exists.", name: name)} if taken
        account.custom_name = name
        valid = account.valid?
        account.restore_attributes([:custom_name])
        return {operations: [], summary: message("invalid", "That value can't be used here.")} unless valid && name.length.between?(1, 60)
        field_change(account, "name", account.display_name, name)
      end

      def prepare_type(args, lock)
        account = account!(args["account"], lock)
        type = args["type"].to_s
        return {operations: [], summary: message("same_type", "It already has that type.")} if account.display_type == type
        # Changing between an asset and a liability would flip the sign of its history: refuse here.
        if Domain.liability?(BankAccount::SUBTYPES[type] || type) != account.liability?
          return {operations: [], summary: message("type_class_change", "Asset and liability types can't be swapped here. Edit the account instead.")}
        end
        field_change(account, "type", account.display_type, type)
      end

      def prepare_archive(args, lock)
        account = account!(args["account"], lock)
        return {operations: [], summary: message("already_archived", "{name} is already archived.", name: account.display_name)} if account.archived?
        field_change(account, "archived", false, true)
      end

      def execute_rename(prepared) = apply_field(prepared, "account_renamed", "Renamed to {name}.")
      def execute_type(prepared) = apply_field(prepared, "account_type_changed", "{name} is now {type}.")
      def execute_archive(prepared) = apply_field(prepared, "account_archived_done", "{name} was archived. Its history is kept.")

      def write_attribute(account, attribute, value)
        case attribute
        when "name" then account.update!(custom_name: value)
        when "type" then account.update!(display_type: value)
        when "archived" then account.update!(archived_at: value ? Time.current : nil)
        end
      end

      def read_attribute(account, attribute)
        case attribute
        when "name" then account.display_name
        when "type" then account.display_type
        when "archived" then account.archived?
        end
      end

      def apply_field(prepared, code, text)
        account, attribute, before, after = prepared[:payload].values_at(:account, :attribute, :before, :after)
        previous_custom = account.custom_name
        write_attribute(account, attribute, after)
        AuditEvent.record!(user: @user, action: (attribute == "archived") ? "archive" : "update", subject: account, summary: account.display_name,
          changes: {"before" => {attribute => before}, "after" => {attribute => after}, "source" => "command"})
        undo = {"account" => account.id, "attribute" => attribute, "before" => before, "after" => after}
        undo["custom_name"] = previous_custom if attribute == "name"
        {summary: message(code, text, name: account.display_name, type: I18n.t("billie.ledger.account_types.#{account.display_type}", default: account.display_type)), undo: undo}
      end

      def undo_fields(payload)
        account = accounts.lock.find_by(id: payload.fetch("account"))
        attribute = payload.fetch("attribute")
        raise ArgumentError, "unexpected attribute" unless %w[name type archived].include?(attribute)
        conflict! unless account && read_attribute(account, attribute) == payload.fetch("after")
        if attribute == "name"
          account.update!(custom_name: payload["custom_name"])
        else
          write_attribute(account, attribute, payload.fetch("before"))
        end
        AuditEvent.record!(user: @user, action: "update", subject: account, summary: account.display_name, changes: {undo: attribute})
      end
    end
  end
end
