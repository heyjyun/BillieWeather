# Business journal consistency (Finance::Accounting::Outbox and Consistency, docs/architecture/journal-consistency.md).
namespace :finance do
  namespace :accounting do
    desc "Post what the journal outbox is waiting for (LIMIT books, default 200) and audit AUDIT books (default 0). Prints counts only."
    task sweep: :environment do
      result = Finance::Accounting::Outbox.sweep(limit: Integer(ENV.fetch("LIMIT", 200)), audit: Integer(ENV.fetch("AUDIT", 0)))
      puts "journal sweep: #{result.to_json}"
    end

    desc "Outbox and audit state: waiting and failing markers, pending rates, audited books. Read-only."
    task status: :environment do
      puts JSON.pretty_generate(Finance::Accounting::Outbox.status)
    end

    desc "Compare one Business book with its sources (BOOK_ID required). REPAIR=0 only reports. Exit 1 when it reports differences or the journal is unsound."
    task verify: :environment do
      book = Finance::Book.find_by!(id: Integer(ENV.fetch("BOOK_ID")), default_book: true, book_type: "business", archived_at: nil)
      consistency = Finance::Accounting::Consistency
      repair = ENV["REPAIR"] != "0"
      Finance::Accounting::Outbox.drain(book) if repair
      found = repair ? consistency.audit(book)[:drift] : consistency.drift(book)
      violations = consistency.violations(book)
      # Source types, ids and entry ids only: never amounts or descriptions.
      puts JSON.pretty_generate(book_id: book.id, repaired: repair, drift: found, violations: violations,
        waiting_markers: Finance::JournalDirtySource.where(book_id: book.id).count)
      exit 1 if violations.values.any?(&:any?) || (!repair && found.any?)
    end
  end
end
