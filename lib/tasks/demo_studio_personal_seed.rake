# Sample data in admin@billieweather.com's own Personal Workspace (DemoStudio::PersonalSeed).
# Every task needs USER_ID and EMAIL, and both must match the stored account. Output is JSON: ids, counts and
# balances only. No AI provider is called (AI Insight runs in rules mode).
#
#   bin/rails demo_studio:personal_seed:plan   USER_ID=9 EMAIL=admin@billieweather.com   # read-only preview
#   bin/rails demo_studio:personal_seed:apply  USER_ID=9 EMAIL=admin@billieweather.com   # once; a re-run adds nothing
#   bin/rails demo_studio:personal_seed:verify USER_ID=9 EMAIL=admin@billieweather.com   # read-back
#   bin/rails demo_studio:personal_seed:remove USER_ID=9 EMAIL=admin@billieweather.com [DRY_RUN=1]
namespace :demo_studio do
  namespace :personal_seed do
    seed_for = lambda do
      user = DemoStudio::PersonalSeed.target!(id: ENV.fetch("USER_ID", ""), email: ENV.fetch("EMAIL", ""))
      DemoStudio::PersonalSeed.new(user: user)
    end
    print_json = ->(value) { puts JSON.pretty_generate(value) }

    desc "Preview the sample data for the administrator's Personal Workspace (read-only)"
    task plan: :environment do
      seed = seed_for.call
      ActiveRecord::Base.transaction do
        ActiveRecord::Base.connection.execute("SET TRANSACTION READ ONLY")
        print_json.call(seed.preview)
      end
    end

    desc "Write the sample data once (idempotent)"
    task apply: :environment do
      print_json.call(seed_for.call.call)
    end

    desc "Read back the sample data: counts, balances and the pages' data"
    task verify: :environment do
      seed = seed_for.call
      user = seed.user
      ActiveRecord::Base.transaction do
        ActiveRecord::Base.connection.execute("SET TRANSACTION READ ONLY")
        manifest = seed.manifests.order(:id).last
        accounts = user.finance_bank_accounts.ordered.to_a
        sample = accounts.select { |account| account.note == DemoStudio::PersonalSeed::NOTE }
        today = user.finance_today
        month = today.beginning_of_month..today
        live = Finance::Transaction.live.where(user_id: user.id)
        print_json.call({
          "target" => {"id" => user.id, "email" => user.email}, "finance_today" => today.iso8601,
          "manifest_id" => manifest&.id, "manifest_as_of" => manifest&.changes_data&.dig("as_of"),
          "manifest_records" => manifest&.changes_data&.dig("created")&.transform_values(&:size),
          "rows" => seed.existing_counts,
          "accounts" => sample.map { |account| {"name" => account.name, "type" => account.account_type, "currency" => account.currency, "balance" => account.balance(as_of: today).to_s("F")} },
          "other_accounts" => (accounts - sample).size,
          "this_month" => {"entries" => live.where(booked_on: month).count,
                           "income" => live.where(booked_on: month, kind: "income").sum(:amount).to_s, "expenses" => live.where(booked_on: month, kind: "expense").sum(:amount).to_s},
          "transactions_after_today" => Finance::Transaction.where(user_id: user.id).where("booked_on > ?", today).count,
          "receivables" => Finance::ReceivableInvoice.where(user_id: user.id).group(:status).count,
          "overdue_invoices" => Finance::ReceivableInvoice.where(user_id: user.id, status: "open").where("due_on < ?", today).count,
          "upcoming_rules" => Finance::RecurringRule.where(user_id: user.id).where("next_on > ?", today).count,
          "budgets" => Finance::Budget.where(user_id: user.id).count,
          "fixed_assets" => Finance::FixedAsset.where(user_id: user.id).count, "valuations" => Finance::FixedAssetValuation.where(user_id: user.id).count,
          "receipts" => Finance::Receipt.where(user_id: user.id).count, "statements" => Finance::Statement.where(user_id: user.id).count,
          "insights" => user.finance_insights.count
        })
      end
    end

    desc "Remove exactly the sample data (DRY_RUN=1 reports and rolls back)"
    task remove: :environment do
      print_json.call(seed_for.call.remove!(dry_run: ENV["DRY_RUN"] == "1"))
    end
  end
end
