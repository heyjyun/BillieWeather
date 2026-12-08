module Finance
  # What the semantic rules need to know about a person's own accounts (ADR-009 "AccountContext"): whether cash is
  # tracked, which payment apps and loans exist, and the account the line is on. Computed once per import or sweep,
  # read-only, never stored. Port: packages/finance-core/src/accountContext.ts (fixture account-context-cases.json).
  class AccountContext
    LOAN_SUBTYPES = %w[mortgage auto_loan personal_loan].freeze

    attr_reader :account_type, :account_subtype, :payment_apps, :loans

    def initialize(account_type: nil, account_subtype: nil, has_cash_account: false, payment_apps: [], loans: [], paired: false)
      @account_type = account_type.presence
      @account_subtype = account_subtype.presence
      @has_cash_account = has_cash_account == true
      @payment_apps = payment_apps.map(&:to_s).freeze
      @loans = loans.map { |loan| {"name" => loan["name"].to_s, "subtype" => loan["subtype"].presence, "has_terms" => loan["has_terms"] == true} }.freeze
      @paired = paired == true
    end

    # `accounts`: plain hashes (string keys) with name, institution, account_type, account_subtype, has_loan_terms,
    # archived. `account`: the one the line is on (same shape), or nil when unknown. `paired`: pairing evidence
    # (TransferReview) for a stored row.
    def self.build(accounts:, account: nil, paired: false)
      live = accounts.reject { |item| item["archived"] }
      new(
        account_type: account && account["account_type"],
        account_subtype: account && account["account_subtype"],
        has_cash_account: live.any? { |item| item["account_type"] == "cash" },
        payment_apps: live.select { |item| item["account_type"] == "payment_app" }.flat_map { |item| [item["name"], item["institution"]] }.map { |name| name.to_s.strip }.reject(&:empty?).uniq.sort,
        loans: live.select { |item| loan_type?(item["account_type"], item["account_subtype"]) }
          .map { |item| {"name" => item["name"], "subtype" => item["account_subtype"], "has_terms" => item["has_loan_terms"] == true} },
        paired: paired
      )
    end

    # The person's own accounts from the database. One query for accounts, one for loan terms.
    def self.for_user(user, account: nil, paired: false)
      rows = BankAccount.where(user_id: user.id).to_a
      with_terms = LoanTerms.where(user_id: user.id).pluck(:bank_account_id).to_set
      hashes = rows.map do |row|
        {"id" => row.id, "name" => row.display_name, "institution" => row.bank_name, "account_type" => row.account_type, "account_subtype" => row.account_subtype,
         "has_loan_terms" => with_terms.include?(row.id), "archived" => row.archived_at.present?}
      end
      current = account && hashes.find { |item| item["id"] == account.id }
      build(accounts: hashes, account: current, paired: paired)
    end

    def self.loan_type?(type, subtype) = type == "loan" || LOAN_SUBTYPES.include?(subtype)

    def has_cash_account? = @has_cash_account

    def paired? = @paired

    def loan_account? = self.class.loan_type?(account_type, account_subtype)

    def loan_with_terms? = loans.any? { |loan| loan["has_terms"] }

    # Does the (folded, lower-case) description name one of the person's own payment apps?
    def payment_app_mentioned?(folded)
      text = squash(folded)
      payment_apps.any? { |name| (token = squash(name)).length >= 3 && text.include?(token) }
    end

    def to_h
      {"account_type" => account_type, "account_subtype" => account_subtype, "has_cash_account" => has_cash_account?, "payment_apps" => payment_apps,
       "loans" => loans, "paired" => paired?}
    end

    private

    def squash(text) = text.to_s.downcase.gsub(/[^\p{L}\p{N}]/, "")
  end
end
