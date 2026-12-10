# Cost of the bulk write paths with and without the journal outbox (WS02 acceptance: "measure bulk import cost
# before and after"). Not a test. Runs inside one transaction that is rolled back:
#
#   TEST_ENV_NUMBER=<tag> RAILS_ENV=test bin/rails runner test/services/finance/accounting/support/bulk_cost_benchmark.rb
#
# Run it on two trees (before: `git archive <sha> | tar -x -C <scratch>`) against the same database. ROWS=2000.
# Prints, per path and book type: SQL statements and milliseconds of the write itself (jobs not delivered), then
# of the posting that follows the commit (Business only).
require "stringio"
require "factory_bot_rails"

ROWS = Integer(ENV.fetch("ROWS", 2000))
counter = Struct.new(:statements, :inserts).new(0, 0)
subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
  next if payload[:name] == "SCHEMA" || payload[:cached]
  counter.statements += 1
  counter.inserts += 1 if payload[:sql].start_with?("INSERT", "WITH marked")
end
measure = lambda do |&block|
  counter.statements = counter.inserts = 0
  started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  block.call
  [counter.statements, counter.inserts, ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round]
end
ActiveJob::Base.queue_adapter = :test # the write is measured without the posting; the posting is measured after it
drain = lambda do |book|
  if defined?(Finance::Accounting::Outbox)
    Finance::Accounting::Outbox.drain(book)
  else
    ActiveJob::Base.queue_adapter.enqueued_jobs.each { |job| job[:job].perform_now(*ActiveJob::Arguments.deserialize(job[:args])) }
  end
  ActiveJob::Base.queue_adapter.enqueued_jobs.clear
end

ActiveRecord::Base.transaction(joinable: false) do
  %w[personal business].each do |type|
    user = FactoryBot.create(:onboarded_user, email: "bench-#{type}-#{SecureRandom.hex(4)}@example.com", usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: user.id) { |profile| profile.currency = "USD" }
    book = Finance::Book.default_for(user)
    book.update!(book_type: type, base_currency: "USD")
    account = user.finance_bank_accounts.create!(name: "Bench", manual: true, account_type: "checking", currency: "USD")
    ledger = Finance::Ledger.new(user)
    ledger.tree
    drain.call(book)

    csv = +"Date,Description,Amount\n"
    ROWS.times { |index| csv << "#{(Date.new(2026, 1, 1) + index % 300).iso8601},BENCH MERCHANT #{index},-#{1 + index % 97}.#{format("%02d", index % 100)}\n" }
    stream = StringIO.new(csv)
    stream.define_singleton_method(:original_filename) { "bench-#{type}.csv" }
    statements, inserts, ms = measure.call { Finance::StatementImporter.new(user: user, file: stream, currency: "USD", bank_account: account).call }
    puts "BENCH import  #{type.ljust(8)} rows=#{ROWS} write: statements=#{statements} inserts=#{inserts} ms=#{ms}"
    if type == "business"
      statements, _, ms = measure.call { drain.call(book) }
      puts "BENCH import  #{type.ljust(8)} rows=#{ROWS} posting: statements=#{statements} ms=#{ms} entries=#{Finance::JournalEntry.where(book_id: book.id).count}"
    end

    before = Finance::JournalEntry.where(book_id: book.id).count
    statements, inserts, ms = measure.call do
      ledger.bulk do
        ROWS.times { |index| ledger.create(kind: "expense", amount: format("%d.%02d", 1 + index % 97, index % 100), booked_on: (Date.new(2026, 1, 1) + index % 300).iso8601, account_id: account.id, category: "Shopping", description: "Bench bulk #{index}") }
      end
    end
    puts "BENCH bulk    #{type.ljust(8)} rows=#{ROWS} write: statements=#{statements} inserts=#{inserts} ms=#{ms}"
    if type == "business"
      statements, _, ms = measure.call { drain.call(book) }
      puts "BENCH bulk    #{type.ljust(8)} rows=#{ROWS} posting: statements=#{statements} ms=#{ms} entries=#{Finance::JournalEntry.where(book_id: book.id).count - before}"
    end

    scope = Finance::Transaction.where(user_id: user.id, category: "Shopping")
    statements, _, ms = measure.call { Finance::Transaction.transaction { scope.update_all(category: "Groceries", updated_at: Time.current) } }
    puts "BENCH recat   #{type.ljust(8)} rows=#{scope.unscope(where: :category).where(category: "Groceries").count} write: statements=#{statements} ms=#{ms}"
  end
  raise ActiveRecord::Rollback
end
ActiveSupport::Notifications.unsubscribe(subscriber)
