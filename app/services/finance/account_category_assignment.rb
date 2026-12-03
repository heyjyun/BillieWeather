module Finance
  # Deterministic (BAIE "S0") category auto-assignment — spec §6: no commercial LLM call for this.
  # Decides only the DEFAULT when category_auto_assigned stays true; a person's explicit choice is
  # never touched here (BankAccount#category_auto_assigned flips to false the moment they pick one).
  module AccountCategoryAssignment
    module_function

    def built_in_key_for(account)
      return "crypto" if account.crypto?
      return "liabilities" if Domain.liability?(account.account_type)
      return "liquid" if %w[checking savings cash payment_app].include?(account.account_type)
      return "financial" if %w[investment receivable].include?(account.account_type)
      "other"
    end

    # Ensures the matching built-in category exists for `user` and returns it, creating the whole
    # default template on first use rather than one-off (spec §9: template, not mandatory structure,
    # but still needs to exist before an account can point at it).
    def category_for(account)
      key = built_in_key_for(account)
      AccountCategory.find_by(user_id: account.user_id, built_in_key: key) ||
        AccountCategory.restore_defaults!(account.user) && AccountCategory.find_by(user_id: account.user_id, built_in_key: key)
    end

    # Applied before save when the account is still auto-assigned (never overwrites a manual pick).
    def apply!(account)
      return unless account.category_auto_assigned
      category = category_for(account)
      account.account_category = category if category
    end
  end
end
