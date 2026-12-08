require "test_helper"
require_relative "support/engine_helpers"

# Seeded randomized mutation sequences over a small bed, mixing the real write paths (Finance::Ledger create / update /
# delete / restore / purge / batch / adjust_balance, BankAccount edits incl. opening balance, date and currency, statement
# currency) with raw bypass writes (update_all, update_columns, insert_all!, raw UPDATE/DELETE, moving entries between
# accounts and months). After EVERY step the materialized AccountFacts rows must equal the live whole-ledger statement;
# every 25 steps Materialization.verify must be "ok". A second owner's facts, state and change log must never move.
#
#   CONSISTENCY_SEEDS=1,2,3 (default)   CONSISTENCY_STEPS=150 (default; at least 150 executed steps per seed)
#
# A failure names the seed, the step index and the step so it reproduces:  CONSISTENCY_SEEDS=<seed> bin/rails test <this file>
module BillieConsistency
  class EngineRandomMutationsTest < ActiveSupport::TestCase
    include EngineHelpers
    S = BillieConsistency::Scenarios
    SEEDS = (ENV["CONSISTENCY_SEEDS"].presence || "1,2,3").split(",").map { |s| Integer(s.strip) }
    STEPS = Integer(ENV["CONSISTENCY_STEPS"].presence || 150)
    SKIP = [Finance::Ledger::Invalid, ActiveRecord::RecordInvalid, ActiveRecord::RecordNotFound, ActiveRecord::RecordNotDestroyed].freeze

    setup do
      @today = Date.new(2026, 12, 8)
    end

    def build_bed(random)
      @user = S.send(:new_user)
      Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
      @other = S.send(:new_user)
      @ledger = Finance::Ledger.new(@user)
      @accounts = [
        S.send(:manual_account, @user, name: "RM checking", currency: "USD", opening: 500),
        S.send(:manual_account, @user, name: "RM snapshot", currency: "USD", opening: 900, opening_on: @today - 200),
        S.send(:manual_account, @user, name: "RM euro", currency: "EUR", opening: 100),
        S.send(:manual_account, @user, name: "RM card", currency: "USD", type: "credit_card")
      ]
      @ledger.bulk do
        45.times do |i|
          account = @accounts[i % @accounts.size]
          kind = (i % 6 == 0) ? "income" : "expense"
          @ledger.create(kind: kind, amount: format("%d.%02d", random.rand(1..400), random.rand(0..99)), booked_on: (@today - random.rand(0..380)).iso8601,
            account_id: account.id, description: "RM seed #{i}")
        end
      end
      rows = (1..10).map { |i| [(@today - 15 * i).iso8601, "RM STMT #{i}", format("-%d.00", 7 * i)] }
      @statements = [S.send(:import_csv, @user, rows, name: "rm-#{random.rand(10**6)}.csv", account: @accounts[0])]
      # The other owner's data, built and left alone.
      S.send(:bed, @other, 60, 4, @today)
      M.with_mode("on") { [@user, @other].each { |u| M.refresh(u.id) } }
      @other_before = other_snapshot
    end

    def other_snapshot
      state = M::State.find_by(user_id: @other.id)&.attributes&.except("updated_at")
      [fact_tables(@other.id), state, change_log_count(@other.id)]
    end

    def live_ids(trashed: false)
      scope = Finance::Transaction.where(user_id: @user.id)
      (trashed ? scope.where.not(deleted_at: nil) : scope.where(deleted_at: nil)).pluck(:id)
    end

    def manual_ids = Finance::Transaction.where(user_id: @user.id, entry_origin: "manual", deleted_at: nil, superseded_by_id: nil).pluck(:id)

    def scope = Finance::Transaction.where(user_id: @user.id)

    def steps(random)
      pick = ->(list) { list.sample(random: random) }
      conn = Finance::Transaction.connection
      day = -> { (@today - random.rand(0..420)).iso8601 }
      amount = -> { format("%d.%02d", random.rand(1..900), random.rand(0..99)) }
      {
        "ledger.create expense" => -> { @ledger.create(kind: "expense", amount: amount.call, booked_on: day.call, account_id: pick.call(@accounts).id, description: "RM create") },
        "ledger.create income" => -> { @ledger.create(kind: "income", amount: amount.call, booked_on: day.call, account_id: pick.call(@accounts).id, description: "RM income") },
        "ledger.create future" => -> { @ledger.create(kind: "expense", amount: amount.call, booked_on: (@today + random.rand(1..90)).iso8601, account_id: pick.call(@accounts).id) },
        "ledger.create transfer" => -> {
          from, to = @accounts.sample(2, random: random)
          @ledger.create(kind: "transfer", amount: amount.call, booked_on: day.call, account_id: from.id, to_account_id: to.id)
        },
        "ledger.update amount" => -> { @ledger.update(Finance::Transaction.find(pick.call(manual_ids)), amount: amount.call) },
        "ledger.update date (another month)" => -> { @ledger.update(Finance::Transaction.find(pick.call(manual_ids)), booked_on: day.call) },
        "ledger.update account" => -> { @ledger.update(Finance::Transaction.find(pick.call(manual_ids)), account_id: pick.call(@accounts).id) },
        "ledger.delete" => -> { @ledger.delete(Finance::Transaction.find(pick.call(manual_ids))) },
        "ledger.restore" => -> { @ledger.restore(Finance::Transaction.find(pick.call(live_ids(trashed: true)))) },
        "ledger.purge" => -> { @ledger.purge(Finance::Transaction.find(pick.call(live_ids(trashed: true)))) },
        "ledger.batch category" => -> { @ledger.batch(manual_ids.sample(4, random: random), {action: "category", value: pick.call(%w[Shopping Health Income Groceries])}) },
        "ledger.batch delete" => -> { @ledger.batch(manual_ids.sample(3, random: random), {action: "delete"}) },
        "ledger.adjust_balance" => -> { @ledger.adjust_balance(Finance::BankAccount.find(pick.call(@accounts).id), random.rand(-500..5000), on: @today - random.rand(0..30)) },
        "account opening_balance" => -> { pick.call(@accounts).update!(opening_balance: random.rand(-300..3000)) },
        "account opening_balance_on" => -> { pick.call(@accounts[1..2]).update!(opening_balance_on: @today - random.rand(30..300)) },
        "account balance_snapshot toggle" => -> {
          account = pick.call(@accounts)
          account.update!(balance_snapshot: !account.balance_snapshot, opening_balance_on: account.opening_balance_on || @today - 120)
        },
        "account currency (model)" => -> { pick.call(@accounts[0..2]).update!(currency: pick.call(%w[USD EUR GBP])) },
        "account currency (update_all)" => -> { Finance::BankAccount.where(id: pick.call(@accounts).id).update_all(currency: pick.call(%w[USD EUR GBP JPY])) },
        "statement currency (update_all)" => -> { Finance::Statement.where(user_id: @user.id).update_all(currency: pick.call(%w[USD EUR])) },
        "statement currency (model)" => -> { Finance::Statement.where(user_id: @user.id).first.update!(currency: pick.call(%w[USD EUR])) },
        "raw update_all amount" => -> { scope.where(id: live_ids.sample(6, random: random)).update_all("amount = amount + #{random.rand(1..20)}.25") },
        "raw update_all date (month move)" => -> { scope.where(id: live_ids.sample(5, random: random)).update_all("booked_on = booked_on - #{random.rand(20..70)}") },
        "raw update_all kind (no updated_at)" => -> { scope.where(id: live_ids.sample(8, random: random)).update_all(kind: pick.call(%w[transfer expense income adjustment refund])) },
        "raw update_all posting status" => -> { scope.where(id: live_ids.sample(5, random: random)).update_all(bank_posting_status: pick.call(%w[pending posted cancelled])) },
        "update_columns trash" => -> { Finance::Transaction.find(pick.call(live_ids)).update_columns(deleted_at: Time.current) },
        "update_columns restore" => -> { Finance::Transaction.find(pick.call(live_ids(trashed: true))).update_columns(deleted_at: nil) },
        "update_columns supersede" => -> {
          a, b = live_ids.sample(2, random: random)
          Finance::Transaction.find(a).update_columns(entry_origin: "receipt", superseded_by_id: b)
        },
        "update_columns unsupersede" => -> { scope.where.not(superseded_by_id: nil).limit(2).update_all(superseded_by_id: nil) },
        "update_columns settlement fields" => -> { Finance::Transaction.find(pick.call(live_ids)).update_columns(settled_amount: BigDecimal("-5.55"), settled_currency: "EUR", settlement_status: "settled") },
        "raw SQL move entry between accounts" => -> { conn.execute("UPDATE finance_transactions SET bank_account_id = #{pick.call(@accounts).id} WHERE id = #{pick.call(live_ids)}") },
        "raw SQL move entry between months" => -> { conn.execute("UPDATE finance_transactions SET booked_on = booked_on + #{random.rand(-80..80)} WHERE id IN (#{live_ids.sample(3, random: random).join(",")})") },
        "raw SQL move account AND month" => -> {
          id = pick.call(live_ids)
          conn.execute("UPDATE finance_transactions SET bank_account_id = #{pick.call(@accounts).id}, booked_on = booked_on - 45 WHERE id = #{id}")
        },
        "raw SQL delete" => -> {
          ids = scope.where(statement_id: nil, superseded_by_id: nil).where.not(id: scope.where.not(superseded_by_id: nil).select(:superseded_by_id)).pluck(:id).sample(3, random: random)
          Finance::AuditEvent.where(subject_type: "Transaction", subject_id: ids.map(&:to_s)).delete_all
          conn.execute("DELETE FROM finance_transactions WHERE id IN (#{ids.join(",")})")
        },
        "raw SQL bulk delete by account+date" => -> {
          account = pick.call(@accounts)
          conn.execute("DELETE FROM finance_transactions WHERE user_id = #{@user.id} AND bank_account_id = #{account.id} AND booked_on < '#{(@today - 300).iso8601}' AND statement_id IS NULL AND superseded_by_id IS NULL AND id NOT IN (SELECT superseded_by_id FROM finance_transactions WHERE superseded_by_id IS NOT NULL)")
        },
        "insert_all! rows" => -> {
          now = Time.current
          rows = Array.new(random.rand(1..5)) {
            {user_id: @user.id, bank_account_id: pick.call(@accounts).id, booked_on: day.call, description: "RM raw", original_description: "RM raw", amount: -random.rand(1..300),
             kind: "expense", category: "Uncategorized", entry_origin: "manual", bank_posting_status: "posted", created_at: now, updated_at: now}
          }
          Finance::Transaction.insert_all!(rows)
        },
        "raw SQL insert" => -> {
          conn.execute("INSERT INTO finance_transactions (user_id, bank_account_id, booked_on, description, original_description, amount, kind, category, entry_origin, created_at, updated_at) " \
            "VALUES (#{@user.id}, #{pick.call(@accounts).id}, '#{day.call}', 'RM sql', 'RM sql', #{random.rand(1..99)}.10, 'income', 'Income', 'manual', now(), now())")
        },
        "account create" => -> { @accounts << S.send(:manual_account, @user, name: "RM extra #{random.rand(10**6)}", currency: pick.call(%w[USD EUR]), opening: random.rand(0..100)) if @accounts.size < 7 },
        "account delete (raw, emptied)" => -> {
          next unless @accounts.size > 4
          account = @accounts.last
          Finance::Transaction.where(bank_account_id: account.id).each { |t| @ledger.purge(t) } # trash first when live
        }
      }
    end

    # Every step runs in its own savepoint: a step the database or a validation refuses leaves nothing behind (and no log
    # row, which is itself part of what is tested) and is not counted.
    def execute_step(name, step)
      step.call
      :ran
    rescue *SKIP, ActiveRecord::StatementInvalid
      :refused
    rescue ArgumentError => error
      raise unless error.message.match?(/sample|invalid|empty|negative/i)
      :refused
    end

    def run_seed(seed)
      random = Random.new(seed)
      build_bed(random)
      table = steps(random)
      names = table.keys
      ran = attempts = 0
      history = []
      while ran < STEPS && attempts < STEPS * 4
        name = names.sample(random: random)
        attempts += 1
        begin
          @accounts.map!(&:reload) rescue nil
          outcome = ActiveRecord::Base.transaction(requires_new: true) { execute_step(name, table.fetch(name)) }
        rescue Minitest::Assertion
          raise
        rescue => error
          raise error.class, "[seed #{seed} step #{ran} attempt #{attempts} #{name}] #{error.message}", error.backtrace
        end
        next if outcome == :refused
        ran += 1
        history << name
        label = "[seed #{seed} step #{ran} #{name}]"
        day = probe_days(@today)[ran % 7]
        [@today, day].uniq.each do |d|
          live, engine = live_and_engine(@user, d)
          assert_equal live, engine, "#{label} engine != live (today=#{d}); recent steps: #{history.last(5).inspect}"
        end
        assert_equal @other_before, other_snapshot, "#{label} the other owner's facts/state/log moved"
        assert_verify_ok(@user, label) if (ran % 25).zero?
      end
      assert_operator ran, :>=, STEPS, "seed #{seed}: only #{ran} of #{STEPS} steps could run in #{attempts} attempts"
      assert_engine_equals_live(@user, @today, "[seed #{seed} final]")
      assert_verify_ok(@user, "[seed #{seed} final]")
      assert_engine_equals_live(@other, @today, "[seed #{seed} other owner]")
      assert_verify_ok(@other, "[seed #{seed} other owner]")
      @attempts = attempts
      history.tally
    end

    SEEDS.each do |seed|
      test "random mutation sequence, seed #{seed}: engine == live after every step" do
        tally = run_seed(seed)
        assert_operator tally.keys.size, :>=, 15, "the sequence mixed many kinds of writes: #{tally}"
        puts "  seed #{seed}: #{tally.values.sum} steps in #{@attempts} attempts, #{tally.size} kinds: #{tally}" if ENV["CONSISTENCY_VERBOSE"]
      end
    end
  end
end
