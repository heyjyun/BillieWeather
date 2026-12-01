module DemoStudio
  # Financial consistency of a generated workspace, read back from the database (not from the plan):
  # balances reconcile to the simulation, no ledger row is dated after as_of (no ground-truth leakage),
  # statements hold the rows they claim, receivables are internally consistent, and every row belongs to
  # the workspace user. Returns {"passed" => bool, "checks" => [{name, passed, detail}]}.
  class Consistency
    def initialize(user:, plan:)
      @user = user
      @plan = plan
    end

    def call
      checks = [balances, no_future_rows, statements, receivables, ownership, transfers]
      {"passed" => checks.all? { |check| check["passed"] }, "checks" => checks, "checked_at" => Time.current.utc.iso8601}
    end

    private

    def accounts = @accounts ||= Finance::BankAccount.where(user_id: @user.id).index_by(&:name)

    def balances
      expected = @plan.truth.fetch("accounts_at_as_of")
      mismatches = @plan.accounts.filter_map do |spec|
        account = accounts[spec[:name]]
        actual = account&.balance(as_of: @plan.as_of)
        want = BigDecimal(expected.fetch(spec[:key]))
        "#{spec[:name]}: expected #{want.to_s("F")}, ledger #{actual&.to_s("F") || "missing"}" unless actual && (actual - want).abs < BigDecimal("0.01")
      end
      check("account_balances_reconcile", mismatches.empty?, mismatches.presence || "#{accounts.size} accounts reconcile to the simulated balances at #{@plan.as_of.iso8601}")
    end

    def no_future_rows
      future = Finance::Transaction.where(user_id: @user.id).where("booked_on > ?", @plan.as_of).count
      future_payments = Finance::ReceivablePayment.where(user_id: @user.id).where("received_on > ?", @plan.as_of).count
      check("no_ground_truth_leakage", future.zero? && future_payments.zero?, "#{future} ledger rows and #{future_payments} payments dated after as_of")
    end

    def statements
      wrong = Finance::Statement.where(user_id: @user.id).filter_map do |statement|
        stored = Finance::Transaction.where(statement_id: statement.id).count
        "#{statement.filename}: #{statement.transaction_count} declared, #{stored} stored" if stored != statement.transaction_count
      end
      check("statements_complete", wrong.empty?, wrong.presence || "#{Finance::Statement.where(user_id: @user.id).count} statements, every row stored")
    end

    def receivables
      problems = Finance::ReceivableInvoice.where(user_id: @user.id).includes(:payments).filter_map do |invoice|
        paid = invoice.payments.sum(&:amount)
        "#{invoice.number}: paid #{paid} > amount #{invoice.amount}" if paid > invoice.amount
      end
      expected_open = @plan.truth.fetch("invoices").size
      open = Finance::ReceivableInvoice.where(user_id: @user.id, status: "open").count
      problems << "#{open} open invoices, simulation expects #{expected_open}" if open != expected_open
      check("receivables_consistent", problems.empty?, problems.presence || "#{open} open invoices match the simulation")
    end

    def ownership
      foreign = Finance::Transaction.where(bank_account_id: accounts.values.map(&:id)).where.not(user_id: @user.id).count
      check("rows_owned_by_workspace", foreign.zero?, "#{foreign} rows on workspace accounts owned by another user")
    end

    def transfers
      expected = @plan.rows.count { |row| row[:kind] == "transfer" }
      # A transfer is stored as two legs; to a card or loan the legs are kind "card_payment".
      stored = Finance::Transaction.live.where(user_id: @user.id, kind: %w[transfer card_payment]).count
      check("transfers_recorded", stored == expected * 2, "#{expected} simulated transfers, #{stored} legs stored (2 per transfer)")
    end

    def check(name, passed, detail) = {"name" => name, "passed" => passed, "detail" => detail}
  end
end
