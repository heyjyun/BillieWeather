module BillieCommand
  module Evals
    # Runs the real resolver over synthetic directories. It measures record resolution,
    # not extraction of a mention from prose, DB isolation or financial execution.
    module EntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/entities/v1")
      # custom_name is the person's own nickname (a user-defined alias), shown instead of the name.
      Account = Data.define(:id, :name, :custom_name, :bank_name, :last4, :currency, :account_type, :archived) do
        def display_name = custom_name.presence || name
        def archived? = archived
      end
      Accounts = Data.define(:ordered)
      UserDirectory = Data.define(:finance_bank_accounts)
      Context = Data.define(:account_refs, :categories) do
        def account_for_ref(ref) = account_refs[ref]
      end

      module_function

      def run
        rows = ROOT.join("candidate.jsonl").each_line.lazy.map do |line|
          JSON.parse(line)
        end
        cases = EntityCorpus.validate!(rows, expected_split: "candidate")
        books = JSON.parse(ROOT.join("books.json").read)
        # Optional caller arguments per case: the purpose (spending, income, transfer_to...) and the
        # currency the production caller passes alongside the mention.
        requests = ROOT.join("requests.json").exist? ? JSON.parse(ROOT.join("requests.json").read) : {}
        raise ArgumentError, "request for an unknown case" unless (requests.keys - cases.map(&:id)).empty?
        directories = books.transform_values { |book| directory(book) }
        outcomes = cases.map do |kase|
          resolver, accounts, categories = directories.fetch(kase.book_id)
          raise ArgumentError, "unsupported entity stage" unless kase.stage == "record_resolution"
          status, refs = case kase.entity_kind
          when "account"
            request = requests.fetch(kase.id, {})
            purpose = request.fetch("purpose", "any").to_sym
            raise ArgumentError, "unknown purpose" unless Execution::EntityResolver::PURPOSES.key?(purpose)
            result = resolver.account(kase.text, purpose: purpose, currency: request["currency"])
            selected = case result.status
            when :found then [accounts.fetch(result.value.id.to_s)]
            when :ambiguous then result.options.map { |opt| accounts.fetch(opt.fetch(:value)) }
            else []
            end
            [(result.status == :ambiguous) ? "clarify" : result.status.to_s, selected]
          when "category"
            result = resolver.category_resolution(kase.text)
            if result.found?
              ["found", [categories.fetch(result.value)]]
            elsif result.status == :ambiguous
              ["clarify", result.options.map { |opt| categories.fetch(opt.fetch(:value)) }]
            else
              ["missing", []]
            end
          else raise ArgumentError, "unsupported entity kind"
          end
          expected = kase.expect
          wanted = (expected.status == "found") ? [expected.ref] : Array(expected.candidates)
          {id: kase.id, split: kase.split, entity_kind: kase.entity_kind, locale: kase.locale, status: status,
           correct: status == expected.status && refs.sort == wanted.sort}
        end
        {version: "billie-entity-eval/1", cases: outcomes.size, correct: outcomes.count { |o| o[:correct] },
         by_split: outcomes.group_by { |o| o[:split] }.transform_values { |list| {cases: list.size, correct: list.count { |o| o[:correct] }} },
         by_kind: outcomes.group_by { |o| o[:entity_kind] }.transform_values { |list| {cases: list.size, correct: list.count { |o| o[:correct] }} },
         failures: outcomes.reject { |o| o[:correct] }.pluck(:id)}
      end

      def directory(book)
        entries = book.fetch("accounts").transform_values { |row| Account.new(**row.symbolize_keys.reverse_merge(archived: false, custom_name: nil)) }
        active = entries.values.reject(&:archived?)
        references = active.each_with_index.to_h { |account, i| ["acct_#{i + 1}", account] }
        categories = book.fetch("categories")
        resolver = Execution::EntityResolver.new(UserDirectory.new(Accounts.new(entries.values)), Context.new(references, categories.values))
        [resolver, entries.to_h { |key, account| [account.id.to_s, key] }, categories.invert]
      end
    end
  end
end
