require "csv"
require "digest"
require "minitest/mock"
require_relative "../../performance/support/synthetic_ledger"
require_relative "oracle"

module BillieConsistency
  # Deterministic synthetic scenarios for the Financial Data Consistency work (docs/handoff/task-01).
  # Test environment and the local test database only. Every scenario:
  #   * builds on a "bed": a BilliePerf::SyntheticLedger of the requested size (imported + manual accounts, monthly
  #     statements, EUR/JPY, rate sheets), written by raw INSERT because that is the only way to reach 100k/1M rows;
  #   * then performs its own operations through the REAL write paths (Finance::Ledger, StatementImporter,
  #     BatchStatementImport, RecurringPoster, ReceiptIngestion, DataDeletion, StatementPostJob), never raw inserts;
  #   * returns a Result: the user and a manifest (a Hash) describing exactly what was done, with `expected` figures
  #     kept by a plain-Ruby "shadow" that is independent of both the app's calculators and the Oracle.
  #
  #   result = BillieConsistency::Scenarios.historical_corrections(size: :small)
  #   result.user; result.manifest[:expected][:balances]; BillieConsistency::Oracle.new(result.user).figures
  #
  # Sizes: :small (240 entries / 10 accounts, the default), "L1" 1k, "L2" 10k, "L3" 100k, "L4" 1M
  # (BilliePerf::SyntheticLedger::LEVELS). Same seed => same data, apart from dates, which are relative to
  # user.finance_today (pass `today:` to pin them).
  module Scenarios
    Result = Struct.new(:user, :manifest, keyword_init: true)
    SMALL = [240, 10].freeze
    SEED = 20_261_208
    ALL = %i[baseline multi_currency historical_corrections bulk_import deletion duplicate_events interrupted_jobs concurrent_mutations].freeze
    # Scenarios that need real parallel connections and therefore committed data (see .cleanup).
    NEEDS_COMMITTED_DATA = %i[concurrent_mutations].freeze

    class << self
      def run(name, **options) = public_send(name, **options)

      def dimensions(size)
        return SMALL if size.to_s == "small"
        BilliePerf::SyntheticLedger.level(size)
      end

      # The level the opt-in large run asks for (CONSISTENCY_LEVEL=L3), else :small.
      def env_size = ENV["CONSISTENCY_LEVEL"].presence || :small

      # Removes everything a scenario committed outside a rolled-back test transaction.
      def cleanup(*users)
        users.compact.each do |user|
          team_ids = Membership.where(user_id: user.id).pluck(:team_id)
          Finance::DataDeletion.call(user: user)
          User.find_by(id: user.id)&.destroy!
          # Destroying the user keeps its default team; remove it once no member is left.
          Team.where(id: team_ids).find_each { |team| team.destroy! unless Membership.exists?(team_id: team.id) }
        end
      end

      # -- 1. baseline: sizes, accounts, currencies -------------------------------------------------------------------
      def baseline(size: :small, user: nil, today: nil, seed: SEED)
        started = now
        user ||= new_user
        transactions, accounts = dimensions(size)
        bed(user, transactions, accounts, today)
        oracle = Oracle.new(user)
        manifest = {scenario: :baseline, size: size.to_s, seed: seed, entries_requested: transactions, accounts_requested: accounts,
                    generation_seconds: since(started), oracle: oracle.counts}
        manifest[:currencies] = Finance::BankAccount.where(user_id: user.id).distinct.pluck(:currency).sort
        manifest[:expected] = {balances: oracle.account_balances}
        manifest[:note] = "the bed is raw-INSERTed; its expected figures are the Oracle's (no shadow exists for raw rows)"
        Result.new(user: user, manifest: manifest)
      end

      # -- 2. currencies: 0-decimal JPY, 3-decimal KWD/BHD (accounts exist; the probe records what the ledger accepts) --
      def multi_currency(size: :small, user: nil, today: nil, seed: SEED)
        random = Random.new(seed)
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        ledger = Finance::Ledger.new(user)
        shadow = Hash.new { |h, k| h[k] = BigDecimal(0) }
        accounts = %w[USD EUR JPY KWD BHD GBP].to_h do |code|
          [code, manual_account(user, name: "MC #{code}", currency: code, opening: (code == "JPY") ? 100_000 : 1_000)]
        end
        accounts.each_value { |account| shadow[account.id] += account.opening_balance }
        probe = {}
        accounts.each do |code, account|
          12.times do |i|
            amount = money(random, code, 5, 400)
            kind = (i % 4 == 0) ? "income" : "expense"
            ledger.create(kind: kind, amount: amount.to_s("F"), booked_on: (today - 3 * i - 1).iso8601, account_id: account.id, description: "MC #{code} #{i}")
            shadow[account.id] += (kind == "income") ? amount : -amount
          rescue Finance::Ledger::Invalid => error
            probe[[code, :create_refused]] = error.message
          end
        end
        # What the ledger accepts at the edges of each currency's precision (recorded, not asserted by the scenario).
        [["JPY", "100.50"], ["JPY", "100"], ["KWD", "1.234"], ["BHD", "1.234"], ["EUR", "1.234"]].each do |code, amount|
          account = accounts.fetch(code)
          ledger.create(kind: "expense", amount: amount, booked_on: (today - 1).iso8601, account_id: account.id, description: "precision probe")
          shadow[account.id] -= BigDecimal(amount)
          probe[[code, amount]] = :accepted
        rescue Finance::Ledger::Invalid => error
          probe[[code, amount]] = "refused: #{error.message}"
        end
        %w[KWD BHD].zip(%w[1.250 0.125]).each do |code, opening|
          Finance::BankAccount.create!(user: user, manual: true, name: "opening probe #{code}", account_type: "checking", currency: code, opening_balance: BigDecimal(opening))
          probe[[code, :opening_balance, opening]] = :accepted
        rescue ActiveRecord::RecordInvalid => error
          probe[[code, :opening_balance, opening]] = "refused: #{error.record.errors.full_messages.to_sentence}"
        end
        Result.new(user: user, manifest: {scenario: :multi_currency, size: size.to_s, accounts: accounts.transform_values(&:id), precision_probe: probe,
                                          expected: {balances: accounts.values.to_h { |a| [a.id, shadow[a.id]] }}})
      end

      # -- 3. historical corrections: edit amount/date/account of old entries, back-dated entry before a statement
      #       cutoff, opening-balance change. `trace` records the shadow balances after each step. ----------------------
      def historical_corrections(size: :small, user: nil, today: nil, seed: SEED)
        random = Random.new(seed)
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        ledger = Finance::Ledger.new(user)
        a = manual_account(user, name: "HC primary", currency: "USD", opening: 500, opening_on: today - 400)
        b = manual_account(user, name: "HC secondary", currency: "USD", opening: 0)
        imported = manual_account(user, name: "HC imported", currency: "USD") # statement-backed through the real importer
        shadow = Hash.new { |h, k| h[k] = BigDecimal(0) }
        shadow[a.id] = a.opening_balance
        entries = []
        ledger.bulk do
          40.times do |i|
            amount = BigDecimal(random.rand(500..40_000)) / 100
            kind = (i % 5 == 0) ? "income" : "expense"
            entries << ledger.create(kind: kind, amount: amount.to_s("F"), booked_on: (today - 380 + 9 * i).iso8601, account_id: a.id, description: "HC #{i}")
            shadow[a.id] += (kind == "income") ? amount : -amount
          end
        end
        rows = (1..10).map { |i| [(today - 60 + i).iso8601, "HC IMPORT #{i}", format("-%d.00", 10 * i)] }
        cutoff = today - 50
        statement = import_csv(user, rows, name: "hc-#{seed}.csv", account: imported, closing_balance: rows.sum(BigDecimal(0)) { |r| BigDecimal(r[2]) }, closing_balance_on: cutoff)
        shadow[imported.id] = rows.sum(BigDecimal(0)) { |r| BigDecimal(r[2]) }
        trace = [[:initial, snapshot(shadow, a, b, imported)]]

        old = entries[2] # edit the amount of an old entry
        before = old.amount
        ledger.update(old, amount: "123.45")
        shadow[a.id] += (-BigDecimal("123.45")) - before
        trace << [:amount_edited, snapshot(shadow, a, b, imported)]

        moved = entries[7] # move its date to before the opening-balance date (it drops out of a snapshot account's balance)
        ledger.update(moved, booked_on: (a.opening_balance_on - 5).iso8601)
        shadow[a.id] -= moved.reload.amount
        trace << [:date_moved_before_opening, snapshot(shadow, a, b, imported)]

        reassigned = entries[11] # edit the account
        ledger.update(reassigned, account_id: b.id)
        shadow[a.id] -= reassigned.amount
        shadow[b.id] += reassigned.amount
        trace << [:account_changed, snapshot(shadow, a, b, imported)]

        back_dated = ledger.create(kind: "expense", amount: "77.00", booked_on: (cutoff - 20).iso8601, account_id: imported.id, description: "HC back-dated before statement cutoff")
        shadow[imported.id] -= 77
        trace << [:back_dated_entry, snapshot(shadow, a, b, imported)]

        a.update!(opening_balance: 750) # opening-balance change on a snapshot account
        shadow[a.id] += 250
        trace << [:opening_balance_changed, snapshot(shadow, a, b, imported)]

        Result.new(user: user, manifest: {scenario: :historical_corrections, size: size.to_s, accounts: {primary: a.id, secondary: b.id, imported: imported.id},
          statement_id: statement.id, statement_cutoff: cutoff, edited_entry_ids: [old.id, moved.id, reassigned.id], back_dated_entry_id: back_dated.id, trace: trace,
          expected: {balances: {a.id => shadow[a.id], b.id => shadow[b.id], imported.id => shadow[imported.id]}},
          known_divergence: "statement #{statement.id} closes at the bank's figure; the back-dated entry moves the ledger away from it (Oracle#statement_drift lists it)"})
      end

      # -- 4. bulk imports through the real importer with generated CSV files ---------------------------------------------
      def bulk_import(size: :small, user: nil, today: nil, seed: SEED, files: 3, rows_per_file: 120)
        random = Random.new(seed)
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        account = manual_account(user, name: "BI target", currency: "USD")
        total = BigDecimal(0)
        statements = []
        files.times do |f|
          rows = Array.new(rows_per_file) do |i|
            amount = BigDecimal(random.rand(-90_000..30_000)) / 100
            total += amount
            [(today - 300 + f * 90 + i % 85).iso8601, "BI MERCHANT #{f}-#{i}-#{random.rand(10_000)}", amount.to_s("F")]
          end
          statements << import_csv(user, rows, name: "bi-#{seed}-#{f}.csv", account: account)
        end
        # A multi-file batch through BatchStatementImport (its own transaction per file, follow-up per file).
        batch_rows = Array.new(25) { |i| [(today - 20 + i % 15).iso8601, "BI BATCH #{i}-#{random.rand(10_000)}", format("-%d.50", i + 1)] }
        batch = Finance::BatchStatementImport.new(user: user, files: [upload(csv(batch_rows), "bi-batch-#{seed}.csv")], currency: "USD").call
        Result.new(user: user, manifest: {scenario: :bulk_import, size: size.to_s, account_id: account.id, statement_ids: statements.map(&:id), rows_imported: files * rows_per_file,
          batch_results: batch.map { |r| r.to_h.slice(:status, :transaction_count, :message) },
          expected: {balances: {account.id => total}},
          note: "the batch file carries no account columns: its rows land wherever the importer resolves them, outside the shadow for account #{account.id}"})
      end

      # -- 5. deletion: trash, restore, purge, batch delete, and DataDeletion of another user (isolation) ------------------
      def deletion(size: :small, user: nil, today: nil, seed: SEED)
        random = Random.new(seed)
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        other = new_user
        bed(other, *SMALL, today)
        before_other = Oracle.new(other).counts
        ledger = Finance::Ledger.new(user)
        account = manual_account(user, name: "DEL", currency: "USD", opening: 1000)
        shadow = account.opening_balance
        entries = Array.new(30) do |i|
          amount = BigDecimal(random.rand(100..9000)) / 100
          shadow -= amount
          ledger.create(kind: "expense", amount: amount.to_s("F"), booked_on: (today - 100 + i).iso8601, account_id: account.id, description: "DEL #{i}")
        end
        trashed = entries.first(6)
        trashed.each { |e| ledger.delete(e) }
        shadow -= trashed.sum(BigDecimal(0)) { |e| e.amount }
        restored = trashed.first(2)
        restored.each { |e| ledger.restore(e) }
        shadow += restored.sum(BigDecimal(0)) { |e| e.amount }
        purged = trashed.last(2)
        purged.each { |e| ledger.purge(e) }
        batch_entries = entries[10..14]
        ledger.batch(batch_entries.map(&:id), {action: "delete"})
        shadow -= batch_entries.sum(BigDecimal(0)) { |e| e.amount }
        # Another person's whole financial dataset goes; this user's rows must not move.
        counts = Finance::DataDeletion.call(user: other)
        Result.new(user: user, manifest: {scenario: :deletion, size: size.to_s, account_id: account.id,
          trashed_ids: trashed.map(&:id), restored_ids: restored.map(&:id), purged_ids: purged.map(&:id), batch_deleted_ids: batch_entries.map(&:id),
          other_user_id: other.id, other_before: before_other, other_after: Oracle.new(other).counts, data_deletion_rows: counts.values.sum,
          expected: {balances: {account.id => shadow}}})
      end

      # -- 6. duplicate events: duplicate rows in a file, same file twice, overlapping file, same receipt twice,
      #       recurring posting run twice ---------------------------------------------------------------------------------
      def duplicate_events(size: :small, user: nil, today: nil, seed: SEED)
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        account = manual_account(user, name: "DUP", currency: "USD")
        outcomes = {}
        day = today - 30
        rows = [[day.iso8601, "DUP COFFEE", "-3.50"], [day.iso8601, "DUP COFFEE", "-3.50"], [(day + 1).iso8601, "DUP RENT", "-1200.00"]]
        first = import_csv(user, rows, name: "dup-a-#{seed}.csv", account: account)
        outcomes[:duplicate_rows_within_one_file] = {rows_in_file: 3, rows_stored: first.transactions.count}
        outcomes[:same_file_again] = attempt { import_csv(user, rows, name: "dup-a-again-#{seed}.csv", account: account) }
        overlap = rows + [[(day + 2).iso8601, "DUP NEW ROW", "-9.00"]]
        importer = nil
        second = import_csv(user, overlap, name: "dup-b-#{seed}.csv", account: account) { |i| importer = i }
        outcomes[:overlapping_file] = {rows_in_file: 4, rows_stored_by_it: second.transaction_count, skipped_as_duplicates: importer.duplicates_skipped, flagged: importer.duplicates_flagged}
        fields = {merchant_name: "DUP Store", total: "19.99", purchased_on: (today - 5).iso8601, currency: "USD"}
        receipts = Array.new(2) { Finance::ReceiptIngestion.call(user: user, source: "upload", fields: fields, client_request_id: "dup-receipt-#{seed}") }
        outcomes[:same_receipt_twice] = {created: receipts.map(&:created), receipt_ids: receipts.map { |r| r.receipt.id }, receipt_count: Finance::Receipt.where(user_id: user.id).count}
        rule = begin
          Finance::RecurringRule.create!(user: user, name: "DUP rule", frequency: "monthly", interval: 1, start_on: today - 70,
            template: {"kind" => "expense", "amount" => "50.00", "account_id" => account.id.to_s, "amount_kind" => "fixed"})
        rescue ActiveRecord::RecordInvalid => error
          outcomes[:recurring_rule_not_created] = error.message
          nil
        end
        if rule
          runs = Array.new(2) { Finance::RecurringPoster.call(user: user, today: today) }
          outcomes[:recurring_poster_twice] = {posted: runs.map { |r| r[:posted] }, entries: Finance::Transaction.where(user_id: user.id, recurring_rule_id: rule.id).count}
        end
        Result.new(user: user, manifest: {scenario: :duplicate_events, size: size.to_s, account_id: account.id, outcomes: outcomes,
          expected: {balances: {account.id => account_total(account.id)}},
          note: "expected is read from the rows left after the duplicates were refused (an app-side sum, not a prediction): it must equal the Oracle and every calculator"})
      end

      # -- 7. interrupted jobs: failure injected mid-way; the state left behind is recorded -----------------------------------
      def interrupted_jobs(size: :small, user: nil, today: nil, seed: SEED, fail_after: 3)
        user ||= new_user
        today ||= user.finance_today
        # Making the book a business book posts the WHOLE ledger synchronously, one entry at a time (about 30 entries/s
        # locally), so this scenario always uses the small bed whatever `size` says: the job under test is one statement's.
        bed(user, *SMALL, today)
        account = manual_account(user, name: "INT", currency: "USD")
        book = Finance::Book.default_for(user)
        book.update!(book_type: "business", base_currency: "USD")
        rows = Array.new(10) { |i| [(today - 20 + i).iso8601, "INT ROW #{i}", format("-%d.00", i + 1)] }
        statement = import_csv(user, rows, name: "int-#{seed}.csv", account: account)
        journal = -> { Finance::JournalEntry.where(book_id: book.id).count }
        # Making the book a business book posts the whole ledger synchronously, so the statement's postings already exist.
        # Remove exactly those (a raw delete: the state of "the job has not run yet") so the interrupted job has work to do.
        posted = Finance::JournalEntry.where(book_id: book.id, source_type: "Finance::Transaction", source_id: Finance::Transaction.where(statement_id: statement.id).select(:id))
        manifest_unposted = posted.count
        Finance::JournalLine.where(journal_entry_id: posted.select(:id)).delete_all
        posted.delete_all
        manifest = {scenario: :interrupted_jobs, size: size.to_s, account_id: account.id, statement_id: statement.id, book_id: book.id, fail_after: fail_after, statement_rows: 10,
                    journal_before: journal.call, statement_postings_removed: manifest_unposted}

        # (a) StatementPostJob dies after `fail_after` refreshes: the postings made so far stay, nothing rolls back.
        flaky = FlakyPoster.new(Finance::Accounting::AutomaticPosting.new(book), fail_after)
        error = nil
        Finance::Accounting::AutomaticPosting.stub(:new, flaky) do
          Finance::StatementPostJob.perform_now(book.id, statement.id)
        rescue => e
          error = e.class.name
        end
        manifest[:post_job_interrupted] = {error: error, refreshes_attempted: flaky.calls, journal_entries_left: journal.call}
        Finance::StatementPostJob.perform_now(book.id, statement.id) # the retry
        after_retry = journal.call
        Finance::StatementPostJob.perform_now(book.id, statement.id)
        manifest[:post_job_after_retry] = {journal_entries: after_retry, after_second_retry: journal.call, idempotent: journal.call == after_retry}

        # (b) an import that dies after its rows were written but before it commits (atomicity).
        rows2 = Array.new(10) { |i| [(today - 40 + i).iso8601, "INT B #{i}", "-5.00"] }
        counts = -> { [Finance::Statement.where(user_id: user.id).count, Finance::Transaction.where(user_id: user.id).count] }
        before = counts.call
        error = nil
        real_new = Finance::ImportPlan.method(:new)
        failing_new = lambda do |*args, **kwargs, &block|
          real_new.call(*args, **kwargs, &block).tap do |plan|
            plan.define_singleton_method(:insert!) { |statement| super(statement).tap { raise "injected failure after the rows were written" } }
          end
        end
        Finance::ImportPlan.stub(:new, failing_new) do
          import_csv(user, rows2, name: "int-fail-#{seed}.csv", account: account)
        rescue => e
          error = "#{e.class.name}: #{e.message.first(80)}"
        end
        manifest[:import_interrupted] = {error: error, statements_and_entries_before: before, after: counts.call, rolled_back: before == counts.call}

        # (c) a batch in which the middle file is invalid: the others import, the bad one leaves nothing.
        good1 = upload(csv([[(today - 60).iso8601, "INT C1", "-1.00"]]), "int-c1-#{seed}.csv")
        bad = upload("Date,Description,Amount\nnot-a-date,broken,abc\n", "int-c2-#{seed}.csv")
        good2 = upload(csv([[(today - 61).iso8601, "INT C3", "-2.00"]]), "int-c3-#{seed}.csv")
        results = Finance::BatchStatementImport.new(user: user, files: [good1, bad, good2], currency: "USD").call
        manifest[:batch_with_bad_file] = results.map { |r| r.to_h.slice(:status, :message) }
        manifest[:expected] = {balances: {account.id => account_total(account.id)}}
        Result.new(user: user, manifest: manifest)
      end

      # -- 8. concurrent mutations: threads with their own connections. COMMITS rows: run in a test class with
      #       `self.use_transactional_tests = false` and call Scenarios.cleanup(user) afterwards. ---------------------------
      def concurrent_mutations(size: :small, user: nil, today: nil, seed: SEED, threads: 4, rounds: 8)
        if ActiveRecord::Base.connection.current_transaction.joinable?
          raise "concurrent_mutations needs committed data: run it with use_transactional_tests = false"
        end
        user ||= new_user
        today ||= user.finance_today
        bed(user, *dimensions(size), today)
        account = manual_account(user, name: "CONC", currency: "USD", opening: 10_000)
        other = manual_account(user, name: "CONC other", currency: "USD", opening: 0)
        shared = Finance::Ledger.new(user).create(kind: "expense", amount: "100.00", booked_on: (today - 5).iso8601, account_id: account.id, description: "CONC shared")
        log = Queue.new
        started = now
        workers = Array.new(threads) do |t|
          Thread.new do
            ActiveRecord::Base.connection_pool.with_connection do
              mine = Finance::Ledger.new(User.find(user.id))
              rounds.times do |r|
                op = case (t + r) % 4
                when 0 then [:create, mine.create(kind: "expense", amount: format("%d.00", t + 1), booked_on: (today - r).iso8601, account_id: account.id, description: "CONC t#{t} r#{r}").id]
                when 1 then [:edit_shared_amount, mine.update(Finance::Transaction.find(shared.id), amount: format("%d.00", 100 + t * 10 + r)).id]
                when 2 then [:edit_shared_account, mine.update(Finance::Transaction.find(shared.id), account_id: r.even? ? other.id : account.id).id]
                else [:adjust_balance, mine.adjust_balance(Finance::BankAccount.find(account.id), 9_000 + t, on: today).amount.to_s]
                end
                log << [t, r, :ok, op]
              rescue => e
                log << [t, r, :error, "#{e.class}: #{e.message.to_s.lines.first.to_s.strip.first(120)}"]
              end
            end
          end
        end
        workers.each(&:join)
        ops = []
        ops << log.pop until log.empty?
        ops.sort_by! { |t, r, *| [t, r] }
        Result.new(user: user, manifest: {scenario: :concurrent_mutations, size: size.to_s, threads: threads, rounds: rounds, accounts: {primary: account.id, other: other.id},
          shared_entry_id: shared.id, operations: ops, ok: ops.count { |o| o[2] == :ok }, errors: ops.select { |o| o[2] == :error }, elapsed_seconds: since(started),
          expected: {balances: {}, note: "the interleaving is nondeterministic: assert invariants (Oracle == calculators; every created entry exists exactly once), not exact figures"}})
      end

      private

      def new_user
        user = FactoryBot.create(:onboarded_user, email: "consistency-#{SecureRandom.hex(6)}@example.com")
        Finance::Profile.find_or_create_by!(user: user) { |profile| profile.currency = "USD" }
        user
      end

      def bed(user, transactions, accounts, today)
        BilliePerf::SyntheticLedger.new(user: user, transactions: transactions, accounts: accounts, today: today).generate!
      end

      def manual_account(user, name:, currency:, type: "checking", opening: 0, opening_on: nil)
        Finance::BankAccount.create!(user: user, manual: true, name: name, custom_name: name, account_type: type, currency: currency,
          opening_balance: opening, opening_balance_on: opening_on, balance_snapshot: !opening_on.nil?)
      end

      def money(random, currency, low, high)
        places = (currency == "JPY") ? 0 : 2
        BigDecimal((BigDecimal(random.rand(low * 100..high * 100)) / 100).round(places).to_s)
      end

      def snapshot(shadow, *accounts) = accounts.to_h { |a| [a.id, shadow[a.id]] }

      def csv(rows)
        CSV.generate do |out|
          out << %w[Date Description Amount]
          rows.each { |row| out << row }
        end
      end

      def upload(text, name) = Rack::Test::UploadedFile.new(StringIO.new(text), "text/csv", original_filename: name)

      # One statement through the real importer (lock, dedupe, categorizer, balance sync, tag rules).
      def import_csv(user, rows, name:, account:, closing_balance: nil, closing_balance_on: nil, currency: "USD")
        importer = Finance::StatementImporter.new(user: user, file: upload(csv(rows), name), currency: currency, bank_account: account,
          closing_balance: closing_balance, closing_balance_on: closing_balance_on)
        statement = importer.call
        yield importer if block_given?
        statement
      end

      def attempt
        yield
        :accepted
      rescue => e
        "#{e.class.name.demodulize}: #{e.message.to_s.lines.first.to_s.strip.first(100)}"
      end

      # The app-side sum of one account (used only where no shadow can predict the outcome).
      def account_total(account_id)
        account = Finance::BankAccount.find(account_id)
        rows = Finance::Transaction.live.where(bank_account_id: account_id)
        rows = rows.where("booked_on > ?", account.opening_balance_on) if account.balance_snapshot?
        account.opening_balance + rows.sum(Finance::Amounts::Sql.posted_amount)
      end

      def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)

      def since(started) = (now - started).round(2)
    end

    # Delegates to a real AutomaticPosting and raises after `limit` calls (an injected mid-run failure).
    class FlakyPoster
      attr_reader :calls

      def initialize(real, limit)
        @real, @limit, @calls = real, limit, 0
      end

      def refresh(*args)
        @calls += 1
        raise "injected failure after #{@limit} rows" if @calls > @limit
        @real.refresh(*args)
      end
    end
  end
end
