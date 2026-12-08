module Finance
  module Nlp
    # What Categorizer.recategorize_uncategorized!(user:, nlp: true) would do for one person, without doing it:
    # how many of their Uncategorized rows the engine would file, into which categories, on what kind of
    # evidence, and how many would leave the income and spending totals (the Transfers subtree). It reads
    # only, and reports counts: no description, merchant or amount leaves this class.
    class BackfillPreview
      def initialize(user:)
        @user = user
      end

      def call
        with_engine = Categorizer.new(user: @user)
        keywords_only = Categorizer.new(user: @user, nlp: false)
        report = {"lexicon" => Lexicon::VERSION, "uncategorized" => 0, "would_file" => 0, "already_filed_by_keywords" => 0,
                  "would_leave_totals" => 0, "by_category" => Hash.new(0), "by_evidence" => Hash.new(0), "by_band" => Hash.new(0)}
        Categorizer.automatic(@user).includes(:bank_account).find_each do |transaction|
          report["uncategorized"] += 1
          arguments = [transaction.original_description, transaction.amount]
          account_type = transaction.bank_account&.account_type
          category = with_engine.categorize(*arguments, account_type: account_type)
          next if category == Transaction::UNCATEGORIZED

          if keywords_only.categorize(*arguments, account_type: account_type) == category
            report["already_filed_by_keywords"] += 1
            next
          end
          reading = with_engine.nlp_reading || {}
          report["would_file"] += 1
          report["by_category"][category] += 1
          report["by_evidence"][reading["method"] || "keywords"] += 1
          report["by_band"][reading["band"] || "none"] += 1
          report["would_leave_totals"] += 1 if reading["key"].to_s.start_with?("transfers")
        end
        report.transform_values { |value| value.is_a?(Hash) ? value.sort_by { |name, count| [-count, name] }.to_h : value }
      end
    end
  end
end
