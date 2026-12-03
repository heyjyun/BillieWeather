module Finance
  module Accounting
    # The default chart of accounts of a book (docs/architecture/multi-currency-ledger.md §6). Idempotent: every
    # account is identified by its `system_key`, so calling ensure! again (or concurrently) never duplicates one.
    #
    # * one asset or liability account per account currency subledger (class from Domain.liability?), linked
    #   through AccountCurrencyLedger#ledger_account_id; code 1100.<subledger id> / 2100.<subledger id>
    # * one income or expense account per category root (transfer roots have none); code 4100.<category id> /
    #   6100.<category id>; renaming the category keeps the account (system_key is the category id)
    # * fixed accounts below. Realized FX is an expense account: losses are debits, gains credits.
    #
    # Codes are a pure function of stable ids, so the same records always get the same codes.
    class ChartOfAccounts
      SYSTEM = {
        "undeposited_funds" => {code: "1050", name: "Undeposited funds", account_class: "asset"},
        "accounts_receivable" => {code: "1200", name: "Accounts receivable", account_class: "asset"},
        "opening_balance_equity" => {code: "3000", name: "Opening balance equity", account_class: "equity"},
        "uncategorized_income" => {code: "4000", name: "Uncategorized income", account_class: "income"},
        "uncategorized_expense" => {code: "6000", name: "Uncategorized expense", account_class: "expense"},
        "bad_debt" => {code: "6800", name: "Bad debt expense", account_class: "expense"},
        "fees" => {code: "6900", name: "Fees and charges", account_class: "expense"},
        "realized_fx" => {code: "7900", name: "Realized FX gain/loss", account_class: "expense"}
      }.freeze

      attr_reader :book

      def self.ensure!(book) = new(book).ensure_all!

      def initialize(book)
        @book = book
        @accounts = {}
      end

      # Creates every default account that does not exist yet. Returns self.
      def ensure_all!
        SYSTEM.each_key { |key| system(key) }
        BankAccount.where(user_id: book.user_id).where.not(currency: [nil, ""]).find_each do |account|
          AccountCurrencyLedger.ensure!(account, account.currency, origin: "primary")
        end
        AccountCurrencyLedger.where(user_id: book.user_id).includes(:bank_account).find_each { |ledger| subledger(ledger) }
        tree.roots.each { |root| category_root(root) unless root.kind == "transfer" }
        self
      end

      def system(key)
        spec = SYSTEM.fetch(key.to_s)
        fetch(key.to_s) { {code: spec[:code], name: spec[:name], account_class: spec[:account_class]} }
      end

      # The ledger account of one account currency subledger (created and linked on first use).
      def subledger(ledger)
        raise ArgumentError, "wrong_owner" unless ledger.user_id == book.user_id
        account = ledger.bank_account
        liability = Domain.liability?(account.account_type)
        record = fetch("subledger:#{ledger.id}") do
          {code: "#{liability ? 2100 : 1100}.#{ledger.id}", name: "#{account.display_name} (#{ledger.currency_code})".first(120),
           account_class: liability ? "liability" : "asset", bank_account_id: account.id, currency: ledger.currency_code}
        end
        ledger.update_columns(ledger_account_id: record.id, updated_at: Time.current) if ledger.ledger_account_id != record.id
        record
      end

      # [subledger, ledger account] for an account and currency. A subledger in a non-primary currency is only
      # opened here from a confirmed posting (origin "posting"), matching the settlement recorder.
      def subledger_for(account, currency)
        raise ArgumentError, "wrong_owner" unless account.user_id == book.user_id
        ledger = AccountCurrencyLedger.ensure!(account, currency, origin: (account.currency == currency) ? "primary" : "posting")
        [ledger, subledger(ledger)]
      end

      # Income or expense account of a category name: its root's account, or the uncategorized one of that side.
      # `side` is "income" or "expense" (from the transaction kind, never from the sign).
      def category(name, side)
        root = tree.node(tree.root_of(name.to_s))
        return category_root(root) if root && root.kind == side
        system("uncategorized_#{side}")
      end

      # Where invoiced revenue goes: the default Income root when the person still has it.
      def invoice_income
        root = tree.roots("income").find { |node| node.key == DefaultCategories::INCOME_KEY } || tree.roots("income").first
        root ? category_root(root) : system("uncategorized_income")
      end

      private

      def tree = @tree ||= CategoryTree.new(book.user)

      def category_root(node)
        income = node.kind == "income"
        fetch("category:#{node.id}") do
          {code: "#{income ? 4100 : 6100}.#{node.id}", name: node.name.to_s.first(120), account_class: income ? "income" : "expense"}
        end
      end

      def fetch(key)
        @accounts[key] ||= LedgerAccount.find_by(book_id: book.id, system_key: key) || create(key, yield)
      end

      def create(key, attributes)
        LedgerAccount.transaction(requires_new: true) do
          LedgerAccount.create!(attributes.merge(user_id: book.user_id, book: book, system_key: key))
        end
      rescue ActiveRecord::RecordNotUnique, ActiveRecord::RecordInvalid => error
        LedgerAccount.find_by(book_id: book.id, system_key: key) || raise(error)
      end
    end
  end
end
