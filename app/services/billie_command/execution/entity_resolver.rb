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

      def accounts
        @accounts ||= @user.finance_bank_accounts.ordered.reject(&:archived?)
      end

      def account_option(account)
        {value: account.id.to_s, label: account.display_name.to_s, currency: account.currency, type: account.account_type}
      end

      # reference: opaque ref ("acct_2"), an own account id (clarification answers), or a name/alias.
      def account(reference, currency: nil)
        eligible = accounts
        return Resolution.missing(eligible.map { |a| account_option(a) }) if reference.blank?
        text = reference.to_s.strip
        if (by_ref = @context.account_for_ref(text))
          return Resolution.found(by_ref)
        end
        if text.match?(/\A\d{1,18}\z/)
          by_id = eligible.find { |a| a.id.to_s == text }
          return by_id ? Resolution.found(by_id) : Resolution.missing(eligible.map { |a| account_option(a) })
        end
        matches = match_accounts(text, eligible)
        matches = matches.select { |a| a.currency == currency } if currency && matches.many? && matches.any? { |a| a.currency == currency }
        return Resolution.found(matches.first) if matches.one?
        return Resolution.ambiguous(matches.map { |a| account_option(a) }) if matches.many?
        Resolution.missing(eligible.map { |a| account_option(a) })
      end

      # The single eligible account, used only when the person has exactly one (shown in the preview).
      def only_account
        accounts.one? ? accounts.first : nil
      end

      # Exact (case-insensitive) name, localized label of a default category, or a category the
      # categorizer derives from the hint. Returns nil when nothing safe matches.
      def category(hint, allow_categorizer: false, amount: nil)
        return nil if hint.blank?
        text = hint.to_s.strip
        names = @context.categories
        exact = names.find { |name| name.casecmp?(text) }
        return exact if exact
        labelled = names.find { |name| Finance::DefaultCategories.names_in_all_locales(name).any? { |label| label.casecmp?(text) } }
        return labelled if labelled
        # Parent/child names typed partially ("Transport" for "Transportation") with a single match only.
        partial = names.select { |name| name.downcase.start_with?(text.downcase) && text.length >= 4 }
        return partial.first if partial.one?
        if allow_categorizer
          guess = categorizer.categorize(text, -(amount || 1).to_d)
          return guess if guess.present? && guess != Finance::Transaction::UNCATEGORIZED && names.include?(guess)
        end
        nil
      end

      def category_options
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

      def match_accounts(text, eligible)
        wanted = normalize(text)
        stripped = normalize(text.gsub(ACCOUNT_NOISE, " "))
        last4 = text[/(?:尾号|ending(?: in)?|••|x{2,})\s*(\d{4})/i, 1]
        return eligible.select { |a| a.last4.to_s == last4 } if last4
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
