module BillieCommand
  module Execution
    # Resolves references in a plan to the signed-in person's own records. Every lookup is scoped to
    # @user; an id or name belonging to anyone else resolves to nothing (indistinguishable from "does
    # not exist"). Ambiguity is reported, never guessed: two accounts matching "Chase" → a choice.
    class EntityResolver
      Resolution = Data.define(:status, :value, :options, :note) do
        def self.found(value, note: nil) = new(status: :found, value: value, options: [], note: note)
        def self.missing(options = []) = new(status: :missing, value: nil, options: options, note: nil)
        def self.ambiguous(options) = new(status: :ambiguous, value: nil, options: options, note: nil)
        def found? = status == :found
      end

      # Words that only describe the kind of account ("信用卡", "card") and are not part of its name.
      ACCOUNT_NOISE = /信用卡|储蓄卡|借记卡|银行卡|账户|帐户|卡|credit\s*card|debit\s*card|checking|savings|account|card|\bthe\b|\bmy\b|我的|用/i

      def initialize(user, context)
        @user = user
        @context = context
      end

      # Which accounts may take part in a command, by purpose, in the order they are offered.
      # Loans (mortgage, auto, personal), investment and receivable accounts never pay for a purchase or
      # receive income; credit cards never receive income. Transfers may pay a card or a loan.
      PURPOSES = {
        any: nil,
        spending: %w[credit_card checking cash payment_app savings other],
        income: %w[checking savings cash payment_app investment other],
        transfer_from: %w[checking savings cash payment_app investment credit_card other],
        transfer_to: %w[checking savings cash payment_app investment credit_card loan other]
      }.freeze

      def all_accounts
        @all_accounts ||= @user.finance_bank_accounts.ordered.reject(&:archived?)
      end

      # Eligible accounts for a purpose, most suitable first (then the person's own sort order).
      def accounts(purpose = :any)
        types = PURPOSES.fetch(purpose)
        return all_accounts unless types
        all_accounts.select { |a| types.include?(a.account_type) }.sort_by.with_index { |a, i| [types.index(a.account_type), i] }
      end

      def eligible?(account, purpose) = accounts(purpose).include?(account)

      def account_option(account)
        {value: account.id.to_s, label: account.display_name.to_s, currency: account.currency, type: account.account_type}
      end

      def account_options(purpose = :any, currency: nil)
        list = accounts(purpose)
        list = list.select { |a| a.currency == currency } if currency
        list.map { |a| account_option(a) }
      end

      # reference: opaque ref ("acct_2"), an own account id (clarification answers), or a name/alias.
      # An account that exists but does not fit the purpose resolves to :incompatible (never used silently).
      def account(reference, currency: nil, purpose: :any)
        eligible = accounts(purpose)
        options = -> { eligible.map { |a| account_option(a) } }
        return Resolution.missing(options.call) if reference.blank?
        text = reference.to_s.strip
        found = if (by_ref = @context.account_for_ref(text))
          [by_ref]
        elsif text.match?(/\A\d{1,18}\z/)
          all_accounts.select { |a| a.id.to_s == text }
        else
          match_accounts(text, all_accounts)
        end
        fitting = found.select { |a| eligible.include?(a) }
        return Resolution.new(status: :incompatible, value: nil, options: options.call, note: nil) if found.any? && fitting.empty?
        fitting = fitting.select { |a| a.currency == currency } if currency && fitting.many? && fitting.any? { |a| a.currency == currency }
        return Resolution.found(fitting.first) if fitting.one?
        return Resolution.ambiguous(fitting.map { |a| account_option(a) }) if fitting.many?
        Resolution.missing(options.call)
      end

      # The single eligible account for a purpose, used only when there is exactly one (shown in the preview).
      def only_account(purpose = :any)
        list = accounts(purpose)
        list.one? ? list.first : nil
      end

      # Exact (case-insensitive) name, localized label of a default category, or a category the
      # categorizer derives from the hint. Returns nil when nothing safe matches.
      def category(hint, allow_categorizer: false, amount: nil)
        result = category_resolution(hint)
        return result.value if result.found?
        if allow_categorizer && hint.present? && result.status == :missing
          guess = categorizer.categorize(hint.to_s.strip, -(amount || 1).to_d)
          return guess if guess.present? && guess != Finance::Transaction::UNCATEGORIZED && @context.categories.include?(guess)
        end
        nil
      end

      def category_resolution(hint)
        return Resolution.missing if hint.blank?
        literal = hint.to_s.strip
        names = @context.categories
        return Resolution.found(literal) if names.include?(literal)
        text = literal.unicode_normalize(:nfkc)
        matches = names.select { |name| name.unicode_normalize(:nfkc).casecmp?(text) }
        if matches.empty?
          matches = names.select { |name| Finance::DefaultCategories.names_in_all_locales(name).any? { |label| label.casecmp?(text) } }
        end
        if matches.empty? && text.length >= 4
          matches = names.select { |name| name.downcase.start_with?(text.downcase) }
        end
        return Resolution.found(matches.first) if matches.one?
        return Resolution.missing if matches.empty?
        Resolution.ambiguous(matches.map { |name| {value: name, label: Finance::DefaultCategories.label(name)} })
      end

      def category_options(hint = nil)
        if hint.present?
          result = category_resolution(hint)
          return result.options if result.status == :ambiguous
        end
        @context.categories.map { |name| {value: name, label: Finance::DefaultCategories.label(name)} }
      end

      # The categorizer used for imports (merchant rules, learned knowledge, defaults).
      def suggested_category(description, amount)
        guess = categorizer.categorize(description.to_s, amount)
        guess.presence || Finance::Transaction::UNCATEGORIZED
      rescue
        Finance::Transaction::UNCATEGORIZED
      end

      # Live transactions matching a merchant/description text, inside a date or period.
      def transactions(query:, from: nil, to: nil, amount: nil, limit: 50)
        scope = Finance::Transaction.live.where(user_id: @user.id)
        scope = scope.where(booked_on: from..) if from
        scope = scope.where(booked_on: ..to) if to
        if query.present?
          like = "%#{ActiveRecord::Base.sanitize_sql_like(query.to_s.strip)}%"
          scope = scope.left_joins(:merchant).where("finance_transactions.description ILIKE :q OR finance_transactions.original_description ILIKE :q OR finance_merchants.name ILIKE :q", q: like)
        end
        scope = scope.where("ABS(finance_transactions.amount) = ?", amount) if amount
        scope.order(booked_on: :desc, id: :desc).limit(limit)
      end

      def transaction_option(entry)
        {value: entry.id.to_s, label: "#{entry.booked_on.iso8601} · #{entry.description.to_s.first(60)} · #{Values.money(entry.amount.abs)} #{entry.denominated_currency}"}
      end

      private

      def categorizer
        @categorizer ||= Finance::Categorizer.new(user: @user)
      end

      ACCOUNT_ENDING_PREFIX = /(?:尾[号码號碼]|(?<![a-z])ending(?:\s+in)?|(?<![a-z])last\s+(?:4|four)(?:\s+digits)?|•{2,}|x{2,})(?:\s*[:：])?/i
      ACCOUNT_ENDING = /#{ACCOUNT_ENDING_PREFIX}\s*(\d{4})(?!\d)/

      def match_accounts(text, eligible)
        text = text.unicode_normalize(:nfkc)
        if (ending = ACCOUNT_ENDING.match(text))
          eligible = eligible.select { |a| a.last4.to_s == ending[1] }
          text = text.sub(ACCOUNT_ENDING, "").strip
          return [] if ACCOUNT_ENDING.match?(text)
          # A tail narrows the directory. Any additional institution or name has
          # to match within that subset as well, even when only one suffix matches.
          return eligible if normalize(text.gsub(ACCOUNT_NOISE, "").delete_suffix("的")).empty?
        end
        wanted = normalize(text)
        stripped = normalize(text.gsub(ACCOUNT_NOISE, " ").strip.delete_suffix("的"))
        exact = eligible.select { |a| normalize(a.display_name) == wanted || normalize(a.custom_name) == wanted }
        return exact if exact.any?
        return [] if stripped.length < 2
        eligible.select do |a|
          haystacks = [a.display_name, a.custom_name, a.name, a.bank_name].compact.map { |value| normalize(value) }
          haystacks.any? { |hay| hay.include?(stripped) }
        end
      end

      def normalize(value) = value.to_s.unicode_normalize(:nfkc).downcase.gsub(/[^\p{L}\p{N}]+/, "")
    end
  end
end
