# Unified multi-currency ledger: deterministic backfill and verification (docs/architecture/multi-currency-ledger.md §8).
namespace :finance do
  namespace :multi_currency do
    desc "Create currency subledgers and recorded originals from existing evidence (idempotent). USER_ID= limits to one owner."
    task backfill: :environment do
      ids = ENV["USER_ID"].presence && [Integer(ENV["USER_ID"])]
      before = Finance::Amounts::Migration.verify(user_ids: ids)
      stats = Finance::Amounts::Migration.backfill!(user_ids: ids)
      after = Finance::Amounts::Migration.verify(user_ids: ids)
      puts JSON.pretty_generate(backfill: stats, balances_changed_by_backfill: (before[:explained] + before[:unexplained]) != (after[:explained] + after[:unexplained]))
      abort "verification failed after backfill" unless after[:ok]
    end

    desc "Compare legacy and native balances, settlement caches and journal balance. Exit 1 on unexplained differences."
    task verify: :environment do
      ids = ENV["USER_ID"].presence && [Integer(ENV["USER_ID"])]
      report = Finance::Amounts::Migration.verify(user_ids: ids)
      puts JSON.pretty_generate(report)
      exit 1 unless report[:ok]
    end
  end
end

namespace :finance do
  namespace :multi_currency do
    desc "Reconcile journal entries from one Business book's existing sources (BOOK_ID required)"
    task reconcile_book: :environment do
      book = Finance::Book.find_by!(id: Integer(ENV.fetch("BOOK_ID")), default_book: true, book_type: "business", archived_at: nil)
      count = Finance::Accounting::AutomaticPosting.new(book).reconcile
      puts "Reviewed #{count} accounting sources for Business book #{book.id}."
    end
  end
end
