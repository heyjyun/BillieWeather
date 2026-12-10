namespace :billie_credits do
  desc "Simulate a synthetic wallet from a JSON array on stdin; no database writes or provider calls"
  task simulate: :environment do
    body = $stdin.read(1.megabyte + 1)
    abort "Scenario exceeds 1 MiB" if body.bytesize > 1.megabyte
    events = JSON.parse(body)
    abort "Supply an array of at most 5000 synthetic postings" unless events.is_a?(Array) && events.size <= 5000
    wallet = BillieCredits::Ledger.new
    events.each { |event| wallet.append(event) }
    puts JSON.generate(version: "billie-credits/1", postings: wallet.entries.size, balances: wallet.balances)
  rescue JSON::ParserError, BillieCredits::Ledger::Invalid => error
    abort "Invalid credit scenario (#{error.class.name})"
  end
end

namespace :billie do
  namespace :credits do
    desc "Billie Credits upkeep: expire overdue holds and grants, then reconcile every wallet (BillieCredits::Maintenance)"
    task maintenance: :environment do
      result = BillieCredits::Maintenance.call
      puts JSON.generate(result)
      abort "billie_credits maintenance partial" if result[:status] == "partial"
    end
  end
end
